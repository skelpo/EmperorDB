// compare.ts <groups> <requests> <port> <port>...: the same requests in the same order to several servers, whose answers must
// have the same bytes. They run with the same data and a CLOCK. Every kind of answer has to occur.
import { Agent, request } from "node:http"
import { EDITORS, fieldsOf, idOf, LOCALES, Random, seoOf, slugOf, tokenOf, typeOf, TYPES } from "./seed.ts"

const [groups, count, ...ports] = process.argv.slice(2).map(Number), agent = new Agent({ keepAlive: true }), r = new Random(99)
interface Got { status: number; body: Buffer; etag: string }
function ask(port: number, method: string, path: string, user: number, body: string): Promise<Got> {
  return new Promise((done, fail) => {
    const headers: Record<string, string | number> = user > 0 ? { Cookie: `a=b; skelpoSession=${tokenOf(user)}` } : {}
    if (body !== "") headers["Content-Length"] = Buffer.byteLength(body)
    const q = request({ port, host: "127.0.0.1", method, path, agent, headers }, res => {
      const parts: Buffer[] = []
      res.on("data", (b: Buffer) => parts.push(b))
      res.on("end", () => done({ status: res.statusCode ?? 0, body: Buffer.concat(parts), etag: String(res.headers.etag) }))
    })
    q.setTimeout(15_000, () => q.destroy(new Error(`NO ANSWER from port ${port}: ${method} ${path.slice(0, 200)} user ${user}, ${body.length} bytes`)))
    q.on("error", fail)
    q.end(body)
  })
}
const kinds = new Map<string, number>()
let wrong = 0
async function both(kind: string, method: string, path: string, user = 0, body = ""): Promise<Got> {
  const all = await Promise.all(ports.map(p => ask(p, method, path, user, body))), a = all[0]
  const code = a.status < 300 ? "" : " " + (JSON.parse(a.body.toString()) as { error: { code: string } }).error.code, name = `${kind} ${a.status}${code}`
  kinds.set(name, (kinds.get(name) ?? 0) + 1)
  all.forEach((b, i) => {
    if (b.status === a.status && b.etag === a.etag && b.body.equals(a.body)) return
    if (++wrong > 5) return
    let at = 0
    while (at < a.body.length && a.body[at] === b.body[at]) at++
    console.log(`DIFFERENT ${method} ${path} user ${user}: port ${ports[0]} ${a.status}, port ${ports[i]} ${b.status}, from byte ${at}\n  ${a.body.toString("utf8", Math.max(0, at - 60), at + 80)}\n  ${b.body.toString("utf8", Math.max(0, at - 60), at + 80)}`)
  })
  return a
}
interface Page { data: { id: number; publishedAt: string | null }[]; pagination: { nextCursor: string | null } }
/** A list to its end, or for `most` pages: every row once, in order. */
async function walk(query: string, user: number, most: number): Promise<number> {
  const seen = new Set<number>()
  let cursor = "", before = "9999", id = Infinity
  for (let i = 0; i < most; i++) {
    const got = await both("list", "GET", `/api/v1/content?${query}${cursor === "" ? "" : "&cursor=" + cursor}`, user)
    if (got.status !== 200) break
    const page = JSON.parse(got.body.toString()) as Page
    for (const x of page.data) {
      const at = x.publishedAt ?? ""
      if (seen.has(x.id) || at > before || (at === before && x.id >= id)) { wrong++; console.log(`WRONG ORDER ${query}: id ${x.id}`) }
      seen.add(x.id); before = at; id = x.id
    }
    if (page.pagination.nextCursor === null) break
    cursor = page.pagination.nextCursor
  }
  return seen.size
}

