// others <emperor|lmdb|sqlite> <empty folder>: the rows and steps of store.ts on EmperorDB through its C interface, LMDB and SQLite.
// Both sync as we do, with F_FULLFSYNC on macOS: others.sh puts it into LMDB for the data, and `commit` does it
// for the meta page. SQLite is the original with pages of 16 KB (faster here than its usual 4 KB, PAGE=4096), since Apple's own does less. LMDB maps the file, the other two have 256 MB of memory.
// LMDB and SQLite give the address of a value; EmperorDB copies it out.
#include "../include/emperordb.h"
#include <fcntl.h>
#include <lmdb.h>
#include <sqlite3.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#define MUST(x) do { int c_ = (x); if (c_) { fprintf(stderr, "line %d: %d\n", __LINE__, c_); exit(1); } } while (0)
#define ROWS 1000000
#define READS 300000
static double now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1e9 + t.tv_nsec; }
static void row_key(uint64_t i, uint8_t *k) {
  uint64_t h = (i ^ (i >> 31)) * 0x9e3779b97f4a7c15u;
  h = (h ^ (h >> 29)) * 0xbf58476d1ce4e5b9u;
  h ^= h >> 32;
  memcpy(k, &h, 8);
  memcpy(k + 8, &i, 8);
}
static uint8_t key[16], value[100];
static int lmdb, ours;
static emperor_db *e; static uint32_t bucket;
static MDB_env *env; static MDB_dbi dbi; static MDB_txn *txn;
static sqlite3 *db; static sqlite3_stmt *ins, *get, *scan;

