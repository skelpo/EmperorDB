// See bench.c. Here a row is an object with all its fields, as js/emperordb.mjs makes it.
import { open } from "../../js/emperordb.mjs"

const ROWS = 200_000, READS = 300_000, GROUP = 1000
const db = open(globalThis.Deno?.args[0] ?? process.argv[2], { memory: 256 })
const posts = db.table("posts", "id i64, slug text, title text, views i32 = 0, note text null; unique slug; index views desc")
let sum = 0, t = performance.now()
const since = n => { const ns = (performance.now() - t) * 1e6 / n; t = performance.now(); return ns.toFixed(0) }
for (let i = 1; i <= ROWS; i += GROUP) db.transaction(() => {
  for (let k = i; k < i + GROUP; k++) posts.insert({ slug: "post-" + k, title: "The title of post number " + k, views: k * 7919 % 100003 })
})
db.commit()
const insert = since(ROWS)
for (let i = 0; i < READS; i++) { const post = posts.get(i * 7919 % ROWS + 1); sum += post.title.length + post.views }
const read = since(READS)
for (const post of posts.where("views desc")) sum += post.title.length + post.views
console.log(`insert ${insert} read ${read} scan ${since(ROWS)} sum ${sum}`)
db.close()
