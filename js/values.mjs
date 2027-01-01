// What the embedded database and the client of the server have in common: errors, and which values a field can have.
export const OK = 0, NOT_FOUND = 1, MORE = 11
export const WHY = ["", "not found", "wrong use", "the disk is full or broken", "the files are damaged", "", "too little memory", "it exists already", "too large", "in use", "the table in the database does not fit to the description", "there is more to do", "opened for reading only", "this key may not do that"]

export class EmperorError extends Error {
  constructor(status, what) { super(`EmperorDB: ${what}: ${WHY[status] || "status " + status}`); this.name = "EmperorError"; this.status = status }
}
/** `what` was to be done, or is a function that says it. */
export const must = (status, what) => { if (status !== OK) throw new EmperorError(status, typeof what === "function" ? what() : what) }

// A text comes back as it is, also one that starts with a byte order mark, and bytes that are no text are never made into one.
const encoder = new TextEncoder(), decoder = new TextDecoder("utf-8", { ignoreBOM: true, fatal: true })
const isText = b => { try { decoder.decode(b); return true } catch { return false } }
/** `what` says why it is wrong, or is a function that does: then nobody pays for the words as long as all is well. */
export const textOf = (b, what) => { try { return decoder.decode(b) } catch { throw new TypeError(`EmperorDB: ${typeof what === "function" ? what() : what}`) } }
const slice = typeof Buffer === "undefined" ? undefined : Buffer.prototype.utf8Slice
/** Whether the faster way to read a short text is there. It puts U+FFFD where the bytes are no text. */
const isFast = (() => { try { return slice.call(new Uint8Array([120, 0xef, 0xbb, 0xbf, 97, 0xc3, 0xb6]), 1, 7) === "\ufeffaö" } catch { return false } })()
/** The text in these bytes from `from` to `to`. */
export function textIn(b, from, to, what) {
  if (isFast) { const s = slice.call(b, from, to); if (!s.includes("\ufffd")) return s }
  return textOf(b.subarray(from, to), what)
}
export const bytes = v => {
  if (typeof v === "string") return encoder.encode(v)
  if (v instanceof Uint8Array) return v
  throw new TypeError(`EmperorDB: ${typeof v} is not text or bytes`)
}
/** Whether a field of this kind can have the value. A number above 2 ** 53 may be another one that JavaScript has rounded: such an i64 must be a bigint. */
const fits = (kind, v) => kind === "bool" ? typeof v === "boolean"
  : kind === "i32" ? Number.isInteger(v) && v === (v | 0)
  : kind === "i64" ? typeof v === "bigint" ? BigInt.asIntN(64, v) === v : Number.isSafeInteger(v)
  : typeof v === "string" || (v instanceof Uint8Array && (kind === "bytes" || isText(v)))
export function mustFit(name, kind, v) { if (!fits(kind, v)) throw new TypeError(`EmperorDB: ${name} is ${kind}, and ${typeof v} ${String(v).slice(0, 40)} is not` + (kind === "i64" && Number.isInteger(v) ? ": above 2 ** 53 it must be a bigint" : "")) }
/** A row with these fields, all null: `{ ...blank }` is the next one. In Perry names that are only known at run time cost a multiple of the value
 * when they are new to an object, and little when they are there; a parsed object has its fields in fixed places, so that its copy is cheap. */
export const blankOf = names => JSON.parse(JSON.stringify(Object.fromEntries(names.map(name => [name, null]))))
// A value of a text can have anything in it, so it goes first; then each part starts with a name and a kind.
const partsOf = description => description.replace(/'(?:[^']|'')*'/g, "").split(";")[0].split(",").map(part => part.trim().split(/\s+/))
/** Name -> kind of the fields in a description. */
export const kindsOf = description => new Map(partsOf(description).map(([name, kind]) => [name, kind]))
/** Says that an insert went wrong, and which fields have to have a value and got none. */
export function insertOf(description, values) {
  const names = partsOf(description).slice(1).filter(([name, , ...more]) => more.length === 0 && values[name] === undefined).map(([name]) => name)
  return names.length ? `insert, no value for ${names.join(", ")}` : "insert"
}
