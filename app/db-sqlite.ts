// The data layer for SQLite, in Node.js and in Bun. The indexes are those of the CMS.
import type { Column, Content, ContentType, Data, ListQuery, Loader, Menu, MenuItem, Related, Role, Saved, Session, User } from "./data.ts"

interface Statement { get(...x: unknown[]): unknown; all(...x: unknown[]): unknown[]; run(...x: unknown[]): { changes: number | bigint } }
interface Database { exec(sql: string): void; prepare(sql: string): Statement; close(): void }

const SCHEMA = `
CREATE TABLE contentTypes (id INTEGER PRIMARY KEY, slug TEXT NOT NULL UNIQUE, isRoutable INTEGER NOT NULL, urlPattern TEXT, fieldsSchema TEXT NOT NULL, currentRevision INTEGER NOT NULL, sortOrder INTEGER NOT NULL);
CREATE TABLE roles (id INTEGER PRIMARY KEY, slug TEXT NOT NULL UNIQUE, capabilities TEXT NOT NULL);
CREATE TABLE users (id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE, displayName TEXT NOT NULL, roleId INTEGER NOT NULL, status TEXT NOT NULL);
CREATE TABLE sessions (id TEXT PRIMARY KEY, userId INTEGER NOT NULL, expiresAt TEXT NOT NULL) WITHOUT ROWID;
CREATE TABLE content (id INTEGER PRIMARY KEY, typeId INTEGER NOT NULL, typeSlug TEXT NOT NULL, slug TEXT NOT NULL, locale TEXT NOT NULL, translationGroupId INTEGER NOT NULL, status TEXT NOT NULL,
  title TEXT NOT NULL, seo TEXT NOT NULL, ai TEXT NOT NULL, authorId INTEGER, publishedAt TEXT, scheduledAt TEXT, revision INTEGER NOT NULL, schemaRevision INTEGER NOT NULL,
  createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL, fields TEXT NOT NULL);
CREATE UNIQUE INDEX uq_content_slug ON content (typeSlug, slug, locale);
CREATE INDEX idx_content_published ON content (typeSlug, status, locale, publishedAt DESC, id DESC);
CREATE INDEX idx_content_author ON content (authorId);
CREATE TABLE contentRelations (id INTEGER PRIMARY KEY, fromId INTEGER NOT NULL, fromField TEXT NOT NULL, toId INTEGER NOT NULL, sortOrder INTEGER NOT NULL);
CREATE INDEX idx_relations_from ON contentRelations (fromId, fromField, sortOrder);
CREATE TABLE contentRevisions (id INTEGER PRIMARY KEY, contentId INTEGER NOT NULL, revision INTEGER NOT NULL, snapshot TEXT NOT NULL, authorId INTEGER, reason TEXT, createdAt TEXT NOT NULL);
CREATE UNIQUE INDEX uq_revisions ON contentRevisions (contentId, revision);
CREATE TABLE menus (id INTEGER PRIMARY KEY, slug TEXT NOT NULL UNIQUE, label TEXT NOT NULL);
CREATE TABLE menuItems (id INTEGER PRIMARY KEY, menuId INTEGER NOT NULL, parentId INTEGER, label TEXT NOT NULL, url TEXT, contentId INTEGER, target TEXT NOT NULL, sortOrder INTEGER NOT NULL);
CREATE INDEX idx_menuItems_tree ON menuItems (menuId, parentId, sortOrder);`

