// Makes the data of the benchmark from a seed: the same rows for every database. No customer data.
import { createHash } from "node:crypto"
import type { Content, Loader, Status } from "./data.ts"

export const LOCALES = ["en", "de", "fr"], TYPES = ["page", "post", "product"], EDITORS = 20, START = "2026-01-01 00:00:00"
const WORDS = "time water light house garden river stone paper window summer winter market street music letter table silver yellow quiet simple modern early little open round strong gentle narrow distant golden Straße über café naïve".split(" ")

/** A generator of numbers that is the same everywhere. */
export class Random {
  private x: number
  constructor(seed: number) { this.x = seed | 0 || 1 }
  below(n: number): number { let x = this.x; x ^= x << 13; x ^= x >>> 17; x ^= x << 5; this.x = x; return (x >>> 0) % n }
}

export const tokenOf = (user: number): string => createHash("sha256").update("token " + user).digest("hex")
export const slugOf = (group: number): string => `item-${group}`
/** Three rows of a group are the same page in the three languages; every type has a third of the groups. */
export const typeOf = (group: number): number => (group - 1) % TYPES.length
export const idOf = (group: number, locale: number): number => (group - 1) * LOCALES.length + locale + 1
export const isDraft = (group: number): boolean => group % 20 === 0

/** `minutes` after START. */
export const timeOf = (minutes: number): string => new Date(Date.UTC(2026, 0, 1) + minutes * 60_000).toISOString().slice(0, 19).replace("T", " ")

function prose(r: Random, bytes: number): string {
  let s = ""
  while (s.length < bytes) s += (s === "" ? "" : r.below(12) === 0 ? ". " : " ") + WORDS[r.below(WORDS.length)]
  return s
}
/** The keys of each object are sorted as MySQL sorts those of its JSON columns: by length, then by bytes. */
export function fieldsOf(r: Random, bytes: number): string {
  return JSON.stringify({ body: prose(r, bytes), tags: [WORDS[r.below(12)], WORDS[12 + r.below(12)]], intro: prose(r, 150) })
}
export const seoOf = (r: Random): string => JSON.stringify({ metaTitle: prose(r, 30), metaDescription: prose(r, 100) })

const SCHEMA = JSON.stringify({ fields: [
  { name: "body", type: "richtext", required: true }, { name: "tags", type: "multiselect" },
  { name: "intro", type: "textarea", required: true, validation: { maxLength: 1000, minLength: 10 } }], version: 1 })

/** `groups` pages in three languages, five relations and `revisions` revisions each. */
export async function seed(to: Loader, groups: number, revisions: number): Promise<void> {
  const r = new Random(4711)
  TYPES.forEach((slug, i) => to.type({ id: i + 1, slug, isRoutable: true, urlPattern: slug === "page" ? "/:slug" : `/${slug}/:slug`, fieldsSchema: SCHEMA, currentRevision: 1, sortOrder: i }))
  to.role({ id: 1, slug: "admin", capabilities: JSON.stringify({ types: {}, global: ["*"] }) })
  to.role({ id: 2, slug: "editor", capabilities: JSON.stringify({ types: { "*": ["create", "update", "publish", "readDrafts", "readOthersDrafts"] }, global: [] }) })
  to.role({ id: 3, slug: "author", capabilities: JSON.stringify({ types: { "*": ["create", "updateOwn", "readDrafts"] }, global: [] }) })
  for (let u = 1; u <= EDITORS; u++) {
    to.user({ id: u, email: `user${u}@example.com`, displayName: `User ${u}`, roleId: u === 1 ? 1 : u <= 12 ? 2 : 3, status: u === EDITORS ? "suspended" : "active" })
    to.session({ id: createHash("sha256").update(tokenOf(u)).digest("hex"), userId: u, expiresAt: u === EDITORS - 1 ? "2025-12-31 00:00:00" : "2099-01-01 00:00:00" })
  }
  to.menu({ id: 1, slug: "main", label: "Main menu" })
  for (let i = 1; i <= 40; i++) {
    const linked = i % 2 === 0
    to.menuItem({ id: i, menuId: 1, parentId: i <= 8 ? null : 1 + (i - 9) % 8, label: JSON.stringify({ de: `Punkt ${i}`, en: `Item ${i}` }), url: linked ? null : `/link/${i}`,
      contentId: linked ? idOf(1 + i % groups, 0) : null, target: "_self", sortOrder: 40 - i })
  }
  to.menu({ id: 2, slug: "footer", label: "Footer \"menu\"" })
  for (let i = 1; i <= 3; i++) to.menuItem({ id: 1000 + i, menuId: 2, parentId: i === 3 ? 1001 : null, label: JSON.stringify({ en: `Foot "${i}"\n` }), url: `/foot/${i}`, contentId: null, target: "_self", sortOrder: 9 - i })
  let revision = 0, relation = 0
  for (let g = 1; g <= groups; g++) {
    const t = typeOf(g), draft = isDraft(g), author = 1 + r.below(EDITORS - 2)
    for (let l = 0; l < LOCALES.length; l++) { // some are published at the same time
      const id = idOf(g, l), status: Status = draft ? "draft" : "published", at = timeOf(10 * r.below(groups))
      const c: Content = { id, typeId: t + 1, typeSlug: TYPES[t], slug: slugOf(g), locale: LOCALES[l], translationGroupId: idOf(g, 0), status, title: prose(r, 20 + r.below(40)),
        fields: fieldsOf(r, 2000 + r.below(18_000)), seo: seoOf(r), ai: "{}", authorId: author, publishedAt: draft ? null : at, scheduledAt: null,
        revision: Math.max(revisions, 1), schemaRevision: 1, createdAt: START, updatedAt: at }
      to.content(c)
      for (let v = 1; v <= revisions; v++)
        to.revision({ id: ++revision, contentId: id, revision: v, snapshot: JSON.stringify({ ...c, revision: v }), authorId: author, reason: v === 1 ? "create" : "update", createdAt: START })
      for (let k = 0; k < 5; k++) to.relation({ id: ++relation, fromId: id, fromField: k < 3 ? "related" : "links", toId: idOf(1 + r.below(groups), l), sortOrder: k })
    }
    if (g % 100 === 0) await to.pause()
  }
  await to.done()
}
