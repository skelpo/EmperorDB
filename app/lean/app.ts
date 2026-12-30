// The app without waiting in between: what loop.ts does not answer itself. The same routes, checks and answers as ../app.ts.
import { createHash } from "node:crypto"
import { type Auth, can, checkFields, checkSeo, DEFAULT_LOCALE, type FieldDef, iso, type Problem, readCursor, SLUG, type Type } from "../app.ts"
import type { Column, Content, ContentType, MenuItem, Status } from "../data.ts"
import type { Work } from "../db-emperor.ts"

export interface Reply { status: number; body: string }
/** Answers without objects; false when that cannot be done, and then nothing has been answered. */
export interface Quick {
  /** A list from its start. */
  list(typeSlug: string, status: string, locale: string, limit: number, author: number, relations: boolean): boolean
  /** One page as it is now. */
  page(id: number): boolean
}
const json = (status: number, x: unknown): Reply => ({ status, body: JSON.stringify(x) })
const refuse = (status: number, code: string, message: string, details?: unknown): Reply => json(status, { error: details === undefined ? { code, message } : { code, message, details } })
const invalid = (status: number, p: Problem): Reply => refuse(status, status === 409 ? "conflict" : "validationError", p.message, { errors: [p] })
interface Node { id: number; label: string; url: string | null; contentId: number | null; target: string; sortOrder: number; children: Node[] }

export class LeanApp {
  private readonly data: Work
  private readonly now: () => string
  private readonly quick: Quick
  private readonly bySlug: Map<string, Type>
  private readonly byId: Map<number, Type>

  constructor(data: Work, types: ContentType[], now: () => string, quick: Quick) {
    this.quick = quick
    const all = types.map((t): Type => ({ ...t, fields: (JSON.parse(t.fieldsSchema) as { fields: FieldDef[] }).fields }))
    this.data = data
    this.now = now
    this.bySlug = new Map(all.map(t => [t.slug, t]))
    this.byId = new Map(all.map(t => [t.id, t]))
  }

  /** null: the answer is written already. */
  handle(method: string, path: string, search: string, token: string | null, body: string): Reply | null {
    const p = path.split("/").slice(1).map(decodeURIComponent), query = new URLSearchParams(search)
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

  private auth(token: string | null): Auth | null {
    if (token === null || token.length !== 64) return null
    const session = this.data.session(createHash("sha256").update(token).digest("hex"), this.now())
    if (session === null) return null
    const user = this.data.user(session.userId)
    if (user === null || user.status !== "active") return null
    const role = this.data.role(user.roleId)
    return role === null ? null : { user, caps: JSON.parse(role.capabilities) as Auth["caps"] }
  }

  private inflate(c: Content, relations: boolean): Record<string, unknown> {
    const type = this.byId.get(c.typeId)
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
      for (const r of this.data.related(c.id)) (by[r.field] ??= []).push(this.inflate(r.content, false))
      out.relations = by
    }
    return out
  }

  private page(typeSlug: string, slug: string, query: URLSearchParams, token: string | null): Reply {
    if (!this.bySlug.has(typeSlug)) return refuse(404, "notFound", `Unknown content type: ${typeSlug}`)
    const locale = query.get("locale") ?? DEFAULT_LOCALE, relations = (query.get("include") ?? "").split(",").includes("relations")
    const auth = this.auth(token), c = this.data.contentBySlug(typeSlug, slug, locale)
    if (c === null || (auth === null && c.status !== "published")) return refuse(404, "notFound", "Content not found")
    if (c.status !== "published" && !can(auth!, c.authorId === auth!.user.id ? "readDrafts" : "readOthersDrafts", c.typeSlug)) return refuse(403, "forbidden", "Cannot read drafts of this type")
    return json(200, { data: this.inflate(c, relations) })
  }

  private list(query: URLSearchParams, token: string | null): Reply | null {
    const typeSlug = query.get("type")
    if (typeSlug === null) return refuse(422, "validationError", "Query parameter `type` is required")
    if (!this.bySlug.has(typeSlug)) return refuse(404, "notFound", `Unknown content type: ${typeSlug}`)
    if ((query.get("sort") ?? "-publishedAt") !== "-publishedAt") return refuse(422, "validationError", "Only -publishedAt is supported")
    const status = (query.get("status") ?? "published") as Status
    if (!["draft", "review", "published", "archived"].includes(status)) return refuse(422, "validationError", "Unknown status")
    const locale = query.get("locale") ?? DEFAULT_LOCALE, asked = Number(query.get("limit") ?? 20), relations = (query.get("include") ?? "").split(",").includes("relations")
    const limit = Number.isInteger(asked) ? Math.min(Math.max(asked, 1), 100) : 20
    let authorId = query.has("authorId") ? Number(query.get("authorId")) : null
    if (authorId !== null && !Number.isSafeInteger(authorId)) return refuse(422, "validationError", "authorId must be a number")
    if (status !== "published") {
      const auth = this.auth(token)
      if (auth === null) return refuse(401, "unauthorized", "Authentication required for draft reads")
      if (!can(auth, "readDrafts", typeSlug)) return refuse(403, "forbidden", `No readDrafts capability for ${typeSlug}`)
      if (!can(auth, "readOthersDrafts", typeSlug)) authorId = auth.user.id
    }
    const cursor = query.get("cursor") ?? ""
    if (cursor === "" && authorId !== 0 && this.quick.list(typeSlug, status, locale, limit, authorId ?? 0, relations)) return null
    const rows = this.data.list({ typeSlug, status, locale, authorId, limit: limit + 1, after: readCursor(cursor) })
    const page = rows.slice(0, limit), last = page[page.length - 1], more = rows.length > limit
    const nextCursor = more ? Buffer.from(JSON.stringify({ publishedAt: last.publishedAt, id: last.id })).toString("base64url") : null
    return json(200, { data: page.map(c => this.inflate(c, relations)), pagination: { nextCursor, hasMore: more } })
  }

