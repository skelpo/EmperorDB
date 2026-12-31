# Statamic entry repository for EmperorDB

This experimental Composer package replaces the Statamic 6 **entry repository**. It uses a native table on the standalone EmperorDB 0.3.0 server by default and supports [embedded storage](#embedded-storage-and-query-ordering). No core patch, PDO driver, SQLite translator or PHP extension is required for entry storage. Other repositories such as collection definitions, users, assets and revisions retain their configured storage.

## Try it on a fresh site

Use 64-bit PHP 8.2+ and Statamic 6.45. Start the server in a new private data directory outside the site. PHP and the server must run as the same OS user on the same host.

    /path/to/emperordb-server /absolute/path/to/site-data

From an unconfigured test project, point Composer at the source directory (or an extracted copy of the package).

    composer config repositories.emperor path /absolute/path/to/integrations/statamic
    composer require emperordb/statamic:@dev

Create `config/emperor.php` in the site.

```php
<?php
return ['directory' => env('EMPEROR_DIRECTORY')];
```

Set `EMPEROR_DIRECTORY=/absolute/path/to/site-data` in the site's environment. Register `EmperorDB\Statamic\ServiceProvider::class` in `bootstrap/providers.php` after the application provider and clear any cached Laravel config. This switches **all entry reads and writes** to EmperorDB. It does not import content files or SQL records. Keep entry storage in the Eloquent driver disabled.

Create `content/collections/articles.yaml` with these lines.

```yaml
title: Articles
route: /articles/{slug}
```

Use the ordinary Statamic API in your application.

```php
use Statamic\Facades\Entry;

$article = Entry::make()->collection('articles')->locale('default')
    ->slug('hello')->published(true)->data(['title' => 'Hello']);
$article->save();

$byId = Entry::find($article->id());
$byUri = Entry::findByUri('/articles/hello');
$published = Entry::query()->where('collection', 'articles')->whereStatus('published')->get();
```

## Embedded storage and query ordering

Set `library` in `config/emperor.php` to the absolute path of the 0.3 shared library for a single PHP process with FFI enabled. Use a fresh directory, with no server running on it. Leave this option null to connect to the server. With multiple workers use the server. Each successful embedded change commits before returning.

Both paths project the document without copying every index field. The server uses operation 18 for projections, collection counts and optional ordered pages. To request database ordering for simple collection lists set `byte_order` to true. This uses the lowercased slug in byte order. It may differ from Statamic's natural sorting for digits and accents. The default retains Statamic sorting.

## Scope

Each entry is a JSON document plus native indexes for the external UUID, collection, slug, URI and origin. Each insert, replacement or deletion is a separate change. Two editors can overwrite each other's changes. Lookup and write are separate operations. The client never retries an interrupted write automatically.

Statamic evaluates remaining conditions and locale-aware sorting in PHP. Complex filters and sorted lists can load an entire collection. Use simple flat, single-site collections with JSON-compatible field data. Structured pages, taxonomy queries, control panel workflows, multiple locales, revisions, file metadata and route changes have not been validated. Avoid long-lived workers without connection lifecycle handling.

## Test

In the **EmperorDB repository**, with the disposable site configured as above and no cached configuration, run the following. The harness starts a temporary server, overrides the directory, exercises ordinary entry saves and queries, then restarts the server before reading the records back and deleting an entry. Use a disposable site because Statamic events can update local caches and search indexes.

    python3 integrations/test-cms.py /path/to/emperordb-server /path/to/site --statamic-only

See [benchmark setup](../CMS.md) for the separate Eloquent comparison.
