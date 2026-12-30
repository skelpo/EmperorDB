// The data layer for EmperorDB, in the process of the app. The indexes are those of the CMS.
import { rowCount, storeStatus } from "../src/access.ts"
import { layoutOfTable, openTable, tableStatus, treeOfIndex, treeOfRows } from "../src/catalog.ts"
import { cursorStatus, newCursor, next, seek } from "../src/cursor.ts"
import { type Engine, EXISTS, OK } from "../src/engine.ts"
import { keyI64, keyNull, keyText, keyThere, turnRound } from "../src/key.ts"
import { BOOL, getI32, getI64, I32, I64, isNull, isOutside, type Layout, newWriter, putBool, putI32, putI64, putNull, putOutside, putText, readFields, startRow, TEXT, textLength, type Writer } from "../src/row.ts"
import { type Request, Shared } from "../src/shared.ts"
import { begin, checkpoint, create, end, openStore, undo } from "../src/store.ts"
import { copyRow, copyText, entryId, findEntry, insertRow, startsWith, type Table, updateRow } from "../src/table.ts"
import { Answers } from "./answers.ts"
import type { Bytes, Column, Content, ContentType, Data, Fast, ListQuery, Loader, Menu, MenuItem, Relation, Revision, Role, Saved, Session, Status, User } from "./data.ts"

const LOG = 32 << 20
const encoder = new TextEncoder()
// One request at a time runs between two waits, so all share these.
const row = new Uint8Array(1_100_000), got = Buffer.alloc(4096), text = Buffer.alloc(262_144), spots = new Int32Array(3 * 20), keys = new Uint8Array(2048 + 64), key = keys.subarray(0, 2048) // behind it is room for numbers

type Field = [name: string, kind: number, optional?: boolean]

/** A table whose rows are objects outside. Field 0 is the id. */
class Rows<T> {
  readonly t: Table
  readonly layout: Layout
  private readonly w: Writer
  private readonly e: Engine
  private readonly fields: Field[]
  private readonly make: (r: Rows<T>) => T

  /** The database makes the table when it is not there yet. An index is named after its fields; one with `-` sorts down. */
  constructor(make: (r: Rows<T>) => T, e: Engine, name: string, fields: Field[], indexes: [unique: boolean, ...fields: string[]][]) {
    this.e = e
    this.make = make
    this.fields = fields
    const described = fields.flatMap(([field, kind, optional]) => [kind, optional ? 1 : 0, field.length, ...encoder.encode(field)])
    const wanted = indexes.flatMap(([unique, ...names]) => {
      const index = names.join()
      return [0, 0, 0, 0, 0, unique ? 1 : 0, names.length, index.length, ...names.flatMap(n => [this.field(n.replace("-", "")), n.startsWith("-") ? 1 : 0]), ...encoder.encode(index)]
    })
    this.t = openTable(e, encoder.encode(name), new Uint8Array(described), fields.length, new Uint8Array(wanted), indexes.length)
    if (tableStatus(this.t) !== OK) throw problem(e, `the table ${name} cannot be opened: ${tableStatus(this.t)}`)
    this.layout = layoutOfTable(this.t)
    this.w = newWriter(this.layout, row)
  }
  field(name: string): number { return this.fields.findIndex(f => f[0] === name) }

  /** Writes `x` into `row`. Texts in `keep` stay where they are, outside, with these lengths. */
  private write(x: T, keep: Map<number, number> | null): void {
    const w = this.w, o = x as Record<string, unknown>, fields = this.fields
    startRow(w, 0n)
    for (let f = 0; f < fields.length; f++) {
      const v = o[fields[f][0]], kind = fields[f][1]
      if (v === null || v === undefined) putNull(w, f)
      else if (kind === I64) putI64(w, f, BigInt(v as number))
      else if (kind === I32) putI32(w, f, v as number)
      else if (kind === BOOL) putBool(w, f, v as boolean)
      else if (keep !== null && keep.has(f)) putOutside(w, f, keep.get(f)!)
      else { const b = encoder.encode(v as string); putText(w, f, b, b.length) }
    }
  }
  insert(x: T): number { this.write(x, null); return insertRow(this.e, this.t, row, 0n) }

