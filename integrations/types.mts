// Type-check the public package against the actual framework declarations.
import express from "express"
import Fastify from "fastify"
import { DataSource, EntitySchema } from "typeorm"
import { Sequelize } from "sequelize"
import { open, type Table } from "emperordb"
import { expressEmperor, fastifyEmperor, typeormTable, sequelizeTable, typeormCache, type EmperorContext } from "emperordb-plugins"

type Post = { id: bigint, title: string }
type Context = EmperorContext<{ posts: Table<Post> }>
declare global {
  namespace Express { interface Request { emperor: Context } }
}
declare module "fastify" {
  interface FastifyRequest { emperor: Context }
}

const db = open("store")
const schema = new EntitySchema({ name: "Post", columns: { id: { type: Number, primary: true }, title: { type: String } } })
const model = new Sequelize({ dialect: "sqlite" }).define("Post", {}, { timestamps: false })
sequelizeTable(db, model)
new DataSource({ type: "sqlite", database: ":memory:", cache: { provider: typeormCache(db.bucket("queries")) } })
const app = express()
app.use(expressEmperor({ db, tables: db => ({ posts: typeormTable<Post>(db, schema) }) }))
app.get("/", (req, res) => res.send(req.emperor.tables.posts.get(1)?.title))
const server = Fastify()
server.register(fastifyEmperor, { folder: "data", tables: db => ({ posts: typeormTable<Post>(db, schema) }) })
server.get("/", req => req.emperor.tables.posts.get(1)?.title)
