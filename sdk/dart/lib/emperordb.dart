import 'dart:convert';
import 'dart:ffi';
import 'dart:typed_data';
import 'src/native.dart' as c;

final _alloc = DynamicLibrary.process()
    .lookupFunction<c.Bytes Function(Size), c.Bytes Function(int)>('malloc');
final _free = DynamicLibrary.process()
    .lookupFunction<Void Function(c.Bytes), void Function(c.Bytes)>('free');

final class DatabaseException implements Exception {
  final int code;
  DatabaseException(this.code);
  @override
  String toString() => 'EmperorDB status $code';
}

void _check(int code) {
  if (code != 0) throw DatabaseException(code);
}

bool _found(int code) {
  if (code == 1) return false;
  _check(code);
  return true;
}

T _using<T>(int n, T Function(c.Bytes) fn) {
  if (n < 0 || n > 0xffffffff) throw DatabaseException(8);
  final p = _alloc(n + 1);
  if (p == nullptr) throw DatabaseException(6);
  try {
    return fn(p);
  } finally {
    _free(p);
  }
}

T _bytes<T>(Object input, T Function(c.Bytes, int) fn) {
  final v = input is String ? utf8.encode(input) : input as Uint8List;
  return _using(v.length, (p) {
    p.asTypedList(v.length).setAll(0, v);
    return fn(p, v.length);
  });
}

Uint8List? _read(int Function(c.Bytes, int) read) {
  final n = read(nullptr, 0);
  if (n == -1) return null;
  if (n < 0) throw DatabaseException(2);
  return _using(n, (p) {
    if (read(p, n) != n) throw DatabaseException(3);
    return Uint8List.fromList(p.asTypedList(n));
  });
}

final class Database {
  c.Ptr _handle;
  bool _active = false;
  final _tables = <c.Ptr>[];
  Database._(this._handle);
  factory Database.open(String path,
      {bool readOnly = false, int memoryMB = 0}) {
    final db = _bytes(path, (p, n) => c.open(p, n, memoryMB, readOnly ? 2 : 1));
    final code = c.status(db);
    if (code != 0) {
      c.close(db);
      throw DatabaseException(code);
    }
    return Database._(db);
  }
  c.Ptr get _live {
    if (_handle == nullptr) throw StateError("Closed database");
    return _handle;
  }

  void close() {
    if (_handle == nullptr) return;
    if (_active) throw StateError("Active transaction");
    for (final t in _tables) {
      c.table_close(t);
    }
    _tables.clear();
    final code = c.close(_handle);
    _handle = nullptr;
    _check(code);
  }

  void commit() => _check(c.commit(_live));
  bool _saved(int code) {
    if (code == 11) return false;
    _check(code);
    return true;
  }

  bool saveStart() => _saved(c.save_start(_live));
  bool saveDone() => _saved(c.save_done(_live));
  void checkpoint() => _check(c.checkpoint(_live));
  void backup(String folder) =>
      _bytes(folder, (p, n) => _check(c.backup(_live, p, n)));
  T transaction<T>(T Function() work) {
    _check(c.begin(_live));
    _active = true;
    late T result;
    try {
      result = work();
      if (result is Future)
        throw StateError('Transactions require a synchronous callback');
    } catch (e) {
      _check(c.undo(_live));
      rethrow;
    } finally {
      _active = false;
    }
    _check(c.end(_live));
    return result;
  }

  Bucket bucket(String name) {
    final id = _bytes(name, (p, n) => c.bucket(_live, p, n));
    if (id == 0) throw DatabaseException(2);
    return Bucket._(this, id);
  }

  Table table(String name, String schema) {
    final t = _bytes(name,
        (p, n) => _bytes(schema, (s, m) => c.table_open(_live, p, n, s, m)));
    final code = c.table_status(t);
    if (code != 0) {
      c.table_close(t);
      throw DatabaseException(code);
    }
    _tables.add(t);
    return Table._(this, t, schema);
  }
}

final class Bucket {
  final Database _db;
  final int _id;
  Bucket._(this._db, this._id);
  void put(String key, Object value) => _bytes(
      key,
      (k, n) =>
          _bytes(value, (v, m) => _check(c.put(_db._live, _id, k, n, v, m))));
  Uint8List? get(String key) =>
      _bytes(key, (k, n) => _read((p, m) => c.get(_db._live, _id, k, n, p, m)));
  bool delete(String key) =>
      _bytes(key, (p, n) => _found(c.delete(_db._live, _id, p, n)));
}

