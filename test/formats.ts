// The formats against the files of golden.py, and every damaged byte noticed.
import { readFileSync } from "node:fs"
import { addCell, FREE, initPage, INNER, LEAF, metaIsWhole, PAGE, PAGE_HEADER, pageCrc, pageIsWhole, sealPage, setTree, setWithRoom, TREES, writeMeta } from "../src/page.ts"
import { addChange, BLOCK, DELETE, finishRecord, FIRST_OF_GROUP, generationSeed, logHeaderIsWhole, padGroup, PUT, RECORD_HEADER, recordEnd, writeLogHeader, writeRecord } from "../src/record.ts"
import { claimedCount, entryCrc, entryPage, initJournal, journalHeaderIsWhole, journalHeaderSize, sealJournal, setEntry } from "../src/journal.ts"
import { newEngine } from "../src/engine.ts"
import { insert } from "../src/tree.ts"
import { copyPageOut, pageCount, setSeq } from "../src/access.ts"
import { r16, r32, w32, w64 } from "../src/bytes.ts"

let checks = 0, failed = 0
function check(ok: boolean, what: string): void {
  checks++
  if (!ok) { failed++; console.log("FAILED " + what) }
}
function same(a: Uint8Array, b: Uint8Array, what: string): void {
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  check(a.length === b.length && i === a.length, `${what}: first difference at byte ${i} of ${a.length} and ${b.length}`)
}
const golden = (name: string): Uint8Array => new Uint8Array(readFileSync("test/golden/" + name))
function bytes(text: string): Uint8Array {
  const b = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) b[i] = text.charCodeAt(i)
  return b
}
const big = new Uint8Array(4096), long = new Uint8Array(1024), none = new Uint8Array(0)
for (let i = 0; i < 4096; i++) big[i] = (i * 7) & 255
for (let i = 0; i < 1024; i++) long[i] = i & 255
function child(n: number): Uint8Array { const b = new Uint8Array(4); w32(b, 0, n); return b }

// pages
const pages = new Uint8Array(4 * PAGE)
writeMeta(pages, 0, 12n, 5n, 4, 3)
setTree(pages, 0, 0, 2, 2, 4n)
setTree(pages, 0, 7, 1, 1, 2n ** 40n + 1n)
setTree(pages, 0, 999, 0xfffffffe, 3, 5n)
;[0, 77, 0xfffffffe].forEach((page, kind) => setWithRoom(pages, 0, kind, page))
initPage(pages, PAGE, 1, LEAF)
w64(pages, PAGE + 8, 9n)
const rows: [Uint8Array, Uint8Array][] = [[bytes("a"), none], [bytes("ab"), bytes("value")], [bytes("b\0c"), big], [long, bytes("x")]]
rows.forEach(([k, v], i) => addCell(pages, PAGE, i, k, 0, k.length, v, 0, v.length))
initPage(pages, 2 * PAGE, 2, INNER)
w64(pages, 2 * PAGE + 8, 0x0102030405060708n)
addCell(pages, 2 * PAGE, 0, none, 0, 0, child(1), 0, 4)
addCell(pages, 2 * PAGE, 1, bytes("m"), 0, 1, child(0xfffffffe), 0, 4)
initPage(pages, 3 * PAGE, 3, FREE)
w64(pages, 3 * PAGE + 8, 12n)
w32(pages, 3 * PAGE + 24, 77)
for (let p = 0; p < 4; p++) sealPage(pages, p * PAGE)
same(pages, golden("pages"), "pages")
for (let p = 0; p < 4; p++) {
  check(pageIsWhole(pages, p * PAGE, p), "page " + p + " is whole")
  check(!pageIsWhole(pages, p * PAGE, p + 1), "page " + p + " is not page " + (p + 1))
}
check(metaIsWhole(pages, 0) && !metaIsWhole(pages, PAGE), "only page 0 is a meta page")
for (let i = 0; i < PAGE; i += i < 64 ? 1 : 97) {
  pages[PAGE + i] ^= 1 << (i & 7)
  check(!pageIsWhole(pages, PAGE, 1), "a page damaged at byte " + i)
  pages[PAGE + i] ^= 1 << (i & 7)
}

