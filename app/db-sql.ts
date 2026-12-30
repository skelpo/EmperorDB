// The data layer for MySQL and Postgres. Tables and indexes are those of the CMS; a client only sends queries.
import type { Column, Content, ContentType, Data, ListQuery, Loader, Menu, MenuItem, Role, Saved, Session, User } from "./data.ts"

export interface Result { rows: Record<string, unknown>[]; count: number }
export type Query = (sql: string, values: unknown[]) => Promise<Result>
/** A pool of connections. `transaction` commits what `work` did, or takes it back when it throws. */
export interface Client { query: Query; transaction<T>(work: (query: Query) => Promise<T>): Promise<T>; close(): Promise<void> }
export type Dialect = "mysql" | "postgres"

const INT = "int", TEXT = "text", JSON_TEXT = "json", TIME = "time", BOOL = "bool", SHORT = "short"
type Kind = typeof INT | typeof TEXT | typeof JSON_TEXT | typeof TIME | typeof BOOL | typeof SHORT
type Columns = Record<string, Kind | [Kind]> // in brackets: may be null
const TABLES: Record<string, Columns> = {
  contentTypes: { id: INT, slug: SHORT, isRoutable: BOOL, urlPattern: [SHORT], fieldsSchema: JSON_TEXT, currentRevision: INT, sortOrder: INT },
  roles: { id: INT, slug: SHORT, capabilities: JSON_TEXT },
  users: { id: INT, email: SHORT, displayName: SHORT, roleId: INT, status: SHORT },
  sessions: { id: SHORT, userId: INT, expiresAt: TIME },
  content: { id: INT, typeId: INT, typeSlug: SHORT, slug: SHORT, locale: SHORT, translationGroupId: INT, status: SHORT, title: SHORT, fields: JSON_TEXT, seo: JSON_TEXT, ai: JSON_TEXT, authorId: [INT],
    publishedAt: [TIME], scheduledAt: [TIME], revision: INT, schemaRevision: INT, createdAt: TIME, updatedAt: TIME },
  contentRelations: { id: INT, fromId: INT, fromField: SHORT, toId: INT, sortOrder: INT },
  contentRevisions: { id: INT, contentId: INT, revision: INT, snapshot: JSON_TEXT, authorId: [INT], reason: [SHORT], createdAt: TIME },
  menus: { id: INT, slug: SHORT, label: SHORT },
  menuItems: { id: INT, menuId: INT, parentId: [INT], label: SHORT, url: [SHORT], contentId: [INT], target: SHORT, sortOrder: INT },
}
const TYPES: Record<Dialect, Record<Kind, string>> = {
  mysql: { int: "BIGINT", text: "TEXT", json: "JSON", time: "DATETIME", bool: "TINYINT(1)", short: "VARCHAR(191)" },
  postgres: { int: "BIGINT", text: "TEXT", json: "JSONB", time: "TIMESTAMP(0)", bool: "BOOLEAN", short: "VARCHAR(191)" },
}
const UNIQUE = ["contentTypes(slug)", "roles(slug)", "users(email)", "content(typeSlug,slug,locale)", "contentRevisions(contentId,revision)", "menus(slug)"]
const INDEXES = ["contentTypes(sortOrder,id)", "content(typeSlug,status,locale,publishedAt-,id-)", "content(authorId)", "contentRelations(fromId,fromField,sortOrder)", "menuItems(menuId,parentId+,sortOrder,id)"]

