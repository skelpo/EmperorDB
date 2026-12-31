// The messages between a client and the server, as server/PROTOCOL.md has them: texts and numbers to bytes and back.
import { bytes, textIn, textOf } from "./values.mjs"
export const OP = { ping: 1, table: 2, insert: 3, update: 4, delete: 5, get: 6, query: 7, count: 8, bucket: 9, put: 10, remove: 11, value: 12, scan: 13, transaction: 14, backup: 15, add: 16, limit: 17, find: 18 }
export const KIND = { bool: 1, i32: 2, i64: 3, text: 4, bytes: 4 }

export class Writer {
  constructor() { this.b = new Uint8Array(256); this.v = new DataView(this.b.buffer); this.n = 0 }
  room(n) {
    if (this.n + n <= this.b.length) return
    const b = new Uint8Array(2 * (this.n + n))
    b.set(this.b.subarray(0, this.n))
    this.b = b
    this.v = new DataView(b.buffer)
  }
  u8(x) { this.room(1); this.b[this.n++] = x; return this }
  u16(x) { this.room(2); this.v.setUint16(this.n, x, true); this.n += 2; return this }
  u32(x) { this.room(4); this.v.setUint32(this.n, x, true); this.n += 4; return this }
  i32(x) { this.room(4); this.v.setInt32(this.n, x, true); this.n += 4; return this }
  i64(x) { this.room(8); this.v.setBigInt64(this.n, BigInt(x), true); this.n += 8; return this }
  raw(b) { this.room(b.length); this.b.set(b, this.n); this.n += b.length; return this }
  /** Bytes or a text with its length in front, of two bytes or of four. */
  short(x) { const b = bytes(x); if (b.length > 65535) throw new RangeError("EmperorDB: too long for a name or a key"); return this.u16(b.length).raw(b) }
  long(x) { const b = bytes(x); return this.u32(b.length).raw(b) }
  value(kind, x) {
    if (x === null) return this.u8(0)
    this.u8(KIND[kind])
    if (kind === "bool") return this.u8(x ? 1 : 0)
    if (kind === "i32") return this.i32(x)
    return kind === "i64" ? this.i64(x) : this.long(x)
  }
  /** Starts a message: its length comes with `end`. */
  start(number, what) { this.from = this.n; return this.u32(0).u32(number).u8(what) }
  end() { this.v.setUint32(this.from, this.n - this.from - 4, true); return this }
  bytes() { return this.b.slice(0, this.n) }
}

export class Reader {
  constructor(b) { this.b = b; this.v = new DataView(b.buffer, b.byteOffset, b.length); this.at = 0 }
  get left() { return this.b.length - this.at }
  u8() { return this.v.getUint8(this.at++) }
  u16() { this.at += 2; return this.v.getUint16(this.at - 2, true) }
  u32() { this.at += 4; return this.v.getUint32(this.at - 4, true) }
  i32() { this.at += 4; return this.v.getInt32(this.at - 4, true) }
  i64() { this.at += 8; return this.v.getBigInt64(this.at - 8, true) }
  raw(n) { if (n > this.left) throw new RangeError("EmperorDB: the message ends too early"); this.at += n; return this.b.subarray(this.at - n, this.at) }
  short() { return this.raw(this.u16()) }
  long() { return this.raw(this.u32()) }
  text(b) { return textOf(b, "a name is not text in UTF-8") }
  /** `kind` is that of the description, which tells text from bytes. */
  value(kind, name = kind) {
    const k = this.u8()
    if (k === 0) return null
    if (k !== KIND[kind]) throw new TypeError(`EmperorDB: the server sent kind ${k} for ${name}, which is ${kind}`)
    return this.payload(k, kind, name)
  }
  /** A projected field from emperor_get_row has only a presence byte before its payload. */
  packed(kind, name) { return this.u8() === 0 ? null : this.payload(KIND[kind], kind, name) }
  payload(k, kind, name) {
    if (k === 1) return this.u8() !== 0
    if (k === 2) return this.i32()
    if (k === 3) return this.i64()
    const b = this.long()
    return kind === "bytes" ? Uint8Array.from(b) : textIn(b, 0, b.length, () => `${name} is not text in UTF-8: describe the field as bytes to read it`)
  }
}
