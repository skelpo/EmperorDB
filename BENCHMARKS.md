# Benchmarks

Measured on 30 December 2026, except for the framework and plugin tests. All but the Linux, framework and plugin tests are from a quiet Apple M1 (Mac mini, 8 GB, macOS 26.5). Each number is the median of several rounds in which the programs take turns. Every commit is on the disk before it counts, for every database: with `F_FULLFSYNC` on macOS, which costs about 4 ms and is what makes a single save slow. Without it, commits look a hundred times faster and can be lost.

Your data, your disk and your program will give other numbers. All of this can be run again; the commands are below each table.

For an app with its own database server, see [Express and Fastify](#app-server-and-database-server). For the cost of embedding the same engine, see [framework reads and writes](#framework-reads-and-writes).

## A whole app

A small CMS over HTTP: pages with their relations, menus, sorted lists, drafts, saves with a revision for each. 9,000 pages (3,000 in three languages), 32 connections, 256 MB of memory for each database. The routes, checks and JSON are the same, and so are the bytes of the answers. MySQL 8.4.10 and Postgres 18.7 are used through their usual Node.js clients, SQLite through `node:sqlite`.

Requests per second, and how long 99 % of them took at most:

| | Only reads | 5 % saves | 50 % saves |
|---|---|---|---|
| **EmperorDB**, TypeScript, `node:http` | 21,400 · 1.8 ms | 13,100 · 11 ms | 4,570 · 18 ms |
| **EmperorDB**, TypeScript, small HTTP server | 48,800 · 0.8 ms | 13,600 · 12 ms | 5,010 · 18 ms |
| The same engine and app in Rust | 44,700 · 0.9 ms | 13,900 · 11 ms | 5,470 · 17 ms |
| MySQL | 3,730 · 15 ms | 3,350 · 38 ms | 1,510 · 151 ms |
| SQLite | 3,400 · 19 ms | 1,880 · 48 ms | 240 · 257 ms |
| Postgres | 1,490 · 60 ms | 1,490 · 62 ms | 1,930 · 41 ms |

What to know about it:

- **The first line is the one to compare with the other databases:** an ordinary app with `node:http`. Part of its lead is not the database. EmperorDB runs inside the app, and with it the app is compiled by Perry and writes its answers straight from the pages as bytes; the others run in Node.js and make objects first. That is what an embedded database makes possible, but a cache in front of the others would narrow it too.
- MySQL and Postgres run in processes of their own and use more than one core. EmperorDB answers all requests on one thread.
- We did not tune the others beyond memory and safe commits. On macOS, MySQL needs a small library to really wait for the disk (`app/fullsync.c`).
- SQLite commits every save by itself here, which is how this app uses it. EmperorDB, MySQL and Postgres let saves that come at the same time share one.
- The second and third line compare the languages. The small HTTP server is a benchmark, not a server for the internet.

Memory of the app's process at most, with 256 MB for the database: 378 MB with `node:http`, 365 with the small server, 298 in Rust, 286 with SQLite. MySQL and Postgres have theirs in processes of their own, which we did not measure.

Files after filling: EmperorDB 423 MB, MySQL 755, SQLite 338, Postgres 268.

    PERRY=perry DATA=<folder> DB=<folder with bin-mysql and bin-postgres> app/bench.sh 3000 2 10 3 lean emperor rust sqlite mysql postgres

## Node.js plugins

How much time does a Node.js app save when it reuses its model definitions and switches from ORM queries on SQLite to native EmperorDB tables? On 31 December 2026 we measured the [plugins](https://github.com/skelpo/EmperorDB/tree/main/integrations) on an Apple M1 Max with macOS 27.2.1 and Node.js 26.5.1.

**Milliseconds for 1,000 reads**, median of nine rounds. Savings are relative to the ORM on SQLite. The HTTP rows include the round trip, routing, lookup by slug, JSON and reading the response body.

| Workload | ORM + SQLite | Prepared SQLite | EmperorDB | ms saved | Time saved |
|---|---|---|---|---|---|
| TypeORM by slug | 87.19 | 7.43 | 6.11 | 81.07 | 93.0% |
| TypeORM list 10 | 101.72 | 21.16 | 27.41 | 74.31 | 73.1% |
| Express HTTP + TypeORM | 203.39 | 121.26 | 113.52 | 89.87 | 44.2% |
| Sequelize by slug | 152.73 | 7.07 | 4.77 | 147.96 | 96.9% |
| Sequelize list 10 | 177.76 | 20.86 | 27.23 | 150.53 | 84.7% |
| Fastify HTTP + Sequelize | 289.32 | 109.34 | 97.43 | 191.89 | 66.3% |

Most of the difference comes from changing the access path. TypeORM 0.3.31 and Sequelize 6.37.8 use the asynchronous sqlite3 6.0.1 driver (SQLite 3.52.0). The native adapters use the same models to open EmperorDB 0.1.0 tables and read them directly. The middle column uses synchronous prepared statements in node:sqlite (SQLite 3.53.3). **Prepared SQLite was faster for both ten-row lists.** The two native adapters use the same table operations, so small differences between those runs are noise.

The files contain the same 10,000 posts with a unique slug and an index on author and slug. The list returns the first ten posts of an author in slug order. The program checks every answer against the seed data outside the timer. It warms each path with 200 reads and rotates the order each round. Express 5.3.0 and Fastify 5.12.10 each serve one loopback request at a time with the client in the same process. This measures warm reads. It excludes setup, writes, commits and concurrent traffic.

### Keeping the TypeORM queries

The same TypeORM repository query lists ten posts, cycling through 20 authors. The caches are filled before timing and every cached read is a hit. For 1,000 reads, the uncached query took **96.90 ms**, TypeORM's built-in SQLite cache took **83.49 ms** and the EmperorDB cache took **27.42 ms**. That saved **69.48 ms (71.7%)** versus uncached reads. A lower hit rate and frequent invalidations will change that result.

    cd integrations
    npm ci
    npm run bench -- 9 1000

## App server and database server

The [server benchmark](https://github.com/skelpo/EmperorDB/tree/main/integrations/servers) uses the standalone EmperorDB 0.3.0 binary, MySQL and PostgreSQL in separate processes. For the embedded run the Node app opens its own copy of the same data. Each operation reads the same post by slug over HTTP. The server connection uses TLS for EmperorDB and plain TCP for SQL.

Median milliseconds per 1,000 HTTP reads over four rounds on an Apple M1 Max, 31 December 2026. All processes ran on the same busy machine. The last column compares embedded to standalone EmperorDB. A separate network host would change the results.

| Workload | Clients | Standalone TLS | Embedded | MySQL | PostgreSQL | Embedded time saved |
|---|---|---|---|---|---|---|
| Express / TypeORM | 1 | 334.13 | 181.04 | 338.22 | 358.25 | +45.8% |
| Express / TypeORM | 10 | 103.89 | 77.83 | 123.58 | 120.36 | +25.1% |
| Fastify / Sequelize | 1 | 362.08 | 184.09 | 410.89 | 355.18 | +49.2% |
| Fastify / Sequelize | 10 | 122.23 | 68.73 | 157.47 | 186.79 | +43.8% |

With ten clients, embedding saved 26.06 ms per 1,000 reads in Express and 53.50 ms in Fastify. The standalone server also finished ahead of both SQL servers in those two runs. At one client, PostgreSQL finished 6.90 ms ahead of standalone EmperorDB in Fastify. Prepared SQL was faster than standalone EmperorDB for both single-client database lookups.

[Full Node.js measurements](https://github.com/skelpo/EmperorDB/blob/main/integrations/servers/results.md) include the prepared SQL controls and p99 latency. [Framework measurements](https://github.com/skelpo/EmperorDB/blob/main/integrations/RESULTS.md) cover Statamic, Payload, Axum, Gin, Blood, Django and WordPress, including writes.

    cd integrations
    npm ci
    EMPEROR_SERVER=/path/to/emperordb-server npm run bench:servers -- 4 1000 1,10

## Framework reads and writes

Every embedded test here and in the preceding section uses the native library [built by Perry](https://github.com/skelpo/EmperorDB/blob/main/lib/build.sh) from the TypeScript engine. The standalone executable runs the same engine in another process. The application connects over a Unix socket in the tests below. These local runs on 31 December 2026 shared a busy Apple M1 Max. Small differences can change between runs.

**Median milliseconds per operation**, including framework work. Compare across each row. Savings use the standalone time as the baseline. A negative value means embedding took longer.

| Operation | Standalone | Embedded | Time saved |
|---|---|---|---|
| Statamic, list 10 articles | 1.790 | 1.621 | +9.4% |
| Payload, list 10 articles | 0.312 | 0.130 | +58.2% |
| Axum, HTTP GET 1 KiB | 0.149 | 0.133 | +10.5% |
| Gin, HTTP GET 1 KiB | 0.169 | 0.116 | +31.6% |
| Blood, HTTP GET 1 KiB | 0.116 | 0.093 | +19.8% |
| Django, list 20 rows | 0.209 | 0.166 | +20.9% |
| WordPress, REST GET one post | 24.263 | 39.632 | -63.3% |

**Keeping the database open matters.** WordPress opened the embedded database on each HTTP request. With WordPress already loaded, the median `get_post` call fell from 0.295 to 0.210 ms. Both WordPress and Django use SQLite to execute SQL and EmperorDB to store the database pages.

**Writes still wait for disk.** Payload edits took 5.977 ms through the server and 5.910 ms embedded. Axum, Gin and Blood each took about 5 ms for a durable 1 KiB PUT in either mode.

[All nine frameworks, including p95 latency, SQL comparisons and reproduction instructions](https://github.com/skelpo/EmperorDB/blob/main/integrations/RESULTS.md).

## The library against SQLite and LMDB

All in C, in one process, through the C interfaces, with 256 MB of memory; LMDB maps its file instead. SQLite 3.51.1 with a WAL and pages of 16 KB, with which it was faster here than with its usual 4 KB; LMDB 0.9.33.

A table of 500,000 rows with a unique index and one more. Microseconds for each row or question:

| | EmperorDB | SQLite |
|---|---|---|
| Insert, 1,000 for a commit | **9.0** | 13.6 |
| Read by id | **0.48** | 0.74 |
| Read by a unique text | **1.0** | 1.4 |
| The 20 rows from a value on, by an index | **10.6** | 14.1 |
| Walk all rows, for each | **0.035** | 0.067 |
| Update an indexed number, 1,000 for a commit | **9.1** | 55 |
| Delete, 1,000 for a commit | **5.7** | 32 |
| Insert, a commit for each | 3,960 | 4,060 |
| Files at the end | 261 MB | **150 MB** |
| Most memory of the process | 199 MB | 203 MB |

A million keys of 16 bytes in no order, with values of 100. Microseconds for each:

| | EmperorDB | LMDB | SQLite |
|---|---|---|---|
| Write, 4,096 for a commit | **2.8** | 16.8 | 27.9 |
| Read | **0.47** | 0.77 | 0.94 |
| Walk, for each | **0.022** | 0.024 | 0.046 |
| Write, 64 for a commit | **80** | 241 | 141 |
| Write, a commit for each | 4,610 | 7,930 | **3,980** |
| Most memory of the process | 186 MB | 359 MB | 188 MB |

- SQLite understands SQL and does much more than EmperorDB; it has to read its prepared statement at every step. LMDB lets several processes and threads read while one writes. EmperorDB does neither.
- The memory of LMDB is mostly its mapped file, which the system can take back at any time.
- LMDB and SQLite hand out the address of a value, EmperorDB copies it.
- SQLite's files are smaller, and its single commits of one small value are a little faster.
- LMDB writes a commit in two steps that both wait for the disk, and has no log. That is why it takes twice as long there and is so simple.

    PERRY=perry lib/build.sh out/lib
    bench/others.sh out/lib <LMDB>/libraries/liblmdb <SQLite amalgamation> <folder> 5

## Languages

These measurements use the programs in [bench/languages](https://github.com/skelpo/EmperorDB/tree/main/bench/languages). They predate the new [language SDKs](https://emperordb.dev/languages/). The Rust program here uses direct native calls. The separate Rust and Blood implementations below are comparison engines. The SDKs use the Perry build.

What the way into the library costs: the same work in every language, 200,000 rows in groups of 1,000, then 300,000 rows by id, then all rows in the order of an index. From each row the program takes a text, as a string of the language, and a number. Nanoseconds per row:

| | Insert | Read by id | Walk an index | Most memory |
|---|---|---|---|---|
| Zig | 2,450 | 321 | 298 | 38 MB |
| C | 2,430 | 322 | 311 | 38 MB |
| C++ | 2,500 | 355 | 327 | 38 MB |
| Rust | 2,460 | 354 | 335 | 38 MB |
| Swift | 2,580 | 368 | 350 | 38 MB |
| C# (.NET 10) | 2,430 | 384 | 364 | 88 MB |
| Kotlin | 2,320 | 418 | 397 | 108 MB |
| Lua (LuaJIT) | 2,390 | 433 | 398 | 39 MB |
| Java 26 | 2,340 | 433 | 413 | 173 MB |
| Dart 3.14 | 2,560 | 467 | 454 | 227 MB |
| Go | 2,650 | 646 | 624 | 50 MB |
| TypeScript with Perry | 2,490 | 650 | 641 | 85 MB |
| JavaScript, Deno | 2,760 | 835 | 845 | 130 MB |
| PHP 8.2 | 2,740 | 973 | 913 | 70 MB |
| JavaScript, Bun | 2,620 | 1,320 | 1,310 | 144 MB |
| JavaScript, Node.js 26 | 3,170 | 2,350 | 2,170 | 124 MB |
| Python 3.9 | 4,480 | 2,430 | 2,240 | 46 MB |
| Ruby 2.6 | 8,610 | 5,290 | 5,300 | 66 MB |

- With JavaScript a row is an object with all its fields; the others take only the two they need.
- The memory is that of the whole process, with the runtime of the language. The database may use 256 MB but only takes what it needs, here about 35.
- The Java and Kotlin programs keep their method handles in constants; the examples are shorter and slower.

    bench/languages/run.sh out/lib <empty folder> <folder> 5

## The engine against itself in Rust and Blood

The engine exists three times, line for line: in TypeScript compiled by Perry, in Rust, and in [Blood](https://blood-lang.org/). All three write the same files, byte for byte, which is checked in every run. A million rows with keys of 16 and values of 100 bytes, called directly:

| Nanoseconds per row | TypeScript | Rust | Blood | TypeScript / Rust |
|---|---|---|---|---|
| Read, all in memory | 448 | 456 | 476 | 0.98 |
| Walk, all in memory | 8.5 | 8.4 | 8.7 | 1.01 |
| Read, 32 MB of memory | 4,118 | 4,121 | 4,130 | 1.00 |
| Walk, 32 MB of memory | 53.9 | 53.8 | 53.8 | 1.00 |
| Write, a commit for each | 3,963,000 | 3,963,000 | 3,948,000 | 1.00 |
| Write, 64 for a commit, processor time | 31,400 | 30,600 | 30,400 | 1.03 |
| Write without waiting for the disk, processor time | 8,430 | 8,510 | 9,270 | 0.99 |
| The same, 64 for a commit | 7,780 | 7,760 | 7,830 | 1.00 |

Differences of 2 or 3 % come and go between runs. For writes in groups the time on the clock depends mostly on what the disk is doing at that moment, so the table has the time of the processor.

    PERRY=perry DATA=<folder> BLOOD=blood bench/twins.sh 9

## On Linux

The same programs on a server with an AMD EPYC 7443P, Ubuntu 24.04, Linux 6.14, pinned to four cores. The programs ran with low priority on a server that was otherwise quiet.

### Files in memory

**All files were in `/dev/shm` here, so no commit waited for a disk.** That shows what the code costs, not what saves cost on your disk; for that see the next part.

| Whole app, only reads | Requests per second | 99 % took at most | Memory of the app |
|---|---|---|---|
| **EmperorDB**, TypeScript, `node:http` | 6,370 | 5.6 ms | 224 MB |
| **EmperorDB**, TypeScript, small HTTP server | 21,700 | 3.2 ms | 211 MB |
| The same engine and app in Rust | 19,300 | 2.5 ms | 189 MB |
| MySQL | 1,680 | 32 ms | 218 MB |
| SQLite | 1,610 | 37 ms | 255 MB |
| Postgres | 690 | 98 ms | 201 MB |

The memory of MySQL and Postgres themselves is not in it.

| Microseconds for each | EmperorDB | LMDB | SQLite |
|---|---|---|---|
| Key and value: write, 4,096 for a commit | **2.0** | 2.6 | 9.9 |
| Read | **0.55** | 0.69 | 1.28 |
| Walk | 0.044 | **0.041** | 0.10 |
| Write, 64 for a commit | 6.4 | **4.5** | 17.8 |
| Write, a commit for each | **3.1** | 14.9 | 15.8 |
| Table: insert, 1,000 for a commit | **2.2** | | 4.2 |
| Read by id | **0.53** | | 0.77 |
| Read by a unique text | **1.2** | | 1.8 |
| The 20 rows from a value on, by an index | **11.7** | | 14.6 |
| Walk all rows | **0.081** | | 0.10 |
| Update an indexed number | **8.4** | | 20.4 |
| Delete | **2.2** | | 7.6 |
| Insert, a commit for each, 30,000 times | **6.9** | | 28 |
| Insert, a commit for each, the first 200 after the deletes | 132 | | **23** |

The last two lines belong together. After large changes EmperorDB brings its pages to their places bit by bit, and the next commits do a part of that work each. The first 200 pay for it, later ones do not. The 30,000 come from a run of their own (`SINGLE=30000`), without the server being kept quiet.

| Nanoseconds per row | Insert | Read by id | Walk an index | Most memory |
|---|---|---|---|---|
| Zig | 1,450 | 347 | 347 | 38 MB |
| C | 1,560 | 351 | 353 | 37 MB |
| C++ | 1,510 | 369 | 377 | 40 MB |
| Rust | 1,530 | 382 | 395 | 38 MB |
| Swift | 1,780 | 411 | 412 | 44 MB |
| C# (.NET 10) | 1,880 | 409 | 442 | 89 MB |
| Kotlin | 2,080 | 504 | 484 | 120 MB |
| Lua (LuaJIT) | 1,700 | 519 | 524 | 39 MB |
| Java 26 | 2,080 | 567 | 526 | 229 MB |
| Dart 3.14 | 2,300 | 581 | 581 | 224 MB |
| Go | 1,960 | 815 | 820 | 45 MB |
| TypeScript with Perry | 2,110 | 910 | 917 | 84 MB |
| JavaScript, Bun | 2,040 | 960 | 1,000 | 86 MB |
| JavaScript, Deno | 3,300 | 1,240 | 1,340 | 112 MB |
| PHP 8.3 | 2,730 | 1,610 | 1,590 | 53 MB |
| Python 3.12 | 5,940 | 4,210 | 4,000 | 47 MB |
| JavaScript, Node.js 26 | 6,220 | 4,140 | 4,660 | 123 MB |
| Ruby 3.2 | 11,520 | 7,550 | 7,570 | 58 MB |

The engines in TypeScript and in Rust, called directly, are within 3 % of each other in every step, reading and writing.

    REST=0 MODES=read PERRY=perry DATA=/dev/shm/bench app/bench.sh 3000 2 8 3 lean emperor rust sqlite mysql postgres
    REST=0 PERRY=perry DATA=/dev/shm/bench bench/twins.sh 5
    REST=0 bench/others.sh out/lib <LMDB>/libraries/liblmdb <SQLite amalgamation> /dev/shm/bench 3

### Files on the disk

Two older NVMe disks for desktop computers (Toshiba KXG60ZNV256G) as a RAID 1 with ext4. A commit waits for `fdatasync`, which takes about 4 ms there.

| Whole app | 5 % saves | 50 % saves |
|---|---|---|
| **EmperorDB**, TypeScript, `node:http` | 3,420 · 47 ms | 2,610 · 36 ms |
| **EmperorDB**, TypeScript, small HTTP server | 6,060 · 44 ms | 4,280 · 25 ms |
| The same engine and app in Rust | 5,210 · 45 ms | 4,240 · 44 ms |
| MySQL | 1,850 · 47 ms | 1,550 · 54 ms |
| Postgres | 740 · 125 ms | 870 · 93 ms |
| SQLite | 710 · 151 ms | 530 · 97 ms |

Requests per second, and how long 99 % of them took at most. These disks are uneven: the small HTTP server had 4,350, 6,060 and 9,340 requests per second in its three rounds with 5 % saves, and SQLite had 530, 530 and 130 with 50 %. So only large differences mean something here, and the second and third line are the same.

| Microseconds for each | EmperorDB | LMDB | SQLite |
|---|---|---|---|
| Key and value: write, 4,096 for a commit | **3.2** | 14.4 | 69.9 |
| Write, 64 for a commit | **54** | 112 | 199 |
| Write, a commit for each | 3,900 | 12,000 | **3,640** |
| Table: insert, 1,000 for a commit | **6.9** | | 14.3 |
| Update an indexed number, 1,000 for a commit | **25** | | 102 |
| Delete, 1,000 for a commit | **8.2** | | 40 |
| Insert, a commit for each | **720** | | 2,410 |

Reading is as fast as with files in memory, because the data fits into the 256 MB. The time for a single commit differs a lot between the last line and the second: these disks answer much faster at some times than at others.

    MODES="mixed editor" REST=10 PERRY=perry DATA=<folder> DB=<folder with bin-mysql and bin-postgres> app/bench.sh 3000 2 8 3 lean emperor rust sqlite mysql postgres
    REST=10 bench/others.sh out/lib <LMDB>/libraries/liblmdb <SQLite amalgamation> <folder> 3

## How to measure this fairly

What went wrong for us on the way, in case you repeat it:

- **A run that writes much slows down the next one,** because the disk goes on working. Without a pause of 15 seconds between them, whoever ran after another heavy writer looked 25 % slower.
- **Each round needs a fresh copy of the data,** or those that save faster work on more data.
- **A load program in Node.js is the limit** for the fastest servers. `app/load.c` is not.
- **`fsync` on macOS does not wait for the disk.** A database that uses only that wins every comparison of commits, and can lose them.
