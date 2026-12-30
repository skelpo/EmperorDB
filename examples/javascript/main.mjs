// EMPERORDB=<the library: libemperordb.so or .dylib>, then one of
//   node --experimental-ffi main.mjs <folder for the database>
//   bun main.mjs <folder for the database>
//   deno run --allow-ffi --allow-env main.mjs <folder for the database>
import { EmperorError, open } from "../../js/emperordb.mjs"

const db = open(globalThis.Deno?.args[0] ?? process.argv[2])

// Keys and values
const settings = db.bucket("settings")
settings.put("theme", "dark")
console.log("theme:", settings.getText("theme"))

// A table: made when it is not there, changed when the description has changed
const posts = db.table("posts", "id i64, slug text, title text, views i32 = 0, note text null; unique slug; index views desc")

// Three rows as one change
db.transaction(() => {
  posts.insert({ slug: "hello", title: "Hello" })
  posts.insert({ slug: "second", title: "Second post" })
  posts.insert({ slug: "third", title: "Third post", views: 7 })
})
db.commit() // from here on they survive a power failure

try { posts.insert({ slug: "hello", title: "Another" }) } catch (error) {
  if (error instanceof EmperorError && error.status === 7) console.log("the slug hello is taken")
  else throw error
}

// By id, then by a unique index
const second = posts.get(2)
console.log(`2 ${second.title}, ${second.views} views, ${second.note ?? "no note"}`)
const { id } = posts.first("slug", ["hello"])
posts.update(id, { title: "Hello again", views: 10, note: "pinned" })
const hello = posts.get(id)
console.log(`hello: ${hello.views} views, note: ${hello.note}`)

// In the order of an index
let i = 1
for (const post of posts.where("views desc")) console.log(`${i++}. ${post.title} (${post.views})`)

posts.delete(2)
console.log(posts.rows, "posts left")
db.close()
