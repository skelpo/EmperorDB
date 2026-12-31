# Django ORM with EmperorDB storage

This experimental backend uses Django's SQLite query compiler, migrations and transactions, with the [storage adapter](../sqlite-vfs) putting the main database in EmperorDB. It requires Python 3.12+ with SQLite extension loading, a local EmperorDB 0.3.0 server and an absolute path to the extension.

From this directory run

    python3 -m pip install .
    ../sqlite-vfs/build.sh /private/extensions
    /path/to/emperordb-server /private/django-data

Start the server as the user running Django. In settings, give this project its own server directory, separate from other sites.

```python
DATABASES = {
    "default": {
        "ENGINE": "emperordb_django",
        "NAME": "/private/django-data/main.emperor",
        "EMPEROR_EXTENSION": "/private/extensions/emperor.so",
    }
}
```

Run `python manage.py migrate` and use the normal ORM. The backend verifies the VFS on connection and uses `main.emperor` for the server. Django's default in-memory test database is outside this prototype. Use a disposable server directory for tests.

Verified on Django 6.0.11 with migrations, a unique constraint, transaction rollback, an F expression, reopening after a server restart and deletion. Repeat with

    python3 test.py /path/to/emperordb-server /path/to/emperor.so

The SQL dialect and locking are SQLite's. The same prototype limits as WordPress apply, including the 1 GiB size ceiling, one writer, local journals and the need for a separate backup. See the [storage layout and export instructions](../sqlite-vfs).

## Benchmark

From the repository root, use a Python environment with this backend's dependencies, `mysqlclient` and `psycopg[binary]`. Put `mysqld`, `initdb` and `pg_ctl` on PATH. Run as a regular user with access to the server binaries. All database clients use private Unix sockets or local files.

    integrations/sqlite-vfs/build.sh
    python3 integrations/django/bench.py /path/to/emperordb-server out/sqlite-vfs/emperor.so django-results.json

The script creates disposable databases, checks changed row counts, reconnects and verifies all 10,000 counters. The JSON contains milliseconds by backend, round and operation. See [measurements and limitations](../RESULTS.md#wordpress-and-django).

## Embedded storage

For one process, set `EMPEROR_LIB_DIR` to the absolute directory containing the 0.3.0 C header and static library before building the VFS. Keep it set when running the benchmark to include both modes.

    export EMPEROR_LIB_DIR=/path/to/extracted-library
    integrations/sqlite-vfs/build.sh out/sqlite-vfs

Create a private empty directory. Set `NAME` to the absolute path of `main.embedded.emperor` inside it. Keep `main.emperor` for the standalone server. Never mix these filenames in the same directory. The embedded VFS shares a locked engine between connections in one process. Do not fork with open connections or share the directory with another process. Use the server for multi-worker sites. Both modes use SQLite for SQL, locking and journaling. Each block change and its length commit together. The 1 GiB limit and prototype restrictions apply to both.