/** SQL is written for MySQL; for Postgres the names get its quotes and the values their numbers. */
function spell(dialect: Dialect, sql: string): string {
  if (dialect === "mysql") return sql.replace(/ NULLS (FIRST|LAST)/g, "")
  let n = 0
  return sql.replaceAll("`", '"').replace(/\?/g, () => `$${++n}`)
}
const two = (n: unknown): string => String(n).padStart(2, "0")
function timeText(v: unknown): string {
  if (typeof v === "string") return v.slice(0, 19)
  const t = v as Record<string, unknown>
  return `${String(t.year)}-${two(t.month)}-${two(t.day)} ${two(t.hour)}:${two(t.minute)}:${two(t.second)}`
}
/** The columns of a table for a SELECT, and what turns a row of the client into one of the app. */
function reader<T>(dialect: Dialect, table: string, alias = ""): { columns: string; read: (row: Record<string, unknown>) => T } {
  const all = Object.entries(TABLES[table]).map(([name, k]) => [name, typeof k === "string" ? k : k[0]] as const)
  const cast = dialect === "postgres" ? "::text" : "" // so that no client makes objects of times and JSON
  return {
    columns: all.map(([n, k]) => `${alias}\`${n}\`${k === TIME || k === JSON_TEXT ? `${cast} AS \`${n}\`` : ""}`).join(", "),
    read(row) {
      const out: Record<string, unknown> = {}
      for (let i = 0; i < all.length; i++) {
        const name = all[i][0], kind = all[i][1], v = row[name]
        out[name] = v === null || v === undefined ? null : kind === INT ? Number(v) : kind === BOOL ? v === true || Number(v) === 1 : kind === TIME ? timeText(v)
          : kind === JSON_TEXT && typeof v !== "string" ? JSON.stringify(v) : v
      }
      return out as T
    },
  }
}

export function openSql(dialect: Dialect, client: Client): Data {
  const s = (sql: string): string => spell(dialect, sql)
  const content = reader<Content>(dialect, "content"), types = reader<ContentType>(dialect, "contentTypes"), menus = reader<Menu>(dialect, "menus"), items = reader<MenuItem>(dialect, "menuItems")
  const sessions = reader<Session>(dialect, "sessions"), users = reader<User>(dialect, "users"), roles = reader<Role>(dialect, "roles"), joined = reader<Content>(dialect, "content", "c.")
  const all = async <T>(r: { read: (row: Record<string, unknown>) => T }, sql: string, ...x: unknown[]): Promise<T[]> => (await client.query(sql, x)).rows.map(r.read)
  const one = async <T>(r: { read: (row: Record<string, unknown>) => T }, sql: string, ...x: unknown[]): Promise<T | null> => { const { rows } = await client.query(sql, x); return rows.length === 0 ? null : r.read(rows[0]) }
  const TYPE_LIST = s(`SELECT ${types.columns} FROM \`contentTypes\` ORDER BY \`sortOrder\`, \`id\``)
  const BY_ID = s(`SELECT ${content.columns} FROM \`content\` WHERE \`id\` = ?`), BY_SLUG = s(`SELECT ${content.columns} FROM \`content\` WHERE \`typeSlug\` = ? AND \`slug\` = ? AND \`locale\` = ?`)
  const RELATED = s(`SELECT ${joined.columns}, r.\`fromField\` AS \`fromField\` FROM \`contentRelations\` r JOIN \`content\` c ON c.\`id\` = r.\`toId\` WHERE r.\`fromId\` = ? ORDER BY r.\`fromField\`, r.\`sortOrder\``)
  const MENU = s(`SELECT ${menus.columns} FROM \`menus\` WHERE \`slug\` = ?`), ITEMS = s(`SELECT ${items.columns} FROM \`menuItems\` WHERE \`menuId\` = ? ORDER BY \`parentId\` NULLS FIRST, \`sortOrder\`, \`id\``)
  const SESSION = s(`SELECT ${sessions.columns} FROM \`sessions\` WHERE \`id\` = ? AND \`expiresAt\` > ?`), USER = s(`SELECT ${users.columns} FROM \`users\` WHERE \`id\` = ?`), ROLE = s(`SELECT ${roles.columns} FROM \`roles\` WHERE \`id\` = ?`)
  const TAKEN = s("SELECT `id` FROM `content` WHERE `typeSlug` = ? AND `slug` = ? AND `locale` = ? AND `id` <> ?")
  const REVISION = s(dialect === "mysql" ? "INSERT INTO `contentRevisions` (`contentId`, `revision`, `snapshot`, `authorId`, `reason`, `createdAt`) VALUES (?, ?, ?, ?, ?, ?)"
    : "INSERT INTO `contentRevisions` (`id`, `contentId`, `revision`, `snapshot`, `authorId`, `reason`, `createdAt`) VALUES (nextval('revisionids'), ?, ?, ?, ?, ?, ?)")
  return {
    types: () => all(types, TYPE_LIST),
    contentById: id => one(content, BY_ID, id),
    contentBySlug: (typeSlug, slug, locale) => one(content, BY_SLUG, typeSlug, slug, locale),
    async related(fromId) { return (await client.query(RELATED, [fromId])).rows.map(r => ({ field: r.fromField as string, content: joined.read(r) })) },
    async list(l: ListQuery) {
      let sql = `SELECT ${content.columns} FROM \`content\` WHERE \`typeSlug\` = ? AND \`status\` = ? AND \`locale\` = ?`
      const x: unknown[] = [l.typeSlug, l.status, l.locale]
      if (l.authorId !== null) { sql += " AND `authorId` = ?"; x.push(l.authorId) }
      if (l.after !== null && l.after.publishedAt !== null) { sql += " AND (`publishedAt` < ? OR (`publishedAt` = ? AND `id` < ?))"; x.push(l.after.publishedAt, l.after.publishedAt, l.after.id) }
      else if (l.after !== null) { sql += " AND `id` < ?"; x.push(l.after.id) }
      return all(content, s(`${sql} ORDER BY \`publishedAt\` DESC NULLS LAST, \`id\` DESC LIMIT ${l.limit}`), ...x) // a number, checked by the app
    },
    menu: slug => one(menus, MENU, slug),
    menuItems: menuId => all(items, ITEMS, menuId),
    session: (id, now) => one(sessions, SESSION, id, now),
    user: id => one(users, USER, id),
    role: id => one(roles, ROLE, id),
    async save(row, was, changed: Column[], snapshot, authorId, reason): Promise<Saved> {
      const refused = { why: "ok" as Saved }
      try {
        await client.transaction(async query => {
          if (changed.includes("slug") && (await query(TAKEN, [row.typeSlug, row.slug, row.locale, row.id])).rows.length > 0) { refused.why = "slugTaken"; throw refused }
          const r = await query(s(`UPDATE \`content\` SET ${changed.map(c => `\`${c}\` = ?`).join(", ")} WHERE \`id\` = ? AND \`revision\` = ?`), [...changed.map(c => row[c]), row.id, was])
          if (r.count === 0) { refused.why = "conflict"; throw refused }
          await query(REVISION, [row.id, row.revision, snapshot, authorId, reason, row.updatedAt])
        })
      } catch (e) { if (e !== refused) throw e }
      return refused.why
    },
    fast: null,
    request() { return this },
    async saved() { /* COMMIT has waited for the disk */ },
    close: () => client.close(),
  }
}

