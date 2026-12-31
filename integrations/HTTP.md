# Rust, Go and Blood HTTP integrations

Three experimental packages use the same binary bucket protocol on the [EmperorDB 0.3.0 standalone server](https://github.com/skelpo/EmperorDB/releases/tag/v0.3.0).

- [Rust and Axum](axum) provide a Tokio client and mountable router.
- [Go and Gin](gin) provide a client, middleware and mountable routes.
- [Blood HTTP](blood-http) provides a client and an `http.App` layer.

Each can use the server's Unix socket or an [embedded library](#embedded-builds). The following instructions cover the server. Run the server and apps on the same host as the same OS user. Use a private database directory outside the web root and a dedicated bucket for your app. There is no remote transport, SQL, ORM or table mapping in these adapters. The test scripts reuse a Python fixture from the SQLite VFS tests for server startup and cleanup. The applications do not load SQLite.

## Try it

From the repository root, build the demos. The tested toolchains were Rust 1.97.1, Go 1.26.0, Blood 0.0.28 and Clang on Apple silicon. Set `BLOOD` to an absolute compiler path if needed.

    integrations/build-http.sh

Start a fresh database and the three loopback apps in separate terminals. The demos have no authentication. Keep the ports private. Each uses the same folder and bucket name here to demonstrate interoperability.

    /path/to/emperordb-server /absolute/path/to/new-data
    out/frameworks/target/release/examples/demo /absolute/path/to/new-data notes 8081
    out/frameworks/gin-demo /absolute/path/to/new-data notes 8082
    out/frameworks/blood-demo /absolute/path/to/new-data notes 8083

Write through Gin, read through Axum, then delete through Blood.

    curl -i -X PUT --data-binary 'hello' http://127.0.0.1:8082/items/first
    curl -i http://127.0.0.1:8081/items/first
    curl -i -X DELETE http://127.0.0.1:8083/items/first

HTTP keys contain 1–96 ASCII letters, digits, underscores or hyphens. PUT accepts binary bodies up to 1 MiB and replaces the whole value. Successful writes and deletes return 204. GET returns 200 with the exact bytes, including an empty value. Missing reads and deletes return 404. Database errors return 503. Each adapter discards a failed socket. After a restart a stale pooled socket can fail its first request. No operation is automatically replayed.

## Embedded builds

From the repository root, extract the 0.3.0 C library archive for your platform. Give the build script the directory containing `libemperordb.a` and `emperordb.h`. Run the usual server build too to test both.

    integrations/build-http.sh --sql
    integrations/build-embedded.sh /path/to/extracted-library
    python3 integrations/test-http.py /path/to/emperordb-server --embedded --sql --bench out/paired-http.json

Each embedded application owns its own folder and runs the same routes. The adapters serialize calls to the native library and commit before replying. The C wrapper in `native/bucket.c` presents the same slice interface to all three languages. The build outputs are `out/frameworks/axum-embedded`, `gin-embedded` and `blood-embedded`. Each expects a private directory, bucket and port. Use the server to share a directory across processes. These HTTP examples expose binary buckets and retain the 1 MiB request limit.

## Test and measure

No running services are required. The tests start their own applications and servers in a temporary directory. They verify cross-language reads and writes, deletion, missing and empty records, invalid keys, binary content, isolation between buckets, 48 records from eight concurrent clients, server outage and read-back after restart.

    python3 integrations/test-http.py /path/to/emperordb-server
    python3 integrations/test-http.py /path/to/emperordb-server --bench out/frameworks/results.json

For a comparison with Gin's SQL controls, install MySQL and PostgreSQL with `mysqld`, `initdb` and `pg_ctl` on PATH. The MySQL launcher uses the adjacent mysql client. Use a regular user account. The separate comparison module requires Go with cgo and a C compiler.

    integrations/build-http.sh --sql
    python3 integrations/test-http.py /path/to/emperordb-server --sql --bench out/frameworks/bench.json

The JSON contains elapsed milliseconds by application, round and method. See [measurements and limitations](RESULTS.md#axum-gin-and-blood-http).
