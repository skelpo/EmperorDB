# EmperorDB

**[emperordb.dev](https://emperordb.dev)** · [Guide](docs/guide.md) · [Standalone server](docs/server.md) · [Frameworks](#orm-and-web-framework-plugins) · [Examples](examples) · [Benchmarks](BENCHMARKS.md)

EmperorDB stores objects in indexed tables and key/value buckets. **Embed it in one app or run it as a standalone server** for several processes. [Perry](https://github.com/PerryTS/perry) compiles the same TypeScript engine into a native library with a [C interface](include/emperordb.h) and a server executable. You can use either release without installing Perry.

- **One long-running process.** Open a folder once and reuse the database. For 1,000 HTTP reads with ten clients, embedding saved 25.1% of the EmperorDB server time in Express and 43.8% in Fastify. [Compare all nine frameworks](#orm-and-web-framework-plugins).
- **Several workers or machines.** Run `emperordb-server data` and connect over a local Unix socket or authenticated TLS. The server keeps the database open between requests. [Server setup and limits](docs/server.md).
- **Durable writes.** Embedded `commit()` waits for disk. The server waits before acknowledging writes. In the framework tests, embedding generally saved less time on writes than on reads. [How durability is tested](#tests).

For macOS 15 or later, for Linux with glibc 2.34 or later (Ubuntu 22.04, Debian 12) and for Windows 10 or later; tested on an Apple M1 and on x86-64. Windows is new, has no server and is in no release yet: [build it](#building-the-library). **This is early work: until version 1.0 the file format can change.**

## Install

For Node.js, Bun, Deno and programs compiled by Perry:

    npm install emperordb

For all other languages, download the C library from the [release page](https://github.com/skelpo/EmperorDB/releases). It is ready to use; you do not need a compiler for it.

## A first look

```js
import { open } from "emperordb" // Node.js, Bun, Deno and Perry

const db = open("data")
const posts = db.table("posts", "id i64, slug text, title text, views i32 = 0, note text null; unique slug; index views desc")

const id = posts.insert({ slug: "hello", title: "Hello" }) // 1n
posts.update(id, { views: 10 })
posts.first("slug", ["hello"]) // { id: 1n, slug: "hello", title: "Hello", views: 10, note: null }
for (const post of posts.where("views desc")) console.log(post.title)

const settings = db.bucket("settings")
settings.put("theme", "dark")
settings.getText("theme") // "dark"

db.commit() // from here on it survives a power failure
db.close()
```

Node.js needs version 26.1 or later and `--experimental-ffi`; Deno needs `--allow-ffi --allow-env`.

## ORM and web framework plugins

All nine [experimental integrations](integrations) support embedded and standalone EmperorDB. **Every embedded result below uses the Perry-compiled library.** The app runs in its usual language and runtime. The Rust and Blood framework tests also use this library. The [separate Rust and Blood engine implementations](BENCHMARKS.md#the-engine-against-itself-in-rust-and-blood) are measured independently.

| Framework and setup | Embedded integration |
|---|---|
| [Express / TypeORM and Fastify / Sequelize](integrations) | Node.js loads the shared library from npm. The plugins use ORM models to define native tables. TypeORM can also keep its SQL queries and use the [cache provider](integrations#typeorm-query-cache). |
| [Payload](integrations/payload) and [Statamic](integrations/statamic) | Node.js and PHP call the shared library through FFI. Documents and entries live in native tables. |
| [Axum](integrations/axum), [Gin](integrations/gin) and [Blood HTTP](integrations/blood-http) | Rust, Go and Blood link the static library through a small C wrapper. The demos serve binary values from buckets. |
| [Django](integrations/django) and [WordPress](integrations/wordpress) | SQLite still executes SQL. Its storage adapter links the static library and stores SQLite pages in a bucket. The WordPress drop-in supports a fresh site without MySQL. It does not import an existing site. |

### App server and database server

**Median milliseconds for 1,000 HTTP requests** to read posts by slug. Each SQL path used its ORM query API. Both EmperorDB paths used the same models to open native tables. With a separate database process, EmperorDB used TLS and MySQL and PostgreSQL used plain TCP.

| App | Clients | MySQL | PostgreSQL | EmperorDB server | Embedded | Time saved by embedding |
|---|---:|---:|---:|---:|---:|---:|
| Express / TypeORM | 1 | 338.22 | 358.25 | 334.13 | 181.04 | 45.8% |
| Express / TypeORM | 10 | 123.58 | 120.36 | 103.89 | 77.83 | 25.1% |
| Fastify / Sequelize | 1 | 410.89 | 355.18 | 362.08 | 184.09 | 49.2% |
| Fastify / Sequelize | 10 | 157.47 | 186.79 | 122.23 | 68.73 | 43.8% |

At ten clients the **standalone** server took 15.9% less time than MySQL and 13.7% less than PostgreSQL in Express. In Fastify it saved 22.4% and 34.6% respectively. At one client PostgreSQL edged ahead in Fastify. With prepared SQL, both SQL servers beat standalone EmperorDB in Express at both client counts. [All 18 comparisons and p99 latency](integrations/servers/results.md).

In an [earlier test with EmperorDB 0.1.0](BENCHMARKS.md#nodejs-plugins), switching from ORM queries on SQLite to native tables saved 44.2% in Express and 66.3% in Fastify. Prepared SQLite won both ten-row list tests. Keeping the SQL queries and using an EmperorDB cache saved 71.7% against uncached TypeORM reads when every lookup hit the cache.

### Framework reads and writes

**Median milliseconds per operation** with EmperorDB 0.3.0. The standalone tests below used a local Unix socket. Each pair shows **server → embedded**. Compare the two times within a cell. The frameworks perform different operations.

| Framework | Read | Server → embedded (ms) | Durable write | Server → embedded (ms) |
|---|---|---:|---|---:|
| Payload | List 10 articles | 0.312 → 0.130 | Edit article | 5.977 → 5.910 |
| Statamic | List 10 articles | 1.790 → 1.621 | Edit article | 5.727 → 5.591 |
| Axum | GET 1 KiB | 0.149 → 0.133 | PUT 1 KiB | 4.992 → 4.930 |
| Gin | GET 1 KiB | 0.169 → 0.116 | PUT 1 KiB | 5.018 → 5.040 |
| Blood | GET 1 KiB | 0.116 → 0.093 | PUT 1 KiB | 5.024 → 4.993 |
| Django | List 20 rows | 0.209 → 0.166 | Increment counter | 19.954 → 19.843 |
| WordPress | REST request for one post | 24.263 → 39.632 | Update post via PHP | 137.755 → 129.503 |

- **Native tables.** Embedding saved 58.2% on the Payload list and 9.4% on the Statamic list. PostgreSQL took 1.070 ms and 3.414 ms for those lists. The Statamic URI lookup was slightly quicker through the EmperorDB server.
- **Durable writes.** Both modes wait for disk. The three bucket demos took about 5 ms per PUT in either mode. A Django counter update took 5.089 ms on PostgreSQL and about 20 ms through the SQLite storage adapter.
- **Request lifetime.** WordPress opened the embedded database on each HTTP request. Its REST post lookup took 63.3% longer embedded. After startup, the PHP `get_post` call alone took 0.210 ms embedded and 0.295 ms through the server. MySQL was fastest on both WordPress reads.

These tests ran on one busy Apple M1 Max on 31 December 2026. A separate process on the same host avoids the network latency of a second machine. Small differences can vary between runs. [Full results, p95 and reproduction steps](integrations/RESULTS.md) · [Earlier ORM and prepared SQLite tests](BENCHMARKS.md#nodejs-plugins).

## Languages

Each folder has a complete program: a bucket, a table, a transaction, a unique index, queries, updates. All print the same, and `examples/run.sh` checks that.

| | | |
|---|---|---|
| [C](examples/c) | [C++](examples/cpp) | [Rust](examples/rust) |
| [Go](examples/go) | [Zig](examples/zig) | [Swift](examples/swift) |
| [Python](examples/python) | [Ruby](examples/ruby) | [PHP](examples/php) |
| [Java](examples/java) | [Kotlin](examples/kotlin) | [C#](examples/csharp) |
| [JavaScript](examples/javascript): Node.js, Bun, Deno | [TypeScript with Perry](examples/typescript) | [Dart](examples/dart) |
| [Lua](examples/lua) (LuaJIT) | | |

For JavaScript there is an interface of its own ([`js/`](js)). The others call the C library directly, with a few small helpers in the example that you can copy. The whole C interface is one commented file: [`include/emperordb.h`](include/emperordb.h).

## Building the library

This needs [Perry](https://github.com/PerryTS/perry), for now as a [nightly build](https://github.com/PerryTS/perry/releases) of 29 December 2026 or later: version 0.5.1665 cannot compile the engine yet. A program that only uses the library does not need Perry.

    (cd vendor/perry-native && npm install && npm run build) && npm install
    PERRY=perry lib/build.sh out/lib      # libemperordb.dylib or .so, libemperordb.a, emperordb.h
    PERRY=perry examples/run.sh out/lib   # the examples, in all languages this computer has

    # then, for example
    cc main.c -Iout/lib -Lout/lib -lemperordb -o main

On Windows the scripts run in the bash of [Git for Windows](https://gitforwindows.org), and need Node.js, Python, the Visual Studio Build Tools and [LLVM](https://llvm.org), whose clang stands in for `cc`. Perry must have [C libraries](https://github.com/PerryTS/perry/pull/19141) and [threads](https://github.com/PerryTS/perry/pull/19140) for Windows, which are newer than the nightly build above. The library is `emperordb.dll`; a C program links `emperordb.dll.lib` to use it, or `emperordb.lib` to have it inside.

On x86-64 it needs a processor with AVX2 (x86-64-v3); `MARCH=x86-64-v2 lib/build.sh …` builds for older ones. `vendor/perry-native` is a copy of `@perryts/native` with some calls of the system that its version on npm does not have yet.

## Tables

    id i64, slug text, title text, views i32 = 0, note text null; unique slug; index views desc, slug

The first field is the id. A row without one gets the highest id there is and 1. The kinds are `bool`, `i32`, `i64`, `text` and `bytes`. A field must have a value unless it says `null` or has one of its own after `=`.

To change a table, change its description:

| | |
|---|---|
| a new field | `lang text = 'en'` or `note text null`: rows that are there have the value or null at once |
| another name | `headline text was title` |
| a field that goes | leave it out, and add `; drop title` |
| an index | add it or leave it out |

`was` and `drop` can stay, so the same line works for new and old databases. A new index of a table with rows is built in steps by `tidy`, so that other work goes on. A description that does not fit is refused, and nothing changes.

Queries walk an index: some first fields with given values, then the rows in its order, from and up to a value if you like. The engine checks more conditions on the way, sorts, counts and adds up. There is no SQL. In JavaScript `find`, `count`, `sum` and `group` take the index with the most fields that you gave a value, and `with` brings the rows of other tables along; in C you name the index.

## Safety and limits

- `commit` waits for the disk itself (`F_FULLFSYNC` on macOS, `fdatasync` on Linux, `FlushFileBuffers` on Windows). Many changes for one commit are much faster than a commit for each.
- Changes between `begin` and `end` (`transaction` in JavaScript) are one: after a crash all of them are there or none. One such group can change about half of the memory that the database may use (32 MB, unless you give it more). With more than 512 KB of changes it is saved at its end already, without waiting for `commit`. A commit can cover any number of groups.
- One process can have a database open for changes; a second gets `IN_USE`. Many can read one that nobody changes (`EMPEROR_ONLY_READ`).
- One thread at a time may use a database. With several threads, put a lock around it.
- `commit` blocks the thread for some milliseconds. `await db.saved()` does not, and all who wait share one sync.
- Keys up to 1,024 bytes, values and texts up to 16 MB, 1,000 trees in one database: a bucket is one, and so is a table and each of its indexes.
- Every page has a checksum. Damage is reported as `DAMAGED`, never given out as data or as "not found", and no new database is ever made over a damaged one. Files are not encrypted.
- `emperor_backup` copies a database that is open, and checks every page. If several programs copy into one folder at once, one gets it and the others `IN_USE` or `EXISTS`. Do not copy the files of an open one yourself.
- It does not have: SQL, replication, full-text search.

## Tests

`PERRY=perry DATA=<empty folder> test/all.sh` runs everything as compiled programs in a few minutes, and `test/all.sh long` the long version. It passes on macOS (M1), Linux (x86-64) and Windows 11 (x86-64).

- **Real kills:** a process that writes is killed again and again, 30,000 times in the long version; every confirmed change must be there.
- **Power failures** on a simulated disk that loses, reorders and tears what was not synced yet, at every step of a commit, a checkpoint, a backup or a change of a table.
- **Memory:** the library with every buffer at the edge of forbidden memory (`test/lib-guard.sh`).
- **Damage:** flipped, cut and mixed-up files must be noticed.
- **Random work** against a simple model, and a disk that fails or is full.
- **Twins:** the engines in TypeScript, Rust and Blood must write the same files, byte for byte.
- **Planted mistakes:** `node test/plant.ts <test>` puts some hundred mistakes into the engine, one at a time; the tests must catch each.

Many run in Node.js too, without a compiler: `node test/tree.ts`, or `test/sim.sh out/sim && (cd out/sim && node test/crash.ts)`.

## What is where

- `src/`: the engine, in TypeScript that Perry compiles to native code and that also runs in Node.js. [`FORMATS.md`](FORMATS.md) describes the files.
- `docs/guide.md`: how to use it, step by step. `site/build.mjs` makes the website from it, the examples and the benchmarks.
- `lib/`, `include/`, `js/`: the C library, its header, and the interface for JavaScript. `lib/pack.sh` makes the archives of a release.
- `tools/emperor.ts`: `emperor check <folder>` reads a whole database and says whether it is sound; `emperor backup <folder> <to>` copies one.
- `rust/`, `blood/`: the same engine in Rust and in [Blood](https://blood-lang.org/), only to compare speed and files.
- `app/`, `rust-app/`: a small CMS over HTTP on several databases, to compare them by a whole app; see [`app/README.md`](app/README.md).
- `bench/`: the other measurements.

## Licence

MIT, see [`LICENSE`](LICENSE).
