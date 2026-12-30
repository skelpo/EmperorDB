// EMPERORDB=<the library: libemperordb.so or .dylib> dart main.dart <folder for the database>
import 'emperordb.dart';

const slug = 1, title = 2, views = 3, note = 4; // in the order of the description

void main(List<String> args) {
  final db = withText(args[0], (p, n) => open(p, n, 0, create));
  must(status(db));

  // Keys and values
  final settings = withText('settings', (p, n) => bucket(db, p, n));
  withText('theme', (k, kn) {
    withText('dark', (v, vn) => must(put(db, settings, k, kn, v, vn)));
    print('theme: ${take((p, n) => get(db, settings, k, kn, p, n))}');
  });

  // A table
  const description = 'id i64, slug text, title text, views i32 = 0, note text null; unique slug; index views desc';
  final posts = withText('posts', (name, n) => withText(description, (d, dn) => tableOpen(db, name, n, d, dn)));
  must(tableStatus(posts));
  final row = rowNew(posts);

  // Three rows as one change
  must(begin(db));
  for (final (s, t, v) in [('hello', 'Hello', 0), ('second', 'Second post', 0), ('third', 'Third post', 7)]) {
    rowClear(row);
    set(row, slug, s);
    set(row, title, t);
    must(setI32(row, views, v));
    must(insert(row));
  }
  must(end(db));
  must(commit(db));

  rowClear(row);
  set(row, slug, 'hello');
  set(row, title, 'Another');
  if (insert(row) == exists) print('the slug hello is taken');

  // By id, then by a unique index
  must(read(row, 2));
  print('2 ${textOf(row, title)}, ${getI32(row, views)} views, ${textOf(row, note) ?? 'no note'}');
  final bySlug = query(posts, 'slug');
  must(withText('hello', (p, n) => whereText(bySlug, p, n)));
  must(queryNext(bySlug, row));
  set(row, title, 'Hello again');
  must(setI32(row, views, 10));
  set(row, note, 'pinned');
  must(update(row));
  must(read(row, rowId(row)));
  print('hello: ${getI32(row, views)} views, note: ${textOf(row, note)}');
  queryFree(bySlug);

  // In the order of an index
  final top = query(posts, 'views desc');
  for (var i = 1; queryNext(top, row) == ok; i++) print('$i. ${textOf(row, title)} (${getI32(row, views)})');
  queryFree(top);

  must(deleteRow(posts, 2));
  print('${tableRows(posts)} posts left');

  rowFree(row);
  tableClose(posts);
  must(close(db));
}