  private menu(slug: string, query: URLSearchParams): Reply {
    const locale = query.get("locale") ?? DEFAULT_LOCALE, menu = this.data.menu(slug)
    if (menu === null) return refuse(404, "notFound", "Menu not found")
    const children = new Map<number | null, Node[]>(), nodes: [MenuItem, Node][] = []
    for (const i of this.data.menuItems(menu.id)) {
      const labels = JSON.parse(i.label) as Record<string, string>
      const node: Node = { id: i.id, label: labels[locale] ?? labels[DEFAULT_LOCALE] ?? "", url: i.url, contentId: i.contentId, target: i.target, sortOrder: i.sortOrder, children: [] }
      const of = children.get(i.parentId)
      if (of === undefined) children.set(i.parentId, [node]); else of.push(node)
      nodes.push([i, node])
    }
    for (const [i, node] of nodes) node.children = children.get(i.id) ?? []
    return json(200, { data: { slug: menu.slug, label: menu.label, items: children.get(null) ?? [] } })
  }

  private update(id: number, token: string | null, body: string): Reply | null {
    const auth = this.auth(token)
    if (auth === null) return refuse(401, "unauthorized", "Authentication required")
    if (!Number.isInteger(id) || id <= 0) return refuse(400, "badRequest", "Invalid id")
    const c = this.data.contentById(id)
    if (c === null) return refuse(404, "notFound", "Content not found")
    if (!can(auth, "update", c.typeSlug, c.authorId)) return refuse(403, "forbidden", `No update capability for ${c.typeSlug}`)
    let patch: Record<string, unknown>
    try { patch = JSON.parse(body) as Record<string, unknown> } catch { patch = {} }
    if (patch.status !== undefined || patch.publishedAt !== undefined || patch.scheduledAt !== undefined) return refuse(403, "forbidden", "No publish capability; use the publish endpoint")
    const next: Content = { ...c, revision: c.revision + 1, updatedAt: this.now() }, changed: Column[] = ["revision", "updatedAt"]
    if (typeof patch.slug === "string") {
      if (patch.slug.length > 75 || !SLUG.test(patch.slug)) return invalid(422, { field: "slug", constraint: "format", message: "slug must be URL-safe" })
      next.slug = patch.slug
      changed.push("slug")
    }
    if (typeof patch.title === "string") { next.title = patch.title; changed.push("title") }
    if (patch.fields !== undefined) {
      next.fields = JSON.stringify(patch.fields)
      next.schemaRevision = this.byId.get(c.typeId)!.currentRevision
      changed.push("fields", "schemaRevision")
    }
    if (patch.seo !== undefined) { next.seo = JSON.stringify(patch.seo); changed.push("seo") }
    if (patch.ai !== undefined) { next.ai = JSON.stringify(patch.ai); changed.push("ai") }
    return this.store(c, next, changed, auth, "update")
  }

  private publish(id: number, token: string | null): Reply | null {
    const auth = this.auth(token)
    if (auth === null) return refuse(401, "unauthorized", "Authentication required")
    if (!Number.isInteger(id) || id <= 0) return refuse(400, "badRequest", "Invalid id")
    const c = this.data.contentById(id)
    if (c === null) return refuse(404, "notFound", "Content not found")
    if (!can(auth, "publish", c.typeSlug, c.authorId)) return refuse(403, "forbidden", `No publish capability for ${c.typeSlug}`)
    const errors = [...checkFields(JSON.parse(c.fields) as Record<string, unknown>, this.byId.get(c.typeId)!.fields), ...checkSeo(JSON.parse(c.seo) as Record<string, unknown>, c.title)]
    if (errors.length > 0) return refuse(422, "validationError", "Publish blocked by validation", { errors })
    const now = this.now()
    return this.store(c, { ...c, status: "published", publishedAt: c.publishedAt ?? now, revision: c.revision + 1, updatedAt: now }, ["status", "publishedAt", "revision", "updatedAt"], auth, "publish")
  }

  private store(was: Content, next: Content, changed: Column[], auth: Auth, reason: string): Reply | null {
    const saved = this.data.save(next, was.revision, changed, JSON.stringify(next), auth.user.id, reason)
    if (saved === "conflict") return invalid(409, { field: "", constraint: "conflict", message: "Content was modified by someone else; reload and retry" })
    if (saved === "slugTaken") return invalid(409, { field: "slug", constraint: "unique", message: "slug already taken" })
    if (this.quick.page(next.id)) return null
    return json(200, { data: this.inflate(next, false) })
  }
}