async function openFile(path: string, megabytes: number): Promise<Database> {
  let db: Database
  if ("bun" in process.versions) {
    const name = "bun:sqlite" // Node.js must not look for it
    const { Database } = (await import(name)) as { Database: { new (path: string): Database; setCustomSQLite(path: string): void } }
    if (process.platform === "darwin") { // Bun takes Apple's SQLite, whose commit does not wait for the disk even with fullfsync
      if (!process.env.SQLITE) throw new Error("SQLITE: the path of an ordinary libsqlite3.dylib")
      Database.setCustomSQLite(process.env.SQLITE)
    }
    db = new Database(path)
  } else db = new (await import("node:sqlite")).DatabaseSync(path) as unknown as Database
  // A confirmed change is on the disk: FULL syncs each commit, and on macOS fullfsync waits for the disk itself.
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA fullfsync = 1; PRAGMA checkpoint_fullfsync = 1; PRAGMA cache_size = -${megabytes * 1024}; PRAGMA mmap_size = 0;`)
  return db
}

export async function openSqlite(path: string, megabytes: number): Promise<Data> {
  const db = await openFile(path, megabytes), q = (sql: string): Statement => db.prepare(sql)
  const one = <T>(s: Statement, ...x: unknown[]): T | null => (s.get(...x) ?? null) as T | null
  const byId = q("SELECT * FROM content WHERE id = ?"), bySlug = q("SELECT * FROM content WHERE typeSlug = ? AND slug = ? AND locale = ?")
  const related = q("SELECT c.*, r.fromField AS fromField FROM contentRelations r JOIN content c ON c.id = r.toId WHERE r.fromId = ? ORDER BY r.fromField, r.sortOrder")
  const types = q("SELECT * FROM contentTypes ORDER BY sortOrder, id"), menu = q("SELECT * FROM menus WHERE slug = ?")
  const items = q("SELECT * FROM menuItems WHERE menuId = ? ORDER BY parentId, sortOrder, id")
  const session = q("SELECT * FROM sessions WHERE id = ? AND expiresAt > ?"), user = q("SELECT * FROM users WHERE id = ?"), role = q("SELECT * FROM roles WHERE id = ?")
  const taken = q("SELECT id FROM content WHERE typeSlug = ? AND slug = ? AND locale = ? AND id <> ?")
  const revision = q("INSERT INTO contentRevisions (contentId, revision, snapshot, authorId, reason, createdAt) VALUES (?, ?, ?, ?, ?, ?)")
  const made = new Map<string, Statement>() // for texts that depend on the request
  const prepared = (sql: string): Statement => { let s = made.get(sql); if (s === undefined) made.set(sql, s = q(sql)); return s }
  return {
    async types() { return (types.all() as (Omit<ContentType, "isRoutable"> & { isRoutable: number })[]).map(t => ({ ...t, isRoutable: t.isRoutable === 1 })) },
    async contentById(id) { return one<Content>(byId, id) },
    async contentBySlug(typeSlug, slug, locale) { return one<Content>(bySlug, typeSlug, slug, locale) },
    async related(fromId) { return (related.all(fromId) as (Content & { fromField: string })[]).map((c): Related => ({ field: c.fromField, content: c })) },
    async list(l: ListQuery) {
      let sql = "SELECT * FROM content WHERE typeSlug = ? AND status = ? AND locale = ?"
      const x: unknown[] = [l.typeSlug, l.status, l.locale]
      if (l.authorId !== null) { sql += " AND authorId = ?"; x.push(l.authorId) }
      if (l.after !== null && l.after.publishedAt !== null) { sql += " AND (publishedAt < ? OR (publishedAt = ? AND id < ?))"; x.push(l.after.publishedAt, l.after.publishedAt, l.after.id) }
      else if (l.after !== null) { sql += " AND id < ?"; x.push(l.after.id) }
      return prepared(sql + " ORDER BY publishedAt DESC, id DESC LIMIT ?").all(...x, l.limit) as Content[]
    },
    async menu(slug) { return one<Menu>(menu, slug) },
    async menuItems(menuId) { return items.all(menuId) as MenuItem[] },
    async session(id, now) { return one<Session>(session, id, now) },
    async user(id) { return one<User>(user, id) },
    async role(id) { return one<Role>(role, id) },
    async save(row, was, changed: Column[], snapshot, authorId, reason): Promise<Saved> {
      db.exec("BEGIN IMMEDIATE")
      try {
        let result: Saved = "ok"
        if (changed.includes("slug") && taken.get(row.typeSlug, row.slug, row.locale, row.id)) result = "slugTaken"
        else {
          const r = prepared(`UPDATE content SET ${changed.map(c => c + " = ?").join(", ")} WHERE id = ? AND revision = ?`).run(...changed.map(c => row[c]), row.id, was)
          if (Number(r.changes) === 0) result = "conflict"
          else revision.run(row.id, row.revision, snapshot, authorId, reason, row.updatedAt)
        }
        db.exec(result === "ok" ? "COMMIT" : "ROLLBACK")
        return result
      } catch (e) { db.exec("ROLLBACK"); throw e }
    },
    fast: null,
    request() { return this as Data },
    async saved() { /* COMMIT has waited for the disk */ },
    async close() { db.close() },
  }
}

export async function loadSqlite(path: string): Promise<Loader> {
  const db = await openFile(path, 256)
  db.exec(SCHEMA)
  const made = new Map<string, Statement>()
  const add = (table: string, row: object): void => {
    let s = made.get(table)
    const names = Object.keys(row)
    if (s === undefined) made.set(table, s = db.prepare(`INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`))
    s.run(...Object.values(row).map(v => typeof v === "boolean" ? Number(v) : v))
  }
  db.exec("BEGIN")
  return {
    type: x => add("contentTypes", x), role: x => add("roles", x), user: x => add("users", x), session: x => add("sessions", x), content: x => add("content", x),
    relation: x => add("contentRelations", x), revision: x => add("contentRevisions", x), menu: x => add("menus", x), menuItem: x => add("menuItems", x),
    async pause() {},
    async done() { db.exec("COMMIT; ANALYZE; PRAGMA wal_checkpoint(TRUNCATE)"); db.close() },
  }
}
