// The app on MySQL with mysql2, the usual client of Node.js; see server.ts. <where> is the port.
import { createPool, type ResultSetHeader } from "mysql2/promise"
import { type Client, loadSql, openSql, type Result } from "./db-sql.ts"
import { run } from "./server.ts"

const of = (r: unknown): Result => Array.isArray(r) ? { rows: r as Record<string, unknown>[], count: r.length } : { rows: [], count: (r as ResultSetHeader).affectedRows }
function client(port: string): Client {
  const pool = createPool({ host: "127.0.0.1", port: Number(port), user: "root", database: "app", connectionLimit: 20, dateStrings: true, jsonStrings: true })
  return {
    query: async (sql, values) => of((await (values.length === 0 ? pool.query(sql) : pool.execute(sql, values as string[])))[0]),
    async transaction(work) {
      const c = await pool.getConnection()
      try {
        await c.beginTransaction()
        const x = await work(async (sql, values) => of((await c.execute(sql, values as string[]))[0]))
        await c.commit()
        return x
      } catch (e) { await c.rollback(); throw e } finally { c.release() }
    },
    close: () => pool.end(),
  }
}
await run(async where => openSql("mysql", client(where)), where => loadSql("mysql", client(where)))
