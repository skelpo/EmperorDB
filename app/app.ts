// The app: a trimmed Skelpo CMS. Routes, checks and JSON are those of the CMS; `app-bench` has what was left out.
import { createHash } from "node:crypto"
import { Cache } from "./cache.ts"
import type { Bytes, Column, Content, ContentType, Data, Fast, Menu, MenuItem, Status, User } from "./data.ts"

export const DEFAULT_LOCALE = "en"
export const SLUG = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/

export interface Answer { status: number; body: string; etag?: string; bytes?: Bytes }
const sent = (bytes: Bytes): Answer => ({ status: 200, body: "", bytes })
export interface Capabilities { global: string[]; types: Record<string, string[]> }
export interface Auth { user: User; caps: Capabilities }
export interface FieldDef { name: string; type: string; required?: boolean; validation?: { minLength?: number; maxLength?: number } }
export interface Type extends ContentType { fields: FieldDef[] }
export interface Problem { field: string; constraint: string; message: string }
interface MenuNode { id: number; label: string; url: string | null; contentId: number | null; target: string; sortOrder: number; children: MenuNode[] }

export const json = (status: number, x: unknown): Answer => ({ status, body: JSON.stringify(x) })
export const refuse = (status: number, code: string, message: string, details?: unknown): Answer =>
  json(status, { error: details === undefined ? { code, message } : { code, message, details } })
export const iso = (t: string | null): string | null => t === null ? null : t.replace(" ", "T") + "Z"

/** The CMS's `can`: an own-rows right counts only for the owner. */
export function can(auth: Auth, action: string, typeSlug: string, owner?: number | null): boolean {
  if (auth.caps.global.includes("*")) return true
  const caps = auth.caps.types[typeSlug] ?? auth.caps.types["*"] ?? []
  if (caps.includes(action)) return true
  return action === "update" && caps.includes("updateOwn") && owner === auth.user.id
}

export function checkFields(fields: Record<string, unknown>, defs: FieldDef[]): Problem[] {
  const out: Problem[] = []
  for (const d of defs) {
    const v = fields[d.name]
    if (v === undefined || v === null || v === "") {
      if (d.required) out.push({ field: d.name, constraint: "required", message: `Field '${d.name}' is required` })
      continue
    }
    const { minLength, maxLength } = d.validation ?? {}, n = String(v).length
    if (minLength !== undefined && n < minLength) out.push({ field: d.name, constraint: "minLength", message: `Field '${d.name}' must be at least ${minLength} characters` })
    if (maxLength !== undefined && n > maxLength) out.push({ field: d.name, constraint: "maxLength", message: `Field '${d.name}' must be at most ${maxLength} characters` })
  }
  return out
}
export function checkSeo(seo: Record<string, unknown>, title: string): Problem[] {
  const out: Problem[] = [], n = String(seo.metaDescription ?? "").trim().length
  if (n === 0) out.push({ field: "seo.metaDescription", constraint: "required", message: "metaDescription required to publish" })
  else if (n < 70 || n > 160) out.push({ field: "seo.metaDescription", constraint: "length", message: "metaDescription must be 70-160 characters" })
  if (title.length > 70) out.push({ field: "title", constraint: "maxLength", message: "title should be 70 chars or fewer" })
  return out
}

type Types = { bySlug: Map<string, Type>; byId: Map<number, Type> }

export class App {
  readonly data: Data
  readonly now: () => string
  readonly cache: Cache | null
  types: Types | null = null

  /** `now` gives the time as `YYYY-MM-DD HH:MM:SS`, so that a comparison can hold it still. */
  constructor(data: Data, now: () => string, cached: boolean) {
    this.data = data
    this.now = now
    this.cache = cached ? new Cache() : null
  }

  /** One request, from its parts to the answer. The answer may be sent: what it tells cannot be lost. */
  handle(method: string, url: string, token: string | null, body: string): Promise<Answer> { return new Handling(this).handle(method, url, token, body) }
}

/** One request. */
class Handling {
  private readonly app: App
  private readonly data: Data
  private readonly now: () => string
  private readonly cache: Cache | null
  private readonly fast: Fast | null // not with a cache, which keeps texts

  constructor(app: App) {
    this.app = app
    this.data = app.data.request()
    this.now = app.now
    this.cache = app.cache
    this.fast = app.cache === null ? this.data.fast : null
  }