const PATCHES = [
  (): object => ({ title: "A new title " + r.below(1000), fields: JSON.parse(fieldsOf(r, 500 + r.below(20_000))) as unknown }),
  (): object => ({ title: "Only the title, ü " + r.below(1000) }), (): object => ({ title: "\"\\ / \b\t\n\f\r \u0000\u0001\u001f\u007f\u2028 é漢😀 " + r.below(1000) }),
  (): object => ({ seo: JSON.parse(seoOf(r)) as unknown }), (): object => ({ fields: { body: "", intro: "short" } }),
  (): object => ({ slug: "renamed-" + r.below(5) }), (): object => ({ slug: "Not A Slug" }), (): object => ({ status: "published" }), (): object => ({ seo: {} }),
]
// Before any of them is published: a draft as everybody sees it.
for (let user = 0; user <= EDITORS; user++) for (let g = 20; g <= Math.min(groups, 60); g += 20) await both("page", "GET", `/api/v1/content/by-slug/${TYPES[typeOf(g)]}/${slugOf(g)}`, user)
for (const type of TYPES) for (const locale of LOCALES) { await walk(`type=${type}&locale=${locale}&status=draft&limit=1`, 1, Infinity); await walk(`type=${type}&locale=${locale}&limit=2`, 0, Infinity) }
// A slug that another page of this type has.
for (let g = 2; g <= groups; g++) if (typeOf(g) === typeOf(1)) { await both("save", "PATCH", `/api/v1/content/by-id/${idOf(1, 0)}`, 1, JSON.stringify({ slug: slugOf(g) })); break }
for (let i = 0; i < count; i++) {
  const g = 1 + r.below(groups + 1), l = r.below(3), type = TYPES[typeOf(g)], user = r.below(3) === 0 ? 0 : 1 + r.below(EDITORS), id = idOf(g, l)
  const page = `/api/v1/content/by-slug/${type}/${slugOf(g)}?locale=${LOCALES[l]}`, what = r.below(12)
  if (what < 4) await both("page", "GET", page + (what < 3 ? "&include=relations" : ""), user)
  else if (what === 4) await both("menu", "GET", `/api/v1/menus/${["none", "footer", "main", "main", "main", "main"][r.below(6)]}?locale=${LOCALES[l]}`)
  else if (what === 5) await walk(`type=${type}&sort=-publishedAt&locale=${LOCALES[l]}&limit=${1 + r.below(30)}${r.below(3) === 0 ? "&include=relations" : ""}`, user, 3)
  else if (what === 6) await walk(`type=${type}&status=draft&locale=${LOCALES[l]}&limit=${1 + r.below(5)}${r.below(2) === 0 ? "&authorId=" + (1 + r.below(EDITORS)) : ""}`, user, 3)
  else if (what < 10) { await both("save", "PATCH", `/api/v1/content/by-id/${id}`, user, JSON.stringify(PATCHES[r.below(PATCHES.length)]())); await both("page", "GET", page, 1) }
  else { await both("publish", "POST", `/api/v1/content/by-id/${id}/publish`, user); await both("page", "GET", page, 1) }
}
// Every list to its end: the published and the draft rows of all types and languages are all rows.
let rows = 0
for (const type of TYPES) for (const locale of LOCALES) for (const status of ["published", "draft"]) rows += await walk(`type=${type}&locale=${locale}&status=${status}&limit=100`, 1, Infinity)
if (rows !== groups * 3) { wrong++; console.log(`${rows} rows in the lists instead of ${groups * 3}`) }
// Saves of one page at the same time: which of them come through may differ, but each that does makes one revision.
for (const port of ports) for (let i = 0; i < 10; i++) {
  const page = `/api/v1/content/by-slug/${TYPES[typeOf(3)]}/${slugOf(3)}`, revision = async (): Promise<number> => (JSON.parse((await ask(port, "GET", page, 1, "")).body.toString()) as { data: { revision: number } }).data.revision
  const before = await revision(), all = await Promise.all(Array.from({ length: 8 }, (_, k) => ask(port, "PATCH", `/api/v1/content/by-id/${idOf(3, 0)}`, 1, JSON.stringify({ title: `Together ${i} ${k}` }))))
  const done = all.filter(a => a.status === 200).length, after = await revision()
  if (done === 0 || after !== before + done || all.some(a => a.status !== 200 && a.status !== 409)) { wrong++; console.log(`port ${port}: saves at the same time gave ${all.map(a => a.status).join(" ")}, revision ${before} became ${after}`) }
}
await both("other", "GET", "/api/v1/nothing")
await both("other", "GET", "/api/v1/content?type=none")
await both("other", "GET", "/api/v1/content?type=page&cursor=broken")
for (const x of ["authorId=none", "authorId=0", "limit=none", "limit=0", "locale=xx", "sort=title", "status=none"]) await both("other", "GET", "/api/v1/content?type=page&" + x)
// Addresses that are written in another way, and names that are too long for any key.
const page3 = `${TYPES[typeOf(3)]}/${slugOf(3)}`, long = [1000, 1030, 2040, 2060, 5000]
for (const x of ["limit=2&limit=3", "limit=1e1", "limit=5.5", "limit=%32", "limit=", "limit=-1", "limit=1000", "limit=02", "&&limit=2&", "locale=d%65&limit=2", "locale=en&locale=de&limit=2", "locale=&limit=2", "locale", "include=a,relations&limit=2",
  "include=relations,b&limit=2", "include=relationsx&limit=2", "include=a%2Crelations&limit=2", "%6cimit=2", "limi=2", "status=published&limit=2", "sort=-publishedAt&limit=2", "sort=%2DpublishedAt&limit=2", "sort=&limit=2", "authorId=2&limit=2", "authorId=02&limit=2", "cursor=&limit=2", "authorId=&limit=2", "limit=2=3"])
  await both("other", "GET", "/api/v1/content?type=page&" + x)
