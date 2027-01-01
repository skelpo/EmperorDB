# EmperorDB framework integrations

[Embedded and server measurements](RESULTS.md) cover the Node.js adapters below, [Statamic and Payload](CMS.md), [Axum, Gin and Blood](HTTP.md), [Django](django) and [WordPress](wordpress). The latter two keep SQLite for SQL execution. Each extension is available from source in this directory.

## Native application code

The [language SDKs](../sdk) let applications open the Perry-built engine directly. The embedded Axum adapter uses the [Rust crate](../sdk/rust). Gin and Blood HTTP have separate bucket wrappers and server clients. Their benchmarks measure those adapters. See the [language guides](https://emperordb.dev/languages/) for standalone programs and the [benchmark notes](RESULTS.md) for what each integration measures.

## Node.js

Use a TypeORM or Sequelize model to open a native EmperorDB table. In Express and Fastify, open the tables once and use them from any route. For an existing TypeORM app that keeps its SQL database, there is also a query cache provider.

The [benchmarks](https://github.com/skelpo/EmperorDB/blob/main/BENCHMARKS.md#nodejs-plugins) compare the same reads through each ORM, prepared SQLite and EmperorDB, including HTTP round trips.

## Install from source

This package ships separately from the engine. From this directory, build a local npm archive.

    npm pack --pack-destination /tmp

In your app, install the archive and whichever ORM or framework you use. For example, for TypeORM and Express run

    npm install emperordb /tmp/emperordb-plugins-0.2.0.tgz typeorm@0.3 express@5
    node --experimental-ffi app.mjs

Use Node.js 26.1 or later on a system supported by the EmperorDB npm package. The plugins do not install the ORMs or web frameworks. The examples below use ES modules.

## TypeORM

Define an EntitySchema once, for example in `post.mjs`.

```js
import { EntitySchema } from "typeorm"

export const Post = new EntitySchema({
  name: "Post", tableName: "posts",
  columns: {
    id: { type: Number, primary: true, generated: true },
    slug: { type: String, unique: true },
    title: { type: String }
  }
})
```

Open the matching native table without creating a SQL connection.

```js
import { open } from "emperordb"
import { typeormTable } from "emperordb-plugins"
import { Post } from "./post.mjs"

using db = open("data")
const posts = typeormTable(db, Post)
if (!posts.first("slug", ["hello"])) {
  posts.insert({ slug: "hello", title: "Hello" })
  db.commit()
}
console.log(posts.first("slug", ["hello"]))
```

## Sequelize

Pass a Sequelize 6 model class. Sequelize still needs its dialect package installed to define the model. This example uses `sequelize@6` and `sqlite3@6`. It never calls `sync()` or runs SQL.

```js
import { DataTypes, Sequelize } from "sequelize"
import { open } from "emperordb"
import { sequelizeTable } from "emperordb-plugins"

const sql = new Sequelize({ dialect: "sqlite", storage: ":memory:", logging: false })
const Post = sql.define("Post", {
  slug: { type: DataTypes.STRING, allowNull: false, unique: true },
  title: { type: DataTypes.STRING, allowNull: false }
}, { timestamps: false, tableName: "posts" })

using db = open("data")
const posts = sequelizeTable(db, Post)
console.log(posts.first("slug", ["hello"]))
await sql.close()
```

### What carries over

Both adapters return a native `Table`. They reuse model definitions. They do not execute SQL, import existing rows, intercept repository calls or keep two databases in sync. Use the table methods for reads and writes. Model hooks, validators, column lengths, associations and SQL query builders do not run.

- Use a single integer primary key named `id`. EmperorDB generates an id if omitted and returns it as a `bigint`. Convert it to a string for JSON.
- Supported fields include strings and text, signed integers (32 bits), bigints (64 bits), booleans and blobs. Blobs read back as `Uint8Array`. Use matching property and column names with ASCII letters, digits and underscores.
- Use nullable fields or literal defaults. In Sequelize set `allowNull: false` on fields with non-null defaults. Disable automatic timestamps.
- Single and compound unique keys and ordinary indexes map to native indexes. Name them by their fields when querying, for example `posts.where("author, slug", [2])`. Sequelize also supports `{ name: "views", order: "DESC" }` in index fields.
- Opening a table applies its description, including removing indexes omitted from the model. Keep one authoritative model per table. After adding indexes to a populated table, call `posts.tidy()` until it returns false and commit. Open each table just once per database handle.
- Use `db.transaction(() => { ... })` for synchronous groups and `db.commit()` before confirming a durable write. A commit blocks the Node.js thread.

## Standalone server

Version 0.3 supports the same table queries from both deployments. Install the plugin archive as above. Import the client entry point to avoid loading the embedded library. Open each table once, then supply the handles to Express or Fastify.

```js
import { connect } from "emperordb/client"
import { typeormTable, expressEmperor } from "emperordb-plugins/client"
import express from "express"
import { Post } from "./posts.mjs"

const db = await connect(process.env.EMPEROR_URL)
const posts = await typeormTable(db, Post)
const app = express()
app.use(expressEmperor({ db, tables: () => ({ posts }) }))
app.get("/posts", async (req, res) => {
  const rows = await req.emperor.tables.posts.find({
    where: { author: 2, views: { ">=": 10 } },
    order: "slug", fields: ["slug", "title"], limit: 10
  })
  res.json(rows)
})
app.listen(3000).once("close", () => db.close())
```

Supply a local directory or a private server address. The caller owns the client. A Sequelize model works with `await sequelizeTable(db, model)`. Pass the same options to `app.register(fastifyEmperor, options)` in Fastify. For a remote TypeORM cache pass `await db.bucket("queries")` to `typeormCache`. Keep the dedicated cache bucket separate from application data.

## Express

Use the EntitySchema from above. Install the middleware before routes that use it.

```js
import express from "express"
import { expressEmperor, typeormTable } from "emperordb-plugins"
import { Post } from "./post.mjs"

const app = express()
const store = expressEmperor({
  folder: "data", tables: db => ({ posts: typeormTable(db, Post) })
})
app.use(store)
app.get("/posts/:slug", (req, res) => {
  const post = req.emperor.tables.posts.first("slug", [req.params.slug])
  if (!post) return res.sendStatus(404)
  res.json({ ...post, id: String(post.id) })
})
const server = app.listen(3000)
server.once("close", store.close)
process.once("SIGTERM", () => server.close())
```

## Fastify

```js
import Fastify from "fastify"
import { fastifyEmperor, typeormTable } from "emperordb-plugins"
import { Post } from "./post.mjs"

const app = Fastify()
app.register(fastifyEmperor, {
  folder: "data", tables: db => ({ posts: typeormTable(db, Post) })
})
app.get("/posts/:slug", async (req, reply) => {
  const post = req.emperor.tables.posts.first("slug", [req.params.slug])
  if (!post) return reply.code(404).send()
  return { ...post, id: String(post.id) }
})
await app.listen({ port: 3000 })
process.once("SIGTERM", () => app.close())
```

Both plugins call `tables(db)` synchronously at startup and expose `req.emperor.db` and `req.emperor.tables`. The table factory can also use Sequelize or native tables. Pass `{ folder, memory }` to let the plugin own the database (memory in MB). Fastify closes it during `app.close()`. In Express call `store.close()` after the server drains. Pass `{ db }` to share an already open database and close it yourself. A folder supports one writer process. Give each worker a separate folder or use a single writer.

For TypeScript, declare the request property in the application using the exported `EmperorContext` type. See [types.mts](https://github.com/skelpo/EmperorDB/blob/main/integrations/types.mts) for both frameworks.

## TypeORM query cache

To keep using TypeORM repository methods and SQL, give TypeORM a cache provider. Use a dedicated bucket per data source. This example assumes a SQLite database containing the posts table.

```js
import { DataSource } from "typeorm"
import { open } from "emperordb"
import { typeormCache } from "emperordb-plugins"
import { Post } from "./post.mjs"

using db = open("cache")
const source = await new DataSource({
  type: "sqlite", database: "app.sqlite", entities: [Post],
  cache: { provider: typeormCache(db.bucket("post_queries")) }
}).initialize()
try {
  const posts = source.getRepository(Post)
  const query = { where: { slug: "hello" }, cache: { id: "post-hello", milliseconds: 30000 } }
  await posts.findOne(query)
  await posts.findOne(query) // served from the cache
  // After a change to the post, invalidate the entry.
  await source.queryResultCache.remove(["post-hello"])
  db.commit()
} finally { await source.destroy() }
```

A cache hit can return stale data until expiry or invalidation. Use distinct ids for different inputs and tenants, or let TypeORM key by query and parameters. Remove affected entries after SQL writes. SQL commits and cache changes are separate. The provider bypasses active transactions, skips entries over 256 KiB and removes expired entries on lookup. Use `source.queryResultCache.clear()` to reclaim entries for queries you no longer run. It clears the entire dedicated bucket. The caller owns the database and decides when to commit and close it.

## Test and measure

From the repository's `integrations` directory run

    npm ci
    npm run check
    npm test
    npm run bench -- 9 1000

The two numbers are rounds and operations per round. Each run creates temporary databases, verifies every returned row and HTTP response, prints median elapsed time and savings, and removes its files.

### App server and database server

Use the [server benchmark](https://github.com/skelpo/EmperorDB/tree/main/integrations/servers) to compare a Node.js app connected over TCP to MySQL, PostgreSQL and the standalone EmperorDB server with a read-only TLS key. It times embedded EmperorDB separately as a reference. Run from the repository with MySQL and PostgreSQL installed.

    EMPEROR_SERVER=/path/to/emperordb-server npm run bench:servers -- 4 1000 1,10

Run `npm run bench:db` on a separate database host to get the corresponding port forwarding and app commands. These scripts use temporary database instances and synthetic data.
