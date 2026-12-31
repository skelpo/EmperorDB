<?php
// Run from a fresh Statamic project containing both packages.
use Illuminate\Foundation\Bootstrap\LoadConfiguration;
use Illuminate\Foundation\Bootstrap\RegisterProviders;
use Statamic\Facades\Entry;

function check($ok, $what) {
    if (!$ok) throw new RuntimeException($what);
}

[$script, $engine, $round, $samples, $size, $file] = $argv;
$native = in_array($engine, ['emperor', 'embedded'], true);
require getcwd().'/vendor/autoload.php';
$app = require getcwd().'/bootstrap/app.php';
$app->afterBootstrapping(LoadConfiguration::class, function () use ($engine, $native) {
    $driver = require getcwd().'/vendor/statamic/eloquent-driver/config/eloquent-driver.php';
    $driver['entries']['driver'] = $native ? 'file' : 'eloquent';
    $driver['entries']['model'] = Statamic\Eloquent\Entries\UuidEntryModel::class;
    config(['emperor.library' => $engine === 'embedded' ? getenv('EMPEROR_LIBRARY') : null, 'emperor.byte_order' => true, 'statamic.eloquent-driver' => $driver, 'emperor.directory' => getenv('EMPEROR_DIRECTORY')]);
});
if ($native) {
    $app->afterBootstrapping(RegisterProviders::class, fn ($app) => $app->register(EmperorDB\Statamic\ServiceProvider::class));
}
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();
set_exception_handler(function (Throwable $e) { fwrite(STDERR, (string) $e); exit(1); });
$expected = $native ? EmperorDB\Statamic\EntryRepository::class : Statamic\Eloquent\Entries\EntryRepository::class;
check(get_class(Entry::getFacadeRoot()) === $expected, 'Wrong repository');
if ($native) {
    check(config('emperor.directory') === getenv('EMPEROR_DIRECTORY'), 'Test directory mismatch');
} else {
    $conn = Illuminate\Support\Facades\DB::connection();
    check($conn->getDriverName() === $engine && $conn->getDatabaseName() === getenv('DB_DATABASE'), 'Wrong SQL database');
    if ($engine === 'sqlite') {
        $conn->statement('PRAGMA synchronous=FULL');
        $conn->statement('PRAGMA fullfsync=ON');
    }
}
$id = fn ($i) => sprintf('00000000-0000-4000-8000-%012d', $i);
$slug = fn ($i) => sprintf('article-%04d', $i);
if ($round === 'seed') {
    if (!$native) {
        $migration = require getcwd().'/vendor/statamic/eloquent-driver/database/migrations/entries/2024_03_07_100000_create_entries_table_with_string_ids.php';
        $migration->up();
    }
    for ($i = 1; $i <= $size; ++$i) {
        $entry = Entry::make()->id($id($i))->collection('articles')->locale('default')->slug($slug($i))
            ->published(true)->data(['title' => "Title $i", 'body' => str_repeat('Article. ', 100)]);
        check($entry->saveQuietly(), 'Seed');
    }
    file_put_contents($file, 'ok');
    exit;
}
if ($round === 'verify') {
    check(Entry::find($id($size))->get('title') === "Edit $samples", 'Read back');
    file_put_contents($file, 'ok');
    exit;
}
$results = [];
foreach (['id', 'uri', 'list', 'edit'] as $op) {
    for ($i = -3; $i < $samples; ++$i) {
        $n = $round * $samples + $i + 1;
        $key = 1 + abs($n * 37) % ($size - 1);
        $uuid = $id($key);
        $uri = '/articles/'.$slug($key);
        if ($op === 'edit') {
            $entry = Entry::find($id($size))->set('title', "Edit $n");
        }
        $start = hrtime(true);
        $result = match ($op) {
            'id' => Entry::find($uuid),
            'uri' => Entry::findByUri($uri),
            'list' => Entry::query()->where('collection', 'articles')->orderBy('slug', 'desc')->limit(10)->get(),
            'edit' => $entry->saveQuietly(),
        };
        $ms = (hrtime(true) - $start) / 1e6;
        check(match ($op) {
            'id', 'uri' => $result && $result->id() === $uuid && $result->get('title') === "Title $key",
            'list' => $result->map(fn ($item) => $item->id())->all() === array_map($id, range($size, $size - 9)),
            'edit' => $result,
        }, $op);
        if ($i >= 0) $results[$op][] = $ms;
    }
}
file_put_contents($file, json_encode($results, JSON_THROW_ON_ERROR));
