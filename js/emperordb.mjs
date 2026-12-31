// EmperorDB for Node.js (from 26.1, with --experimental-ffi), Bun and Deno: the C library behind a few classes.
//
//   const db = open("data")
//   const posts = db.table("posts", "id i64, slug text, views i32 = 0; unique slug; index views desc")
//   const id = posts.insert({ slug: "hello" })
//   posts.first("slug", ["hello"])                    // { id: 1n, slug: "hello", views: 0 }
//   for (const post of posts.where("views desc")) …
//   posts.find({ where: { views: { ">=": 10 } }, order: "views desc", limit: 20 })
//   db.commit()                                       // from here on it survives a power failure
//
// An i64 is a bigint, a field of the kind `bytes` a Uint8Array; the other kinds are what one expects.

import { use } from "./library.mjs"
export { Bucket, Database, EmperorError, open, Table } from "./database.mjs"

const FUNCTIONS = {
  open: ["ptr", "buf", "u32", "u32", "u32"], status: ["i32", "ptr"], close: ["i32", "ptr"], begin: ["i32", "ptr"], end: ["i32", "ptr"], undo: ["i32", "ptr"],
  commit: ["i32", "ptr"], save_start: ["i32", "ptr"], save_done: ["i32", "ptr"], last_change: ["u64", "ptr"], safe_change: ["u64", "ptr"], checkpoint: ["i32", "ptr"], backup: ["i32", "ptr", "buf", "u32"], bucket: ["u32", "ptr", "buf", "u32"],
  put: ["i32", "ptr", "u32", "buf", "u32", "buf", "u32"], delete: ["i32", "ptr", "u32", "buf", "u32"], get: ["i32", "ptr", "u32", "buf", "u32", "buf", "u32"],
  scan_new: ["ptr", "ptr", "u32", "buf", "u32"], scan_next: ["i32", "ptr"], scan_key: ["i32", "ptr", "buf", "u32"], scan_value: ["i32", "ptr", "buf", "u32"], scan_free: ["void", "ptr"],
  table_open: ["ptr", "ptr", "buf", "u32", "buf", "u32"], table_status: ["i32", "ptr"], table_mistake: ["i32", "ptr"], table_tidy: ["i32", "ptr", "u32"], table_rows: ["u64", "ptr"], table_close: ["void", "ptr"],
  field: ["i32", "ptr", "buf", "u32"], delete_row: ["i32", "ptr", "i64"], row_new: ["ptr", "ptr"], row_free: ["void", "ptr"], row_clear: ["void", "ptr"], row_id: ["i64", "ptr"],
  set_null: ["i32", "ptr", "u32"], set_bool: ["i32", "ptr", "u32", "u8"], set_i32: ["i32", "ptr", "u32", "i32"], set_i64: ["i32", "ptr", "u32", "i64"], set_text: ["i32", "ptr", "u32", "buf", "u32"],
  insert: ["i32", "ptr"], update: ["i32", "ptr"], read: ["i32", "ptr", "i64"], is_null: ["u8", "ptr", "u32"], get_bool: ["u8", "ptr", "u32"], get_i32: ["i32", "ptr", "u32"], get_i64: ["i64", "ptr", "u32"], get_text: ["i32", "ptr", "u32", "buf", "u32"], get_row: ["i32", "ptr", "buf", "u32", "buf", "u32"],
  query_new: ["ptr", "ptr", "buf", "u32"], query_free: ["void", "ptr"], query_clear: ["void", "ptr"], where_null: ["i32", "ptr"], where_bool: ["i32", "ptr", "u8"], where_i32: ["i32", "ptr", "i32"], where_i64: ["i32", "ptr", "i64"], where_text: ["i32", "ptr", "buf", "u32"], where_from: ["i32", "ptr"], query_next: ["i32", "ptr", "ptr"],
  where_until: ["i32", "ptr"], where_or: ["i32", "ptr"], match_null: ["i32", "ptr", "u32", "u32", "u8"], match_bool: ["i32", "ptr", "u32", "u32", "u32", "u8"], match_i32: ["i32", "ptr", "u32", "u32", "u32", "i32"], match_i64: ["i32", "ptr", "u32", "u32", "u32", "i64"], match_text: ["i32", "ptr", "u32", "u32", "u32", "buf", "u32"],
  query_order: ["i32", "ptr", "buf", "u32"], query_limit: ["i32", "ptr", "i64", "i64"], query_count: ["i64", "ptr"], group_by: ["i32", "ptr", "buf", "u32", "i64"], group_total: ["i32", "ptr", "u32"], group_rows: ["i64", "ptr"], group_value: ["i64", "ptr", "u32", "u32"], group_having: ["i32", "ptr", "u32", "u32", "i32", "u32", "i64"], query_rows: ["i32", "ptr", "buf", "u32", "buf", "u32"], group_order: ["i32", "ptr", "u32", "u32", "i32", "u8"],
}

async function load(path) {
  const out = {}, each = make => Object.fromEntries(Object.entries(FUNCTIONS).map(([name, [result, ...args]]) => ["emperor_" + name, make(result, args)]))
  let all
  if (typeof Bun !== "undefined") {
    const { dlopen } = await import("bun:ffi")
    all = dlopen(path, each((returns, args) => ({ returns, args: args.map(a => a === "buf" ? "ptr" : a) }))).symbols
  } else if (typeof Deno !== "undefined") {
    const kinds = { ptr: "pointer", buf: "buffer" }
    all = Deno.dlopen(path, each((result, args) => ({ result: kinds[result] ?? result, parameters: args.map(a => kinds[a] ?? a) }))).symbols
  } else {
    const kinds = { ptr: "pointer", buf: "pointer", u8: "uint8", i32: "int32", u32: "uint32", i64: "int64", u64: "uint64" }
    const { dlopen } = await import("node:ffi")
    all = dlopen(path, each((result, args) => ({ return: kinds[result] ?? result, arguments: args.map(a => kinds[a] ?? a) }))).functions
  }
  for (const name of Object.keys(FUNCTIONS)) out[name] = all["emperor_" + name]
  return out
}

const env = name => typeof Deno !== "undefined" ? Deno.env.get(name) : process.env[name]
const system = typeof Deno === "undefined" ? process.platform : Deno.build.os === "windows" ? "win32" : Deno.build.os, chip = typeof Deno !== "undefined" ? { aarch64: "arm64", x86_64: "x64" }[Deno.build.arch] : process.arch
const file = system === "win32" ? "emperordb.dll" : system === "darwin" ? "libemperordb.dylib" : "libemperordb.so"
/** The path of a file of the package. On Windows a URL has a / before the drive, and the name of a server beside its path. */
function pathOf(url) {
  const path = decodeURIComponent(url.pathname)
  return system !== "win32" ? path : url.host !== "" ? `//${url.host}${path}` : path.slice(1)
}
/** The library is where EMPERORDB says, or in the package for this system. */
use(await load(env("EMPERORDB") ?? pathOf(new URL(`../native/${system}-${chip}/${file}`, import.meta.url))))
