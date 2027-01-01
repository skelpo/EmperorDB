<?php
require __DIR__.'/../php/src/Database.php';
$db = new EmperorDB\Database('data');
$b = $db->bucket('settings');
$b->put('cover', 'Night skies');
$b->put('blob', "\0\xff");
if ($b->get('blob') !== "\0\xff") throw new Exception();
$t = $db->table('posts', 'id i64, slug text, views i32 = 0; unique slug');
$t->buildIndexes();
$id = $t->insert(['slug'=>'night', 'views'=>7]);
$db->transaction(fn() => $t->update($id, ['views'=>9]));
try {
    $db->transaction(function () use ($t, $b) {
        $b->put('cover', 'broken');
        $t->insert(['slug'=>'night']);
    });
    throw new Exception();
} catch (EmperorDB\Error $e) {
    if ($e->getCode() !== 7) throw $e;
}
if ($t->find('slug','night') !== [$t->get($id)] || $t->sum('views') !== 9) throw new Exception();
$db->saveStart();
$db->commit();
if (!$db->saveDone()) throw new Exception();
$db->backup('backup');
$db->close();