export async function loadSql(dialect: Dialect, client: Client): Promise<Loader> {
  const run = (sql: string): Promise<Result> => client.query(spell(dialect, sql), [])
  for (const [table, columns] of Object.entries(TABLES)) {
    const list = Object.entries(columns).map(([name, k]) => `\`${name}\` ${TYPES[dialect][typeof k === "string" ? k : k[0]]}${typeof k === "string" ? " NOT NULL" : ""}`)
    if (table === "contentRevisions" && dialect === "mysql") list[0] += " AUTO_INCREMENT"
    await run(`CREATE TABLE \`${table}\` (${list.join(", ")}, PRIMARY KEY (\`id\`))`)
  }
  const waiting = new Map<string, unknown[][]>()
  const send = async (table: string, rows: unknown[][]): Promise<void> => {
    const names = Object.keys(TABLES[table]), one = `(${names.map(() => "?").join(", ")})`
    await client.query(spell(dialect, `INSERT INTO \`${table}\` (${names.map(n => `\`${n}\``).join(", ")}) VALUES ${rows.map(() => one).join(", ")}`), rows.flat())
  }
  const pause = async (): Promise<void> => {
    const now = [...waiting]
    waiting.clear()
    for (const [table, rows] of now) for (let i = 0; i < rows.length; i += 50) await send(table, rows.slice(i, i + 50))
  }
  const add = (table: string, x: object): void => {
    const row = x as Record<string, unknown>, values = Object.keys(TABLES[table]).map(n => row[n] ?? null), rows = waiting.get(table)
    if (rows === undefined) waiting.set(table, [values])
    else rows.push(values)
  }
  return {
    type: x => add("contentTypes", x), role: x => add("roles", x), user: x => add("users", x), session: x => add("sessions", x), content: x => add("content", x),
    relation: x => add("contentRelations", x), revision: x => add("contentRevisions", x), menu: x => add("menus", x), menuItem: x => add("menuItems", x),
    pause,
    async done() {
      await pause()
      let n = 0
      for (const [unique, list] of [[true, UNIQUE], [false, INDEXES]] as const) for (const index of list) {
        const [table, fields] = index.slice(0, -1).split("(")
        const spelled = fields.split(",").map(f => f.endsWith("-") ? `\`${f.slice(0, -1)}\` DESC NULLS LAST` : f.endsWith("+") ? `\`${f.slice(0, -1)}\` NULLS FIRST` : `\`${f}\``)
        await run(`CREATE ${unique ? "UNIQUE " : ""}INDEX \`app_${++n}\` ON \`${table}\` (${spelled.join(", ")})`)
      }
      if (dialect === "postgres") {
        await run("CREATE SEQUENCE revisionids")
        await run("SELECT setval('revisionids', (SELECT coalesce(max(`id`), 0) + 1 FROM `contentRevisions`))")
        await run("VACUUM ANALYZE")
        await run("CHECKPOINT")
      } else for (const table of Object.keys(TABLES)) await run(`ANALYZE TABLE \`${table}\``)
      await client.close()
    },
  }
}