  /** Replaces a row. `changed` says which of its fields differ. */
  update(x: T, changed: string[]): number {
    const keep = new Map<number, number>(), l = this.layout
    if (copyRow(this.e, this.t, BigInt((x as { id: number }).id), got) === 0) throw problem(this.e, "a row is missing")
    this.fields.forEach(([name, kind], f) => { if (kind === TEXT && !isNull(got, 0, f) && isOutside(l, got, 0, f) && !changed.includes(name)) keep.set(f, textLength(l, got, 0, f)) })
    this.write(x, keep)
    return updateRow(this.e, this.t, row, 0n)
  }

  get(id: bigint): T | null {
    if (copyRow(this.e, this.t, id, got) === 0) { check(this.e); return null }
    readFields(this.layout, got, 0, spots)
    this.at = id
    return this.make(this)
  }
  at = 0n
  i32(f: number): number { return spots[f * 3 + 1] }
  i64(f: number): number { return spots[f * 3 + 2] * 4294967296 + (spots[f * 3 + 1] >>> 0) }
  bool(f: number): boolean { return spots[f * 3 + 1] !== 0 }
  i64OrNull(f: number): number | null { return spots[f * 3] === 0 ? null : this.i64(f) }
  text(f: number): string {
    const a = spots[f * 3 + 1], b = spots[f * 3 + 2]
    if (spots[f * 3] === 1) return got.toString("utf8", a, a + b)
    if (!copyText(this.e, this.t, this.at, f, text)) throw problem(this.e, "a text is missing")
    return text.toString("utf8", 0, b)
  }
  textOrNull(f: number): string | null { return spots[f * 3] === 0 ? null : this.text(f) }
  /** The row whose entry in index `i` starts with the first `n` bytes of `key`. */
  byKey(i: number, n: number): T | null {
    const at = findEntry(this.e, this.t, treeOfIndex(this.t, i), key, n)
    if (at === 0) { check(this.e); return null }
    return this.get(entryId(this.e, at))
  }
  /** The ids of all entries of index `i` that start with the first `n` bytes of `key`, in their order. */
  ids(i: number, n: number): bigint[] {
    const out: bigint[] = []
    seek(this.e, cursor, treeOfIndex(this.t, i), key, n)
    for (let at = next(this.e, cursor); at !== 0 && startsWith(this.e, at, key, n); at = next(this.e, cursor)) out.push(entryId(this.e, at))
    if (cursorStatus(cursor) !== OK) throw problem(this.e, "a scan failed")
    return out
  }
}
const cursor = newCursor()

const problem = (e: Engine, what: string): Error => new Error(`EmperorDB: ${what}, status ${storeStatus(e)}`)
function check(e: Engine): void { if (storeStatus(e) !== OK) throw problem(e, "a call failed") }
/** Adds a text to `key` and returns where the next field goes. One without room makes the key longer than any in the database, so it finds nothing. */
function addText(at: number, s: string): number { const b = encoder.encode(s), to = keyText(key, at, b, b.length); return to === 0 ? key.length : to }

