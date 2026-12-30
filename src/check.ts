"use native"
// For tests: whether all pages in use make correct trees.
import { alloc, free, type i32, u32, u8 } from "@perryts/native"
import { r16, r32 } from "./bytes.ts"
import { Engine, NO_PAGE } from "./engine.ts"
import { allSlots, longCell, pagesOf, piecesOf } from "./long.ts"
import { FREE, INNER, LEAF, LONG, PAGE, PAGE_HEADER, SHARED, SIZE, TREES, VALUE } from "./page.ts"
import { MAX_INLINE, MAX_VALUE } from "./record.ts"
import { beginOperation, fix } from "./pool.ts"
import { cellAt, childPage, compare, find } from "./tree.ts"
import { freeCursor, newCursor, next, seek } from "./cursor.ts"
import { isNull, isOutside, layoutOf, textLength, upgradeRow } from "./row.ts"
import { COPY_ROOM, covers, entryId, indexKey, ROW_AT, rowId, Table, textKey } from "./table.ts"
import { valueSize } from "./long.ts"

class Found { rows: u32 = 0; pages: u32 = 0; problem: u32 = 0; pieces: Uint8Array | null = null } // pieces: page -> its slots that were found

/** The number of the first problem found, 0 for none:
 * 1 a page that cannot be read, 2 wrong type, 3 page reached twice, 4 keys out of order or outside of
 * the parent's range, 5 the space of a page is counted wrong, 6 cells that overlap, 7 wrong number of rows,
 * 8 a page in no tree and no list, 9 an inner page whose first key is not empty, 10 a sequence number
 * from the future, 11 a long value whose length, pages or last page are wrong, 12 a shared page whose slots in use
 * are not the pieces that were found, or which is in the wrong list or in none. */
export function treeProblem(e: Engine): u32 {
  using seen = alloc(u8, e.pages)
  using none = alloc(u8, 1)
  const f = new Found()
  f.pieces = alloc(u8, e.pages)
  for (let t: u32 = 0; t < TREES && f.problem === 0; t++) {
    f.rows = 0
    if (e.roots![t] !== NO_PAGE) visit(e, e.roots![t], 1, e.heights![t], none, 0, none, 0, seen, f)
    else if (e.heights![t] !== 0) f.problem = 2
    if (f.problem === 0 && BigInt(f.rows) !== e.rows![t]) f.problem = 7
  }
  for (let p = e.freePage; p !== NO_PAGE && f.problem === 0; ) {
    if (p >= e.pages) { f.problem = 3; break }
    beginOperation(e)
    const g = fix(e, p)
    if (g === 0) f.problem = 1
    else if (e.mem![g + 16] !== FREE && e.mem![g + 16] !== VALUE) f.problem = 2
    else if (seen[p] !== 0) f.problem = 3
    else {
      seen[p] = 1
      f.pages++
      p = r32(e.mem!, g + 24)
    }
  }
  sharedPages(e, seen, f)
  if (f.problem === 0 && f.pages + 1 !== e.pages) f.problem = 8
  const problem = f.problem
  free(f.pieces!)
  free(f)
  return problem
}