// A value with pages of its own.
const engine = newEngine(60), longValue = new Uint8Array(20000), three = new Uint8Array(3 * PAGE)
for (let i = 0; i < 20000; i++) longValue[i] = (i * 11) & 255
setSeq(engine, 9n)
check(insert(engine, 0, bytes("long"), 4, longValue, 20000) === 0 && pageCount(engine) === 4, "a long value takes a page and a piece of another beside the leaf")
if (pageCount(engine) === 4) for (let p = 0; p < 3; p++) {
  copyPageOut(engine, p + 1, three.subarray(p * PAGE, (p + 1) * PAGE))
  sealPage(three, p * PAGE)
}
same(three, golden("pages-long"), "pages-long")

// A cell put before others moves their slots.
const mixed = new Uint8Array(PAGE)
initPage(mixed, 0, 9, LEAF)
for (const [at, k] of [[0, "d"], [0, "a"], [1, "b"], [2, "c"], [4, "e"]] as [number, string][]) addCell(mixed, 0, at, bytes(k), 0, 1, none, 0, 0)
let order = ""
for (let i = 0; i < 5; i++) order += String.fromCharCode(mixed[r16(mixed, PAGE_HEADER + 2 * i) + 4])
check(order === "abcde", "slots stay in the order of the keys, not " + order)

// log
const log = new Uint8Array(4 * BLOCK), seed = generationSeed(5n)
writeLogHeader(log, 5n, 13n)
let at = writeRecord(log, BLOCK, seed, FIRST_OF_GROUP, 13n, 1700000000000001n, 0, PUT, bytes("k"), 1, bytes("v"), 1)
const second = at
at = padGroup(log, writeRecord(log, at, seed, 0, 14n, 0n, 0, DELETE, bytes("gone"), 4, none, 0))
check(at === 2 * BLOCK, "a group ends with its block")
const end = writeRecord(log, at, seed, FIRST_OF_GROUP, 15n, 2n ** 63n + 5n, 0, PUT, long, 1024, big, 4096)
check(padGroup(log, end) === 4 * BLOCK, "the second group takes two blocks")
check(padGroup(log, 4 * BLOCK) === 4 * BLOCK, "a full block needs no padding")
same(log, golden("log"), "log")
check(logHeaderIsWhole(log), "the log header is whole")
check(recordEnd(log, BLOCK, log.length, seed) === second, "the first record ends where the second starts")
check(recordEnd(log, at, end, seed) === end, "a record may end at the limit")
check(recordEnd(log, at, end - 1, seed) === 0, "a record must end before the limit")
check(recordEnd(log, at, log.length, generationSeed(3n)) === 0, "a record of another generation")
check(recordEnd(log, 2 * BLOCK - 100, log.length, seed) === 0, "padding is no record")
for (let i = at; i < end; i += i < at + 80 ? 1 : 61) {
  log[i] ^= 1 << (i & 7)
  check(recordEnd(log, at, log.length, seed) === 0, "a record damaged at byte " + (i - at))
  log[i] ^= 1 << (i & 7)
}
for (let i = 0; i < BLOCK; i += i < 40 ? 1 : 31) {
  log[i] ^= 1 << (i & 7)
  check(!logHeaderIsWhole(log), "a log header damaged at byte " + i)
  log[i] ^= 1 << (i & 7)
}

