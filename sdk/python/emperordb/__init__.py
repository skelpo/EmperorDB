"""Synchronous embedded EmperorDB. Each handle is confined to its opening thread."""

from contextlib import contextmanager
import os
import re
import threading
from . import _native as c


class Error(Exception):
    def __init__(self, code):
        self.code = code
        super().__init__(f"EmperorDB status {code}")


def _check(code):
    if code:
        raise Error(code)


def _found(code):
    if code == 1:
        return False
    _check(code)
    return True


def _bytes(value):
    if isinstance(value, str):
        value = value.encode()
    if not isinstance(value, bytes):
        raise TypeError("expected str or bytes")
    if len(value) > 0xFFFFFFFF:
        raise Error(8)
    return value, len(value)


def _integer(value, low=-(1 << 63), high=(1 << 63) - 1):
    # ctypes narrows Python integers modulo the native width, even for row IDs.
    if type(value) is not int:
        raise TypeError("expected an integer")
    if not low <= value <= high:
        raise OverflowError(f"expected a value between {low} and {high}")
    return value


def _read(fn, *args):
    n = fn(*args, None, 0)
    if n == -1:
        return None
    if n < 0:
        raise Error(2)
    from ctypes import create_string_buffer

    buf = create_string_buffer(n)
    if fn(*args, buf, n) != n:
        raise Error(3)
    return buf.raw


class Database:
    def __init__(self, path, *, read_only=False, memory_mb=0):
        self._thread = threading.current_thread()
        self._tables = []
        self._transaction = False
        folder = os.fsencode(path)
        if not folder or b"\0" in folder:
            raise ValueError("invalid path")
        self._handle = c.open(*_bytes(folder), _integer(memory_mb, 0, 0xFFFFFFFF), 2 if read_only else 1)
        if code := c.status(self._handle):
            c.close(self._handle)
            self._handle = None
            raise Error(code)

    @property
    def _db(self):
        if not self._handle or self._thread is not threading.current_thread():
            raise RuntimeError("Database is closed or used from another thread")
        return self._handle

    def close(self):
        if not self._handle:
            return
        if self._transaction:
            raise RuntimeError("active transaction")
        db = self._db
        for t in self._tables:
            c.table_close(t)
        self._tables.clear()
        self._handle = None
        _check(c.close(db))

    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.close()

    def commit(self):
        _check(c.commit(self._db))

    def checkpoint(self):
        _check(c.checkpoint(self._db))

    def backup(self, path):
        _check(c.backup(self._db, *_bytes(os.fsencode(path))))

    def save_start(self):
        return self._saving(c.save_start(self._db))

    def save_done(self):
        return self._saving(c.save_done(self._db))

    def _saving(self, code):
        if code == 11:
            return False
        _check(code)
        return True

    @contextmanager
    def transaction(self):
        _check(c.begin(self._db))
        self._transaction = True
        try:
            yield self
        except BaseException:
            _check(c.undo(self._db))
            raise
        else:
            _check(c.end(self._db))
        finally:
            self._transaction = False

    def bucket(self, name):
        number = c.bucket(self._db, *_bytes(name))
        if not number:
            raise Error(c.status(self._db) or 2)
        return Bucket(self, number)

    def table(self, name, schema):
        t = c.table_open(self._db, *_bytes(name), *_bytes(schema))
        try:
            _check(c.table_status(t))
            result = Table(self, t, schema)
        except BaseException:
            c.table_close(t)
            raise
        self._tables.append(t)
        return result


class Bucket:
    def __init__(self, owner, number):
        self._owner, self._id = owner, number

    def put(self, key, value):
        _check(c.put(self._owner._db, self._id, *_bytes(key), *_bytes(value)))

    def get(self, key):
        return _read(c.get, self._owner._db, self._id, *_bytes(key))

    def get_text(self, key):
        value = self.get(key)
        return None if value is None else value.decode()

    def delete(self, key):
        return _found(c.delete(self._owner._db, self._id, *_bytes(key)))

    def items(self, start=b""):
        cursor = c.scan_new(self._owner._db, self._id, *_bytes(start))
        try:
            result = []
            while _found(c.scan_next(cursor)):
                result.append((_read(c.scan_key, cursor), _read(c.scan_value, cursor)))
            return result
        finally:
            c.scan_free(cursor)

    __setitem__ = put

    def __getitem__(self, key):
        v = self.get(key)
        if v is None:
            raise KeyError(key)
        return v

    def __delitem__(self, key):
        if not self.delete(key):
            raise KeyError(key)


