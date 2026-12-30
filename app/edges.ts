// edges.ts <where>: every page, list and menu is written into buffers of every size up to its own. None may write a byte behind
// its buffer, and an answer that says it fits has to be the whole one. Compiled by Perry: Node.js drops such writes silently.
import { openWork } from "./db-emperor.ts"
import { keyText } from "../src/key.ts"
import { listAnswer, menuAnswer, outEnd, outFull, pageAnswer, startOut } from "./json.ts"

const { work, answers } = openWork(process.argv[2], 32), o = answers.out, types = work.types()
answers.setTypes(types)
const GUARD = 64, SIZE = 1 << 20, whole = Buffer.alloc(SIZE), b = Buffer.alloc(SIZE), key = new Uint8Array(2048), encoder = new TextEncoder(), en = encoder.encode("en")
const keyOf = (...texts: string[]): number => { let n = 0; for (const t of texts) { const x = encoder.encode(t); n = keyText(key, n, x, x.length) } return n }
let checks = 0, failed = 0
function every(name: string, write: () => void): void {
  startOut(o, whole)
  write()
  const size = outEnd(o), step = size > 40_000 ? 7 : 1
  for (let n = 0; n <= size + 20; n += step) {
    b.fill(0xaa, 0, n + GUARD)
    startOut(o, b.subarray(0, n))
    write()
    checks++
    let behind = false
    for (let i = n; i < n + GUARD; i++) if (b[i] !== 0xaa) behind = true
    const wrong = behind ? "writes behind its buffer" : outEnd(o) > n ? "says it has more than fits" : outFull(o) ? "" : outEnd(o) !== size || whole.compare(b, 0, size, 0, size) !== 0 ? "is not whole and does not say so" : ""
    if (wrong !== "" && failed++ < 8) console.log(`FAILED ${name} of ${size} bytes in ${n}: ${wrong}`)
  }
}
let pages = 0
for (const t of types) for (const c of work.list({ typeSlug: t.slug, status: "published", locale: "en", authorId: null, limit: 3, after: null })) {
  if (++pages > 6) break
  const n = keyOf(t.slug, c.slug, "en")
  every(`page ${c.slug}`, () => { pageAnswer(o, key, n, pages % 3 === 0) })
}
for (const t of types.slice(0, 2)) { const n = keyOf(t.slug, "published", "en"); every(`list ${t.slug}`, () => { listAnswer(o, key, n, 2, 0n, false) }) }
for (const slug of ["main", "footer"]) { const n = keyOf(slug); every(`menu ${slug}`, () => { menuAnswer(o, key, n, en, 2) }) }
console.log(`edges: ${checks} buffers, ${failed} failed`)
process.exit(failed === 0 && checks > 1000 ? 0 : 1)