/** The pages of the long value whose 12 bytes are at `v` of a leaf. */
function longValue(e: Engine, leaf: Uint8Array, v: u32, seen: Uint8Array, f: Found): void {
  const size = r32(leaf, v), last = r32(leaf, v + 8), pieces = piecesOf(size)
  let p = r32(leaf, v + 4)
  if (size <= MAX_INLINE || size > MAX_VALUE) { f.problem = 11; return }
  for (let left = pagesOf(size); left > 0; left--) {
    if (p === NO_PAGE || p >= e.pages || seen[p] !== 0) { f.problem = 3; return }
    seen[p] = 1
    f.pages++
    beginOperation(e)
    const g = fix(e, p)
    if (g === 0) { f.problem = 1; return }
    if (e.mem![g + 16] !== VALUE || (left === 1 && p !== last)) { f.problem = 11; return }
    p = r32(e.mem!, g + 24)
  }
  if (pagesOf(size) === 0 && (r32(leaf, v + 4) !== NO_PAGE || last !== NO_PAGE)) { f.problem = 11; return }
  let at = v + 12
  for (let kind: i32 = 2; kind >= 0; kind--) {
    if ((pieces >>> kind & 1) === 0) continue
    const piece = r32(leaf, at), page: u32 = piece >>> 3, bit: u32 = 1 << (piece & 7), found = f.pieces!
    at += 4
    if (page === NO_PAGE || page >= e.pages || (seen[page] !== 0 && seen[page] !== 2) || (found[page] & bit) !== 0) { f.problem = 3; return }
    if (seen[page] === 0) f.pages++
    seen[page] = 2
    found[page] = found[page] | bit
    beginOperation(e)
    const g = fix(e, page)
    if (g === 0) { f.problem = 1; return }
    if (e.mem![g + 16] !== SHARED || e.mem![g + 19] !== kind) { f.problem = 11; return }
  }
}
/** After all values: each shared page has the slots in use that were found, and is in its list if it has room and only then. */
function sharedPages(e: Engine, seen: Uint8Array, f: Found): void {
  const m = e.mem!, found = f.pieces!
  for (let kind: u32 = 0; kind < 3; kind++) {
    let before: u32 = NO_PAGE
    for (let p = e.withRoom![kind]; p !== NO_PAGE && f.problem === 0; ) {
      if (p >= e.pages || seen[p] !== 2 || found[p] === allSlots(kind)) { f.problem = 12; return }
      seen[p] = 3
      beginOperation(e)
      const g = fix(e, p)
      if (g === 0) { f.problem = 1; return }
      if (m[g + 19] !== kind || r32(m, g + 28) !== before) { f.problem = 12; return }
      before = p
      p = r32(m, g + 24)
    }
  }
  for (let p: u32 = 1; p < e.pages && f.problem === 0; p++) {
    if (seen[p] < 2) continue
    beginOperation(e)
    const g = fix(e, p)
    if (g === 0) f.problem = 1
    else if (m[g + 18] !== found[p] || (seen[p] === 2 && found[p] !== allSlots(m[g + 19]))) f.problem = 12
  }
}

function visit(e: Engine, number: u32, level: u32, height: u32, low: Uint8Array, ln: u32, high: Uint8Array, hn: u32, seen: Uint8Array, f: Found): void {
  if (f.problem !== 0) return
  if (number === NO_PAGE || number >= e.pages || seen[number] !== 0) { f.problem = 3; return }
  seen[number] = 1
  f.pages++
  beginOperation(e)
  const g = fix(e, number)
  if (g === 0) { f.problem = 1; return }
  // A copy, because the pages below may take the frame.
  using page = alloc(u8, PAGE)
  page.set(e.mem!.subarray(g, g + PAGE))
  const leaf = level === height, n = r16(page, 18), start = r16(page, 20)
  if (page[16] !== (leaf ? LEAF : INNER)) { f.problem = 2; return }
  if (r32(page, 12) === 0 && r32(page, 8) > Number(e.seq & 0xffffffffn)) { f.problem = 10; return }
  if (PAGE_HEADER + 2 * n > start || start > PAGE) { f.problem = 5; return }
  using used = alloc(u8, PAGE)
  let bytes: u32 = 0
  for (let i: u32 = 0; i < n; i++) {
    const c = cellAt(page, 0, i), size: u32 = 4 + r16(page, c) + (r16(page, c + 2) & SIZE)
    if (c < start || c + size > PAGE) { f.problem = 6; return }
    for (let j = c; j < c + size; j++) {
      if (used[j] !== 0) { f.problem = 6; return }
      used[j] = 1
    }
    bytes += size
    const kn = r16(page, c)
    if (r16(page, c + 2) >= LONG) {
      if (!leaf || r16(page, c + 2) !== LONG + longCell(r32(page, c + 4 + kn))) { f.problem = 11; return }
      longValue(e, page, c + 4 + kn, seen, f)
      if (f.problem !== 0) return
    }
    if (!leaf && i === 0) {
      if (kn !== 0) { f.problem = 9; return }
      continue
    }
    if (kn === 0 || (ln > 0 && compare(page, c + 4, kn, low, 0, ln) < 0) || (hn > 0 && compare(page, c + 4, kn, high, 0, hn) >= 0)) { f.problem = 4; return }
    if (i > 0) {
      const b = cellAt(page, 0, i - 1)
      if (compare(page, b + 4, r16(page, b), page, c + 4, kn) >= 0) { f.problem = 4; return }
    }
  }
  if (PAGE - start !== bytes + r16(page, 22)) { f.problem = 5; return }
  if (leaf) { f.rows += n; return }
  for (let i: u32 = 0; i < n; i++) {
    const c = cellAt(page, 0, i), d = i + 1 < n ? cellAt(page, 0, i + 1) : 0
    const from = i === 0 ? low : page.subarray(c + 4, c + 4 + r16(page, c)), fn: u32 = i === 0 ? ln : r16(page, c)
    const to = d === 0 ? high : page.subarray(d + 4, d + 4 + r16(page, d)), tn: u32 = d === 0 ? hn : r16(page, d)
    visit(e, childPage(page, 0, i), level + 1, height, from, fn, to, tn, seen, f)
  }
}