def _value(value, kind=None):
    if value is None:
        return "null", ()
    if isinstance(value, (str, bytes)):
        return "text", _bytes(value)
    if type(value) is bool:
        return "bool", (value,)
    if type(value) is int:
        tag = "i64" if kind == "i64" else "i32"
        bound = 1 << (63 if tag == "i64" else 31)
        if not -bound <= value < bound:
            raise OverflowError(tag)
        return tag, (value,)
    raise TypeError("invalid field value")


class Table:
    def __init__(self, db, handle, schema):
        self._owner, self._handle = db, handle
        # Defaults may contain commas, semicolons and doubled quotes.
        decl = re.sub(r"'(?:''|[^'])*'", "", schema).split(";")[0]
        self._columns = {}
        for i, col in enumerate(decl.split(",")):
            name, kind, *_ = col.replace("=", " ").split()
            if (
                kind not in ("text", "bytes", "i32", "i64", "bool")
                or c.field(handle, *_bytes(name)) != i
            ):
                raise Error(2)
            self._columns[name] = (i, kind)

    @property
    def _table(self):
        self._owner._db
        return self._handle

    def __len__(self):
        return c.table_rows(self._table)

    def build_indexes(self):
        """Finish all pending indexes before querying them."""
        while not self.tidy():
            pass

    def tidy(self, limit=1000):
        status = c.table_tidy(self._table, _integer(limit, 1, 0xFFFFFFFF))
        if status == 11:
            return False
        _check(status)
        return True

    @contextmanager
    def _row(self):
        row = c.row_new(self._table)
        try:
            yield row
        finally:
            c.row_free(row)

    def _set(self, row, values, update=False):
        for name, value in values.items():
            n, kind = self._columns[name]
            if update and n == 0:
                raise ValueError("cannot replace primary key")
            tag, args = _value(value, kind)
            _check(getattr(c, "set_" + tag)(row, n, *args))

    def _snapshot(self, row):
        out = {}
        for name, (n, kind) in self._columns.items():
            if c.is_null(row, n):
                value = None
            elif kind in ("text", "bytes"):
                value = _read(c.get_text, row, n)
                if kind == "text":
                    value = value.decode()
            else:
                value = getattr(c, "get_" + kind)(row, n)
            out[name] = value
        return out

    def insert(self, **values):
        with self._row() as row:
            self._set(row, values)
            _check(c.insert(row))
            return c.row_id(row)

    def update(self, row_id, **values):
        with self._row() as row:
            _check(c.set_i64(row, 0, _integer(row_id)))
            self._set(row, values, True)
            _check(c.update(row))

    def delete(self, row_id):
        return _found(c.delete_row(self._table, _integer(row_id)))

    def get(self, row_id):
        with self._row() as row:
            return self._snapshot(row) if _found(c.read(row, _integer(row_id))) else None

    @contextmanager
    def _query(self, index, eq, filters=(), order=None, limit=None, offset=0):
        q = c.query_new(self._table, *_bytes(index))
        try:
            cols = index.split(",") if index else [next(iter(self._columns))]
            if len(eq) > len(cols):
                raise Error(2)
            for column, v in zip(cols, eq):
                kind = self._columns[column.strip().split()[0]][1]
                tag, args = _value(v, kind)
                _check(getattr(c, "where_" + tag)(q, *args))
            for group, (field, op, v) in enumerate(filters):
                n, kind = self._columns[field]
                code = ("=", "!=", "<", "<=", ">", ">=", "contains", "starts").index(
                    op
                ) + 1
                tag, args = _value(v, kind)
                if tag == "null":
                    if code > 2:
                        raise Error(2)
                    _check(c.match_null(q, group, n, code == 1))
                else:
                    _check(getattr(c, "match_" + tag)(q, group, n, code, *args))
            if order:
                _check(c.query_order(q, *_bytes(order)))
            _integer(offset, 0)
            if limit is not None:
                _integer(limit, 0)
            if limit is not None or offset:
                _check(c.query_limit(q, offset, -1 if limit is None else limit))
            yield q
        finally:
            c.query_free(q)

    def find(self, index="", *eq, **options):
        with self._query(index, eq, **options) as q, self._row() as row:
            result = []
            while _found(c.query_next(q, row)):
                result.append(self._snapshot(row))
            return result

    def count(self, index="", *eq, filters=()):
        with self._query(index, eq, filters) as q:
            n = c.query_count(q)
            if n < 0:
                raise Error(c.status(self._owner._db) or 2)
            return n

    def sum(self, field, index="", *eq, filters=()):
        with self._query(index, eq, filters) as q, self._row() as row:
            _check(c.group_by(q, b"", 0, 1))
            i = c.group_total(q, self._columns[field][0])
            if i < 0:
                raise Error(2)
            return c.group_value(q, i, 0) if _found(c.query_next(q, row)) else 0
