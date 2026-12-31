# EmperorDB

**[emperordb.dev](https://emperordb.dev)** · [Guide](docs/guide.md) · [Examples](examples) · [Benchmarks](BENCHMARKS.md)

An embedded database: a library in your program and a folder on the disk. It needs no server, but [has one](docs/server.md) for when several programs share a database. It has tables with indexes, and buckets of keys and values. The engine is written in TypeScript and compiled to a small native library (about 135 KB) by [Perry](https://github.com/PerryTS/perry), so it can be used from every language that can call C.

- **Safe.** When `commit` returns, the changes survive a crash and a power failure. [How that is tested](#tests).
- **Fast.** Level with the same engine in Rust, and in most steps faster than SQLite and LMDB. [All measurements](BENCHMARKS.md), also those where others are ahead.
- **Simple.** A table is described in one line of text. Change the line, and the table changes with it.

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

[Source and setup](integrations) · [Framework benchmarks](https://emperordb.dev/benchmarks/frameworks/) · [Reproduce the measurements](BENCHMARKS.md#app-server-and-database-server)

All nine experimental integrations can run **embedded** or connect to the [standalone server](docs/server.md). In embedded mode each app calls the native library that Perry builds from the TypeScript engine. Use the server when several processes need to share a database.

- [Express and Fastify](integrations) use TypeORM or Sequelize models to define native tables. TypeORM can also keep its SQL queries and use EmperorDB as a cache.
- [Statamic and Payload](integrations/CMS.md) store entries and documents in native tables.
- [Axum, Gin and Blood](integrations/HTTP.md) serve binary values from buckets.
- [Django](integrations/django) and [WordPress](integrations/wordpress) run SQL in SQLite and store database pages in EmperorDB.

**Time for 1,000 HTTP reads with ten concurrent clients**, in milliseconds. Each app looked up posts by slug. The app and database servers ran in separate processes on one busy Apple M1 Max. EmperorDB used TLS and the SQL servers used plain TCP.

| App | MySQL | PostgreSQL | EmperorDB server | EmperorDB embedded |
|---|---:|---:|---:|---:|
| Express / TypeORM | 123.58 | 120.36 | 103.89 | **77.83** |
| Fastify / Sequelize | 157.47 | 186.79 | 122.23 | **68.73** |

Embedding saved **25.1%** of elapsed time in Express and **43.8%** in Fastify compared with the EmperorDB server. Results depend on how long the app keeps the database open. Payload read ten articles in 0.130 ms embedded versus 0.312 ms through the server. WordPress opened the database on each REST request and took 39.632 ms embedded versus 24.263 ms through the server for one post. [Read and write results for all nine frameworks](integrations/RESULTS.md).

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
