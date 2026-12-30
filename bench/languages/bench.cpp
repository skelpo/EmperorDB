// See bench.c.
#include <chrono>
#include <cstdio>
#include <emperordb.h>
#include <stdexcept>
#include <string>
using std::string;
static void must(int32_t status) { if (status != EMPEROR_OK) throw std::runtime_error("status " + std::to_string(status)); }
static void set(emperor_row *row, uint32_t field, const string &s) { must(emperor_set_text(row, field, s.data(), s.size())); }
static string text(emperor_row *row, uint32_t field) {
  string s(emperor_get_text(row, field, nullptr, 0), 0);
  emperor_get_text(row, field, s.data(), s.size());
  return s;
}
static double now() { return std::chrono::duration<double, std::nano>(std::chrono::steady_clock::now().time_since_epoch()).count(); }
int main(int, char **argv) {
  const int64_t ROWS = 200000, READS = 300000, GROUP = 1000;
  string folder = argv[1], description = "id i64, slug text, title text, views i32 = 0, note text null; unique slug; index views desc";
  auto db = emperor_open(folder.data(), folder.size(), 256, EMPEROR_CREATE);
  must(emperor_status(db));
  auto posts = emperor_table_open(db, "posts", 5, description.data(), description.size());
  must(emperor_table_status(posts));
  auto row = emperor_row_new(posts);
  uint64_t sum = 0;
  double t = now();
  for (int64_t i = 1; i <= ROWS; i++) {
    if (i % GROUP == 1) must(emperor_begin(db));
    emperor_row_clear(row);
    set(row, 1, "post-" + std::to_string(i));
    set(row, 2, "The title of post number " + std::to_string(i));
    must(emperor_set_i32(row, 3, i * 7919 % 100003));
    must(emperor_insert(row));
    if (i % GROUP == 0) must(emperor_end(db));
  }
  must(emperor_commit(db));
  double insert = (now() - t) / ROWS;
  t = now();
  for (int64_t i = 0; i < READS; i++) { must(emperor_read(row, i * 7919 % ROWS + 1)); sum += text(row, 2).size() + emperor_get_i32(row, 3); }
  double read = (now() - t) / READS;
  t = now();
  auto all = emperor_query_new(posts, "views desc", 10);
  while (emperor_query_next(all, row) == EMPEROR_OK) sum += text(row, 2).size() + emperor_get_i32(row, 3);
  double scan = (now() - t) / ROWS;
  emperor_query_free(all);
  printf("insert %.0f read %.0f scan %.0f sum %llu\n", insert, read, scan, (unsigned long long)sum);
  emperor_row_free(row);
  emperor_table_close(posts);
  must(emperor_close(db));
}
