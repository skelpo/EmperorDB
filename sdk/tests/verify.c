// Independent check of the SDK migration backup, using the release ABI directly.
#include <assert.h>
#include <emperordb.h>

int main(void) {
  emperor_db *db = emperor_open("backup", 6, 0, EMPEROR_ONLY_READ);
  assert(emperor_status(db) == EMPEROR_OK);
  uint32_t settings = emperor_bucket(db, "settings", 8);
  unsigned char blob[2];
  assert(emperor_get(db, settings, "blob", 4, blob, 2) == 2);
  assert(blob[0] == 0 && blob[1] == 255);
  const char schema[] = "id i64, slug text, views i32 = 0; unique slug";
  emperor_table *t = emperor_table_open(db, "posts", 5, schema, sizeof schema - 1);
  assert(emperor_table_status(t) == EMPEROR_OK);
  assert(emperor_table_rows(t) == 1002);
  emperor_row *r = emperor_row_new(t);
  emperor_query *q = emperor_query_new(t, "slug", 4);
  assert(emperor_where_text(q, "1000", 4) == EMPEROR_OK);
  assert(emperor_query_next(q, r) == EMPEROR_OK);
  assert(emperor_row_id(r) == 1001 && emperor_get_i32(r, 2) == 0);
  assert(emperor_query_next(q, r) == EMPEROR_NOT_FOUND);
  emperor_query_free(q);
  emperor_row_free(r);
  emperor_table_close(t);
  assert(emperor_close(db) == EMPEROR_OK);
}
