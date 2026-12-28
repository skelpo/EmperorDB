// The app on SQLite; see server.ts.
import { loadSqlite, openSqlite } from "./db-sqlite.ts"
import { run } from "./server.ts"

await run(openSqlite, loadSqlite)
