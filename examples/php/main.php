<?php
// EMPERORDB=<the library: libemperordb.so or .dylib> php -d ffi.enable=1 main.php <folder for the database>
require __DIR__ . '/emperordb.php';

$db = $c->emperor_open($argv[1], strlen($argv[1]), 0, CREATE);
must($c->emperor_status($db));

// Keys and values
$settings = $c->emperor_bucket($db, 'settings', 8);
must($c->emperor_put($db, $settings, 'theme', 5, 'dark', 4));
$theme = $c->new('char[32]');
$n = $c->emperor_get($db, $settings, 'theme', 5, $theme, 32);
echo 'theme: ', FFI::string($theme, $n), "\n";

// A table
$description = 'id i64, slug text, title text, views i32 = 0, note text null; unique slug; index views desc';
const SLUG = 1, TITLE = 2, VIEWS = 3, NOTE = 4; // in the order of the description
$posts = $c->emperor_table_open($db, 'posts', 5, $description, strlen($description));
must($c->emperor_table_status($posts));
$row = $c->emperor_row_new($posts);

// Three rows as one change
must($c->emperor_begin($db));
foreach ([['hello', 'Hello', 0], ['second', 'Second post', 0], ['third', 'Third post', 7]] as [$slug, $title, $views]) {
  $c->emperor_row_clear($row);
  writeText($row, SLUG, $slug);
  writeText($row, TITLE, $title);
  must($c->emperor_set_i32($row, VIEWS, $views));
  must($c->emperor_insert($row));
}
must($c->emperor_end($db));
must($c->emperor_commit($db));

$c->emperor_row_clear($row);
writeText($row, SLUG, 'hello');
writeText($row, TITLE, 'Another');
if ($c->emperor_insert($row) === EXISTS) echo "the slug hello is taken\n";

// By id, then by a unique index
must($c->emperor_read($row, 2));
echo '2 ', readText($row, TITLE), ', ', $c->emperor_get_i32($row, VIEWS), ' views, ', readText($row, NOTE) ?? 'no note', "\n";
$bySlug = $c->emperor_query_new($posts, 'slug', 4);
must($c->emperor_where_text($bySlug, 'hello', 5));
must($c->emperor_query_next($bySlug, $row));
writeText($row, TITLE, 'Hello again');
must($c->emperor_set_i32($row, VIEWS, 10));
writeText($row, NOTE, 'pinned');
must($c->emperor_update($row));
must($c->emperor_read($row, $c->emperor_row_id($row)));
echo 'hello: ', $c->emperor_get_i32($row, VIEWS), ' views, note: ', readText($row, NOTE), "\n";
$c->emperor_query_free($bySlug);

// In the order of an index
$top = $c->emperor_query_new($posts, 'views desc', 10);
for ($i = 1; $c->emperor_query_next($top, $row) === OK; $i++) echo "$i. ", readText($row, TITLE), ' (', $c->emperor_get_i32($row, VIEWS), ")\n";
$c->emperor_query_free($top);

must($c->emperor_delete_row($posts, 2));
echo $c->emperor_table_rows($posts), " posts left\n";

$c->emperor_row_free($row);
$c->emperor_table_close($posts);
must($c->emperor_close($db));
