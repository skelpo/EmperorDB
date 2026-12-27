"use native"
// For tests: whether all pages in use make correct trees.
import { alloc, free, type u32, u8 } from "@perryts/native"
import { r16, r32 } from "./bytes.ts"
import { Engine, NO_PAGE } from "./engine.ts"
import { pagesOf } from "./long.ts"
import { FREE, INNER, LEAF, LONG, LONG_CELL, PAGE, PAGE_HEADER, SIZE, TREES, VALUE } from "./page.ts"
import { MAX_INLINE, MAX_VALUE } from "./record.ts"
import { beginOperation, fix } from "./pool.ts"
import { cellAt, childPage, compare } from "./tree.ts"

class Found { rows: u32 = 0; pages: u32 = 0; problem: u32 = 0 }

/** The number of the first problem found, 0 for none:
 * 1 a page that cannot be read, 2 wrong type, 3 page reached twice, 4 keys out of order or outside of
 * the parent's range, 5 the space of a page is counted wrong, 6 cells that overlap, 7 wrong number of rows,
 * 8 a page in no tree and no list, 9 an inner page whose first key is not empty, 10 a sequence number
 * from the future, 11 a long value whose length, pages or last page are wrong. */
export function treeProblem(e: Engine): u32 {
  using seen = alloc(u8, e.pages)
  using none = alloc(u8, 1)
  const f = new Found()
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
  if (f.problem === 0 && f.pages + 1 !== e.pages) f.problem = 8
  const problem = f.problem
  free(f)
  return problem
}

/** The pages of the long value whose 12 bytes are at `v` of a leaf. */
function longValue(e: Engine, leaf: Uint8Array, v: u32, seen: Uint8Array, f: Found): void {
  const size = r32(leaf, v), last = r32(leaf, v + 8)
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
      if (!leaf || r16(page, c + 2) !== LONG + LONG_CELL) { f.problem = 11; return }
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
