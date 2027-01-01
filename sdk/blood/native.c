// Blood slices pass size_t. EmperorDB takes uint32_t and copies on input.
// A linear Database owns one current table, row buffer and query cursor.
#include "emperordb.h"
#include <stddef.h>
#include <stdlib.h>

typedef struct {
  emperor_db *db;
  emperor_table *table;
  emperor_query *query;
  emperor_row *row;
  int32_t status;
} Session;

static void clear(Session *s) {
  if (s->query)
    emperor_query_free(s->query);
  if (s->row)
    emperor_row_free(s->row);
  if (s->table)
    emperor_table_close(s->table);
  s->query = NULL;
  s->row = NULL;
  s->table = NULL;
}
Session *edb_db(const uint8_t *path, size_t n, uint8_t mode) {
  if (!n || n > UINT32_MAX)
    return NULL;
  Session *s = calloc(1, sizeof *s);
  if (s) {
    s->db = emperor_open(path, n, 0, mode);
    s->status = emperor_status(s->db);
  }
  return s;
}
int32_t edb_status(Session *s) { return s ? s->status : EMPEROR_BAD_ARGUMENT; }
int32_t edb_close(Session *s) {
  if (!s)
    return EMPEROR_BAD_ARGUMENT;
  clear(s);
  int result = emperor_close(s->db);
  free(s);
  return result;
}
int32_t edb_build_indexes(Session *s) {
  if (!s->table)
    return EMPEROR_BAD_ARGUMENT;
  int32_t code;
  do {
    code = emperor_table_tidy(s->table, 1000);
  } while (code == EMPEROR_MORE);
  return code;
}

