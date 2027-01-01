# Changes

## Language packages for engine 0.3.0

- [EmperorDB for Rust 0.1.0](https://crates.io/crates/emperordb) is available on crates.io. The embedded Axum adapter now uses the safe Rust API.
- [Twelve experimental source packages](sdk) add native access from Go, Python, C++, Blood, C#, Java and Kotlin, Swift, PHP, Dart, Ruby, Zig and LuaJIT. Java and Kotlin share a JAR. All use the Perry-built engine.
- The [language guides](https://emperordb.dev/languages/) include runnable examples. The SDK suite verifies shared data, indexed reads, rollback, totals, background saves and backups.

## Not released yet

- **A long query no longer keeps the others waiting** on the server. It goes on in small steps, and its answer is from one moment, also when others change rows meanwhile.
- **Long texts no longer slow down the rest of a row.** From 512 bytes on they are stored beside it as soon as the row has more than 1 KB. Looking through a table with such texts, and changing another field, takes a fraction of the time; reading a whole row takes slightly longer. Databases of earlier versions open as they are, and each row moves when it is next changed.
- **Best sellers and low stock.** `group` can sort by its totals (`order: "sold desc"`), leave out groups (`having: { free: { "<=": 5 } }`) and take one sum off another (`"sum onHand - reserved"`). In C: `emperor_group_order` and `emperor_group_having`. Through the server too, if the server is this version or later.
- **Searches such as `find({ where: { email } })` take half the time**, because the plan and the query are kept for the next one.
- **Large results come 2 to 6 times faster into JavaScript**, because many rows come with one call to the library. In C: `emperor_query_rows`.
- C: after a sum that is too large, `emperor_query_clear` makes the query usable again.
- Windows 10 and later on x86-64: `emperordb.dll` for all languages, and a static library. Names of folders are UTF-8 there too, and can be longer than 260 characters. A network share is refused, because Windows cannot sync a folder there. The server does not run on Windows yet.

## 0.3.0

The files are the same, but 0.2 cannot check a database that has values over 256 KB.

- **Standalone queries.** The server and JavaScript client now support `find`, `findOne`, filtered `count`, `sum`, `group`, related rows and `how`. The client can wait for pending writes with `saved()`. Requests can carry up to 128 MiB.
- **Large transactions.** One transaction can change about half of the memory of the database. Until now 512 KB of changes were the most.
- **Saving without blocking.** `await db.saved()` lets the program go on while the disk works, and all who wait share one sync. In C: `emperor_save_start` and `emperor_save_done`.
- **Reading rows is faster in JavaScript**: the library gives a whole row with one call, and nothing is prepared that only an error needs. In C: `emperor_get_row`.
- **Questions.** `find`, `findOne`, `count`, `sum` and `group` in JavaScript: conditions on any field, joined by `any` and `all`, lists, ranges, parts of texts, an order, `limit` and `skip`, and totals for each group. The engine does the work, so rows that do not fit cost no call. In C: `emperor_match_…`, `emperor_query_order`, `emperor_query_limit`, `emperor_query_count` and `emperor_group_by`.
- **The same interface in programs compiled by Perry.** `import { open } from "emperordb"` works there too, with the engine as a part of the program.
- **Rows of other tables.** `with: { customer: customers.by("customerId"), lines: lines.of("orderId") }` does what a join does in SQL.
- **Large values.** Values and texts can have up to 16 MB, until now 256 KB.

## 0.2.0

The files are the same: a database of 0.1 opens as it is.

- **A server.** `emperordb-server <folder>` lets several programs use one database: on the same machine without a password, and over the network with a key for each app, always encrypted. [How to use it](https://emperordb.dev/server/).
- `emperordb/client` is its client for JavaScript, with the same calls as the embedded database, each with `await`.

## 0.1.1

This version fixes ways to lose data in 0.1.0. Please update. The files are the same: a database of 0.1.0 opens as it is.

**Data that could be lost**

- A damaged database or backup could be taken for a new folder, and `open` then made an empty database over it. Now it is reported as damaged and nothing is written.
- When the power failed while a database was being repaired after a crash, and again during the next repair, the database could end up damaged.
- A schema change that was refused could still drop or rename columns. Now it happens completely or not at all, also in a crash.
- Several backups into the same folder at the same time could destroy each other. The folder is locked from the first look to the end now.
- A new folder could be missing after a power failure, and on Linux the names of new files too. Both are synced now.

**Wrong answers**

- A value that could not be read was given as `null`, as if it was not there. Now it is an error. In C, `emperor_get`, `emperor_scan_value` and `emperor_get_text` return -2 for it.
- Any file that could not be opened counted as "there is no database".

**JavaScript**

- An `async` function given to `transaction` is refused before it runs. If the function returns a promise in another way, the database takes no changes until that promise has ended.
- Ids and values in queries that JavaScript has rounded are refused. Above 2^53 they must be a `bigint`. An id given as a string is refused too.
- Texts come back exactly as they were saved, also when they begin with U+FEFF. Bytes that are no UTF-8 are an error.
- `update` works when the id field is not called `id`.

If version 0.1.0 was interrupted the very first time it opened a folder, that folder is now reported as damaged: from the files alone nobody can tell it from a database that lost something. Keep a copy unless you are sure that nothing was ever saved in it.

## 0.1.0

The first version.
