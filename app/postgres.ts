// The app on Postgres with the sibling of the client of the CMS; see server.ts. <where> is the port; the database `app` is there and empty.
import { createPool } from "@perryts/postgres"
import { type Client, loadSql, openSql } from "./db-sql.ts"
import { run } from "./server.ts"

function client(port: string): Client {
  const pool = createPool({ host: "127.0.0.1", port: Number(port), user: "postgres", password: "", database: "postgres", max: 20 })
  const of = (r: { rows: unknown[]; rowCount: number }): { rows: Record<string, unknown>[]; count: number } => ({ rows: r.rows as Record<string, unknown>[], count: Number(r.rowCount) })
  return {
    query: async (sql, values) => of(await pool.query(sql, values)),
    transaction: work => pool.transaction(c => work(async (sql, values) => of(await c.query(sql, values)))),
    close: () => pool.end(),
  }
}
await run(async where => openSql("postgres", client(where)), where => loadSql("postgres", client(where)))
