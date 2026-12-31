# The EmperorDB server

One program that keeps a database and serves it to other programs over the network. Use it when several programs or machines need the same data. When only one program does, use the library: it needs no server and is faster.

## Start it

    ./emperordb-server data

This makes the database in the folder `data`, or opens it. Now programs on the same machine can use it, as long as they run as the same user. There is no password: the system itself looks after who may open the folder.

| Option | Default | |
|---|---|---|
| `--port` | none | Lets apps in over the network too, on this port. |
| `--host` | 0.0.0.0 | The address for it. The default is all networks of the machine. |
| `--memory` | 256 | MB that the database may keep in memory. |
| `--backups` | none | The folder for backups. Without it clients cannot make any. |

`Ctrl+C` or `kill` ends it: it saves everything first. After a crash it repairs the database at the next start.

## Let an app in over the network

Every app gets a key of its own:

    ./emperordb-server data add blog --write --host db.example.com
    ./emperordb-server data --port 7700

The first line shows an address, `emperordb://blog:…@db.example.com:7700/…`. Give it to the app, for example in an environment variable. **It is shown only once, and it is a secret:** whoever has it can do what the app can do. The server keeps only the public part, so nobody can come in with what is stored there.

| | |
|---|---|
| `--read` | read everything |
| `--write` | also add, change and delete (the default) |
| `--manage` | also make and change tables and buckets, and make backups |

    ./emperordb-server data list
    ./emperordb-server data remove blog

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

The descriptions of tables, the kinds of fields and the queries are those of the [guide](guide.md). Every call gives a promise.

- **There is no `commit`.** When the promise of a change is fulfilled, the change is on the disk. Nobody reads a change that a crash could still take back.
- **Do many things at once.** Changes of all clients that come at the same time share one write to the disk. So `await Promise.all(...)` over 100 inserts takes about as long as one insert.
- `connections` in `connect` is how many connections the client opens. One is enough for most programs.

## Transactions

A transaction is sent as a whole, so no client can keep others waiting. Instead of reading first and hoping that nothing changes, say what must still be true:

```js
const account = await accounts.get(1)
await db.transaction(t => {
  t.expect(accounts, 1, { balance: account.balance }) // still the same?
  t.update(accounts, 1, { balance: account.balance - 100n })
})
```

If it is not true any more, nothing is changed and you get a `ConflictError`: read again and try again. `t.expectNone(table, id)` means that there must be no such row. To count, use `t.add(table, id, { posts: 1 })`: it needs no reading and never conflicts.

## Errors

- `EmperorError`: the server has refused. `status` is a number of the [guide](guide.md), and nothing has changed.
- Status 13: the key of this app may not do that, or is not known any more.
- `ConflictError`: a condition of a transaction was not true. Nothing has changed.
- `ConnectionError`: the connection is gone. A change that was under way may have been made or not: look before you repeat it.

## Backups

Start the server with `--backups /some/folder`. Then `await db.backup("monday")` makes a copy in `/some/folder/monday` while everybody goes on working. To use it, start a server or open the library with that folder.

## Other languages

[PROTOCOL.md](https://github.com/skelpo/EmperorDB/blob/main/server/PROTOCOL.md) describes every byte between client and server. The client for JavaScript has about 400 lines.