for (const x of ["?include=relations&include=", "?include=&include=relations", "?locale=en&", "?", "?locale=e%6E&include=relations", "?locale=xx", "?locale=en%00", "?x=%C3%A9&locale=en"]) await both("other", "GET", `/api/v1/content/by-slug/${page3}${x}`)
for (const x of ["/api/v1/menus/m%61in", "/api/v1/menus/main/", "/api/v1/menus/", "/api/v1/menus", "/api/v1/menus/main?locale=%64e", "/api/v1/menus/main?locale=d", "/api/v1/menus/main?locale=xx", "/api/v1/content/", "/api/v1/content/by-slug/" + page3 + "/", "/api/v1/content/by-slug/none/x",
  "/api/v1/content/by-slug/" + TYPES[0] + "/none", "/api/v1/contents?type=page", "/api/v1/menusx/main", "/API/v1/menus/main", "//api/v1/menus/main", "/"]) await both("other", "GET", x)
for (const n of long) for (const x of [`menus/${"a".repeat(n)}`, `menus/main?locale=${"a".repeat(n)}`, `content?type=page&locale=${"a".repeat(n)}`, `content?type=page&status=draft&locale=${"a".repeat(n)}`, `content/by-slug/${TYPES[0]}/${"a".repeat(n)}`, `content/by-slug/${page3}?locale=${"a".repeat(n)}`]) await both("other", "GET", "/api/v1/" + x, 1)
for (const m of ["POST", "PATCH", "DELETE", "PUT"]) await both("other", m, "/api/v1/menus/main", 1, "{}")
const need = ["page 200", "page 404 notFound", "page 403 forbidden", "list 200", "list 401 unauthorized", "menu 200", "menu 404 notFound", "save 200", "save 401 unauthorized", "save 403 forbidden", "save 404 notFound",
  "save 409 conflict", "save 422 validationError", "publish 200", "publish 422 validationError", "publish 403 forbidden"]
if (count >= 500) for (const k of need) if (!kinds.has(k)) { wrong++; console.log("NEVER SEEN " + k) }
console.log([...kinds].sort().map(([k, n]) => `${k}: ${n}`).join(", "))
console.log(wrong === 0 ? `compare: ${ports.length} servers, the same answers` : `compare: ${wrong} FAULTS`)
agent.destroy()
process.exit(wrong === 0 ? 0 : 1)