static void begin(void) { if (ours) MUST(emperor_begin(e)); else if (lmdb) MUST(mdb_txn_begin(env, 0, 0, &txn)); else MUST(sqlite3_exec(db, "BEGIN", 0, 0, 0)); }
#ifdef F_FULLFSYNC
static int whole(int fd) { return fcntl(fd, F_FULLFSYNC, 0); }
#else
static int whole(int fd) { (void)fd; return 0; } // there LMDB opens the file for its last page with O_DSYNC
#endif
static void commit(void) { if (ours) { MUST(emperor_end(e)); MUST(emperor_commit(e)); } else if (lmdb) { MUST(mdb_txn_commit(txn)); int fd; mdb_env_get_fd(env, &fd); MUST(whole(fd) == -1); } else MUST(sqlite3_exec(db, "COMMIT", 0, 0, 0)); }
static void put(uint64_t i) {
  row_key(i, key);
  if (ours) MUST(emperor_put(e, bucket, key, 16, value, 100));
  else if (lmdb) {
    MDB_val k = {16, key}, v = {100, value};
    MUST(mdb_put(txn, dbi, &k, &v, 0));
  } else {
    sqlite3_bind_blob(ins, 1, key, 16, SQLITE_STATIC);
    sqlite3_bind_blob(ins, 2, value, 100, SQLITE_STATIC);
    MUST(sqlite3_step(ins) != SQLITE_DONE);
    sqlite3_reset(ins);
  }
}
static void writes(const char *name, uint64_t from, int n, int group) {
  double t = now();
  for (int i = 0; i < n; i++) {
    if (i % group == 0) begin();
    put(from + i);
    if (i % group == group - 1 || i == n - 1) commit();
  }
  printf("%s %.1f\n", name, (now() - t) / n);
}
int main(int c, char **a) {
  if (c < 3) return 2;
  lmdb = !strcmp(a[1], "lmdb");
  ours = !strcmp(a[1], "emperor");
  memset(value, 7, 100);
  char path[1000];
  if (ours) {
    e = emperor_open(a[2], strlen(a[2]), 256, EMPEROR_CREATE);
    MUST(emperor_status(e));
    bucket = emperor_bucket(e, "rows", 4);
    MUST(!bucket);
  } else if (lmdb) {
    MUST(mdb_env_create(&env));
    MUST(mdb_env_set_mapsize(env, (size_t)2 << 30));
    MUST(mdb_env_open(env, a[2], 0, 0644));
    begin();
    MUST(mdb_dbi_open(txn, 0, 0, &dbi));
    MUST(mdb_txn_commit(txn));
  } else {
    snprintf(path, sizeof path, "%s/db", a[2]);
    MUST(sqlite3_open(path, &db));
    char pages[60]; snprintf(pages, sizeof pages, "PRAGMA page_size=%s", getenv("PAGE") ? getenv("PAGE") : "16384");
    MUST(sqlite3_exec(db, pages, 0, 0, 0));
    MUST(sqlite3_exec(db, "PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA fullfsync=1; PRAGMA checkpoint_fullfsync=1; PRAGMA cache_size=-262144; PRAGMA locking_mode=EXCLUSIVE; CREATE TABLE t(k BLOB PRIMARY KEY, v BLOB) WITHOUT ROWID", 0, 0, 0));
    MUST(sqlite3_prepare_v2(db, "INSERT OR REPLACE INTO t VALUES(?,?)", -1, &ins, 0));
    MUST(sqlite3_prepare_v2(db, "SELECT v FROM t WHERE k=?", -1, &get, 0));
    MUST(sqlite3_prepare_v2(db, "SELECT v FROM t ORDER BY k", -1, &scan, 0));
  }
  writes("fill", 0, ROWS, 4096);
  for (int r = 0; r < 4; r++) { // the first round warms up
    uint64_t x = r + 1, sum = 0;
    MDB_cursor *cur = 0;
    if (lmdb) MUST(mdb_txn_begin(env, 0, MDB_RDONLY, &txn)); else if (!ours) begin();
    double t = now();
    for (int i = 0; i < READS; i++) {
      x = x * 6364136223846793005u + 1442695040888963407u;
      row_key((x >> 20) % ROWS, key);
      if (ours) {
        uint8_t v[100];
        MUST(emperor_get(e, bucket, key, 16, v, 100) != 100);
        sum += v[0];
      } else if (lmdb) {
        MDB_val k = {16, key}, v;
        MUST(mdb_get(txn, dbi, &k, &v));
        sum += *(uint8_t *)v.mv_data;
      } else {
        sqlite3_bind_blob(get, 1, key, 16, SQLITE_STATIC);
        MUST(sqlite3_step(get) != SQLITE_ROW);
        sum += *(const uint8_t *)sqlite3_column_blob(get, 0);
        sqlite3_reset(get);
      }
    }
    double g = (now() - t) / READS;
    t = now();
    uint64_t rows = 0;
    if (ours) {
      emperor_scan *z = emperor_scan_new(e, bucket, "", 0);
      uint8_t v[100];
      while (emperor_scan_next(z) == EMPEROR_OK) { MUST(emperor_scan_value(z, v, 100) != 100); sum += v[0]; rows++; }
      emperor_scan_free(z);
    } else if (lmdb) {
      MDB_val k, v;
      MUST(mdb_cursor_open(txn, dbi, &cur));
      while (mdb_cursor_get(cur, &k, &v, MDB_NEXT) == 0) { sum += *(uint8_t *)v.mv_data; rows++; }
      mdb_cursor_close(cur);
    } else {
      while (sqlite3_step(scan) == SQLITE_ROW) { sum += *(const uint8_t *)sqlite3_column_blob(scan, 0); rows++; }
      sqlite3_reset(scan);
    }
    double s = (now() - t) / rows;
    if (lmdb) mdb_txn_abort(txn); else if (!ours) commit();
    MUST(sum != (uint64_t)7 * (READS + ROWS) || rows != ROWS);
    if (r) printf("get %.1f\nscan %.2f\n", g, s);
  }
  writes("sync1", ROWS, 150, 1);
  writes("sync64", ROWS + 150, 16000, 64);
  if (lmdb) mdb_env_close(env);
  if (ours) MUST(emperor_close(e));
  return 0;
}
