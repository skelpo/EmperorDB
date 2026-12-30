// See bench.c. It is built together with examples/csharp/Emperor.cs.
using System.Diagnostics;
using System.Text;
using static Emperor;

const int ROWS = 200_000, READS = 300_000, GROUP = 1000;
static long Since(long t, int n) => (long)Stopwatch.GetElapsedTime(t).TotalNanoseconds / n;

var folder = Encoding.UTF8.GetBytes(args[0]);
var db = open(folder, (uint)folder.Length, 256, CREATE);
Must(status(db));
var description = Encoding.UTF8.GetBytes("id i64, slug text, title text, views i32 = 0, note text null; unique slug; index views desc");
var posts = table_open(db, Encoding.UTF8.GetBytes("posts"), 5, description, (uint)description.Length);
Must(table_status(posts));
var row = row_new(posts);
long sum = 0;
var t = Stopwatch.GetTimestamp();
for (var i = 1; i <= ROWS; i++) {
  if (i % GROUP == 1) Must(begin(db));
  row_clear(row);
  Set(row, 1, $"post-{i}");
  Set(row, 2, $"The title of post number {i}");
  Must(set_i32(row, 3, (int)(i * 7919L % 100003)));
  Must(insert(row));
  if (i % GROUP == 0) Must(end(db));
}
Must(commit(db));
var a = Since(t, ROWS);
t = Stopwatch.GetTimestamp();
for (var i = 0; i < READS; i++) { Must(read(row, i * 7919L % ROWS + 1)); sum += Text(row, 2)!.Length + get_i32(row, 3); }
var b = Since(t, READS);
t = Stopwatch.GetTimestamp();
var all = Query(posts, "views desc");
while (query_next(all, row) == OK) sum += Text(row, 2)!.Length + get_i32(row, 3);
var c = Since(t, ROWS);
query_free(all);
Console.WriteLine($"insert {a} read {b} scan {c} sum {sum}");
row_free(row);
table_close(posts);
Must(close(db));