class Tables {
  readonly types: Rows<ContentType>
  readonly roles: Rows<Role>
  readonly users: Rows<User>
  readonly sessions: Rows<{ id: number; token: string; userId: number; expiresAt: string }>
  readonly content: Rows<Content>
  readonly relations: Rows<Relation>
  readonly revisions: Rows<Revision>
  readonly menus: Rows<Menu>
  readonly items: Rows<MenuItem>
  constructor(e: Engine) {
    this.types = new Rows(r => ({ id: r.i64(0), slug: r.text(1), isRoutable: r.bool(2), urlPattern: r.textOrNull(3), fieldsSchema: r.text(4), currentRevision: r.i32(5), sortOrder: r.i32(6) }), e, "types", [["id", I64], ["slug", TEXT], ["isRoutable", BOOL], ["urlPattern", TEXT, true], ["fieldsSchema", TEXT], ["currentRevision", I32], ["sortOrder", I32]], [[true, "slug"], [false, "sortOrder"]])
    this.roles = new Rows(r => ({ id: r.i64(0), slug: r.text(1), capabilities: r.text(2) }), e, "roles", [["id", I64], ["slug", TEXT], ["capabilities", TEXT]], [[true, "slug"]])
    this.users = new Rows(r => ({ id: r.i64(0), email: r.text(1), displayName: r.text(2), roleId: r.i64(3), status: r.text(4) }), e, "users", [["id", I64], ["email", TEXT], ["displayName", TEXT], ["roleId", I64], ["status", TEXT]], [[true, "email"]])
    this.sessions = new Rows(r => ({ id: r.i64(0), token: r.text(1), userId: r.i64(2), expiresAt: r.text(3) }), e, "sessions", [["id", I64], ["token", TEXT], ["userId", I64], ["expiresAt", TEXT]], [[true, "token"]])
    this.content = new Rows(r => ({ id: r.i64(0), typeId: r.i32(1), typeSlug: r.text(2), slug: r.text(3), locale: r.text(4), translationGroupId: r.i64(5), status: r.text(6) as Status, title: r.text(7), fields: r.text(8), seo: r.text(9), ai: r.text(10), authorId: r.i64OrNull(11), publishedAt: r.textOrNull(12), scheduledAt: r.textOrNull(13), revision: r.i32(14), schemaRevision: r.i32(15), createdAt: r.text(16), updatedAt: r.text(17) }), e, "content", [["id", I64], ["typeId", I32], ["typeSlug", TEXT], ["slug", TEXT], ["locale", TEXT], ["translationGroupId", I64], ["status", TEXT], ["title", TEXT], ["fields", TEXT], ["seo", TEXT], ["ai", TEXT],
      ["authorId", I64, true], ["publishedAt", TEXT, true], ["scheduledAt", TEXT, true], ["revision", I32], ["schemaRevision", I32], ["createdAt", TEXT], ["updatedAt", TEXT]],
      [[true, "typeSlug", "slug", "locale"], [false, "typeSlug", "status", "locale", "-publishedAt", "-id"], [false, "authorId"]])
    this.relations = new Rows(r => ({ id: r.i64(0), fromId: r.i64(1), fromField: r.text(2), toId: r.i64(3), sortOrder: r.i32(4) }), e, "relations", [["id", I64], ["fromId", I64], ["fromField", TEXT], ["toId", I64], ["sortOrder", I32]], [[false, "fromId", "fromField", "sortOrder"]])
    this.revisions = new Rows(r => ({ id: r.i64(0), contentId: r.i64(1), revision: r.i32(2), snapshot: r.text(3), authorId: r.i64OrNull(4)!, reason: r.textOrNull(5)!, createdAt: r.text(6) }), e, "revisions", [["id", I64], ["contentId", I64], ["revision", I32], ["snapshot", TEXT], ["authorId", I64, true], ["reason", TEXT, true], ["createdAt", TEXT]], [[true, "contentId", "revision"]])
    this.menus = new Rows(r => ({ id: r.i64(0), slug: r.text(1), label: r.text(2) }), e, "menus", [["id", I64], ["slug", TEXT], ["label", TEXT]], [[true, "slug"]])
    this.items = new Rows(r => ({ id: r.i64(0), menuId: r.i64(1), parentId: r.i64OrNull(2), label: r.text(3), url: r.textOrNull(4), contentId: r.i64OrNull(5), target: r.text(6), sortOrder: r.i32(7) }), e, "items", [["id", I64], ["menuId", I64], ["parentId", I64, true], ["label", TEXT], ["url", TEXT, true], ["contentId", I64, true], ["target", TEXT], ["sortOrder", I32]], [[false, "menuId", "parentId", "sortOrder"]])
  }
}
const folderOf = (path: string): Uint8Array => encoder.encode(path)

/** The start of the key of a list, for `lean/`. */
export function listKey(typeSlug: string, status: string, locale: string): { key: Uint8Array; n: number } { return { key, n: addText(addText(addText(0, typeSlug), status), locale) } }

