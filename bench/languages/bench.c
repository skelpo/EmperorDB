// The work of every program in this folder, on an empty folder: 200,000 rows in groups of 1,000 as one change each and a commit
// at the end; 300,000 rows by id; all rows in the order of an index. Each row read gives its title as a string of the language
// and a number. All print nanoseconds per row and the same sum.
#include <emperordb.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#define TEXT(s) (s), (uint32_t)strlen(s)
enum { ROWS = 200000, READS = 300000, GROUP = 1000 };
static double now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1e9 + t.tv_nsec; }
static void must(int32_t status) { if (status != EMPEROR_OK) { fprintf(stderr, "status %d\n", status); exit(1); } }
static uint64_t sum;
static void use(emperor_row *row) {
  char title[256];
  int32_t n = emperor_get_text(row, 2, title, sizeof title - 1);
  title[n] = 0;
  sum += strlen(title) + emperor_get_i32(row, 3);
}
int main(int argc, char **argv) {
  if (argc < 2) return 2;
  emperor_db *db = emperor_open(TEXT(argv[1]), 256, EMPEROR_CREATE);
  must(emperor_status(db));
  emperor_table *posts = emperor_table_open(db, TEXT("posts"), TEXT("id i64, slug text, title text, views i32 = 0, note text null; unique slug; index views desc"));
  must(emperor_table_status(posts));
  emperor_row *row = emperor_row_new(posts);
  double t = now();
  for (int i = 1; i <= ROWS; i++) {
    char text[64];
    if (i % GROUP == 1) must(emperor_begin(db));
    emperor_row_clear(row);
    snprintf(text, sizeof text, "post-%d", i);
    must(emperor_set_text(row, 1, TEXT(text)));
    snprintf(text, sizeof text, "The title of post number %d", i);
    must(emperor_set_text(row, 2, TEXT(text)));
    must(emperor_set_i32(row, 3, (int64_t)i * 7919 % 100003));
    must(emperor_insert(row));
    if (i % GROUP == 0) must(emperor_end(db));
  }
  must(emperor_commit(db));
  double insert = (now() - t) / ROWS;
  t = now();
  for (int i = 0; i < READS; i++) { must(emperor_read(row, (int64_t)i * 7919 % ROWS + 1)); use(row); }
  double read = (now() - t) / READS;
  t = now();
  emperor_query *all = emperor_query_new(posts, TEXT("views desc"));
  while (emperor_query_next(all, row) == EMPEROR_OK) use(row);
  double scan = (now() - t) / ROWS;
  emperor_query_free(all);
  printf("insert %.0f read %.0f scan %.0f sum %llu\n", insert, read, scan, (unsigned long long)sum);
  emperor_row_free(row);
  emperor_table_close(posts);
  must(emperor_close(db));
}
