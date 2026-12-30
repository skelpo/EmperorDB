// tables <emperor|sqlite> <empty folder>: the same rows and steps on a table of EmperorDB and on one of SQLite, both through their
// C interfaces, with 256 MB of memory and every commit on the disk (F_FULLFSYNC on macOS). SQLite uses prepared statements, a WAL
// and pages of 16 KB, with which it is faster here than with its usual 4 KB (PAGE=4096). Prints nanoseconds per row or per question; `sum` must be the same for both.
#include "../include/emperordb.h"
#include <dirent.h>
#include <sqlite3.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <time.h>
#define MUST(x) do { int c_ = (x); if (c_) { fprintf(stderr, "line %d: %d\n", __LINE__, c_); exit(1); } } while (0)
enum { ROWS = 500000, READS = 200000, TOPS = 50000, CHANGES = 100000 };
static int SINGLE = 200; // commits with one row; the variable SINGLE is another number
static double now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1e9 + t.tv_nsec; }
static int ours;
static emperor_db *db; static emperor_table *posts; static emperor_row *row; static emperor_query *slugs, *ids, *top;
static sqlite3 *sq; static sqlite3_stmt *ins, *by_id, *by_slug, *from_views, *all, *set, *del;
static char slug[32], title[64], note[256]; static uint64_t sum;
static int fill_in(int64_t i) { snprintf(title, sizeof title, "The title of post number %lld", (long long)i); return snprintf(slug, sizeof slug, "post-%lld", (long long)i); }
static int32_t views_of(int64_t i) { return (int32_t)(i * 7919 % 1000003); }
static void begin(void) { if (ours) MUST(emperor_begin(db)); else MUST(sqlite3_exec(sq, "BEGIN", 0, 0, 0)); }
static void commit(void) { if (ours) { MUST(emperor_end(db)); MUST(emperor_commit(db)); } else MUST(sqlite3_exec(sq, "COMMIT", 0, 0, 0)); }
static void insert(int64_t i) {
  int n = fill_in(i);
  if (ours) {
    emperor_row_clear(row);
    MUST(emperor_set_text(row, 1, slug, n)); MUST(emperor_set_text(row, 2, title, strlen(title))); MUST(emperor_set_i32(row, 3, views_of(i))); MUST(emperor_set_text(row, 4, note, 200));
    MUST(emperor_insert(row));
  } else {
    sqlite3_bind_text(ins, 1, slug, n, SQLITE_STATIC); sqlite3_bind_text(ins, 2, title, -1, SQLITE_STATIC); sqlite3_bind_int(ins, 3, views_of(i)); sqlite3_bind_text(ins, 4, note, 200, SQLITE_STATIC);
    MUST(sqlite3_step(ins) != SQLITE_DONE); sqlite3_reset(ins);
  }
}
// The title and the views of a row, copied as a program would.
static void use_ours(void) { char t[64]; int32_t n = emperor_get_text(row, 2, t, sizeof t); sum += (uint64_t)n + (uint8_t)t[n - 1] + (uint64_t)emperor_get_i32(row, 3); }
static void use(sqlite3_stmt *s) { char t[64]; int n = sqlite3_column_bytes(s, 0); memcpy(t, sqlite3_column_text(s, 0), n); sum += (uint64_t)n + (uint8_t)t[n - 1] + (uint64_t)sqlite3_column_int(s, 1); }
static int64_t pick(uint64_t *x) { *x = *x * 6364136223846793005u + 1442695040888963407u; return (int64_t)((*x >> 20) % ROWS) + 1; }
static sqlite3_stmt *sql(const char *s) { sqlite3_stmt *p; MUST(sqlite3_prepare_v3(sq, s, -1, SQLITE_PREPARE_PERSISTENT, &p, 0)); return p; }
static void say(const char *what, double from, double n) { printf("%s %.0f\n", what, (now() - from) / n); fflush(stdout); }
int main(int c, char **a) {
  if (c < 3) return 2;
  ours = !strcmp(a[1], "emperor"); memset(note, 'n', 200);
  if (ours) {
    db = emperor_open(a[2], strlen(a[2]), 256, EMPEROR_CREATE); MUST(emperor_status(db));
    const char *d = "id i64, slug text, title text, views i32 = 0, note text null; unique slug; index views desc";
    posts = emperor_table_open(db, "posts", 5, d, strlen(d)); MUST(emperor_table_status(posts)); row = emperor_row_new(posts);
  } else {
    char path[1000]; snprintf(path, sizeof path, "%s/db", a[2]);
    MUST(sqlite3_open(path, &sq));
    char pages[60]; snprintf(pages, sizeof pages, "PRAGMA page_size=%s", getenv("PAGE") ? getenv("PAGE") : "16384");
    MUST(sqlite3_exec(sq, pages, 0, 0, 0));
    MUST(sqlite3_exec(sq, "PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA fullfsync=1; PRAGMA checkpoint_fullfsync=1; PRAGMA cache_size=-262144; PRAGMA locking_mode=EXCLUSIVE;"
      "CREATE TABLE posts(id INTEGER PRIMARY KEY, slug TEXT NOT NULL UNIQUE, title TEXT NOT NULL, views INT NOT NULL DEFAULT 0, note TEXT) STRICT; CREATE INDEX by_views ON posts(views DESC)", 0, 0, 0));
    ins = sql("INSERT INTO posts(slug,title,views,note) VALUES(?,?,?,?)"); by_id = sql("SELECT title,views FROM posts WHERE id=?"); by_slug = sql("SELECT title,views FROM posts WHERE slug=?");
    from_views = sql("SELECT title,views FROM posts WHERE views<=? ORDER BY views DESC LIMIT 20"); all = sql("SELECT title,views FROM posts ORDER BY id"); set = sql("UPDATE posts SET views=? WHERE id=?"); del = sql("DELETE FROM posts WHERE id=?");
  }
  double t = now();
  for (int64_t i = 1; i <= ROWS; i++) { if (i % 1000 == 1) begin(); insert(i); if (i % 1000 == 0) commit(); }
  say("insert", t, ROWS);
  for (int r = 0; r < 2; r++) { // the first round warms up
    uint64_t x = 5 + r, before = sum;
    t = now();
    if (!ours) begin();
    for (int i = 0; i < READS; i++) {
      int64_t id = pick(&x);
      if (ours) { MUST(emperor_read(row, id)); use_ours(); }
      else { sqlite3_bind_int64(by_id, 1, id); MUST(sqlite3_step(by_id) != SQLITE_ROW); use(by_id); sqlite3_reset(by_id); }
    }
    if (r) say("by_id", t, READS);
    t = now();
    if (ours) slugs = emperor_query_new(posts, "slug", 4);
    for (int i = 0; i < READS; i++) {
      int n = fill_in(pick(&x));
      if (ours) { emperor_query_clear(slugs); MUST(emperor_where_text(slugs, slug, n)); MUST(emperor_query_next(slugs, row)); use_ours(); }
      else { sqlite3_bind_text(by_slug, 1, slug, n, SQLITE_STATIC); MUST(sqlite3_step(by_slug) != SQLITE_ROW); use(by_slug); sqlite3_reset(by_slug); }
    }
    if (ours) emperor_query_free(slugs);
    if (r) say("by_slug", t, READS);
    t = now();
    if (ours) top = emperor_query_new(posts, "views desc", 10);
    for (int i = 0; i < TOPS; i++) {
      int32_t from = views_of(pick(&x)); int n = 0;
      if (ours) { emperor_query_clear(top); MUST(emperor_where_i32(top, from)); MUST(emperor_where_from(top)); while (n < 20 && emperor_query_next(top, row) == 0) { use_ours(); n++; } }
      else { sqlite3_bind_int(from_views, 1, from); while (sqlite3_step(from_views) == SQLITE_ROW) { use(from_views); n++; } sqlite3_reset(from_views); }
      sum += n;
    }
    if (ours) emperor_query_free(top);
    if (r) say("top_20", t, TOPS);
    t = now(); int64_t n = 0;
    if (ours) { ids = emperor_query_new(posts, "", 0); while (emperor_query_next(ids, row) == 0) { use_ours(); n++; } emperor_query_free(ids); }
    else { while (sqlite3_step(all) == SQLITE_ROW) { use(all); n++; } sqlite3_reset(all); }
    MUST(n != ROWS);
    if (r) say("all_rows", t, ROWS);
    if (!ours) MUST(sqlite3_exec(sq, "COMMIT", 0, 0, 0));
    if (r) printf("sum %llu\n", (unsigned long long)(sum - before));
  }
  uint64_t x = 9;
  t = now();
  for (int i = 0; i < CHANGES; i++) {
    int64_t id = pick(&x);
    if (i % 1000 == 0) begin();
    if (ours) { emperor_row_clear(row); MUST(emperor_set_i64(row, 0, id)); MUST(emperor_set_i32(row, 3, i)); MUST(emperor_update(row)); }
    else { sqlite3_bind_int(set, 1, i); sqlite3_bind_int64(set, 2, id); MUST(sqlite3_step(set) != SQLITE_DONE); sqlite3_reset(set); }
    if (i % 1000 == 999) commit();
  }
  say("update", t, CHANGES);
  t = now();
  for (int i = 0; i < CHANGES; i++) {
    if (i % 1000 == 0) begin();
    if (ours) MUST(emperor_delete_row(posts, i * 3 + 1)); else { sqlite3_bind_int64(del, 1, i * 3 + 1); MUST(sqlite3_step(del) != SQLITE_DONE); sqlite3_reset(del); }
    if (i % 1000 == 999) commit();
  }
  say("delete", t, CHANGES);
  t = now();
  if (getenv("SINGLE")) SINGLE = atoi(getenv("SINGLE"));
  for (int i = 1; i <= SINGLE; i++) { begin(); insert(ROWS + i); commit(); }
  say("one_a_commit", t, SINGLE);
  if (ours) { emperor_row_free(row); emperor_table_close(posts); MUST(emperor_close(db)); }
  else { sqlite3_stmt *each[] = {ins, by_id, by_slug, from_views, all, set, del}; for (int i = 0; i < 7; i++) sqlite3_finalize(each[i]); MUST(sqlite3_close(sq)); }
  DIR *d = opendir(a[2]); struct dirent *f; double size = 0;
  while ((f = readdir(d))) { char p[1400]; struct stat s; snprintf(p, sizeof p, "%s/%s", a[2], f->d_name); if (!stat(p, &s) && S_ISREG(s.st_mode)) size += s.st_size; }
  closedir(d);
  printf("files_mb %.0f\n", size / 1e6);
  return 0;
}
