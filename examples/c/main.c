// cc main.c -I../../include -L<folder of the library> -lemperordb -o main && ./main <folder for the database>
#include <emperordb.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define TEXT(s) (s), (uint32_t)strlen(s)

static void must(int32_t status, const char *what) {
  if (status == EMPEROR_OK) return;
  fprintf(stderr, "%s: status %d\n", what, status);
  exit(1);
}

int main(int argc, char **argv) {
  if (argc < 2) return 2;
  emperor_db *db = emperor_open(TEXT(argv[1]), 0, EMPEROR_CREATE);
  must(emperor_status(db), "open");
  char text[256];
  int32_t n;

  // Keys and values
  uint32_t settings = emperor_bucket(db, TEXT("settings"));
  must(emperor_put(db, settings, TEXT("theme"), TEXT("dark")), "put");
  n = emperor_get(db, settings, TEXT("theme"), text, sizeof text);
  printf("theme: %.*s\n", n, text);

  // A table: made when it is not there, changed when the description has changed
  emperor_table *posts = emperor_table_open(db, TEXT("posts"),
      TEXT("id i64, slug text, title text, views i32 = 0, note text null; unique slug; index views desc"));
  must(emperor_table_status(posts), "table");
  enum { ID, SLUG, TITLE, VIEWS, NOTE }; // in the order of the description

  // Three rows as one change
  emperor_row *row = emperor_row_new(posts);
  const char *slugs[] = {"hello", "second", "third"}, *titles[] = {"Hello", "Second post", "Third post"};
  must(emperor_begin(db), "begin");
  for (int i = 0; i < 3; i++) {
    emperor_row_clear(row);
    emperor_set_text(row, SLUG, TEXT(slugs[i]));
    emperor_set_text(row, TITLE, TEXT(titles[i]));
    if (i == 2) emperor_set_i32(row, VIEWS, 7);
    must(emperor_insert(row), "insert"); // emperor_row_id(row) is the new id
  }
  must(emperor_end(db), "end");
  must(emperor_commit(db), "commit"); // from here on they survive a power failure

  emperor_row_clear(row);
  emperor_set_text(row, SLUG, TEXT("hello"));
  emperor_set_text(row, TITLE, TEXT("Another"));
  if (emperor_insert(row) == EMPEROR_EXISTS) printf("the slug hello is taken\n");

  // One row by its id
  must(emperor_read(row, 2), "read");
  n = emperor_get_text(row, TITLE, text, sizeof text);
  printf("2 %.*s, %d views, %s\n", n, text, emperor_get_i32(row, VIEWS), emperor_is_null(row, NOTE) ? "no note" : "a note");

  // One row by a unique index; then some of its fields change
  emperor_query *by_slug = emperor_query_new(posts, TEXT("slug"));
  emperor_where_text(by_slug, TEXT("hello"));
  must(emperor_query_next(by_slug, row), "find");
  emperor_set_text(row, TITLE, TEXT("Hello again"));
  emperor_set_i32(row, VIEWS, 10);
  emperor_set_text(row, NOTE, TEXT("pinned"));
  must(emperor_update(row), "update");
  must(emperor_read(row, emperor_row_id(row)), "read");
  n = emperor_get_text(row, NOTE, text, sizeof text);
  printf("hello: %d views, note: %.*s\n", emperor_get_i32(row, VIEWS), n, text);
  emperor_query_free(by_slug);

  // All rows in the order of an index
  emperor_query *top = emperor_query_new(posts, TEXT("views desc"));
  for (int i = 1; emperor_query_next(top, row) == EMPEROR_OK; i++) {
    n = emperor_get_text(row, TITLE, text, sizeof text);
    printf("%d. %.*s (%d)\n", i, n, text, emperor_get_i32(row, VIEWS));
  }
  emperor_query_free(top);

  must(emperor_delete_row(posts, 2), "delete");
  printf("%llu posts left\n", (unsigned long long)emperor_table_rows(posts));

  emperor_row_free(row);
  emperor_table_close(posts);
  must(emperor_close(db), "close"); // commits too
  return 0;
}
