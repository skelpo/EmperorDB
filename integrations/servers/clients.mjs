import { once } from "node:events"
import { createConnection } from "node:net"
import mysql from "mysql2/promise"
import pg from "pg"
import { Pool } from "sequelize-pool"
import { Sequelize } from "sequelize"
import { DataSource } from "typeorm"
import { Post, definePost } from "../posts.mjs"
import { limit } from "../workload.mjs"

const host = "127.0.0.1", max = 10

// One outstanding query per TCP socket, including for EmperorDB.
export function emperorClient(port) {
  const pool = new Pool({
    max, min: 0, idleTimeoutMillis: 60000,
    async create() {
      const socket = createConnection({ host, port }).setNoDelay().setEncoding("utf8")
      socket.setTimeout(30000, () => socket.destroy())
      socket.on("error", () => socket.destroy())
      await once(socket, "connect")
      return socket
    },
    validate: socket => !socket.destroyed,
    destroy: socket => socket.destroy()
  })
  async function query(index, equal, limit) {
    const socket = await pool.acquire()
    try {
      return await new Promise((resolve, reject) => {
        let reply = ""
        function closed() { reject(new Error("EmperorDB connection closed during query")) }
        function receive(chunk) {
          reply += chunk
          if (!reply.endsWith("\n")) return
          socket.off("data", receive)
          socket.off("close", closed)
          try { resolve(JSON.parse(reply)) } catch (error) { reject(error) }
        }
        socket.once("close", closed)
        socket.on("data", receive)
        socket.write(JSON.stringify({ index, equal, limit }) + "\n")
      })
    } finally { pool.release(socket) }
  }
  return {
    one: async slug => (await query("slug", slug, 1))[0],
    list: author => query("author, slug", author, limit),
    async close() { await pool.drain(); await pool.destroyAllNow() }
  }
}

export async function sqlClient(dialect, port, mode) {
  const my = dialect === "mysql"
  const database = my ? "app" : "postgres", user = my ? "root" : "postgres"
  if (mode === "TypeORM") {
    const source = await new DataSource({ type: dialect, host, port, database, username: user,
      poolSize: max, entities: [Post], ...(my && { connectorPackage: "mysql2" }) }).initialize()
    const repo = source.getRepository(Post)
    return {
      one: slug => repo.findOneBy({ slug }),
      list: author => repo.find({ where: { author }, order: { slug: "ASC" }, take: limit }),
      close: () => source.destroy()
    }
  }
  if (mode === "Sequelize") {
    const sql = new Sequelize({ dialect, host, port, database, username: user, logging: false, pool: { max } })
    const model = definePost(sql)
    return {
      one: slug => model.findOne({ where: { slug }, raw: true }),
      list: author => model.findAll({ where: { author }, order: [["slug", "ASC"]], limit, raw: true }),
      close: () => sql.close()
    }
  }
  const options = { host, port, database, user }
  const pool = my ? mysql.createPool({ ...options, connectionLimit: max }) : new pg.Pool({ ...options, max })
  const param = my ? "?" : "$1"
  async function prepared(name, text, value) {
    if (my) return (await pool.execute(text, [value]))[0]
    return (await pool.query({ name, text, values: [value] })).rows
  }
  return {
    one: async slug => (await prepared("slug", "SELECT * FROM posts WHERE slug = " + param, slug))[0],
    list: author => prepared("list", "SELECT * FROM posts WHERE author = " + param + " ORDER BY slug LIMIT " + limit, author),
    close: () => pool.end()
  }
}
