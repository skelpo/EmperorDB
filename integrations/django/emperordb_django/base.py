"""Django's SQLite query compiler with the EmperorDB main-file VFS."""
import sqlite3
from contextlib import closing
from pathlib import Path
from threading import Lock

from django.core.exceptions import ImproperlyConfigured
from django.db.backends.sqlite3.base import DatabaseWrapper as SQLiteDatabaseWrapper
from django.utils.asyncio import async_unsafe

_registration = Lock()
_loaded = None


def register(extension):
    global _loaded
    if not extension or not Path(extension).is_absolute():
        raise ImproperlyConfigured("Set EMPEROR_EXTENSION to the absolute path of emperor.so")
    with _registration:
        if _loaded is not None:
            if _loaded != extension:
                raise ImproperlyConfigured("Only one EmperorDB VFS may be registered in a process")
            return
        with closing(sqlite3.connect(":memory:")) as loader:
            loader.enable_load_extension(True)
            loader.load_extension(str(extension))
        _loaded = extension


class DatabaseWrapper(SQLiteDatabaseWrapper):
    @async_unsafe
    def get_new_connection(self, conn_params):
        path = Path(conn_params["database"])
        if not path.is_absolute() or path.name not in ("main.emperor", "main.embedded.emperor"):
            raise ImproperlyConfigured("NAME must point to /absolute/server/directory/main.emperor")
        register(self.settings_dict.get("EMPEROR_EXTENSION"))
        # Explicit VFS selection prevents fallback if an extension fails to register.
        params = dict(conn_params, database=path.as_uri() + "?vfs=emperor", uri=True)
        conn = super().get_new_connection(params)
        try:
            if conn.execute("PRAGMA emperor_storage").fetchone() != ("sqlite_main_v1",):
                raise ImproperlyConfigured("EmperorDB VFS unavailable")
            return conn
        except Exception:
            conn.close()
            raise