  async handle(method: string, url: string, token: string | null, body: string): Promise<Answer> {
    const cut = url.indexOf("?"), path = cut < 0 ? url : url.slice(0, cut)
    const query = new URLSearchParams(cut < 0 ? "" : url.slice(cut + 1))
    const answer = await this.route(method, path.split("/").slice(1).map(decodeURIComponent), query, token, body)
    await this.data.saved()
    return answer
  }

  private async route(method: string, p: string[], query: URLSearchParams, token: string | null, body: string): Promise<Answer> {
    if (p[0] === "api" && p[1] === "v1") {
      if (p[2] === "content") {
        if (method === "GET" && p.length === 3) return this.list(query, token)
        if (method === "GET" && p.length === 6 && p[3] === "by-slug") return this.page(p[4], p[5], query, token)
        if (method === "PATCH" && p.length === 5 && p[3] === "by-id") return this.update(Number(p[4]), token, body)
        if (method === "POST" && p.length === 6 && p[3] === "by-id" && p[5] === "publish") return this.publish(Number(p[4]), token)
      }
      if (p[2] === "menus" && method === "GET" && p.length === 4) return this.menu(p[3], query)
    }
    return refuse(404, "notFound", "Route not found")
  }

  private async auth(token: string | null): Promise<Auth | null> {
    if (token === null || token.length !== 64) return null
    const session = await this.data.session(createHash("sha256").update(token).digest("hex"), this.now())
    if (session === null) return null
    const user = await this.data.user(session.userId)
    if (user === null || user.status !== "active") return null
    const role = await this.data.role(user.roleId)
    return role === null ? null : { user, caps: JSON.parse(role.capabilities) as Capabilities }
  }

  /** The content types stay in memory, as in the CMS. */
  private async registry(): Promise<Types> {
    if (this.app.types === null) {
      const types = await this.data.types(), all = types.map((t): Type => ({ ...t, fields: (JSON.parse(t.fieldsSchema) as { fields: FieldDef[] }).fields }))
      this.data.fast?.setTypes(types)
      this.app.types = { bySlug: new Map(all.map(t => [t.slug, t])), byId: new Map(all.map(t => [t.id, t])) }
    }
    return this.app.types
  }

  private async inflate(c: Content, relations: boolean): Promise<Record<string, unknown>> {
    const type = (await this.registry()).byId.get(c.typeId)
    let url: string | null = null
    if (type !== undefined && type.isRoutable && type.urlPattern !== null) {
      url = type.urlPattern.replace(":slug", c.slug)
      if (c.locale !== DEFAULT_LOCALE) url = `/${c.locale}/${url}`
      url = url.replace(/\/{2,}/g, "/")
    }
    const out: Record<string, unknown> = {
      id: c.id, type: c.typeSlug, slug: c.slug, locale: c.locale, translationGroupId: c.translationGroupId, status: c.status, title: c.title,
      fields: JSON.parse(c.fields), seo: JSON.parse(c.seo), ai: JSON.parse(c.ai), authorId: c.authorId,
      publishedAt: iso(c.publishedAt), scheduledAt: iso(c.scheduledAt), revision: c.revision, schemaRevision: c.schemaRevision,
      createdAt: iso(c.createdAt), updatedAt: iso(c.updatedAt), url,
    }
    if (relations) {
      const by: Record<string, unknown[]> = {}
      for (const r of await this.data.related(c.id)) (by[r.field] ??= []).push(await this.inflate(r.content, false))
      out.relations = by
    }
    return out
  }

  private async cached(key: string, deps: string[], make: () => Promise<Answer>): Promise<Answer> {
    if (this.cache === null) return make()
    const hit = this.cache.get(key)
    if (hit !== null) return hit
    const generation = this.cache.generation, answer = await make()
    // What goes into the cache is told to others without asking the database again, so it has to be safe first.
    await this.data.saved()
    answer.etag = `"${createHash("sha256").update(answer.body).digest("hex").slice(0, 32)}"`
    if (this.cache.generation === generation) this.cache.set(key, answer, deps)
    return answer
  }

  private async page(typeSlug: string, slug: string, query: URLSearchParams, token: string | null): Promise<Answer> {
    if (!(await this.registry()).bySlug.has(typeSlug)) return refuse(404, "notFound", `Unknown content type: ${typeSlug}`)
    const locale = query.get("locale") ?? DEFAULT_LOCALE, relations = (query.get("include") ?? "").split(",").includes("relations")
    if (this.fast !== null) {
      const x = this.fast.page(typeSlug, slug, locale, relations)
      if (x === null) return refuse(404, "notFound", "Content not found")
      if (x !== undefined) return sent(x)
    }
    const auth = await this.auth(token), c = await this.data.contentBySlug(typeSlug, slug, locale)
    if (c === null || (auth === null && c.status !== "published")) return refuse(404, "notFound", "Content not found")
    if (c.status !== "published") {
      if (!can(auth!, c.authorId === auth!.user.id ? "readDrafts" : "readOthersDrafts", c.typeSlug)) return refuse(403, "forbidden", "Cannot read drafts of this type")
      return json(200, { data: await this.inflate(c, relations) })
    }
    return this.cached(`page/${typeSlug}/${slug}:${locale}:${relations}`, [`content:${c.id}`], async () => json(200, { data: await this.inflate(c, relations) }))
  }

