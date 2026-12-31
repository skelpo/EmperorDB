import mysql from "mysql2/promise"
import pg from "pg"
import { connect } from "emperordb/client"
import { typeormTable, sequelizeTable } from "emperordb-plugins"
import { Sequelize } from "sequelize"
import { DataSource } from "typeorm"
import { Post, definePost } from "../posts.mjs"
import { native, limit } from "../workload.mjs"

const host = "127.0.0.1", max = 10

// A real EmperorDB client. The app supplies the same model to both deployments.
export async function emperorClient(url, model) {
  const db = await connect(url, { connections: max })
  try {
    const posts = await (model ? sequelizeTable(db, model) : typeormTable(db, Post))
    return { ...native(posts), store: { db, tables: () => ({ posts }) }, close: () => db.close() }
  } catch (error) {
    await db.close()
    throw error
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
