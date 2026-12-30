// See bench.c.
import '../../examples/dart/emperordb.dart';

const rows = 200000, reads = 300000, group = 1000;

void main(List<String> args) {
  final db = withText(args[0], (p, n) => open(p, n, 256, create));
  must(status(db));
  const description = 'id i64, slug text, title text, views i32 = 0, note text null; unique slug; index views desc';
  final posts = withText('posts', (name, n) => withText(description, (d, dn) => tableOpen(db, name, n, d, dn)));
  must(tableStatus(posts));
  final row = rowNew(posts), watch = Stopwatch()..start();
  var sum = 0;
  int each(int n) {
    final ns = watch.elapsedMicroseconds * 1000 ~/ n;
    watch.reset();
    return ns;
  }

  for (var i = 1; i <= rows; i++) {
    if (i % group == 1) must(begin(db));
    rowClear(row);
    set(row, 1, 'post-$i');
    set(row, 2, 'The title of post number $i');
    must(setI32(row, 3, i * 7919 % 100003));
    must(insert(row));
    if (i % group == 0) must(end(db));
  }
  must(commit(db));
  final a = each(rows);
  for (var i = 0; i < reads; i++) {
    must(read(row, i * 7919 % rows + 1));
    sum += textOf(row, 2)!.length + getI32(row, 3);
  }
  final b = each(reads);
  final all = query(posts, 'views desc');
  while (queryNext(all, row) == ok) sum += textOf(row, 2)!.length + getI32(row, 3);
  final c = each(rows);
  queryFree(all);
  print('insert $a read $b scan $c sum $sum');
  rowFree(row);
  tableClose(posts);
  must(close(db));
}
