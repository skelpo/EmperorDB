# Native CMS integrations

Both packages support the standalone EmperorDB 0.3.0 server and an embedded database. Start with disposable sites. These prototypes cover the entry and collection operations in their tests. They do not migrate an existing site.

- [Statamic entry repository](statamic/README.md) for a Laravel site
- [Payload database adapter](payload/README.md) for a Node app
- [Results and limitations](RESULTS.md#statamic-and-payload)

## Run both integration tests

From the repository root, install the Payload dependencies with `npm ci --prefix integrations/payload`. Prepare the Statamic site as described in its README. Use Python 3, 64-bit PHP, Node and the [standalone release](https://github.com/skelpo/EmperorDB/releases/tag/v0.3.0). Both scripts use the existing Python server lifecycle helper in `sqlite-vfs`. The native integrations have no VFS dependency.

    export EMPEROR_LIBRARY=/path/to/libemperordb.dylib  # .so on Linux
    python3 integrations/test-cms.py /path/to/emperordb-server /path/to/site

With `EMPEROR_LIBRARY` set, the script also runs a second pass in embedded mode. PHP needs FFI enabled. Each process exits between writing and verification. The server pass runs the frameworks against the same temporary server, each with its own tables. It stops the server between the seed and verify phases. The Payload test can also run on its own by omitting the site path.

## Reproduce the benchmark

Use PHP 8.3+ with PDO SQLite, MySQL and PostgreSQL, Node 26.1+ with experimental FFI, Composer, Python 3 and the Payload dev dependencies above. The database programs `initdb`, `pg_ctl`, `createdb` and `mysqld` must be on PATH. The MySQL installation needs the client in the same bin directory. On macOS the MySQL launcher uses a C compiler and `lsof` for the fullsync shim.

Create a **separate clean benchmark site**. Leave the app's normal providers unmodified. The benchmark registers its own provider and loads the Eloquent driver configuration in memory. Avoid cached configuration and application overrides. The commands below assume the current directory is the EmperorDB repository.

    export EMPEROR_LIBRARY=/path/to/libemperordb.dylib
    repo="$PWD"
    composer create-project statamic/statamic out/cms-bench v6.0.3 --no-dev
    cd out/cms-bench
    composer config repositories.emperor path "$repo/integrations/statamic"
    composer require emperordb/statamic:@dev statamic/eloquent-driver:5.14.1 statamic/cms:6.45.0 --update-no-dev
    printf 'title: Articles\nroute: /articles/{slug}\n' > content/collections/articles.yaml
    cd "$repo"
    python3 integrations/bench-cms.py /path/to/emperordb-server out/cms-bench out/cms-results.json

The benchmark uses a new temporary directory for server sockets and databases. It starts PostgreSQL and MySQL on private Unix sockets, runs each backend in turn, checks the data after each timed operation, verifies final edits in fresh processes and stops the servers. The JSON contains milliseconds by framework, backend, round and operation. Use `--samples 3 --rounds 1 --size 20` for a smoke test. Use `--cms payload` or `--cms statamic` for one framework. The site argument can be `.` for Payload alone.

Each backend starts from the same article titles, zero-padded slugs and 900-byte bodies. Statamic uses UUIDs and the official Eloquent UUID migration. Payload uses numeric IDs. These tests run framework methods directly with a single worker. They exclude process startup, schema setup, HTTP, templates and rendering. The adapters differ in features and transaction scope. Compare backends within a framework.
