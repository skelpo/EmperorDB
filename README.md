# EmperorDB

[SDK and installation status](docs/status.md) · [![SDK checks](https://github.com/skelpo/EmperorDB/actions/workflows/sdk.yml/badge.svg?branch=main)](https://github.com/skelpo/EmperorDB/actions/workflows/sdk.yml)

**[emperordb.dev](https://emperordb.dev)** · [Guide](https://emperordb.dev/docs/) · [Standalone server](https://emperordb.dev/server/) · [Recovery](docs/recovery.md) · [Frameworks](#orm-and-web-framework-plugins) · [Language SDKs](sdk) · [Examples](examples) · [Benchmarks](BENCHMARKS.md)

**Start with a folder. Share the same database from a server.** EmperorDB is a native database for applications that need indexed records, relationships and key/value storage together. You can start inside one process, then let several workers use the same files through `emperordb-server`. There is no export or data conversion step.

- **Query with objects.** Use `find` to filter, sort and select fields. Load related rows with `with`, group totals with `group` and inspect the chosen index with `how`.
- **Commit related changes together.** A transaction can update tables and buckets as one unit. Wait for disk with `commit()` or let other work continue with `await db.saved()`. [Crash and recovery tests](#tests)
- **Change the schema in code.** Add a field with a default, rename a field or build a new index on an existing table. [Table definitions](#tables)
- **Use the engine from your language.** [Perry](https://github.com/PerryTS/perry) compiles the TypeScript source into a native library with a [C interface](include/emperordb.h) and a standalone server. The release includes the compiled binaries. [Language examples](#languages) · [Nine framework integrations](#orm-and-web-framework-plugins)

## How EmperorDB works

![In embedded mode a single application links the engine. With multiple clients a standalone EmperorDB server owns the same data folder.](docs/graphics/deployment.svg)

One process owns the writable folder. Embed the library to run reads and writes in that process. When more clients need the same data, close the embedded handle and start the server on the folder. The server handles local socket or authenticated TLS connections.

## Install

For Node.js, Bun, Deno and programs compiled by Perry, install the JavaScript package.

    npm install emperordb

On Node.js 26.1 or later, save this as `quick.mjs` and run `node --experimental-ffi quick.mjs`. Keep one writer per folder and make a backup before upgrading. File formats can change before 1.0.

```js
import { open } from "emperordb"

const db = open("data")
try {
  const settings = db.bucket("settings")
  settings.put("cover", "Night skies")
  db.commit()
  console.log(settings.getText("cover"))
} finally {
  db.close()
}
```

From an EmperorDB checkout, install the native library locally with Python 3 and curl. The installer checks the 0.3.0 SHA-256 before extraction. It can also use a downloaded archive with `--archive FILE`.

    python3 sdk/install.py && . ./out/native/env.sh

Source the environment file again in each new shell. Run `unset EMPERORDB` before switching back to npm so it loads its bundled library. [SDK installation and platform support](sdk) · [Development API](docs/guide.md)

For Rust, run `cargo add emperordb` and set `EMPERORDB_LIB_DIR` to the unpacked native library directory. The [crate](https://crates.io/crates/emperordb) links the static archive. [Choose a language](https://emperordb.dev/languages/) for the other packages.

For native SDKs or a shared database, download the [native library or standalone server](https://github.com/skelpo/EmperorDB/releases). The 0.3.0 binaries support macOS 15+ on Apple silicon and Linux x86-64 with glibc 2.34+ for the library and 2.35+ for the server. The library for Windows 10+ on x86-64 is available [from source](#building-the-library). **Before version 1.0 the file format may change.**

## A first look

![Ada wrote Night skies and Moonrise. The articles have 42 and 18 views. The settings bucket selects Night skies for the cover.](docs/graphics/records.svg)

A publishing app keeps authors and articles in tables and the front page selection in a bucket. Save this as `main.mjs` in a fresh project. Run it with `node --experimental-ffi main.mjs` on Node.js 26.1 or later, `bun main.mjs` or `deno run --allow-ffi --allow-env main.mjs`.

```js
import { open } from "emperordb"

const db = open("data")
const authors = db.table("authors", "id i64, name text")
const posts = db.table("posts",
  "id i64, title text, author i64, topic text, views i32; index topic, views desc")
const settings = db.bucket("settings")

if (!posts.count()) {
  db.transaction(() => {
    const author = authors.insert({ name: "Ada" })
    posts.insert({ title: "Night skies", author, topic: "Space", views: 42 })
    posts.insert({ title: "Moonrise", author, topic: "Space", views: 18 })
    settings.put("cover", "Night skies")
  })
  db.commit()
}

const top = posts.findOne({
  where: { topic: "Space" },
  order: "views desc",
  fields: ["title", "views"],
  with: { writer: authors.by("author", { fields: ["name"] }) }
})
console.log(top) // { title: "Night skies", views: 42, writer: { name: "Ada" } }
console.log(posts.group("topic", { articles: "count", views: "sum views" }))
// [{ topic: "Space", articles: 2, views: 60n }]
db.close()
```

### Serve the same folder

Keep the embedded database open while a single process owns it. When multiple workers need the data, close the embedded handle first. Start the server from the project directory and leave it running.

    emperordb-server data

In a second terminal, save the following as `client.mjs` in the same project and run `node client.mjs`. The client uses a local Unix socket. It reads the cover selected by the embedded transaction.

```js
import { connect } from "emperordb/client"

const db = await connect("data")
const settings = await db.bucket("settings")
console.log(await settings.getText("cover")) // Night skies
await db.close()
```

Server calls return promises. The server acknowledges writes after saving them. For other machines, use [authenticated TLS with a key per app](docs/server.md#let-an-app-in-over-the-network). One server owns the folder. See [safety and limits](#safety-and-limits) before deploying.

## ORM and web framework plugins

All nine [experimental integrations](integrations) support embedded and standalone EmperorDB. The embedded apps run in their usual runtimes and call the same Perry-compiled engine. The [separate Rust and Blood engine implementations](BENCHMARKS.md#the-engine-against-itself-in-rust-and-blood) are used only for comparison.

| Framework and setup | Embedded integration |
|---|---|
| [Express / TypeORM and Fastify / Sequelize](integrations) | Node.js loads the shared library from npm. The plugins use ORM models to define native tables. TypeORM can also keep its SQL queries and use the [cache provider](integrations#typeorm-query-cache). |
| [Payload](integrations/payload) and [Statamic](integrations/statamic) | Node.js and PHP call the shared library through FFI. Documents and entries live in native tables. |
| [Axum](integrations/axum), [Gin](integrations/gin) and [Blood HTTP](integrations/blood-http) | Axum uses the Rust SDK. Go and Blood link the same static library through a small C wrapper. The demos serve binary values from buckets. |
| [Django](integrations/django) and [WordPress](integrations/wordpress) | The storage adapter links the static library and stores database pages in a bucket. SQLite executes SQL. The WordPress drop-in supports a fresh site and has no import tool for existing sites. |

## Performance in applications

On one Apple M1 Max, ten concurrent clients completed 1,000 HTTP reads in **77.83 ms with Express** and **68.73 ms with Fastify** using embedded EmperorDB. The standalone server took 103.89 ms and 122.23 ms respectively. The same apps and models ran in both modes. [Interactive charts](https://emperordb.dev/#frameworks)

<details>
<summary>App server and database server · HTTP results at one and ten clients</summary>

**Median milliseconds for 1,000 HTTP requests** to read posts by slug. Each SQL path used its ORM query API. Both EmperorDB paths used the same models to open native tables. With a separate database process, EmperorDB used TLS and MySQL and PostgreSQL used plain TCP.

| App | Clients | MySQL | PostgreSQL | EmperorDB server | Embedded | Time saved by embedding |
|---|---:|---:|---:|---:|---:|---:|
| Express / TypeORM | 1 | 338.22 | 358.25 | 334.13 | 181.04 | 45.8% |
| Express / TypeORM | 10 | 123.58 | 120.36 | 103.89 | 77.83 | 25.1% |
| Fastify / Sequelize | 1 | 410.89 | 355.18 | 362.08 | 184.09 | 49.2% |
| Fastify / Sequelize | 10 | 157.47 | 186.79 | 122.23 | 68.73 | 43.8% |

At ten clients the **standalone** server took 15.9% less time than MySQL and 13.7% less than PostgreSQL in Express. In Fastify it saved 22.4% and 34.6% respectively. At one client PostgreSQL edged ahead in Fastify. With prepared SQL, both SQL servers beat standalone EmperorDB in Express at both client counts. [All 18 comparisons and p99 latency](integrations/servers/results.md).

</details>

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

- **Native tables.** Embedding saved 58.2% on the Payload list and 9.4% on the Statamic list. The Statamic URI lookup was slightly quicker through the EmperorDB server.
- **Durable writes.** Both modes wait for disk. The three bucket demos took about 5 ms per PUT in either mode. A Django counter update took about 20 ms through the page storage adapter.
- **Request lifetime.** WordPress opened the embedded database on each HTTP request. Its REST post lookup took 63.3% longer embedded. After startup, the PHP `get_post` call alone took 0.210 ms embedded and 0.295 ms through the server.

These tests ran on one busy Apple M1 Max on 31 December 2026. A separate process on the same host avoids the network latency of a second machine. Small differences can vary between runs. [Full results, p95 and reproduction steps](integrations/RESULTS.md) · [ORM and cache benchmarks](BENCHMARKS.md#nodejs-plugins) · [Native library comparisons](BENCHMARKS.md#the-library-against-sqlite-and-lmdb).

## Languages

[17 language guides](https://emperordb.dev/languages/) show the same durable write. Each uses the Perry-compiled engine. The file format is shared across languages for a given engine version.

| Language | Package | Start here |
|---|---|---|
| JavaScript and TypeScript | [npm](https://www.npmjs.com/package/emperordb) | [JavaScript](https://emperordb.dev/languages/javascript/) · [TypeScript](https://emperordb.dev/languages/typescript/) |
| Rust | [crates.io](https://crates.io/crates/emperordb) | [Cargo](sdk/rust) |
| Go | [Go module](sdk/go) | [cgo setup](https://emperordb.dev/languages/go/) |
| Python | [Local pip package](sdk/python) | [Context managers](https://emperordb.dev/languages/python/) |
| C and C++ | [C header](include/emperordb.h) · [C++20](sdk/cpp) | [C](https://emperordb.dev/languages/c/) · [C++ with RAII](https://emperordb.dev/languages/cpp/) |
| Blood | [Blood package](sdk/blood) | [Linear handles](https://emperordb.dev/languages/blood/) |
| C# | [.NET project](sdk/dotnet) | [Dispose and commit](https://emperordb.dev/languages/csharp/) |
| Java and Kotlin | [Shared JVM JAR](sdk/jvm) | [Java](https://emperordb.dev/languages/java/) · [Kotlin](https://emperordb.dev/languages/kotlin/) |
| Swift | [SwiftPM](sdk/swift) | [macOS](https://emperordb.dev/languages/swift/) |
| PHP | [Composer path package](sdk/php) | [PHP workers](https://emperordb.dev/languages/php/) |
| Dart | [Local package](sdk/dart) | [Desktop applications](https://emperordb.dev/languages/dart/) |
| Ruby | [Local gem](sdk/ruby) | [Ruby blocks](https://emperordb.dev/languages/ruby/) |
| Zig | [Zig module](sdk/zig) | [Allocators](https://emperordb.dev/languages/zig/) |
| LuaJIT | [Lua module](sdk/lua) | [Binary strings](https://emperordb.dev/languages/lua/) |

The new source packages are experimental embedded APIs. The [SDK directory](sdk) links to a record example and tests for each one. The [lower-level examples](examples) also show how to call the C interface directly. For several processes, see [server clients](docs/server.md#other-languages).

### Rust SDK

Download the [native library](https://github.com/skelpo/EmperorDB/releases/tag/v0.3.0) for your target and point Cargo at the folder containing `libemperordb.a`. The SDK links the Perry-compiled engine into your binary.

```sh
export EMPERORDB_LIB_DIR=/absolute/path/to/extracted-library
cargo add emperordb
```

```rust
use emperordb::{Database, Result};

fn main() -> Result<()> {
    let db = Database::open("data")?;
    let settings = db.bucket("settings")?;

    settings.put("cover", "Night skies")?;
    db.commit()
}
```

The [SDK guide](sdk/rust) covers typed fields, transactions, indexed queries and grouped totals. See the [complete Rust example](examples/rust/main.rs) and [Axum integration](integrations/axum).

## Building the library

This needs [Perry](https://github.com/PerryTS/perry), for now as a [nightly build](https://github.com/PerryTS/perry/releases) of 29 December 2026 or later: version 0.5.1665 cannot compile the engine yet. A program that only uses the library does not need Perry.

    npm ci --ignore-scripts
    npm run build:native
    PERRY=perry lib/build.sh out/lib      # libemperordb.dylib or .so, libemperordb.a, emperordb.h
    PERRY=perry examples/run.sh out/lib   # the examples, in all languages this computer has

    # then, for example
    cc main.c -Iout/lib -Lout/lib -lemperordb -o main

On Windows the scripts run in the bash of [Git for Windows](https://gitforwindows.org), and need Node.js, Python, the Visual Studio Build Tools and [LLVM](https://llvm.org), whose clang stands in for `cc`. Perry must have [C libraries](https://github.com/PerryTS/perry/pull/19141) and [threads](https://github.com/PerryTS/perry/pull/19140) for Windows, which are newer than the nightly build above. The library is `emperordb.dll`; a C program links `emperordb.dll.lib` to use it, or `emperordb.lib` to have it inside.

On x86-64 it needs a processor with AVX2 (x86-64-v3); `MARCH=x86-64-v2 lib/build.sh …` builds for older ones. `vendor/perry-native` is a copy of `@perryts/native` with some calls of the system that its version on npm does not have yet.

## Tables

    id i64, slug text, title text, views i32 = 0, note text null; unique slug; index views desc, slug

The first field is the id. If you omit it, the engine adds one to the highest existing id. The kinds are `bool`, `i32`, `i64`, `text` and `bytes`. A field must have a value unless it says `null` or has one of its own after `=`.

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

![One transaction groups the changes. Commit waits for the log to reach disk. Once it succeeds the app can confirm the write.](docs/graphics/commit.svg)

After a crash, the engine recovers from the checkpoint and complete log groups. A checksum on each page helps detect damage. See [the file format and recovery sequence](FORMATS.md).

- `commit` waits for the disk itself (`F_FULLFSYNC` on macOS, `fdatasync` on Linux, `FlushFileBuffers` on Windows). Many changes for one commit are much faster than a commit for each.
- Changes between `begin` and `end` (`transaction` in JavaScript) are one: after a crash all of them are there or none. One such group can change about half of the memory that the database may use (32 MB, unless you give it more). With more than 512 KB of changes it is saved at its end already, without waiting for `commit`. A commit can cover any number of groups.
- One process can have a database open for changes; a second gets `IN_USE`. Many can read one that nobody changes (`EMPEROR_ONLY_READ`).
- One thread at a time may use a database. With several threads, put a lock around it.
- `commit` blocks the thread for some milliseconds. `await db.saved()` does not, and all who wait share one sync.
- Keys up to 1,024 bytes, values and texts up to 16 MB, 1,000 trees in one database: a bucket is one, and so is a table and each of its indexes.
- Every page has a checksum. Damage is reported as `DAMAGED`, never given out as data or as "not found", and no new database is ever made over a damaged one. Files are not encrypted.
- `emperor_backup` copies a database that is open, and checks every page. If several programs copy into one folder at once, one gets it and the others `IN_USE` or `EXISTS`. Do not copy the files of an open one yourself.
- The engine has no SQL interface, replication or full-text search.

## Tests

Run `sdk/test.sh out/lib` for the SDKs or append individual names such as `python go cpp`. Each experimental binding runs on both an empty folder and 1,001 existing records, builds the index, rolls back a failed write and creates a backup. Python reopens both copies to check the stored record and aggregate. Run `node site/check-samples.mjs out/lib` for the executable language guides. [Toolchains and setup](sdk)

`PERRY=perry DATA=<empty folder> test/all.sh` runs everything as compiled programs in a few minutes, and `test/all.sh long` the long version. It passes on macOS (M1), Linux (x86-64) and Windows 11 (x86-64).

- **Real kills:** a process that writes is killed again and again, 30,000 times in the long version; every confirmed change must be there.
- **Power failures** on a simulated disk that loses, reorders and tears what was not synced yet, at every step of a commit, a checkpoint, a backup or a change of a table.
- **Memory:** the library with every buffer at the edge of forbidden memory (`test/lib-guard.sh`).
- **Damage:** flipped, cut and mixed-up files must be noticed.
- **Random work** against a simple model, and a disk that fails or is full.
- **Twins:** the engines in TypeScript, Rust and Blood must write the same files, byte for byte.
- **Planted mistakes:** `node test/plant.ts <test>` puts some hundred mistakes into the engine, one at a time; the tests must catch each.

For a clean checkout use Node.js 26 and run `npm ci --ignore-scripts`, `npm test`, `npm run test:tree` and `npm run check`. These build the vendored bindings automatically. Run the disk simulator with `test/sim.sh out/sim && (cd out/sim && node test/crash.ts)`.

## What is where

- `src/`: the engine, in TypeScript that Perry compiles to native code and that also runs in Node.js. [`FORMATS.md`](FORMATS.md) describes the files.
- `docs/guide.md`: how to use it, step by step. `site/build.mjs` makes the website from it, the examples and the benchmarks.
- `lib/`, `include/`, `js/`: the C library, its header, and the interface for JavaScript. `lib/pack.sh` makes the archives of a release.
- `server/` contains the standalone server and [wire protocol](server/PROTOCOL.md).
- `integrations/` contains the [framework adapters and benchmarks](integrations).
- `tools/emperor.ts`: `emperor check <folder>` reads a whole database and says whether it is sound; `emperor backup <folder> <to>` copies one.
- `sdk/` contains the native SDKs, their installation guides and the cross-language test runner.
- `rust/`, `blood/`: the same engine in Rust and in [Blood](https://blood-lang.org/), only to compare speed and files.
- `app/`, `rust-app/`: a small CMS over HTTP on several databases, to compare them by a whole app; see [`app/README.md`](app/README.md).
- `bench/`: the other measurements.

## Licence

MIT, see [`LICENSE`](LICENSE).
