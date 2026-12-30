// requests.ts <groups> <mix> <how many> <file>: writes the requests for load.c, the same for every database: before each its length
// and whether it saves (two numbers of 32 bits). Mixes: read; mixed (5 % saves); editor (50 % saves); saves.
import { closeSync, openSync, writeSync } from "node:fs"
import { fieldsOf, idOf, isDraft, LOCALES, Random, slugOf, tokenOf, typeOf, TYPES } from "./seed.ts"

const [g, mix, n, file] = process.argv.slice(2), groups = Number(g), saves = { read: 0, mixed: 5, editor: 50, saves: 100 }[mix]
if (saves === undefined) throw new Error("read, mixed, editor or saves")
const bodies = Array.from({ length: 200 }, (_, i) => { const r = new Random(i + 1); return JSON.stringify({ title: "Saved " + i, fields: JSON.parse(fieldsOf(r, 2000 + r.below(18_000))) as unknown }) })
const r = new Random(1000), fd = openSync(file, "w")
for (let i = 0; i < Number(n); i++) {
  let group = 1 + r.below(groups)
  while (isDraft(group)) group = 1 + r.below(groups)
  const l = r.below(3), type = TYPES[typeOf(group)], what = r.below(100), user = 2 + r.below(11), save = r.below(100) < saves
  let method = "GET", path: string, as = 0, body = ""
  if (save) {
    as = user
    if (what < 90) { method = "PATCH"; path = `/api/v1/content/by-id/${idOf(group, l)}`; body = bodies[r.below(bodies.length)] }
    else { method = "POST"; path = `/api/v1/content/by-id/${idOf(group, l)}/publish` }
  } else if (what < 60) path = `/api/v1/content/by-slug/${type}/${slugOf(group)}?locale=${LOCALES[l]}&include=relations`
  else if (what < 80) path = `/api/v1/menus/main?locale=${LOCALES[l]}`
  else if (what < 95) path = `/api/v1/content?type=${type}&sort=-publishedAt&locale=${LOCALES[l]}`
  else { as = user; path = `/api/v1/content?type=${type}&status=draft&locale=${LOCALES[l]}&authorId=${user}` }
  const text = Buffer.from(`${method} ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: keep-alive\r\n${as > 0 ? `Cookie: skelpoSession=${tokenOf(as)}\r\n` : ""}${save ? `Content-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n` : ""}\r\n${body}`)
  const head = Buffer.alloc(8)
  head.writeUInt32LE(text.length, 0)
  head.writeUInt32LE(save ? 1 : 0, 4)
  writeSync(fd, Buffer.concat([head, text]))
}
closeSync(fd)
