// The app with a small server of its own instead of node:http, built like ../../rust-app: `<program> serve <where> <port>` on a
// database that `emperor.ts load` has filled. MEMORY and CLOCK as in ../server.ts; SLOW=1 answers everything in regular code.
// It compiles with Perry only: the sockets are functions of the system.
import { listKey, openWork } from "../db-emperor.ts"
import { token } from "../server.ts"
import { LeanApp, type Reply } from "./app.ts"
import { newHttp } from "./http.ts"
import { newHead } from "./http-parse.ts"
import { finish, newLean, part, reply, replyList, replyPage, run } from "./loop.ts"
import { ANSWERS, PARTS, toWords, wordOf, WORDS } from "./words.ts"

const [what, where, port] = process.argv.slice(2)
if (what !== "serve") throw new Error("serve <where> <port>")
const { e, work, answers } = openWork(where, Number(process.env.MEMORY ?? 256)), clock = process.env.CLOCK, types = work.types()
const now = clock !== undefined ? (): string => clock : (): string => new Date().toISOString().slice(0, 19).replace("T", " ")
answers.setTypes(types)
const words = toWords(WORDS), out = toWords(ANSWERS), parts = toWords(PARTS)
const server = newHttp(Number(port), out.bytes, out.starts, newHead(words.bytes, words.starts))
if (server === null) throw new Error(`port ${port} is not free`)
const names = types.flatMap(t => { const b = Buffer.from(t.slug); return [b.length, ...b] })
const lean = newLean(server, e, answers.out, parts.bytes, parts.starts, new Uint8Array(names), process.env.SLOW === "1")
if (lean === null) throw new Error("no thread for the syncs")

let asked = 0 // the connection whose request is being answered
const app = new LeanApp(work, types, now, {
  list(type, status, locale, limit, author, relations) {
    const { key, n } = listKey(type, status, locale)
    return replyList(lean, asked, key, n, limit, BigInt(author), relations)
  },
  page(id) { return replyPage(lean, asked, BigInt(id)) },
})
const room = Buffer.alloc((1 << 20) + 65536)
const text = (i: number, which: number, as: "utf8" | "latin1"): string => room.toString(as, 0, part(lean, i, which, room))
let body = Buffer.alloc(1 << 20)
function answered(i: number): Reply | null {
  asked = i
  try {
    const cookie = text(i, 4, "latin1")
    return app.handle(text(i, 0, "latin1"), text(i, 1, "latin1"), text(i, 2, "latin1"), token(cookie === "" ? undefined : cookie), text(i, 3, "utf8"))
  } catch (error) {
    console.error(error)
    return { status: 500, body: '{"error":{"code":"internalError","message":"Internal server error"}}' }
  }
}
console.log("ready")
for (let i = run(lean); i >= 0; i = run(lean)) {
  const a = answered(i)
  if (a === null) continue
  if (a.body.length * 3 > body.length) body = Buffer.alloc(a.body.length * 4)
  reply(lean, i, wordOf(a.status), body, body.write(a.body, 0, "utf8"))
}
process.exit(finish(lean) === 0 ? 0 : 1)
