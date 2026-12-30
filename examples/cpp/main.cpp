// c++ -std=c++20 main.cpp -I../../include -L<folder of the library> -lemperordb -o main && ./main <folder for the database>
#include <emperordb.h>
#include <iostream>
#include <memory>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>

using std::string, std::string_view;
static void must(int32_t status) { if (status != EMPEROR_OK) throw std::runtime_error("EmperorDB: status " + std::to_string(status)); }

// A few lines around the C functions, so that everything is freed by itself.
struct Close {
  void operator()(emperor_db *p) const { emperor_close(p); }
  void operator()(emperor_table *p) const { emperor_table_close(p); }
  void operator()(emperor_row *p) const { emperor_row_free(p); }
  void operator()(emperor_query *p) const { emperor_query_free(p); }
};
template <class T> using Own = std::unique_ptr<T, Close>;

static void set(emperor_row *row, uint32_t field, string_view text) { must(emperor_set_text(row, field, text.data(), text.size())); }
static std::optional<string> text(emperor_row *row, uint32_t field) {
  int32_t n = emperor_get_text(row, field, nullptr, 0);
  if (n < 0) return {};
  string s(n, 0);
  emperor_get_text(row, field, s.data(), n);
  return s;
}
static Own<emperor_query> query(emperor_table *table, string_view index) { return Own<emperor_query>(emperor_query_new(table, index.data(), index.size())); }

int main(int argc, char **argv) {
  if (argc < 2) return 2;
  string_view folder = argv[1];
  Own<emperor_db> db(emperor_open(folder.data(), folder.size(), 0, EMPEROR_CREATE));
  must(emperor_status(db.get()));

  // Keys and values
  uint32_t settings = emperor_bucket(db.get(), "settings", 8);
  must(emperor_put(db.get(), settings, "theme", 5, "dark", 4));
  char theme[32];
  std::cout << "theme: " << string_view(theme, emperor_get(db.get(), settings, "theme", 5, theme, sizeof theme)) << "\n";

  // A table
  string_view description = "id i64, slug text, title text, views i32 = 0, note text null; unique slug; index views desc";
  enum { ID, SLUG, TITLE, VIEWS, NOTE };
  Own<emperor_table> posts(emperor_table_open(db.get(), "posts", 5, description.data(), description.size()));
  must(emperor_table_status(posts.get()));
  Own<emperor_row> own(emperor_row_new(posts.get()));
  emperor_row *row = own.get();

  // Three rows as one change
  must(emperor_begin(db.get()));
  for (auto [slug, title, views] : {std::tuple{"hello", "Hello", 0}, {"second", "Second post", 0}, {"third", "Third post", 7}}) {
    emperor_row_clear(row);
    set(row, SLUG, slug);
    set(row, TITLE, title);
    emperor_set_i32(row, VIEWS, views);
    must(emperor_insert(row));
  }
  must(emperor_end(db.get()));
  must(emperor_commit(db.get()));

  emperor_row_clear(row);
  set(row, SLUG, "hello");
  set(row, TITLE, "Another");
  if (emperor_insert(row) == EMPEROR_EXISTS) std::cout << "the slug hello is taken\n";

  // By id, then by a unique index
  must(emperor_read(row, 2));
  std::cout << "2 " << *text(row, TITLE) << ", " << emperor_get_i32(row, VIEWS) << " views, " << text(row, NOTE).value_or("no note") << "\n";
  auto by_slug = query(posts.get(), "slug");
  must(emperor_where_text(by_slug.get(), "hello", 5));
  must(emperor_query_next(by_slug.get(), row));
  set(row, TITLE, "Hello again");
  emperor_set_i32(row, VIEWS, 10);
  set(row, NOTE, "pinned");
  must(emperor_update(row));
  must(emperor_read(row, emperor_row_id(row)));
  std::cout << "hello: " << emperor_get_i32(row, VIEWS) << " views, note: " << *text(row, NOTE) << "\n";

  // In the order of an index
  auto top = query(posts.get(), "views desc");
  for (int i = 1; emperor_query_next(top.get(), row) == EMPEROR_OK; i++)
    std::cout << i << ". " << *text(row, TITLE) << " (" << emperor_get_i32(row, VIEWS) << ")\n";

  must(emperor_delete_row(posts.get(), 2));
  std::cout << emperor_table_rows(posts.get()) << " posts left\n";
}
