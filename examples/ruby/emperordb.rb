# The library as it is in emperordb.h, and four small helpers. EMPERORDB says where the library is.
require "fiddle/import"

module Emperor
  extend Fiddle::Importer
  dlload ENV.fetch("EMPERORDB")
  [
    "void *emperor_open(const char *, unsigned int, unsigned int, unsigned int)", "int emperor_status(void *)", "int emperor_close(void *)",
    "int emperor_begin(void *)", "int emperor_end(void *)", "int emperor_commit(void *)",
    "unsigned int emperor_bucket(void *, const char *, unsigned int)",
    "int emperor_put(void *, unsigned int, const char *, unsigned int, const char *, unsigned int)",
    "int emperor_get(void *, unsigned int, const char *, unsigned int, void *, unsigned int)",
    "void *emperor_table_open(void *, const char *, unsigned int, const char *, unsigned int)", "int emperor_table_status(void *)",
    "long long emperor_table_rows(void *)", "void emperor_table_close(void *)", "int emperor_delete_row(void *, long long)",
    "void *emperor_row_new(void *)", "void emperor_row_free(void *)", "void emperor_row_clear(void *)", "long long emperor_row_id(void *)",
    "int emperor_insert(void *)", "int emperor_update(void *)", "int emperor_read(void *, long long)",
    "int emperor_set_i32(void *, unsigned int, int)", "int emperor_set_text(void *, unsigned int, const char *, unsigned int)",
    "int emperor_get_i32(void *, unsigned int)", "int emperor_get_text(void *, unsigned int, void *, unsigned int)",
    "void *emperor_query_new(void *, const char *, unsigned int)", "void emperor_query_free(void *)",
    "int emperor_where_text(void *, const char *, unsigned int)", "int emperor_query_next(void *, void *)",
  ].each { |declaration| extern declaration }
end
E = Emperor
OK, EXISTS, CREATE = 0, 7, 1

def must(status)
  raise "EmperorDB: status #{status}" unless status == OK
end

# The bytes of a text and their number: two arguments of a call
def b(text)
  [text, text.bytesize]
end

def set_text(row, field, text)
  must E.emperor_set_text(row, field, *b(text))
end

def get_text(row, field)
  n = E.emperor_get_text(row, field, nil, 0)
  return nil if n < 0
  out = "\0" * n
  E.emperor_get_text(row, field, out, n)
  out.force_encoding("UTF-8")
end