/** The database without waiting: what openEmperor and lean/ have in common. */
export function openWork(path: string, megabytes: number): { e: Engine; work: Work; answers: Answers } {
  const e = openStore(folderOf(path), megabytes * 64), t = new Tables(e), c = t.content, l = c.layout
  check(e)
  const PUBLISHED = c.field("publishedAt"), AUTHOR = c.field("authorId"), REVISION = c.field("revision")
  const answers = new Answers(e, c.t, t.relations.t, t.menus.t, t.items.t)
  let revisions = Number(rowCount(e, treeOfRows(t.revisions.t))) // none is ever deleted

  /** Goes to where `after` is in the list, or to its start. */
  function seekList(prefix: number, after: { publishedAt: string | null; id: number } | null): void {
    let at = prefix
    if (after !== null) {
      at = after.publishedAt === null ? keyNull(key, at) : addText(keyThere(key, at), after.publishedAt)
      turnRound(key, prefix, at)
      const id = at
      at = keyI64(key, at, BigInt(after.id))
      turnRound(key, id, at)
    }
    seek(e, cursor, treeOfIndex(c.t, 1), key, at)
  }
  const work: Work = {
    types() { return t.types.ids(1, 0).map(id => t.types.get(id)!) },
    contentById(id) { return c.get(BigInt(id)) },
    contentBySlug(typeSlug, slug, locale) { return c.byKey(0, addText(addText(addText(0, typeSlug), slug), locale)) },
    related(fromId) {
      const out = []
      for (const id of t.relations.ids(0, keyI64(key, 0, BigInt(fromId)))) {
        const r = t.relations.get(id)!, to = c.get(BigInt(r.toId))
        if (to !== null) out.push({ field: r.fromField, content: to })
      }
      return out
    },
    list(q: ListQuery) {
      const n = addText(addText(addText(0, q.typeSlug), q.status), q.locale), ids: bigint[] = [], after = q.after
      seekList(n, after !== null && after.publishedAt !== null ? after : null)
      let jumped = false
      for (let at = next(e, cursor); at !== 0 && startsWith(e, at, key, n) && ids.length < q.limit; at = next(e, cursor)) {
        const id = entryId(e, at)
        if (after !== null || q.authorId !== null) {
          if (copyRow(e, c.t, id, got) === 0) throw problem(e, "an entry has no row")
          if (after !== null && after.publishedAt !== null && id === BigInt(after.id) && !isNull(got, 0, PUBLISHED)) continue // the one it starts after
          if (after !== null && after.publishedAt === null && id >= BigInt(after.id)) {
            // Without a time the id decides. Rows without one come last and by their id, so there it can go to the place at once.
            if (!jumped && isNull(got, 0, PUBLISHED)) { jumped = true; seekList(n, after) }
            continue
          }
          if (q.authorId !== null && (isNull(got, 0, AUTHOR) || getI64(l, got, 0, AUTHOR) !== BigInt(q.authorId))) continue
        }
        ids.push(id)
      }
      if (cursorStatus(cursor) !== OK) throw problem(e, "a list failed")
      return ids.map(id => c.get(id)!)
    },
    menu(slug) { return t.menus.byKey(0, addText(0, slug)) },
    menuItems(menuId) { return t.items.ids(0, keyI64(key, 0, BigInt(menuId))).map(id => t.items.get(id)!) },
    session(id, now) {
      const s = t.sessions.byKey(0, addText(0, id))
      return s === null || s.expiresAt <= now ? null : { id: s.token, userId: s.userId, expiresAt: s.expiresAt }
    },
    user(id) { return t.users.get(BigInt(id)) },
    role(id) { return t.roles.get(BigInt(id)) },
    save(x, was, changed: Column[], snapshot, authorId, reason): Saved {
      if (copyRow(e, c.t, BigInt(x.id), got) === 0 || getI32(l, got, 0, REVISION) !== was) { check(e); return "conflict" }
      if (begin(e, 0n) !== OK) throw problem(e, "a transaction cannot start")
      let status = c.update(x, changed)
      if (status === EXISTS) { undo(e); return "slugTaken" }
      if (status === OK) status = t.revisions.insert({ id: revisions + 1, contentId: x.id, revision: x.revision, snapshot, authorId, reason, createdAt: x.updatedAt })
      if (status !== OK) { undo(e); throw problem(e, `a page was refused with ${status}`) }
      status = end(e)
      if (status !== OK) throw problem(e, `a transaction failed with ${status}`)
      revisions++
      return "ok"
    },
  }
  return { e, work, answers }
}

