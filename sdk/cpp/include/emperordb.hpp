#pragma once
#include <cstdint>
#include <emperordb.h>
#include <initializer_list>
#include <map>
#include <memory>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <variant>
#include <vector>

// Single-threaded handles. Copies share the same close state.
namespace emperor {
using Bytes = std::vector<uint8_t>;
using Value =
    std::variant<std::monostate, bool, int32_t, int64_t, std::string, Bytes>;
using Fields = std::map<std::string, Value>;

struct Error : std::runtime_error {
  int code;
  explicit Error(int status)
      : std::runtime_error("EmperorDB status " + std::to_string(status)),
        code(status) {}
};

namespace detail {
inline void check(int status) {
  if (status)
    throw Error(status);
}
inline bool found(int code) {
  if (code == EMPEROR_NOT_FOUND)
    return false;
  check(code);
  return true;
}
inline uint32_t size(size_t n) {
  if (n > UINT32_MAX)
    throw Error(8);
  return uint32_t(n);
}
template <class F> std::optional<std::string> read(F f) {
  auto n = f(nullptr, 0);
  if (n == -1)
    return {};
  if (n < 0)
    throw Error(2);
  std::string v(n, '\0');
  if (n && f(v.data(), n) != n)
    throw Error(3);
  return v;
}
using TablePtr = std::unique_ptr<emperor_table, decltype(&emperor_table_close)>;
using RowPtr = std::unique_ptr<emperor_row, decltype(&emperor_row_free)>;
using QueryPtr = std::unique_ptr<emperor_query, decltype(&emperor_query_free)>;
struct State {
  emperor_db *db = nullptr;
  bool active = false;
  std::vector<TablePtr> tables;
  emperor_db *get() const {
    if (!db)
      throw std::logic_error("closed database");
    return db;
  }
  int close() {
    if (!db)
      return 0;
    if (active)
      return EMPEROR_BAD_ARGUMENT;
    tables.clear();
    int code = emperor_close(db);
    db = nullptr;
    return code;
  }
  ~State() { close(); }
};
inline int set(emperor_row *r, uint32_t f, const Value &value) {
  return std::visit(
      [&](auto const &v) {
        using T = std::decay_t<decltype(v)>;
        if constexpr (std::is_same_v<T, std::monostate>)
          return emperor_set_null(r, f);
        else if constexpr (std::is_same_v<T, bool>)
          return emperor_set_bool(r, f, v);
        else if constexpr (std::is_same_v<T, int32_t>)
          return emperor_set_i32(r, f, v);
        else if constexpr (std::is_same_v<T, int64_t>)
          return emperor_set_i64(r, f, v);
        else
          return emperor_set_text(r, f, v.data(), detail::size(v.size()));
      },
      value);
}
inline int eq(emperor_query *q, const Value &value) {
  return std::visit(
      [&](auto const &v) {
        using T = std::decay_t<decltype(v)>;
        if constexpr (std::is_same_v<T, std::monostate>)
          return emperor_where_null(q);
        else if constexpr (std::is_same_v<T, bool>)
          return emperor_where_bool(q, v);
        else if constexpr (std::is_same_v<T, int32_t>)
          return emperor_where_i32(q, v);
        else if constexpr (std::is_same_v<T, int64_t>)
          return emperor_where_i64(q, v);
        else
          return emperor_where_text(q, v.data(), detail::size(v.size()));
      },
      value);
}
} // namespace detail

class Bucket {
  std::shared_ptr<detail::State> owner;
  uint32_t id;
  friend class Database;
  Bucket(std::shared_ptr<detail::State> o, uint32_t i) : owner(o), id(i) {}

public:
  void put(std::string_view key, std::string_view value) const {
    detail::check(emperor_put(owner->get(), id, key.data(),
                              detail::size(key.size()), value.data(),
                              detail::size(value.size())));
  }
  std::optional<std::string> get(std::string_view key) const {
    return detail::read([&](void *p, uint32_t n) {
      return emperor_get(owner->get(), id, key.data(), detail::size(key.size()),
                         p, n);
    });
  }
  bool erase(std::string_view key) const {
    return detail::found(
        emperor_delete(owner->get(), id, key.data(), detail::size(key.size())));
  }
};

class Table {
  friend class Database;
  std::shared_ptr<detail::State> owner;
  emperor_table *handle;
  std::vector<std::pair<std::string, std::string>> columns;
  Table(std::shared_ptr<detail::State> o, emperor_table *h,
        std::string_view schema)
      : owner(o), handle(h) {
    // Ignore quoted defaults, including commas and escaped quotes.
    bool quoted = false;
    size_t start = 0;
    for (size_t i = 0; i <= schema.size(); ++i) {
      char ch = i < schema.size() ? schema[i] : ';';
      if (ch == '\'')
        quoted = !quoted;
      if (quoted || (ch != ',' && ch != ';'))
        continue;
      auto col = schema.substr(start, i - start);
      constexpr auto ws = " \t\n\r\f\v";
      auto a = col.find_first_not_of(ws), b = col.find_first_of(ws, a),
           c = col.find_first_not_of(ws, b);
      auto name = col.substr(a, b - a),
           kind = col.substr(c, col.find_first_of(" \t\n\r\f\v=", c) - c);
      columns.emplace_back(name, kind);
      start = i + 1;
      if (ch == ';')
        break;
    }
  }
  emperor_table *table() const {
    owner->get();
    return handle;
  }
  uint32_t field(std::string_view name) const {
    auto f = emperor_field(table(), name.data(), detail::size(name.size()));
    if (f < 0)
      throw Error(2);
    return f;
  }
  detail::RowPtr row() const {
    return {emperor_row_new(table()), emperor_row_free};
  }
  Fields snapshot(emperor_row *r) const {
    Fields result;
    for (auto &[name, kind] : columns) {
      auto f = field(name);
      auto &v = result[name];
      if (emperor_is_null(r, f))
        continue;
      if (kind == "i64")
        v = emperor_get_i64(r, f);
      else if (kind == "i32")
        v = emperor_get_i32(r, f);
      else if (kind == "bool")
        v = emperor_get_bool(r, f);
      else {
        auto b = detail::read([&](void *p, uint32_t n) {
                   return emperor_get_text(r, f, p, n);
                 }).value();
        if (kind == "bytes")
          v = Bytes(b.begin(), b.end());
        else
          v = std::move(b);
      }
    }
    return result;
  }

public:
  int64_t insert(const Fields &values) const {
    auto r = row();
    for (auto &[k, v] : values)
      detail::check(detail::set(r.get(), field(k), v));
    detail::check(emperor_insert(r.get()));
    return emperor_row_id(r.get());
  }
  void update(int64_t id, const Fields &values) const {
    auto r = row();
    detail::check(emperor_set_i64(r.get(), 0, id));
    for (auto &[k, v] : values) {
      auto f = field(k);
      if (!f)
        throw Error(2);
      detail::check(detail::set(r.get(), f, v));
    }
    detail::check(emperor_update(r.get()));
  }
  bool erase(int64_t id) const {
    return detail::found(emperor_delete_row(table(), id));
  }
  std::optional<Fields> get(int64_t id) const {
    auto r = row();
    if (!detail::found(emperor_read(r.get(), id)))
      return {};
    return snapshot(r.get());
  }
  std::vector<Fields> find(std::string_view index = "",
                           std::initializer_list<Value> eq = {}) const {
    detail::QueryPtr q(
        emperor_query_new(table(), index.data(), detail::size(index.size())),
        emperor_query_free);
    for (auto &v : eq)
      detail::check(detail::eq(q.get(), v));
    auto r = row();
    std::vector<Fields> result;
    while (detail::found(emperor_query_next(q.get(), r.get())))
      result.push_back(snapshot(r.get()));
    return result;
  }
  void build_indexes() const {
    int code;
    do {
      code = emperor_table_tidy(table(), 1000);
    } while (code == EMPEROR_MORE);
    detail::check(code);
  }

