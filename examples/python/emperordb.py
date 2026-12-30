"""The library as it is in emperordb.h, and three small helpers. EMPERORDB says where the library is."""
import os
from ctypes import CDLL, c_char_p, c_int32, c_int64, c_uint32, c_uint64, c_void_p, create_string_buffer

lib = CDLL(os.environ["EMPERORDB"])
u32, i32, i64, ptr, data = c_uint32, c_int32, c_int64, c_void_p, c_char_p
for name, result, *arguments in [
    ("open", ptr, data, u32, u32, u32), ("status", i32, ptr), ("close", i32, ptr), ("begin", i32, ptr), ("end", i32, ptr), ("commit", i32, ptr),
    ("bucket", u32, ptr, data, u32), ("put", i32, ptr, u32, data, u32, data, u32), ("get", i32, ptr, u32, data, u32, data, u32),
    ("table_open", ptr, ptr, data, u32, data, u32), ("table_status", i32, ptr), ("table_rows", c_uint64, ptr), ("table_close", None, ptr), ("delete_row", i32, ptr, i64),
    ("row_new", ptr, ptr), ("row_free", None, ptr), ("row_clear", None, ptr), ("row_id", i64, ptr), ("insert", i32, ptr), ("update", i32, ptr), ("read", i32, ptr, i64),
    ("set_i32", i32, ptr, u32, i32), ("set_text", i32, ptr, u32, data, u32), ("get_i32", i32, ptr, u32), ("get_text", i32, ptr, u32, data, u32),
    ("query_new", ptr, ptr, data, u32), ("query_free", None, ptr), ("where_text", i32, ptr, data, u32), ("query_next", i32, ptr, ptr),
]:
    function = getattr(lib, "emperor_" + name)
    function.restype, function.argtypes = result, arguments
OK, EXISTS, CREATE = 0, 7, 1


def must(status):
    if status != OK:
        raise RuntimeError(f"EmperorDB: status {status}")


def b(text):
    """The bytes of a text and their number: two arguments of a call."""
    raw = text.encode()
    return raw, len(raw)


def set_text(row, field, text):
    must(lib.emperor_set_text(row, field, *b(text)))


def get_text(row, field):
    n = lib.emperor_get_text(row, field, None, 0)
    if n < 0:
        return None
    out = create_string_buffer(n + 1)
    lib.emperor_get_text(row, field, out, n)
    return out.raw[:n].decode()