/** Whether a table, its indexes and its outside texts belong together; the number of the first problem, 0 for none:
 * 1 something cannot be read, 2 a row of another version or whose first field is not its key, 3 a row without its entry in an
 * index, 4 an outside text that is missing or has another length, 5 entries of an index without a row, 6 texts without a row. */
export function tableProblem(e: Engine, t: Table): u32 {
  using row = alloc(u8, COPY_ROOM)
  using covered = alloc(u32, t.indexCount + 1) // rows that an index has which is being built
  using key = alloc(u8, t.key!.length)
  const m = e.mem!, l = t.layout!, c = newCursor()
  let problem: u32 = 0, texts: u32 = 0
  seek(e, c, t.tree, key, 0)
  for (let at = next(e, c); at !== 0 && problem === 0; at = next(e, c)) {
    const vn = r16(m, at + 2)
    if (r16(m, at) !== 8 || vn > MAX_INLINE) { problem = 2; break }
    const then = layoutOf(l, r16(m, at + ROW_AT))
    if (then === null) { problem = 2; break }
    upgradeRow(then!, l, m, at + ROW_AT, vn, row)
    if (rowId(t, row) !== entryId(e, at)) { problem = 2; break }
    for (let i: u32 = 0; i < t.indexCount && problem === 0; i++) {
      if (!covers(t, i, rowId(t, row))) continue
      if (t.building![i] === 1) covered[i] = covered[i] + 1
      const kn = indexKey(t, i, row, key)
      if (kn === 0 || find(e, t.indexes![4 * i], key, kn) === 0) problem = 3
    }
    for (let f: u32 = 0; f < l.count && problem === 0; f++) {
      if (l.texts![f] === 0 || isNull(row, 0, f) || !isOutside(l, row, 0, f)) continue
      texts++
      const cell = find(e, t.outside, key, textKey(key, rowId(t, row), f))
      if (cell === 0 || valueSize(m, cell) !== textLength(l, row, 0, f)) problem = 4
    }
  }
  freeCursor(c)
  if (e.status !== 0) return 1
  if (problem !== 0) return problem
  // Every row has its entries and texts. If there are not more of them, there are no others.
  for (let i: u32 = 0; i < t.indexCount; i++) if (t.building![i] !== 2 && e.rows![t.indexes![4 * i]] !== (t.building![i] === 1 ? BigInt(covered[i]) : e.rows![t.tree])) return 5
  return e.rows![t.outside] === BigInt(texts) ? 0 : 6
}
