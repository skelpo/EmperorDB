# EmperorDB guide

**Development branch.** See the [released guide](https://emperordb.dev/docs/), [SDK status](status.md) and [restore procedure](recovery.md).

EmperorDB is a database that runs inside your program. There is no server to install or to start. You open a folder, and that folder is the database. When several programs need the same data at the same time, use the [server](https://github.com/skelpo/EmperorDB/blob/main/docs/server.md).

It stores data in two ways:

- **Tables** have rows with named fields and indexes, like a table in SQL.
- **Buckets** have keys and values, like a map that is saved on the disk.

The examples in this guide use JavaScript. The [language guides](https://emperordb.dev/languages/) show the same database from 17 languages. For a lower-level example, compare `db.commit()` with the C function `emperor_commit(db)`. See the [complete programs](../examples) for table operations.

## Install

### JavaScript: Node.js, Bun, Deno

    npm install emperordb

Then run your program like this:

| | |
|---|---|
| Node.js 26.1 or later | `node --experimental-ffi main.mjs` |
| Bun | `bun main.mjs` |
| Deno | `deno run --allow-ffi --allow-env main.mjs` |

The package has the library for macOS on Apple chips and for Linux on x86-64.

### Node.js plugins

The [plugins and examples](https://github.com/skelpo/EmperorDB/tree/main/integrations) show how to open a native table from a TypeORM EntitySchema or Sequelize model, share a database across Express and Fastify requests, and use EmperorDB as a TypeORM query cache. The model adapters reuse field and index definitions. They use the table methods below for queries. The cache provider lets you keep SQL and your current TypeORM queries.

### Native SDKs

Rust applications can install the [published crate](https://crates.io/crates/emperordb) with `cargo add emperordb`. Set `EMPERORDB_LIB_DIR` to the directory containing `libemperordb.a` before building. The [SDK directory](https://github.com/skelpo/EmperorDB/tree/main/sdk) also contains source packages for Go, Python, C++, Blood, C#, Java, Kotlin, Swift, PHP, Dart, Ruby, Zig and LuaJIT.

The SDKs handle the C interface for you. The language guides show which archive to link or how to point `EMPERORDB` at a shared library. One process owns the writable folder. Keep the handle open across requests and serialize access to it and its tables. For a database shared across workers, see the [standalone server](https://github.com/skelpo/EmperorDB/blob/main/docs/server.md).

### Native library downloads

Download the C library for your system from the [release page](https://github.com/skelpo/EmperorDB/releases) and unpack it:

| | |
|---|---|
| macOS 15 or later, Apple chip | `emperordb-0.3.0-darwin-arm64.tar.gz` |
| Linux x86-64, glibc 2.34 or later | `emperordb-0.3.0-linux-x64.tar.gz` |

Inside are `emperordb.h`, the library to load (`libemperordb.dylib` or `libemperordb.so`) and one to link into your program (`libemperordb.a`). It needs nothing but the C library of the system.

Windows 10 and later on x86-64 comes with the next version, without the server; until then you can [build it yourself](https://github.com/skelpo/EmperorDB#building-the-library). There is no version for Intel Macs or for Linux on ARM yet.

## Open and close

```js
import { open } from "emperordb"

const db = open("data") // makes the folder and the database when they are not there
// ... your work ...
db.close() // commits, then closes
```

`open` takes options: `open("data", { memory: 256, create: false, readOnly: true })`.

- `memory`: how many MB the database may keep in memory. The default is 64.
- `create`: `false` means: fail when there is no database. A damaged database is always an error, with both settings. `open` never makes a new one over it.
- `readOnly`: write nothing. Many programs can read the same database at once like this, as long as none has it open for changes.

## Save: the one rule to remember

**A change is safe once `commit()` has returned.** Then it survives a crash and a power failure. What was not committed may be gone.

```js
posts.insert({ slug: "hello", title: "Hello" })
db.commit()
```

A commit waits for the disk, which takes from well under a millisecond to some milliseconds. So make many changes and commit once, not one commit for each of a thousand rows.

## Buckets: keys and values

```js
const settings = db.bucket("settings") // made when it is not there

settings.put("theme", "dark")
settings.getText("theme") // "dark", or null when there is no such key
settings.get("theme")     // the same as bytes (Uint8Array)
settings.delete("theme")  // true when it was there

for (const [key, value] of settings.entries("user:")) { /* keys from "user:" on, in order, as bytes */ }
```

Keys are in the order of their bytes. A key can have 1 to 1,024 bytes, a value up to 16 MB.

## Tables

One line of text describes a table. If the table is not there, it is made.

```js
const posts = db.table("posts", "id i64, slug text, title text, views i32 = 0, note text null; unique slug; index views desc")
```

Read it like this:

| Part | Meaning |
|---|---|
| `id i64` | The first field is always the id, a whole number of 64 bits. |
| `slug text` | A text. Every row must have one. |
| `views i32 = 0` | A whole number of 32 bits. A row without one gets 0. |
| `note text null` | May be empty (`null`). |
| `unique slug` | No two rows can have the same slug, and you can find a row by it. |
| `index views desc` | Rows can be read in the order of their views, highest first. |

The kinds of fields:

| Kind | What it is | In JavaScript |
|---|---|---|
| `bool` | true or false | `boolean` |
| `i32` | whole number, 32 bits | `number` |
| `i64` | whole number, 64 bits | `bigint` |
| `text` | text in UTF-8, up to 16 MB | `string` |
| `bytes` | any bytes, up to 16 MB | `Uint8Array` |

An `i64` can also be given as a `number`, but only up to 2^53 (`Number.MAX_SAFE_INTEGER`). JavaScript rounds larger ones, and then they could mean another row. So these are an error: use a `bigint` like `9007199254740993n`. The same goes for ids.

A text comes back exactly as you saved it. If another program has saved bytes in a `text` field that are not UTF-8, reading them in JavaScript is an error. Describe the field as `bytes` to read them.

There is no kind for numbers with a fraction, and none for dates. Store money in cents and a date as milliseconds in an `i64`.

### Add, read, change, delete

```js
const id = posts.insert({ slug: "hello", title: "Hello" }) // returns the new id: 1n
posts.get(id)                    // { id: 1n, slug: "hello", title: "Hello", views: 0, note: null }, or null
posts.update(id, { views: 10 })  // changes only this field; true when the row was there
posts.delete(id)                 // true when the row was there
posts.rows                       // how many rows there are
```

A new row gets the highest id there is, plus 1. You can also give the id yourself. If you delete the newest row, the next one gets its id again. So do not delete it if something outside the table still remembers that id.

### Find rows

There is no SQL. You say what you want in an object:

```js
orders.find({
  where: { status: ["open", "paid"], total: { ">=": 1000 } },
  order: "createdAt desc",
  limit: 25
})                                                       // a list of rows
orders.findOne({ where: { number: "A-1001" } })          // the first one, or null
orders.count({ where: { status: "open" } })              // how many
orders.sum("total", { where: { status: "paid" } })       // a bigint
```

| In `where` | Rows that fit |
|---|---|
| `status: "open"` | have this value; `null` works too |
| `status: ["open", "paid"]` | have one of these |
| `total: { ">=": 1000, "<": 5000 }` | are in this range: `<` `<=` `>` `>=` |
| `status: { "!=": "open" }` | have another value or none; also with a list |
| `email: { has: "ana" }` | have this somewhere in the text, in capital or small letters |
| `email: { starts: "ana" }` | start with it |

All lines of `where` must hold. For "one of these" across fields there is `any`:

```js
customers.find({ any: [{ email: { has: "ana" } }, { name: { has: "ana" } }], order: "name", limit: 25, skip: 50 })
```

When several such choices must hold together, put them into `all`, a list of questions. This is a search for every word that somebody typed:

```js
const words = "ana berlin".split(" ")
customers.find({ all: words.map(w => ({ any: [{ name: { has: w } }, { city: { has: w } }] })) })
```

`fields: ["id", "total"]` gives only these fields. `count` takes the same object as `find` and ignores `limit` and `skip`, which is what a list with pages needs.

### Rows of other tables

What a join does in SQL, `with` does here. `by` brings the one row that a field points to, `of` all rows that point back:

```js
orders.find({
  where: { status: "open" },
  with: {
    customer: customers.by("customerId"),                // customers whose id is in customerId: one row or null
    lines: lines.of("orderId", { order: "id" })          // lines whose orderId is this order: a list
  }
})
// [{ id: 1n, customerId: 7n, …, customer: { id: 7n, … }, lines: [{ … }, { … }] }]
```

If your ids are texts, say which field has them with `key`: `customers.by("customerId", { key: "code" })`, `lines.of("orderCode", { key: "code" })`. Both take `where`, `any`, `fields` and their own `with`. For `of`, give the other table an index on the field: `index orderId`. To choose rows by what is in another table, ask that table first: `orders.find({ where: { customerId: customers.find({ where: … }).map(c => c.id) } })`.

### Totals

**Unreleased options.** Ordering and filtering groups by totals and summing field differences require a matching development build. The 0.3.0 examples stop before those options.

```js
orders.group("status", { orders: "count", revenue: "sum total", last: "max createdAt" })
// [{ status: "open", orders: 12, revenue: 48000n, last: 1767139200000n }, …]
orders.group("createdAt", { revenue: "sum total" }, { per: 86400000, where: { status: "paid" } }) // one row for each day, in UTC
```

There are `count`, `sum`, `min` and `max`. An average is `sum total` divided by `count total`. A sum can be one field less another. The groups come in the order of their fields, or with `order` in that of their totals, and with `having` only those whose totals fit:

```js
lines.group("product", { sold: "sum quantity" }, { order: "sold desc", limit: 10 }) // the best sellers
stock.group("product", { free: "sum onHand - reserved" }, { having: { free: { "<=": 5 } }, order: "free" }) // what runs out
```

`having` takes `=`, `!=`, `<`, `<=`, `>` and `>=` with a number.

### Which index is used

Without an index the database reads the whole table. That takes about a tenth of a second for a million rows that are in memory, and much longer from the disk. So add an index for what your program asks often. It takes the index of which the most first fields have a value or a list in `where`, then one with a range for the next field, then one with the order. `index status, createdAt desc` fits the first example here. `orders.how({ … })` takes the same object as `find` and tells you: `{ index: "status, createdAt desc", equal: 1, sorts: false, … }`.

### Row by row

For very many rows, name an index yourself. The rows come one at a time, in its order:

```js
posts.first("slug", ["hello"])                          // the one row with this slug, or null
for (const post of posts.where("views desc")) { }       // all rows, most views first
for (const post of posts.where("views desc", [10])) { } // only those with exactly 10 views
for (const post of posts.where("views desc", [], { from: 10 })) { } // 10 views and fewer
for (const post of posts.where()) { }                   // all rows, by id
```

Stop the loop when you have enough: only the rows you take are read.

An index can have several fields. With `index author, created desc` you get the newest posts of one author:

```js
for (const post of posts.where("author, created desc", ["ana"])) { }
```

`where` must name an index that the table has. `find` can sort without one.

### Change a table

Change the line, and open the table with it. The rows stay.

| You want | You write |
|---|---|
| a new field | `lang text = 'en'` or `note text null` |
| another name for a field | `headline text was title` |
| to remove a field | leave it out, and add `; drop title` |
| a new index | add `; index lang` |
| to remove an index | leave it out |

`was` and `drop` can stay in the line, so the same line works for new and for old databases. A line that does not fit to the table gives an error, and nothing changes.

A new index of a table that already has rows is built in steps, so that your program can do other work in between:

```js
while (posts.tidy(1000)) { /* other work */ }
db.commit()
```

## Several changes as one

```js
db.transaction(() => {
  accounts.update(1, { cents: 500 })
  accounts.update(2, { cents: 700 })
})
db.commit()
```

After a crash either both changes are there or none. If your function throws an error, all its changes are taken back. A transaction cannot start inside another one. The function must not be `async`: such a function is refused before it starts. If it returns a promise in another way, it is taken back too, and the database takes no changes until that promise has ended. One transaction can change about half of the memory that the database may use: 32 MB, or more with a larger `memory` in `open`. If it has more than 512 KB of changes or a value over 256 KB, it is saved at its end already, without waiting for `commit`. A commit can cover any number of transactions.

### Saving without waiting

`commit` blocks the program until the disk is done, some milliseconds. In a server with many users use `saved` instead:

```js
app.post("/order", async (request, response) => {
  const id = db.transaction(() => orders.insert(request.body))
  await db.saved()          // others are served meanwhile, and all who wait share one sync
  response.json({ id })
})
```

Wait for `saved` also before an answer that only has data that was read: the change that it shows may be from somebody who is still waiting. When everything is safe already, it does not wait. In C this is `emperor_save_start` and `emperor_save_done`.

## Backup

```js
db.backup("backup-monday") // a folder that has no database yet
```

This works while the database is open, and checks every page. Do not copy the files of an open database yourself.

## Errors

In JavaScript a call that fails throws an `EmperorError` with a `status`. In C the functions return the same number.

| Status | Name | What it means |
|---|---|---|
| 1 | `NOT_FOUND` | No such key or row. JavaScript gives `null` or `false` instead of an error. |
| 2 | `BAD_ARGUMENT` | The call was wrong. Nothing has changed. |
| 3 | `IO_ERROR` | The disk is full or broken. |
| 4 | `DAMAGED` | The files are not what was written. A value that cannot be read is this error, never `null`. |
| 6 | `TOO_SMALL` | There is not enough memory for the changes since the last commit. Commit more often, or give it more. |
| 7 | `EXISTS` | A row with this id or this unique value is there already. |
| 8 | `TOO_LARGE` | A key, a value, a row or a transaction is too large. |
| 9 | `IN_USE` | Another program has the database open, or makes a copy into the folder right now. |
| 10 | `OTHER_TABLE` | The line of the table does not fit to the table in the database. |
| 11 | `MORE` | There is more to do: call `tidy` again. |
| 12 | `READ_ONLY` | The database is open for reading only. |

After 3, 4 or 6 the database takes no further calls. Close it and open it again: everything that was committed is there.

## Limits

- One program at a time can have a database open for changes.
- One thread at a time may use it. With several threads, put a lock around it.
- `commit` blocks the thread until the disk is done; `saved` does not.
- Keys up to 1,024 bytes, texts and values up to 16 MB.
- Up to 1,000 trees in one database. A bucket is one, and so is a table and each of its indexes.
- Files are not encrypted.
- No SQL, no replication, no full-text search: `has` looks through every row.
- On Windows the folder must be on a disk of the computer itself. `open` refuses a network share: Windows cannot say there when the name of a new file is safe.
- Until version 1.0 the format of the files can change. Then you have to copy your data over.

## Build it yourself

You only need this to change EmperorDB, or for a system without a ready library. It takes [Perry](https://github.com/PerryTS/perry), the compiler for TypeScript, as a nightly build of 29 December 2026 or later: get it from the [releases of Perry](https://github.com/PerryTS/perry/releases). Version 0.5.1665 is too old.

    git clone https://github.com/skelpo/EmperorDB && cd EmperorDB
    npm ci --ignore-scripts
    npm run build:native
    PERRY=/path/to/perry lib/build.sh out/lib
    PERRY=/path/to/perry examples/run.sh out/lib