typedef Fields = Map<String, Object?>;

final class Table {
  final Database _db;
  final c.Ptr _t;
  final _fields = <String, (int, String)>{};
  Table._(this._db, this._t, String schema) {
    final decl =
        schema.replaceAll(RegExp("'(?:''|[^'])*'"), '').split(';').first;
    for (final column in decl.split(',')) {
      final parts = column.trim().split(RegExp(r'[\s=]+'));
      _fields[parts[0]] = (_fields.length, parts[1]);
    }
  }
  c.Ptr get _table {
    _db._live;
    return _t;
  }

  T _row<T>(T Function(c.Ptr) fn) {
    final r = c.row_new(_table);
    try {
      return fn(r);
    } finally {
      c.row_free(r);
    }
  }

  void _apply(c.Ptr p, String name, Object? value,
      {bool where = false, bool update = false}) {
    final (i, kind) = _fields[name] ?? (throw ArgumentError(name));
    if (update && i == 0) throw DatabaseException(2);
    if (value is int && kind == 'i32' && value.toSigned(32) != value)
      throw DatabaseException(8);
    _check(switch (value) {
      null => where ? c.where_null(p) : c.set_null(p, i),
      bool v => where ? c.where_bool(p, v) : c.set_bool(p, i, v),
      int v when kind == 'i64' =>
        where ? c.where_i64(p, v) : c.set_i64(p, i, v),
      int v => where ? c.where_i32(p, v) : c.set_i32(p, i, v),
      _ => _bytes(value,
          (b, n) => where ? c.where_text(p, b, n) : c.set_text(p, i, b, n))
    });
  }

  Fields _snapshot(c.Ptr r) {
    final result = Fields();
    _fields.forEach((name, field) {
      final (i, kind) = field;
      Uint8List bytes() => _read((p, n) => c.get_text(r, i, p, n))!;
      result[name] = c.is_null(r, i)
          ? null
          : switch (kind) {
              'bool' => c.get_bool(r, i),
              'i64' => c.get_i64(r, i),
              'i32' => c.get_i32(r, i),
              'text' => utf8.decode(bytes()),
              _ => bytes()
            };
    });
    return result;
  }

  int insert(Fields fields) => _row((r) {
        fields.forEach((k, v) => _apply(r, k, v));
        _check(c.insert(r));
        return c.row_id(r);
      });
  void update(int id, Fields fields) => _row((r) {
        _check(c.set_i64(r, 0, id));
        fields.forEach((k, v) => _apply(r, k, v, update: true));
        _check(c.update(r));
      });
  bool delete(int id) => _found(c.delete_row(_table, id));
  Fields? get(int id) =>
      _row((r) => _found(c.read(r, id)) ? _snapshot(r) : null);
  T _query<T>(String index, T Function(c.Ptr) body) {
    final q = _bytes(index, (p, n) => c.query_new(_table, p, n));
    try {
      return body(q);
    } finally {
      c.query_free(q);
    }
  }

  List<Fields> find([String index = '', List<Object?> equals = const []]) =>
      _query(index, (q) {
        final columns = index.isEmpty ? [_fields.keys.first] : index.split(',');
        for (int i = 0; i < equals.length; i++) {
          _apply(q, columns[i].trim().split(RegExp(r'\s+')).first, equals[i],
              where: true);
        }
        return _row((r) {
          final rows = <Fields>[];
          while (_found(c.query_next(q, r))) {
            rows.add(_snapshot(r));
          }
          return rows;
        });
      });
  void buildIndexes() {
    int code;
    do {
      code = c.table_tidy(_table, 1000);
    } while (code == 11);
    _check(code);
  }

  int sum(String field) => _query('', (q) {
        _check(c.group_by(q, nullptr, 0, 1));
        final n = c.group_total(q, _fields[field]!.$1);
        if (n < 0) throw DatabaseException(2);
        return _row(
            (r) => _found(c.query_next(q, r)) ? c.group_value(q, n, 0) : 0);
      });
}
