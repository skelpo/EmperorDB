# The EmperorDB server

**Development branch.** See the [released server guide](https://emperordb.dev/server/), [SDK status](status.md) and [restore procedure](recovery.md).

The standalone server keeps a database open for several processes or machines. Perry compiles it from the same TypeScript engine as the embedded library. A single long-running app can usually read faster by opening the library once. If each request reopens the database, a persistent server can be faster. In our WordPress test, a REST request for one post took 24.263 ms through the server and 39.632 ms embedded. [Compare nine frameworks](https://emperordb.dev/benchmarks/frameworks/).

## Get it

It is one program that needs nothing else. Take the one for your system from the [release page](https://github.com/skelpo/EmperorDB/releases):

| | |
|---|---|
| macOS 15 or later, Apple chip | `emperordb-server-0.3.0-darwin-arm64.tar.gz` |
| Linux x86-64, glibc 2.35 or later (Ubuntu 22.04, Debian 12) | `emperordb-server-0.3.0-linux-x64.tar.gz` |

```sh
curl -LO https://github.com/skelpo/EmperorDB/releases/download/v0.3.0/emperordb-server-0.3.0-linux-x64.tar.gz
tar xzf emperordb-server-0.3.0-linux-x64.tar.gz && cd emperordb-server-0.3.0-linux-x64
```

## Start it

```sh
./emperordb-server data
```

This makes the database in the folder `data`, or opens it. Now programs on the same machine can use it, as long as they run as the same user. There is no password: the system itself looks after who may open the folder.

| Option | Default | |
|---|---|---|
| `--port` | none | Lets apps in over the network too, on this port. |
| `--host` | 0.0.0.0 | The address for it. The default is all networks of the machine. |
| `--gates` | up to 4 | How many processes share the encryption, on Linux: half of the cores, but not more than 4. On macOS it is always one. |
| `--memory` | 256 | MB that the database may keep in memory. |
| `--backups` | none | The folder for backups. Without it clients cannot make any. |

`Ctrl+C` or `kill` ends it: it saves everything first. After a crash it repairs the database at the next start.

## Let an app in over the network

Every app gets a key of its own:

```sh
./emperordb-server data add blog --write --host db.example.com
./emperordb-server data --port 7700
```

The first line shows an address, `emperordb://blog:…@db.example.com:7700/…`. Give it to the app, for example in an environment variable. **It is shown only once, and it is a secret:** whoever has it can do what the app can do. The server keeps only the public part, so nobody can come in with what is stored there.

| | |
|---|---|
| `--read` | read everything |
| `--write` | also add, change and delete (the default) |
| `--manage` | also make and change tables and buckets, and make backups |

```sh
./emperordb-server data list
./emperordb-server data remove blog
```

Removing an app works while the server runs: its connections end within a second, and all others go on. To give an app a new key, remove it and add it again.

Everything is encrypted with TLS 1.3, and that cannot be turned off. The address also has the key of the server, so an app never talks to somebody who only pretends to be your server. There are no user accounts: the people who use your app belong into a table of your app.

`data.access` has the secret of the server and the list of apps. Keep it together with your backups, or all apps need new addresses. Nobody else may read it.

## Use it from JavaScript

The client comes with `npm install emperordb`. It is plain JavaScript without a native library, and works in Node.js.

```js
import { connect } from "emperordb/client"

// The folder of the database, like "data", or an address: emperordb://…
const db = await connect(process.env.DATABASE)
const authors = await db.table("authors", "id i64, name text, posts i32 = 0")
const posts = await db.table("posts", "id i64, slug text, author i64, title text; unique slug; index author, slug")

const ada = await authors.insert({ name: "Ada" })

// Both or none.
await db.transaction(t => {
  t.insert(posts, { slug: "hello", author: ada, title: "Hello" })
  t.add(authors, ada, { posts: 1 })
})

console.log(await posts.first("slug", ["hello"]))
for await (const post of posts.where("author, slug", [ada])) console.log(post.title)
console.log((await authors.get(ada)).posts)

await db.close()
```

This program makes its tables itself, so over the network it needs `--manage`. An app with `--read` or `--write` can only open tables that are there, with the same description.

The descriptions of tables, the kinds of fields and the queries are those of the [guide](guide.md). Reads and writes return promises. Use `for await` for streaming scans.

- **There is no `commit`.** When the promise of a change is fulfilled, the change is on the disk. Nobody reads a change that a crash could still take back.
- `await db.saved()` waits for replies to writes already requested across all connections. Each write reports its own outcome, so keep its promise to check for errors.
- **Do many things at once.** Changes of all clients that come at the same time share one write to the disk. So `await Promise.all(...)` over 100 inserts takes about as long as one insert.
- `connections` in `connect` is how many connections the client opens. One is enough for most programs.

## Queries

The server runs the filters, sort, projection and totals. Use the same [query options as embedded tables](guide.md) and await each read. The following example uses the tables above before closing the client.

```js
const question = {
  where: { author: ada, title: { starts: "He" } },
  order: "slug",
  fields: ["slug", "title"],
  with: { writer: authors.by("author", { fields: ["name"] }) },
  limit: 10
}
console.log(posts.how(question))
console.log(await posts.find(question))
console.log(await posts.findOne({ where: { slug: "hello" } }))
console.log(await posts.count({ where: { author: ada } }))
console.log(await authors.sum("posts"))
console.log(await posts.group("author", { articles: "count" }))
console.log(await authors.find({ with: { articles: posts.of("author") } }))
```

- `how`, `by` and `of` run locally. `how` describes the planned index. While a new index is building, the client can retry the read with another plan.
- `with` loads related rows in batches using their keys. The client includes any missing join fields in the projection and removes them before returning the result. Use `key` to join on a field such as a unique text identifier.
- Each reply carries up to 65,536 results and stops after the row that reaches 8 MiB. The client repeats the query with an increased offset for further results. Related reads and additional replies may see concurrent changes. Use a deterministic order with a unique tie breaker for pagination.
- Upgrade the server first. Existing clients can keep using the original operations. New queries need [operation 18](https://github.com/skelpo/EmperorDB/blob/main/server/PROTOCOL.md#find-18).

## Transactions

A request can carry up to 128 MiB including headers. A transaction can have up to 65,535 changes and 65,535 conditions. The engine also limits how many pages it can change at once to about half the configured memory. Values and text fields can be up to 16 MiB each.

A transaction is sent as a whole, so no client can keep others waiting. Instead of reading first and hoping that nothing changes, say what must still be true:

```js
const account = await accounts.get(1)
await db.transaction(t => {
  t.expect(accounts, 1, { balance: account.balance }) // still the same?
  t.update(accounts, 1, { balance: account.balance - 100n })
})
```

If it is not true any more, nothing is changed and you get a `ConflictError`: read again and try again. `t.expectNone(table, id)` means that there must be no such row. To count, use `t.add(table, id, { posts: 1 })`: it needs no reading and never conflicts.

## Client deadlines

**Development client only.** The next JavaScript client waits for bucket validation before returning a handle. With npm 0.3.0 an invalid name can fail on the first operation instead.

```js
const db = await connect("data", { connectTimeoutMs: 3000, requestTimeoutMs: 5000 })
```

Both settings default to zero, which disables the deadline. Use integer milliseconds through 2147483647. Connection time includes retries and the server greeting. The initial ping and each subsequent wire request have separate request deadlines. A paginated read can take longer than one deadline. Allow enough time for backups and durable writes.

A timeout closes the affected connection and rejects its pending requests with `ConnectionError`. The next operation can reconnect. The client never replays failed writes. Check the stored value or a transaction marker before retrying a change whose outcome is unknown.

## Errors

- `EmperorError`: the server has refused. `status` is a number of the [guide](guide.md), and nothing has changed.
- Status 13: the key of this app may not do that, or is not known any more.
- `ConflictError`: a condition of a transaction was not true. Nothing has changed.
- `ConnectionError`: the connection is gone. A change that was under way may have been made or not: look before you repeat it.

## Backups

Start the server with `--backups /some/folder`. Then `await db.backup("monday")` makes a copy in `/some/folder/monday` while everybody goes on working. To use it, start a server or open the library with that folder.

## How fast it is

Requests per second with 100 clients, beside MySQL 8.4.10 and Postgres 18.7. Measured on 31 December 2026 on an Apple M1 (Mac mini, 8 GB): 10,000 rows that fit into memory, 256 MB for each database, middle of three rounds. Every change is on the disk before it is confirmed, in all three. Four Node.js programs on the same machine share the clients, and each client waits for its answer before it asks again.

| Over the socket of the machine | MySQL | Postgres | EmperorDB |
|---|---|---|---|
| a row by a unique text | 125,497 | 155,709 | **535,964** |
| 10 rows of an index, in order | 85,264 | 104,389 | **295,575** |
| 9 reads, 1 change | 91,447 | 113,859 | **129,358** |
| insert a row | 11,226 | 12,564 | **15,797** |
| change a row | 10,717 | 11,363 | **16,891** |
| insert a row and count it in another, as one | 9,544 | 11,793 | **14,702** |

| With TLS 1.3 over TCP | MySQL | Postgres | EmperorDB |
|---|---|---|---|
| a row by a unique text | **75,664** | 70,522 | 68,577 |
| 10 rows of an index, in order | 57,696 | 50,983 | **63,203** |
| 9 reads, 1 change | 63,042 | 65,022 | **68,345** |
| insert a row | 11,603 | **12,443** | 10,403 |
| change a row | 12,063 | **13,251** | 11,363 |
| insert a row and count it in another, as one | 10,389 | **11,100** | 10,911 |

- **Changes** wait for the disk, and all who wait share one sync. They vary by 10 % and more from run to run.
- **With TLS** the encryption is the limit, and on macOS one process of the server does all of it. That is why inserts and changes are behind there. On Linux up to four processes share it. On a server with 48 cores, of which 12 were in use, with the files in memory and 100 clients:

| Processes for the encryption | 1 | 2 | 4 | 8 |
|---|---|---|---|---|
| a row by a unique text | 30,100 | 51,100 | **85,900** | 68,600 |
| 9 reads, 1 change | 27,400 | 55,100 | **88,600** | 66,600 |
| change a row | 28,700 | 54,800 | **98,400** | 71,900 |

- MySQL and Postgres have to understand SQL and can do much more. The transaction needs four messages there and one here.
- To repeat it: `bench/servers.sh`.

### Long queries beside short requests

1,000,000 orders in memory on the same Mac. One client asks the same long question again and again; five others read and change single orders at the same time. Until 0.3 the others had to wait for each question to end.

| The question | It takes | 99 % of the short requests wait at most | until 0.3 |
|---|---|---|---|
| count with a condition on every row | 23 ms | **0.09 ms** | 23 ms |
| revenue by status | 46 ms | **0.31 ms** | 46 ms |

To repeat it: `node bench/long-queries.mjs <server> <empty folder> 1000000`.

## Limits

- **All work on the data shares one processor core.** A long query makes way for the other requests every fraction of a millisecond, and its answer is still from one moment, whatever others change meanwhile. But while it runs, the others have less of that core. Up to eight long queries go on at the same time; more of them wait for a place. `scan` of a bucket and large transactions do not make way.
- **A long query needs memory for the old versions of pages that others change meanwhile,** up to a quarter of `--memory`. If that is not enough, the query starts again and then runs to its end without a break. So give a database with large reports and many changes more memory.
- **On macOS, changes over TLS are slower than with MySQL or Postgres** when 100 clients make them at once, by about 15 %. See the measurements above.
- At most 1,024 connections at a time.
- One server: there is no copy that follows on another machine. Make backups.

## Other languages

The [native SDKs](https://emperordb.dev/languages/) open a folder in one process. To serve an existing database, close that process’s database handle first and start `emperordb-server` with the same folder. The server becomes the writer. Use a server client for subsequent requests.

The [framework integrations](https://github.com/skelpo/EmperorDB/tree/main/integrations) include separate server clients for Axum, Gin and Blood HTTP buckets. The JavaScript package includes the client for tables and buckets. The embedded Rust crate, Go module and other local SDKs do not implement this network protocol.

[PROTOCOL.md](https://github.com/skelpo/EmperorDB/blob/main/server/PROTOCOL.md) describes every byte between client and server. The client for JavaScript has about 400 lines.
