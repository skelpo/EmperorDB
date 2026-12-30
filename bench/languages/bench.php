<?php
// See bench.c.
require __DIR__ . '/../../examples/php/emperordb.php';

const ROWS = 200000, READS = 300000, GROUP = 1000;
$db = $c->emperor_open($argv[1], strlen($argv[1]), 256, CREATE);
must($c->emperor_status($db));
$description = 'id i64, slug text, title text, views i32 = 0, note text null; unique slug; index views desc';
$posts = $c->emperor_table_open($db, 'posts', 5, $description, strlen($description));
must($c->emperor_table_status($posts));
$row = $c->emperor_row_new($posts);
$sum = 0;
$t = hrtime(true);
for ($i = 1; $i <= ROWS; $i++) {
  if ($i % GROUP === 1) must($c->emperor_begin($db));
  $c->emperor_row_clear($row);
  writeText($row, 1, "post-$i");
  writeText($row, 2, "The title of post number $i");
  must($c->emperor_set_i32($row, 3, $i * 7919 % 100003));
  must($c->emperor_insert($row));
  if ($i % GROUP === 0) must($c->emperor_end($db));
}
must($c->emperor_commit($db));
$insert = intdiv(hrtime(true) - $t, ROWS);
$t = hrtime(true);
for ($i = 0; $i < READS; $i++) {
  must($c->emperor_read($row, $i * 7919 % ROWS + 1));
  $sum += strlen(readText($row, 2)) + $c->emperor_get_i32($row, 3);
}
$read = intdiv(hrtime(true) - $t, READS);
$t = hrtime(true);
$all = $c->emperor_query_new($posts, 'views desc', 10);
while ($c->emperor_query_next($all, $row) === OK) $sum += strlen(readText($row, 2)) + $c->emperor_get_i32($row, 3);
$scan = intdiv(hrtime(true) - $t, ROWS);
$c->emperor_query_free($all);
echo "insert $insert read $read scan $scan sum $sum\n";
$c->emperor_row_free($row);
$c->emperor_table_close($posts);
must($c->emperor_close($db));