  private async list(query: URLSearchParams, token: string | null): Promise<Answer> {
    const typeSlug = query.get("type")
    if (typeSlug === null) return refuse(422, "validationError", "Query parameter `type` is required")
    if (!(await this.registry()).bySlug.has(typeSlug)) return refuse(404, "notFound", `Unknown content type: ${typeSlug}`)
    // The only order and only one status at a time: what the CMS's pages ask for.
    if ((query.get("sort") ?? "-publishedAt") !== "-publishedAt") return refuse(422, "validationError", "Only -publishedAt is supported")
    const status = (query.get("status") ?? "published") as Status
    if (!["draft", "review", "published", "archived"].includes(status)) return refuse(422, "validationError", "Unknown status")
    const locale = query.get("locale") ?? DEFAULT_LOCALE, asked = Number(query.get("limit") ?? 20), relations = (query.get("include") ?? "").split(",").includes("relations")
    const limit = Number.isInteger(asked) ? Math.min(Math.max(asked, 1), 100) : 20
    let authorId = query.has("authorId") ? Number(query.get("authorId")) : null
    if (authorId !== null && !Number.isSafeInteger(authorId)) return refuse(422, "validationError", "authorId must be a number")
    if (status !== "published") {
      const auth = await this.auth(token)
      if (auth === null) return refuse(401, "unauthorized", "Authentication required for draft reads")
      if (!can(auth, "readDrafts", typeSlug)) return refuse(403, "forbidden", `No readDrafts capability for ${typeSlug}`)
      if (!can(auth, "readOthersDrafts", typeSlug)) authorId = auth.user.id
    }
    const cursor = query.get("cursor") ?? ""
    if (this.fast !== null) {
      const x = this.fast.list({ typeSlug, status, locale, authorId, limit, after: readCursor(cursor) }, relations)
      if (x !== undefined) return sent(x)
    }
    const make = async (): Promise<Answer> => {
      const rows = await this.data.list({ typeSlug, status, locale, authorId, limit: limit + 1, after: readCursor(cursor) })
      const page = rows.slice(0, limit), last = page[page.length - 1], more = rows.length > limit
      const nextCursor = more ? Buffer.from(JSON.stringify({ publishedAt: last.publishedAt, id: last.id })).toString("base64url") : null
      const data: unknown[] = []
      for (const c of page) data.push(await this.inflate(c, relations))
      return json(200, { data, pagination: { nextCursor, hasMore: more } })
    }
    if (status !== "published") return make()
    // Whatever changes one of its rows also changes the list, so the list is all it depends on.
    return this.cached(`list/${typeSlug}/${locale}/${authorId}/${limit}/${relations}/${cursor}`, [`list:${typeSlug}:${locale}`], make)
  }

  private async menu(slug: string, query: URLSearchParams): Promise<Answer> {
    const locale = query.get("locale") ?? DEFAULT_LOCALE
    if (this.fast !== null) {
      const x = this.fast.menu(slug, locale)
      if (x === null) return refuse(404, "notFound", "Menu not found")
      if (x !== undefined) return sent(x)
    }
    return this.cached(`menu/${slug}:${locale}`, [`menu:${slug}`], async () => {
      const menu: Menu | null = await this.data.menu(slug)
      if (menu === null) return refuse(404, "notFound", "Menu not found")
      const items: MenuItem[] = await this.data.menuItems(menu.id), children = new Map<number | null, MenuNode[]>(), nodes: [MenuItem, MenuNode][] = []
      for (const i of items) {
        const labels = JSON.parse(i.label) as Record<string, string>
        const node: MenuNode = { id: i.id, label: labels[locale] ?? labels[DEFAULT_LOCALE] ?? "", url: i.url, contentId: i.contentId, target: i.target, sortOrder: i.sortOrder, children: [] }
        const of = children.get(i.parentId)
        if (of === undefined) children.set(i.parentId, [node]); else of.push(node)
        nodes.push([i, node])
      }
      for (const [i, node] of nodes) node.children = children.get(i.id) ?? []
      return json(200, { data: { slug: menu.slug, label: menu.label, items: children.get(null) ?? [] } })
    })
  }

