// The app on Postgres with pg, the usual client of Node.js; see server.ts. <where> is the port.
import { createHash } from "node:crypto"
import pg from "pg"
import { type Client, loadSql, openSql, type Result } from "./db-sql.ts"
import { run } from "./server.ts"

const names = new Map<string, string>() // with a name, Postgres plans a query once for each connection
function name(sql: string): string { let n = names.get(sql); if (n === undefined) names.set(sql, n = createHash("sha256").update(sql).digest("hex").slice(0, 32)); return n }
const of = (r: pg.QueryResult): Result => ({ rows: r.rows as Record<string, unknown>[], count: r.rowCount ?? 0 })
function client(port: string): Client {
  const pool = new pg.Pool({ host: "127.0.0.1", port: Number(port), user: "postgres", database: "postgres", max: 20 })
  return {
    query: async (sql, values) => of(await pool.query(values.length === 0 ? { text: sql } : { name: name(sql), text: sql, values })),
    async transaction(work) {
      const c = await pool.connect()
      try {
        await c.query("BEGIN")
        const x = await work(async (sql, values) => of(await c.query({ name: name(sql), text: sql, values })))
        await c.query("COMMIT")
        return x
      } catch (e) { await c.query("ROLLBACK"); throw e } finally { c.release() }
    },
    close: () => pool.end(),
  }
}
await run(async where => openSql("postgres", client(where)), where => loadSql("postgres", client(where)))
