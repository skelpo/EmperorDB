// Answers to reads as bytes; json.ts writes them. Regular TypeScript: buffers, and what only strings can say.
import type { Bytes, ContentType } from "./data.ts"
import type { Engine } from "../src/engine.ts"
import type { Table } from "../src/table.ts"
import { listAnswer, listLast, listMore, listTime, menuAnswer, newOut, NONE, type Out, outEnd, outFull, pageAnswer, setTypes, startOut, WRITTEN } from "./json.ts"

const WORDS = ["null", '{"id":', ',"type":', ',"slug":', ',"locale":', ',"translationGroupId":', ',"status":', ',"title":', ',"fields":', ',"seo":', ',"ai":', ',"authorId":', ',"publishedAt":',
  ',"scheduledAt":', ',"revision":', ',"schemaRevision":', ',"createdAt":', ',"updatedAt":', ',"url":', ',"relations":{', "published", '{"data":', ',"label":', ',"url":', ',"contentId":', ',"target":',
  ',"sortOrder":', ',"children":', '{"data":{"slug":', ',"items":']
const MOST = 1 << 26

export class Answers {
  private readonly out: Out
  private readonly spare: Buffer[] = []
  private types: Int32Array = new Int32Array(0)
  private patterns: Buffer = Buffer.alloc(0)

  constructor(e: Engine, content: Table, relations: Table, menus: Table, items: Table) {
    const words = Buffer.from(WORDS.join("")), starts = new Uint32Array(WORDS.length + 1)
    WORDS.forEach((w, i) => { starts[i + 1] = starts[i] + w.length })
    this.out = newOut(e, content, relations, menus, items, words, starts)
  }
  setTypes(all: ContentType[]): void {
    const patterns: Buffer[] = [], types: number[] = []
    let at = 0
    for (const t of all) {
      if (!t.isRoutable || t.urlPattern === null) { types.push(t.id, -1, 0, 0, 0); continue }
      const cut = t.urlPattern.indexOf(":slug"), head = Buffer.from(cut < 0 ? t.urlPattern : t.urlPattern.slice(0, cut)), tail = Buffer.from(cut < 0 ? "" : t.urlPattern.slice(cut + 5))
      // `:slug` has no bytes here, but one stands for it, so that a pattern without it can be told apart.
      types.push(t.id, at, at + head.length, at + head.length + (cut < 0 ? 0 : 1), at + head.length + (cut < 0 ? 0 : 1) + tail.length)
      patterns.push(head, Buffer.alloc(cut < 0 ? 0 : 1), tail)
      at = types[types.length - 1]
    }
    this.types = new Int32Array(types)
    this.patterns = Buffer.concat(patterns)
    setTypes(this.out, this.types, this.patterns)
  }
  free(x: Bytes): void { if (this.spare.length < 64) this.spare.push(x.buffer) }

  /** Runs `write` in a buffer that is large enough. */
  private make(write: (o: Out) => boolean, more: (b: Bytes) => void): Bytes | null {
    let buffer = this.spare.pop() ?? Buffer.allocUnsafeSlow(1 << 18)
    for (;;) {
      startOut(this.out, buffer)
      const done = write(this.out), size = outEnd(this.out)
      if (!outFull(this.out) && size + 200 <= buffer.length) {
        const x = { buffer, size }
        if (!done) { this.free(x); return null }
        more(x)
        return x
      }
      if (buffer.length >= MOST) throw new Error("an answer is too large")
      buffer = Buffer.allocUnsafeSlow(buffer.length * 2)
    }
  }
  /** `undefined` when the page is there but not published. */
  page(key: Uint8Array, n: number, relations: boolean): Bytes | null | undefined {
    let what = NONE
    const x = this.make(o => (what = pageAnswer(o, key, n, relations)) === WRITTEN, () => {})
    return x ?? (what === NONE ? null : undefined)
  }
  list(key: Uint8Array, n: number, limit: number, author: number, relations: boolean): Bytes {
    return this.make(o => { listAnswer(o, key, n, limit, BigInt(author), relations); return true }, x => {
      const o = this.out, time = listTime(o), more = listMore(o)
      let nextCursor: string | null = null
      if (more) nextCursor = Buffer.from(JSON.stringify({ publishedAt: time === 0 ? null : x.buffer.toString("latin1", time, time + 19).replace("T", " "), id: Number(listLast(o)) })).toString("base64url")
      x.size += x.buffer.write(`,"pagination":${JSON.stringify({ nextCursor, hasMore: more })}}`, x.size, "latin1")
    })!
  }
  menu(key: Uint8Array, n: number, locale: string): Bytes | null | undefined {
    const l = Buffer.from(locale)
    let what = NONE
    const x = this.make(o => (what = menuAnswer(o, key, n, l, l.length)) === WRITTEN, () => {})
    return x ?? (what === NONE ? null : undefined)
  }
}
