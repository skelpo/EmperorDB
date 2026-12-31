<?php

use Statamic\Facades\Entry;

function check($ok, $what) {
    if (!$ok) throw new RuntimeException($what);
}

require getcwd().'/vendor/autoload.php';
$app = require getcwd().'/bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();
config(['emperor.library' => getenv('EMPEROR_MODE') === 'embedded' ? getenv('EMPEROR_LIBRARY') : null, 'emperor.byte_order' => true]);
set_exception_handler(function (Throwable $e) { fwrite(STDERR, (string) $e); exit(1); });
check(Entry::getFacadeRoot() instanceof EmperorDB\Statamic\EntryRepository, 'Wrong entry repository');
check(config('emperor.directory') === getenv('EMPEROR_DIRECTORY') && getenv('EMPEROR_DIRECTORY'), 'Test directory mismatch');
$step = $argv[1];
if ($step === 'seed') {
    for ($i = 1; $i <= 140; ++$i) {
        $entry = Entry::make()->collection('articles')->locale('default')->slug("article-$i")
            ->published($i % 2 === 0)->data(['title' => "Title $i", 'rank' => $i, 'tags' => ['Grüße 🌍']]);
        check($entry->save(), 'Save');
    }
    $entry->set('title', 'Edited')->save();
    check(Entry::find($entry->id())->get('title') === 'Edited', 'Lookup');
} else {
    $query = fn () => Entry::query()->where('collection', 'articles');
    check($query()->count() === 140, 'Scan beyond first page');
    $entry = Entry::findByUri('/articles/article-140');
    check($entry && $entry->get('title') === 'Edited' && $entry->get('tags') === ['Grüße 🌍'], 'URI and content');
    check($query()->whereStatus('published')->count() === 70, 'Status');
    check($query()->where('slug', 'article-1')->orWhere('slug', 'article-2')->count() === 2, 'OR');
    check($query()->orderBy('rank', 'desc')->limit(3)->get()->pluck('rank')->all() === [140,139,138], 'Order');
    check($query()->orderBy('slug', 'desc')->limit(3)->get()->count() === 3, 'Sorted page');
    $id = $entry->id();
    $entry->delete();
    check(!Entry::find($id) && $query()->count() === 139, 'Delete');
}
echo "Statamic $step passed\n";
