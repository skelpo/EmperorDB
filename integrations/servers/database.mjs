// Database host only. Initialize the two temporary SQL instances, then serve
// indexed reads from a separate EmperorDB process. No application routes or cache.
import { once } from "node:events"
import { writeFileSync } from "node:fs"
import { listen } from "./tcp.mjs"
import { join } from "node:path"
import mysql from "mysql2/promise"
import pg from "pg"
import { open } from "emperordb"
import { typeormTable } from "emperordb-plugins"
import { Post } from "../posts.mjs"
import { rows } from "../workload.mjs"

const { DB, MYSQL_PORT, PG_PORT } = process.env
if (!DB || !MYSQL_PORT || !PG_PORT) throw new Error("Run through servers/start.sh")
const my = await mysql.createConnection({ host: "127.0.0.1", port: Number(MYSQL_PORT), user: "root", database: "app" })
const pgClient = new pg.Client({ host: "127.0.0.1", port: Number(PG_PORT), user: "postgres", database: "postgres" })
await pgClient.connect()
try {
  for (const client of [my, pgClient]) {
    const version = await client.query("SELECT version() AS version")
    console.log((version.rows ?? version[0])[0].version)
    await client.query(`CREATE TABLE posts (
      id INTEGER PRIMARY KEY, slug VARCHAR(255) NOT NULL UNIQUE, author INTEGER NOT NULL,
      title VARCHAR(255) NOT NULL, views INTEGER NOT NULL, note TEXT
    )`)
    await client.query("CREATE INDEX by_author ON posts(author, slug)")
    for (let i = 0; i < rows.length; i += 500) {
      const values = []
      const tuples = rows.slice(i, i + 500).map(row => "(" + Object.values(row).map(value => {
        values.push(value)
        return client === my ? "?" : "$" + values.length
      }).join(",") + ")")
      await client.query("INSERT INTO posts VALUES " + tuples.join(","), values)
    }
    await client.query(client === my ? "ANALYZE TABLE posts" : "ANALYZE posts")
  }
} finally { await my.end(); await pgClient.end() }

using db = open(join(DB, "emperor"), { memory: 64 })
const posts = typeormTable(db, Post)
for (const row of rows) {
  posts.insert(row)
  if (row.id % 1000 === 0) db.commit()
}

const { server, stop } = listen(posts)
await once(server, "listening")
console.log("EmperorDB TCP server pid", process.pid)
process.once("SIGTERM", stop)
process.once("SIGINT", stop)
writeFileSync(join(DB, "port"), String(server.address().port))
await once(server, "close")