export async function openEmperor(path: string, megabytes: number): Promise<Data> {
  const { e, work, answers } = openWork(path, megabytes), shared = new Shared(e, path)
  const fast: Fast = {
    setTypes(all) { answers.setTypes(all) },
    page(typeSlug, slug, locale, relations) { const x = answers.page(key, addText(addText(addText(0, typeSlug), slug), locale), relations); check(e); return x },
    list(q, relations) {
      if (q.after !== null || q.authorId === 0) return undefined
      const x = answers.list(key, addText(addText(addText(0, q.typeSlug), q.status), q.locale), q.limit, q.authorId ?? 0, relations)
      check(e)
      return x
    },
    menu(slug, locale) { const x = answers.menu(key, addText(0, slug), locale); check(e); return x },
    free(x) { answers.free(x) },
  }
  const failed = (status: number): Error => problem(e, `a sync failed with ${status}`)
  return new View(work, fast, shared, shared.request(), failed)
}

type Waiting = Omit<Data, "request" | "saved" | "close" | "fast">
export type Work = { [K in keyof Waiting]: (...a: Parameters<Waiting[K]>) => Awaited<ReturnType<Waiting[K]>> }

/** The answers of one request: what it has seen counts for its `saved`. */
class FastView implements Fast {
  private readonly all: Fast
  private readonly r: Request
  constructor(all: Fast, r: Request) { this.all = all; this.r = r }
  setTypes(all: ContentType[]) { this.all.setTypes(all) }
  page(typeSlug: string, slug: string, locale: string, relations: boolean) { return this.r.run(() => this.all.page(typeSlug, slug, locale, relations)) }
  list(q: ListQuery, relations: boolean) { return this.r.run(() => this.all.list(q, relations)) }
  menu(slug: string, locale: string) { return this.r.run(() => this.all.menu(slug, locale)) }
  free(x: Bytes) { this.all.free(x) }
}

/** What one request does. No method of `Work` waits for anything before it is done with the engine. */
class View implements Data {
  readonly fast: Fast
  private readonly all: Work
  private readonly quick: Fast
  private readonly shared: Shared
  private readonly r: Request
  private readonly failed: (status: number) => Error

  constructor(all: Work, quick: Fast, shared: Shared, r: Request, failed: (status: number) => Error) { this.fast = new FastView(quick, r); this.all = all; this.quick = quick; this.shared = shared; this.r = r; this.failed = failed }

  request(): Data { return new View(this.all, this.quick, this.shared, this.shared.request(), this.failed) }
  async types() { return this.r.run(() => this.all.types()) }
  async contentById(id: number) { return this.r.run(() => this.all.contentById(id)) }
  async contentBySlug(typeSlug: string, slug: string, locale: string) { return this.r.run(() => this.all.contentBySlug(typeSlug, slug, locale)) }
  async related(fromId: number) { return this.r.run(() => this.all.related(fromId)) }
  async list(q: ListQuery) { return this.r.run(() => this.all.list(q)) }
  async menu(slug: string) { return this.r.run(() => this.all.menu(slug)) }
  async menuItems(menuId: number) { return this.r.run(() => this.all.menuItems(menuId)) }
  async session(id: string, now: string) { return this.r.run(() => this.all.session(id, now)) }
  async user(id: number) { return this.r.run(() => this.all.user(id)) }
  async role(id: number) { return this.r.run(() => this.all.role(id)) }
  async save(x: Content, was: number, changed: Column[], snapshot: string, authorId: number, reason: string) { return this.r.run(() => this.all.save(x, was, changed, snapshot, authorId, reason)) }
  async saved() { const status = await this.r.saved(); if (status !== OK) throw this.failed(status) }
  async close() { this.shared.close() }
}

export async function loadEmperor(path: string): Promise<Loader> {
  const made = create(folderOf(path), LOG)
  if (made !== OK) throw new Error(`EmperorDB: no new database in ${path}, status ${made}`)
  const e = openStore(folderOf(path), 256 * 64), t = new Tables(e)
  check(e)
  let sessions = 0
  const add = <T>(to: Rows<T>, x: T): void => { const s = to.insert(x); if (s !== OK) throw problem(e, `a row was refused with ${s}`) }
  return {
    type: x => add(t.types, x), role: x => add(t.roles, x), user: x => add(t.users, x), content: x => add(t.content, x), relation: x => add(t.relations, x),
    revision: x => add(t.revisions, x), menu: x => add(t.menus, x), menuItem: x => add(t.items, x),
    session: x => add(t.sessions, { id: ++sessions, token: x.id, userId: x.userId, expiresAt: x.expiresAt }),
    async pause() {},
    async done() { if (checkpoint(e) !== OK || new Shared(e, path).close() !== OK) throw problem(e, "the last sync failed") },
  }
}