  private async update(id: number, token: string | null, body: string): Promise<Answer> {
    const auth = await this.auth(token)
    if (auth === null) return refuse(401, "unauthorized", "Authentication required")
    if (!Number.isInteger(id) || id <= 0) return refuse(400, "badRequest", "Invalid id")
    const c = await this.data.contentById(id)
    if (c === null) return refuse(404, "notFound", "Content not found")
    if (!can(auth, "update", c.typeSlug, c.authorId)) return refuse(403, "forbidden", `No update capability for ${c.typeSlug}`)
    let patch: Record<string, unknown>
    try { patch = JSON.parse(body) as Record<string, unknown> } catch { patch = {} }
    if (patch.status !== undefined || patch.publishedAt !== undefined || patch.scheduledAt !== undefined) return refuse(403, "forbidden", "No publish capability; use the publish endpoint")
    const next: Content = { ...c, revision: c.revision + 1, updatedAt: this.now() }, changed: Column[] = ["revision", "updatedAt"]
    if (typeof patch.slug === "string") {
      if (patch.slug.length > 75 || !SLUG.test(patch.slug)) return this.invalid(422, { field: "slug", constraint: "format", message: "slug must be URL-safe" })
      next.slug = patch.slug
      changed.push("slug")
    }
    if (typeof patch.title === "string") { next.title = patch.title; changed.push("title") }
    if (patch.fields !== undefined) {
      next.fields = JSON.stringify(patch.fields)
      next.schemaRevision = (await this.registry()).byId.get(c.typeId)!.currentRevision
      changed.push("fields", "schemaRevision")
    }
    if (patch.seo !== undefined) { next.seo = JSON.stringify(patch.seo); changed.push("seo") }
    if (patch.ai !== undefined) { next.ai = JSON.stringify(patch.ai); changed.push("ai") }
    return this.store(c, next, changed, auth, "update")
  }

  private async publish(id: number, token: string | null): Promise<Answer> {
    const auth = await this.auth(token)
    if (auth === null) return refuse(401, "unauthorized", "Authentication required")
    if (!Number.isInteger(id) || id <= 0) return refuse(400, "badRequest", "Invalid id")
    const c = await this.data.contentById(id)
    if (c === null) return refuse(404, "notFound", "Content not found")
    if (!can(auth, "publish", c.typeSlug, c.authorId)) return refuse(403, "forbidden", `No publish capability for ${c.typeSlug}`)
    const type = (await this.registry()).byId.get(c.typeId)!
    const errors = [...checkFields(JSON.parse(c.fields) as Record<string, unknown>, type.fields), ...checkSeo(JSON.parse(c.seo) as Record<string, unknown>, c.title)]
    if (errors.length > 0) return refuse(422, "validationError", "Publish blocked by validation", { errors })
    const now = this.now()
    return this.store(c, { ...c, status: "published", publishedAt: c.publishedAt ?? now, revision: c.revision + 1, updatedAt: now }, ["status", "publishedAt", "revision", "updatedAt"], auth, "publish")
  }

  private async store(was: Content, next: Content, changed: Column[], auth: Auth, reason: string): Promise<Answer> {
    const saved = await this.data.save(next, was.revision, changed, JSON.stringify(next), auth.user.id, reason)
    if (saved === "conflict") return this.invalid(409, { field: "", constraint: "conflict", message: "Content was modified by someone else; reload and retry" })
    if (saved === "slugTaken") return this.invalid(409, { field: "slug", constraint: "unique", message: "slug already taken" })
    // In the CMS a page also stays cached under those that relate to it, until their time is over. So here.
    this.cache?.drop([`content:${next.id}`, `list:${next.typeSlug}:${next.locale}`])
    return json(200, { data: await this.inflate(next, false) })
  }
  private invalid(status: number, p: Problem): Answer { return refuse(status, status === 409 ? "conflict" : "validationError", p.message, { errors: [p] }) }
}

export function readCursor(cursor: string): { publishedAt: string | null; id: number } | null {
  if (cursor === "") return null
  try {
    const x = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as { publishedAt?: unknown; id?: unknown }
    if (typeof x.id !== "number") return null
    return { id: x.id, publishedAt: typeof x.publishedAt === "string" ? x.publishedAt : null }
  } catch { return null } // as in the CMS, a bad cursor is the first page
}