int32_t edb_commit(Session *s) { return emperor_commit(s->db); }
int32_t edb_save_start(Session *s) { return emperor_save_start(s->db); }
int32_t edb_save_done(Session *s) { return emperor_save_done(s->db); }
int32_t edb_checkpoint(Session *s) { return emperor_checkpoint(s->db); }
int32_t edb_begin(Session *s) { return emperor_begin(s->db); }
int32_t edb_end(Session *s) { return emperor_end(s->db); }
int32_t edb_undo(Session *s) { return emperor_undo(s->db); }
int32_t edb_backup(Session *s, const uint8_t *path, size_t n) {
  return n <= UINT32_MAX ? emperor_backup(s->db, path, n) : EMPEROR_TOO_LARGE;
}
static uint32_t bucket(Session *s, const uint8_t *name, size_t n) {
  return n <= UINT32_MAX ? emperor_bucket(s->db, name, n) : 0;
}
int32_t edb_put(Session *s, const uint8_t *name, size_t n, const uint8_t *k,
                size_t kn, const uint8_t *v, size_t vn) {
  if (kn > 1024 || vn > UINT32_MAX)
    return EMPEROR_TOO_LARGE;
  return emperor_put(s->db, bucket(s, name, n), k, kn, v, vn);
}
int32_t edb_get(Session *s, const uint8_t *name, size_t n, const uint8_t *k,
                size_t kn, uint8_t *v, size_t vn) {
  if (kn > 1024 || vn > UINT32_MAX)
    return -2;
  return emperor_get(s->db, bucket(s, name, n), k, kn, v, vn);
}
int32_t edb_delete(Session *s, const uint8_t *name, size_t n, const uint8_t *k,
                   size_t kn) {
  if (kn > 1024)
    return EMPEROR_TOO_LARGE;
  return emperor_delete(s->db, bucket(s, name, n), k, kn);
}
int32_t edb_table(Session *s, const uint8_t *name, size_t n,
                  const uint8_t *schema, size_t m) {
  if (n > UINT32_MAX || m > UINT32_MAX)
    return EMPEROR_TOO_LARGE;
  clear(s);
  s->table = emperor_table_open(s->db, name, n, schema, m);
  int code = emperor_table_status(s->table);
  if (code) {
    clear(s);
    return code;
  }
  s->row = emperor_row_new(s->table);
  return 0;
}
static int32_t field(Session *s, const uint8_t *key, size_t n) {
  return s->table && n <= UINT32_MAX ? emperor_field(s->table, key, n) : -1;
}
int32_t edb_reset(Session *s) {
  if (!s->row)
    return EMPEROR_BAD_ARGUMENT;
  emperor_row_clear(s->row);
  return 0;
}
int32_t edb_set_text(Session *s, const uint8_t *k, size_t n, const uint8_t *v,
                     size_t m) {
  int f = field(s, k, n);
  if (f < 0 || m > UINT32_MAX)
    return EMPEROR_BAD_ARGUMENT;
  return emperor_set_text(s->row, f, v, m);
}
int32_t edb_set_int(Session *s, const uint8_t *k, size_t n, int64_t v,
                    uint8_t kind) {
  int f = field(s, k, n);
  if (f < 0)
    return EMPEROR_BAD_ARGUMENT;
  switch (kind) {
  case 0:
    return emperor_set_null(s->row, f);
  case 1:
    return emperor_set_bool(s->row, f, v != 0);
  case 2:
    return emperor_set_i32(s->row, f, (int32_t)v);
  case 3:
    return emperor_set_i64(s->row, f, v);
  default:
    return EMPEROR_BAD_ARGUMENT;
  }
}
int32_t edb_text(Session *s, const uint8_t *k, size_t n, uint8_t *v, size_t m) {
  int f = field(s, k, n);
  if (f < 0 || m > UINT32_MAX)
    return -2;
  return emperor_get_text(s->row, f, v, m);
}
int64_t edb_number(Session *s, const uint8_t *k, size_t n, uint8_t kind) {
  int f = field(s, k, n);
  if (f < 0) {
    s->status = EMPEROR_BAD_ARGUMENT;
    return 0;
  }
  s->status = 0;
  switch (kind) {
  case 0:
    return emperor_is_null(s->row, f);
  case 1:
    return emperor_get_bool(s->row, f);
  case 2:
    return emperor_get_i32(s->row, f);
  default:
    return emperor_get_i64(s->row, f);
  }
}
int32_t edb_insert(Session *s) {
  return s->row ? emperor_insert(s->row) : EMPEROR_BAD_ARGUMENT;
}
int64_t edb_id(Session *s) { return s->row ? emperor_row_id(s->row) : 0; }
int32_t edb_update(Session *s, int64_t id) {
  if (!s->row)
    return EMPEROR_BAD_ARGUMENT;
  int code = emperor_set_i64(s->row, 0, id);
  return code ? code : emperor_update(s->row);
}
int32_t edb_read(Session *s, int64_t id) {
  return s->row ? emperor_read(s->row, id) : EMPEROR_BAD_ARGUMENT;
}
int32_t edb_remove(Session *s, int64_t id) {
  return s->table ? emperor_delete_row(s->table, id) : EMPEROR_BAD_ARGUMENT;
}
int32_t edb_query(Session *s, const uint8_t *idx, size_t n) {
  if (!s->table || n > UINT32_MAX)
    return EMPEROR_BAD_ARGUMENT;
  if (s->query)
    emperor_query_free(s->query);
  s->query = emperor_query_new(s->table, idx, n);
  return 0;
}
int32_t edb_eq(Session *s, const uint8_t *v, size_t n) {
  if (!s->query || n > UINT32_MAX)
    return EMPEROR_BAD_ARGUMENT;
  return emperor_where_text(s->query, v, n);
}
int32_t edb_next(Session *s) {
  return s->query ? emperor_query_next(s->query, s->row) : EMPEROR_BAD_ARGUMENT;
}
int64_t edb_sum(Session *s, const uint8_t *key, size_t n) {
  int f = field(s, key, n);
  if (f < 0) {
    s->status = EMPEROR_BAD_ARGUMENT;
    return 0;
  }
  emperor_query *q = emperor_query_new(s->table, NULL, 0);
  emperor_row *r = emperor_row_new(s->table);
  int64_t value = 0;
  s->status = emperor_group_by(q, NULL, 0, 1);
  if (!s->status) {
    int i = emperor_group_total(q, f);
    s->status = i < 0 ? EMPEROR_BAD_ARGUMENT : emperor_query_next(q, r);
    if (!s->status)
      value = emperor_group_value(q, i, EMPEROR_SUM);
    else if (s->status == EMPEROR_NOT_FOUND)
      s->status = 0;
  }
  emperor_row_free(r);
  emperor_query_free(q);
  return value;
}
