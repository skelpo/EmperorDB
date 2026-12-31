// lib-guard <empty folder>: every function of the library with buffers that have exactly the size that is said. lib-guard.sh runs it
// with guards, so that a byte outside of a buffer ends the program.
#include <emperordb.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#ifdef _WIN32
#include <windows.h>
#include <psapi.h>
#undef small
/* Windows has no guard for a single program, so this one has its own memory: every block, also those of the static library, which
 * calls these functions too, ends at a page that nobody may touch, and stays forbidden after its end. */
static int is_guarded; /* unguarded for the measurement of the memory */
void *malloc(size_t n) {
  if (!is_guarded) return HeapAlloc(GetProcessHeap(), 0, n);
  size_t room = (n + 15) / 16 * 16, pages = (room + 16 + 4095) / 4096 * 4096; char *p = VirtualAlloc(0, pages + 4096, MEM_RESERVE, PAGE_NOACCESS);
  if (!p || !VirtualAlloc(p, pages, MEM_COMMIT, PAGE_READWRITE)) return 0;
  char *at = p + pages - room; memset(at, 0xAA, room); return at;
}
void free(void *p) { if (!p) return; if (!is_guarded) { HeapFree(GetProcessHeap(), 0, p); return; } MEMORY_BASIC_INFORMATION m; VirtualQuery(p, &m, sizeof m); VirtualFree(m.AllocationBase, 0, MEM_DECOMMIT); }
void *calloc(size_t n, size_t of) { if (!is_guarded) return HeapAlloc(GetProcessHeap(), HEAP_ZERO_MEMORY, n * of); void *p = malloc(n * of); if (p) memset(p, 0, n * of); return p; }
#else
#include <sys/resource.h>
#endif
#define MUST(x) do { int c_ = (x); if (c_) { fprintf(stderr, "line %d: %d\n", __LINE__, c_); exit(1); } } while (0)
/* Guard Malloc only notices what is behind a multiple of 16 bytes, so every buffer ends at one: its first byte too many is outside. */
static size_t pad(size_t n) { return (16 - n % 16) % 16 + (n ? 0 : 16); }
static char *room(size_t n) { return (char *)malloc(n + pad(n)) + pad(n); }
static void done(char *p, size_t n) { free(p - pad(n)); }
static char *exact(const char *s, size_t n) { char *p = room(n); memcpy(p, s, n); return p; }
static unsigned x = 7; static unsigned rnd(unsigned n) { x = x * 1103515245 + 12345; return (x >> 8) % n; }
int main(int c, char **v) {
#ifdef _WIN32
  is_guarded = c != 4; SetErrorMode(SEM_NOGPFAULTERRORBOX | SEM_FAILCRITICALERRORS);
#endif
  if (c == 3) { volatile char *p = room(strtoul(v[2], 0, 10)); p[strtoul(v[2], 0, 10)] = 1; done((char *)p, strtoul(v[2], 0, 10)); return 0; } /* must not get here */
  if (c == 4) { /* a new database must not take all the memory it may have */
    emperor_db *n = emperor_open(v[1], strlen(v[1]), 256, EMPEROR_CREATE); MUST(emperor_status(n));
#ifdef _WIN32
    PROCESS_MEMORY_COUNTERS u; GetProcessMemoryInfo(GetCurrentProcess(), &u, sizeof u); double mb = u.PeakWorkingSetSize / 1e6;
#else
    struct rusage u; getrusage(RUSAGE_SELF, &u);
#ifdef __APPLE__
    double mb = u.ru_maxrss / 1e6;
#else
    double mb = u.ru_maxrss / 1e3;
#endif
#endif
    MUST(emperor_close(n));
    printf("a new database takes %.0f MB\n", mb); return mb > 40;
  }
  emperor_db *db = emperor_open(v[1], strlen(v[1]), 32, EMPEROR_CREATE); MUST(emperor_status(db));
  const char *d = "id i64, slug text, body text null, raw bytes null, views i32 = 0, ok bool = true, big i64 null; unique slug; index views desc, slug; index big";
  char *dd = exact(d, strlen(d)); emperor_table *t = emperor_table_open(db, "t", 1, dd, strlen(d)); MUST(emperor_table_status(t)); done(dd, strlen(d));
  emperor_row *r = emperor_row_new(t); uint32_t b = emperor_bucket(db, "b", 1); static char big[262144]; memset(big, 'z', sizeof big);
  static const unsigned sizes[] = {0, 1, 7, 8, 100, 1000, 3000, 4000, 4096, 4097, 5000, 16384, 20000, 60000}; unsigned n = 0;
  for (int i = 1; i <= 1500; i++) {
    char s[40]; int k = snprintf(s, sizeof s, "s%d", i); emperor_row_clear(r); char *p = exact(s, k); MUST(emperor_set_text(r, 1, p, k)); done(p, k);
    unsigned m = sizes[rnd(14)]; p = exact(big, m); MUST(emperor_set_text(r, 2, p, m)); done(p, m); m = sizes[rnd(14)]; p = exact(big, m); MUST(emperor_set_text(r, 3, p, m)); done(p, m);
    MUST(emperor_set_i32(r, 4, rnd(50))); if (i % 3) MUST(emperor_set_i64(r, 6, i)); MUST(emperor_insert(r));
    p = exact(s, k); m = sizes[rnd(14)]; char *q = exact(big, m); MUST(emperor_put(db, b, p, k, q, m)); done(p, k); done(q, m);
    int64_t id = 1 + rnd(i); int st = emperor_read(r, id); if (st == 1) continue; MUST(st);
    for (int f = 1; f <= 3; f++) { int32_t z = emperor_get_text(r, f, 0, 0); if (z < 0) continue; char *o = room(z); if (emperor_get_text(r, f, o, z) != z) return 3; if (z > 1) { char *small = room(z - 1); if (emperor_get_text(r, f, small, z - 1) != z) return 4; done(small, z - 1); } done(o, z); n++; }
    { int32_t z = emperor_get_row(r, 0, 0, 0, 0); char *o = room(z), *w = exact("\3\1", 2); if (z < 8 || emperor_get_row(r, 0, 0, o, z) != z) return 6; done(o, z); z = emperor_get_row(r, w, 2, 0, 0); o = room(z); if (emperor_get_row(r, w, 2, o, z) != z) return 7; done(o, z); done(w, 2); }
    if (i % 5 == 0) { MUST(emperor_set_text(r, 2, big, sizes[rnd(14)])); MUST(emperor_update(r)); } if (i % 7 == 0) MUST(emperor_delete_row(t, id)); if (i % 100 == 0) MUST(emperor_commit(db));
    if (i % 50 == 0) { emperor_query *q = emperor_query_new(t, "views desc, slug", 16); MUST(emperor_where_i32(q, rnd(50))); while (emperor_query_next(q, r) == 0) n++; emperor_query_free(q); q = emperor_query_new(t, "", 0); while (emperor_query_next(q, r) == 0) n++; emperor_query_free(q);
      emperor_scan *z = emperor_scan_new(db, b, "s5", 2); while (emperor_scan_next(z) == 0) { int l = emperor_scan_value(z, 0, 0); char *o = room(l); emperor_scan_value(z, o, l); done(o, l); l = emperor_scan_key(z, 0, 0); o = room(l); emperor_scan_key(z, o, l); done(o, l); n++; } emperor_scan_free(z); }
  }
  const char *bad[] = {"", "id", "id i64,", "id i64; unique", "id i64, a text = '", "id i64, a text = 'x", "id i64; index a desc, ", "id i32", "id i64, a i32 = 99999999999", "id i64; drop", "id i64, a text was "};
  for (unsigned i = 0; i < sizeof bad / sizeof *bad; i++) { char *p = exact(bad[i], strlen(bad[i])); emperor_table *w = emperor_table_open(db, "w", 1, p, strlen(bad[i])); if (emperor_table_status(w) == 0) { printf("took: %s\n", bad[i]); return 5; } emperor_table_close(w); done(p, strlen(bad[i])); }
  emperor_row_free(r); emperor_table_close(t); MUST(emperor_close(db)); printf("guard: %u reads, clean\n", n);
}