// a record of several changes
const many = new Uint8Array(3 * BLOCK)
writeLogHeader(many, 5n, 13n)
let c = addChange(many, BLOCK + RECORD_HEADER, 0, PUT, bytes("k"), 1, bytes("v"), 1)
const secondChange = c
c = addChange(many, c, 3, DELETE, bytes("gone"), 4, none, 0)
c = addChange(many, c, 999, PUT, long, 1024, big, 4096)
finishRecord(many, BLOCK, c, seed, FIRST_OF_GROUP, 13n, 77n)
const manyEnd = writeRecord(many, c, seed, 0, 14n, 0n, 0, PUT, bytes("z"), 1, none, 0)
padGroup(many, manyEnd)
same(many, golden("log-many"), "log-many")
check(recordEnd(many, BLOCK, many.length, seed) === c && recordEnd(many, c, many.length, seed) === manyEnd, "a record of three changes and one after it")
// The checksum is right, but what is in it is not.
for (const [at, x, what] of [[4, 3, "an unknown operation"], [6, 0, "an empty key"], [7, 5, "a key that is too long"], [10, 1, "a value that is too long"], [8, 9, "a delete with a value"]] as [number, number, string][]) {
  const old = many[secondChange + at]
  many[secondChange + at] = x
  finishRecord(many, BLOCK, c, seed, FIRST_OF_GROUP, 13n, 77n)
  check(recordEnd(many, BLOCK, many.length, seed) === 0, what)
  many[secondChange + at] = old
}
for (const [tree, kn, vn, op, good] of [[0, 1, 0, PUT, true], [0, 0, 5, PUT, false], [0, 1024, 4096, PUT, true], [0, 1025, 0, PUT, false], [0, 3, 4097, PUT, true], [0, 1024, 262144, PUT, true], [0, 3, 262145, PUT, false], [0, 3, 0, DELETE, true], [0, 3, 1, DELETE, false], [TREES - 1, 3, 1, PUT, true], [TREES, 3, 1, PUT, false]] as [number, number, number, number, boolean][]) {
  const one = new Uint8Array(70 * BLOCK), e = addChange(one, RECORD_HEADER, tree, op, new Uint8Array(1025), kn, new Uint8Array(262145), vn)
  finishRecord(one, 0, e, seed, FIRST_OF_GROUP, 1n, 0n)
  check(recordEnd(one, 0, one.length, seed) === (good ? e : 0), `a change of tree ${tree} with a key of ${kn}, a value of ${vn} and operation ${op}`)
}
finishRecord(many, BLOCK, c - 1, seed, FIRST_OF_GROUP, 13n, 77n)
check(recordEnd(many, BLOCK, many.length, seed) === 0, "the last change goes past the record")
finishRecord(many, BLOCK, BLOCK + RECORD_HEADER, seed, FIRST_OF_GROUP, 13n, 77n)
check(recordEnd(many, BLOCK, many.length, seed) === 0, "a record without a change")

// journal
const list = [0, 1, 3], journal = new Uint8Array(4 * PAGE)
initJournal(journal, 3, 12n)
list.forEach((p, i) => {
  setEntry(journal, i, p, pageCrc(pages, p * PAGE))
  journal.set(pages.subarray(p * PAGE, (p + 1) * PAGE), (i + 1) * PAGE)
})
sealJournal(journal, 3)
same(journal, golden("journal"), "journal")
check(claimedCount(journal) === 3 && journalHeaderIsWhole(journal, 3), "the journal header is whole")
check(entryPage(journal, 2) === 3 && entryCrc(journal, 2) === r32(pages, 3 * PAGE), "the last entry")
check(journalHeaderSize(2044) === PAGE && journalHeaderSize(2045) === 2 * PAGE, "header sizes")
const wide = new Uint8Array(2 * PAGE)
initJournal(wide, 2045, 3n)
for (let i = 0; i < 2045; i++) setEntry(wide, i, i, i * 3)
sealJournal(wide, 2045)
same(wide, golden("journal-header"), "journal-header")
for (let i = 0; i < 2 * PAGE; i += i < 40 ? 1 : 101) {
  wide[i] ^= 1 << (i & 7)
  check(!journalHeaderIsWhole(wide, 2045), "a journal header damaged at byte " + i)
  wide[i] ^= 1 << (i & 7)
}
console.log(`formats: ${checks} checks, ${failed} failed`)
if (failed > 0) process.exit(1)
