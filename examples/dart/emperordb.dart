// The library as it is in emperordb.h, and five small helpers. EMPERORDB says where the library is.
import 'dart:convert';
import 'dart:ffi';
import 'dart:io';
import 'dart:typed_data';

typedef Ptr = Pointer<Void>;
typedef Bytes = Pointer<Uint8>;
const ok = 0, exists = 7, create = 1;

final lib = DynamicLibrary.open(Platform.environment['EMPERORDB']!);

final alloc = DynamicLibrary.process().lookupFunction<Bytes Function(Size), Bytes Function(int)>('malloc');
final free = DynamicLibrary.process().lookupFunction<Void Function(Bytes), void Function(Bytes)>('free');

final open = lib.lookupFunction<Ptr Function(Bytes, Uint32, Uint32, Uint32), Ptr Function(Bytes, int, int, int)>('emperor_open');
final status = lib.lookupFunction<Int32 Function(Ptr), int Function(Ptr)>('emperor_status');
final close = lib.lookupFunction<Int32 Function(Ptr), int Function(Ptr)>('emperor_close');
final begin = lib.lookupFunction<Int32 Function(Ptr), int Function(Ptr)>('emperor_begin');
final end = lib.lookupFunction<Int32 Function(Ptr), int Function(Ptr)>('emperor_end');
final commit = lib.lookupFunction<Int32 Function(Ptr), int Function(Ptr)>('emperor_commit');
final bucket = lib.lookupFunction<Uint32 Function(Ptr, Bytes, Uint32), int Function(Ptr, Bytes, int)>('emperor_bucket');
final put = lib.lookupFunction<Int32 Function(Ptr, Uint32, Bytes, Uint32, Bytes, Uint32), int Function(Ptr, int, Bytes, int, Bytes, int)>('emperor_put');
final get = lib.lookupFunction<Int32 Function(Ptr, Uint32, Bytes, Uint32, Bytes, Uint32), int Function(Ptr, int, Bytes, int, Bytes, int)>('emperor_get');
final tableOpen = lib.lookupFunction<Ptr Function(Ptr, Bytes, Uint32, Bytes, Uint32), Ptr Function(Ptr, Bytes, int, Bytes, int)>('emperor_table_open');
final tableStatus = lib.lookupFunction<Int32 Function(Ptr), int Function(Ptr)>('emperor_table_status');
final tableRows = lib.lookupFunction<Uint64 Function(Ptr), int Function(Ptr)>('emperor_table_rows');
final tableClose = lib.lookupFunction<Void Function(Ptr), void Function(Ptr)>('emperor_table_close');
final deleteRow = lib.lookupFunction<Int32 Function(Ptr, Int64), int Function(Ptr, int)>('emperor_delete_row');
final rowNew = lib.lookupFunction<Ptr Function(Ptr), Ptr Function(Ptr)>('emperor_row_new');
final rowFree = lib.lookupFunction<Void Function(Ptr), void Function(Ptr)>('emperor_row_free');
final rowClear = lib.lookupFunction<Void Function(Ptr), void Function(Ptr)>('emperor_row_clear');
final rowId = lib.lookupFunction<Int64 Function(Ptr), int Function(Ptr)>('emperor_row_id');
final setI32 = lib.lookupFunction<Int32 Function(Ptr, Uint32, Int32), int Function(Ptr, int, int)>('emperor_set_i32');
final setText = lib.lookupFunction<Int32 Function(Ptr, Uint32, Bytes, Uint32), int Function(Ptr, int, Bytes, int)>('emperor_set_text');
final getI32 = lib.lookupFunction<Int32 Function(Ptr, Uint32), int Function(Ptr, int)>('emperor_get_i32');
final getText = lib.lookupFunction<Int32 Function(Ptr, Uint32, Bytes, Uint32), int Function(Ptr, int, Bytes, int)>('emperor_get_text');
final insert = lib.lookupFunction<Int32 Function(Ptr), int Function(Ptr)>('emperor_insert');
final update = lib.lookupFunction<Int32 Function(Ptr), int Function(Ptr)>('emperor_update');
final read = lib.lookupFunction<Int32 Function(Ptr, Int64), int Function(Ptr, int)>('emperor_read');
final queryNew = lib.lookupFunction<Ptr Function(Ptr, Bytes, Uint32), Ptr Function(Ptr, Bytes, int)>('emperor_query_new');
final queryFree = lib.lookupFunction<Void Function(Ptr), void Function(Ptr)>('emperor_query_free');
final whereText = lib.lookupFunction<Int32 Function(Ptr, Bytes, Uint32), int Function(Ptr, Bytes, int)>('emperor_where_text');
final queryNext = lib.lookupFunction<Int32 Function(Ptr, Ptr), int Function(Ptr, Ptr)>('emperor_query_next');

void must(int status) {
  if (status != ok) throw Exception('EmperorDB: status $status');
}

/// Calls `use` with the bytes of a text, which are freed afterwards.
T withText<T>(String text, T Function(Bytes, int) use) {
  final Uint8List raw = utf8.encode(text);
  final p = alloc(raw.length + 1);
  p.asTypedList(raw.length + 1).setAll(0, raw);
  try {
    return use(p, raw.length);
  } finally {
    free(p);
  }
}

/// The text that `read` copies into a buffer; null when it returns -1.
String? take(int Function(Bytes, int) read) {
  final n = read(nullptr, 0);
  if (n < 0) return null;
  final p = alloc(n + 1);
  read(p, n);
  final text = utf8.decode(p.asTypedList(n));
  free(p);
  return text;
}

void set(Ptr row, int field, String text) => must(withText(text, (p, n) => setText(row, field, p, n)));
String? textOf(Ptr row, int field) => take((p, n) => getText(row, field, p, n));
Ptr query(Ptr table, String index) => withText(index, (p, n) => queryNew(table, p, n));