  int64_t sum(std::string_view name) const {
    detail::QueryPtr q(emperor_query_new(table(), nullptr, 0),
                       emperor_query_free);
    detail::check(emperor_group_by(q.get(), nullptr, 0, 1));
    int i = emperor_group_total(q.get(), field(name));
    if (i < 0)
      throw Error(2);
    auto r = row();
    return detail::found(emperor_query_next(q.get(), r.get()))
               ? emperor_group_value(q.get(), i, 0)
               : 0;
  }
};

class Database {
  std::shared_ptr<detail::State> state = std::make_shared<detail::State>();

public:
  explicit Database(std::string_view folder, bool read_only = false,
                    uint32_t memory_mb = 0) {
    if (folder.empty() || folder.find('\0') != folder.npos)
      throw Error(2);
    state->db = emperor_open(folder.data(), detail::size(folder.size()),
                             memory_mb, read_only ? 2 : 1);
    detail::check(emperor_status(state->db));
  }
  void close() { detail::check(state->close()); }
  void commit() const { detail::check(emperor_commit(state->get())); }
  bool save_start() const {
    int code = emperor_save_start(state->get());
    if (code == EMPEROR_MORE) return false;
    detail::check(code);
    return true;
  }
  bool save_done() const {
    int code = emperor_save_done(state->get());
    if (code == EMPEROR_MORE) return false;
    detail::check(code);
    return true;
  }
  void checkpoint() const { detail::check(emperor_checkpoint(state->get())); }
  void backup(std::string_view path) const {
    detail::check(
        emperor_backup(state->get(), path.data(), detail::size(path.size())));
  }
  template <class F> void transaction(F fn) const {
    auto owner = state;
    auto db = owner->get();
    detail::check(emperor_begin(db));
    owner->active = true;
    try {
      fn();
    } catch (...) {
      owner->active = false;
      detail::check(emperor_undo(db));
      throw;
    }
    owner->active = false;
    detail::check(emperor_end(db));
  }
  Bucket bucket(std::string_view name) const {
    auto db = state->get();
    auto id = emperor_bucket(db, name.data(), detail::size(name.size()));
    if (!id) {
      detail::check(emperor_status(db));
      throw Error(2);
    }
    return {state, id};
  }
  Table table(std::string_view name, std::string_view schema) const {
    detail::TablePtr t(
        emperor_table_open(state->get(), name.data(), detail::size(name.size()),
                           schema.data(), detail::size(schema.size())),
        emperor_table_close);
    detail::check(emperor_table_status(t.get()));
    Table result(state, t.get(), schema);
    state->tables.push_back(std::move(t));
    return result;
  }
};
} // namespace emperor
