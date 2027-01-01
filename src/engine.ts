"use native"
// The state of one open database. All of it belongs to one thread.
import { alloc, free, u32, type i32, type i64, type Structs, u64, u8 } from "@perryts/native"
import { SyncJob } from "./disk.ts"
import { journalHeaderSize } from "./journal.ts"
import { LONG_CELL, PAGE, TREES } from "./page.ts"

export const OK = 0
export const NOT_FOUND = 1
export const BAD_ARGUMENT = 2
export const IO_ERROR = 3
export const DAMAGED = 4
export const CHANGED = 5 // a cursor whose tree was changed after its start
export const TOO_SMALL = 6 // the memory cannot hold all changed pages
export const EXISTS = 7
export const TOO_LARGE = 8 // a transaction with more than the memory or the log can take at once
export const IN_USE = 9 // the database is open already, here or in another program
export const OTHER_TABLE = 10 // the table in the database is not the one that the program describes
export const MORE = 11 // there is more to do
export const READ_ONLY = 12 // the database was opened for reading only

// One operation changes up to 20 pages, and up to 17 more for a long value.
export const LEAST_FRAMES = 56
export const FRAMES_OF_ONE = 32 // pages that one change can change, without those that a long value has alone
export const GROUP = 1 << 20 // bytes of a group that the engine writes by itself; also the buffer that pages are gathered in
export const GROUP_ROOM = 4 << 20 // most bytes of a group, when others write and sync it: then more changes come during one sync

export const MAX_DEPTH = 16
export const FIRST_OLD = 1024
export const NO_PAGE = 0 // page 0 is the meta page, so no list or tree refers to it

/** The copy that is being made, see backup.ts */
export class Backup {
  next: u32 = 0 // what its next step does
  status: i32 = OK
  wanted: u64 = 0n // it has this change and all before it
  folder: Uint8Array | null = null
  lock: i32 = -1 // the folder itself, open and locked
  pagesFile: i32 = -1
  journalFile: i32 = -1
  logFile0: i32 = -1
  logFile1: i32 = -1
  syncing: SyncJob | null = null
  buffer: Uint8Array | null = null
  meta: Uint8Array | null = null
  kept: Uint8Array | null = null // 1 for a page that was copied before its turn
  pages: u32 = 0
  page: u32 = 0 // the next one
  logSize: u32 = 0
  logAt: u32 = 0
}

export const MOST_VIEWS: u32 = 8 // a bit for each

/** A state that a query still reads, see view.ts */
export class View {
  lost: boolean = false // there was no room for more copies: what it has is not enough any more
  pages: u32 = 0 // that the database had; later ones are not its own
  roots: Uint32Array | null = null
  heights: Uint32Array | null = null
  rows: BigUint64Array | null = null
  changes: BigUint64Array | null = null
  emptied: BigUint64Array | null = null
}
/** The copies of all views, and who needs them. */
export class Views {
  open: u32 = 0 // a bit for each
  inside: boolean = false // one of them is being read
  all: Structs<View> | null = null
  has: Uint8Array | null = null // page number -> the views that have their copy of it
  kept: Uint8Array | null = null // frame -> 1 when the page in it may not be dropped: a copy, or what a copy stands in for
  page: Uint32Array | null = null // of each copy
  frame: Uint32Array | null = null
  views: Uint32Array | null = null // who needs it
  was: Uint32Array | null = null // during a visit: the frame with the page of now, 0 when it is not in memory
  count: u32 = 0
}

export class Engine {
  // Pool: frame f holds PAGE bytes at f * PAGE of `mem`. Frame 0 is never used.
  mem: Uint8Array | null = null
  tmp: Uint8Array | null = null // one page, for rebuilding a page
  table: Uint32Array | null = null // page number -> frame, 0 when it is not in memory
  owner: Uint32Array | null = null // frame -> page number
  stamp: Uint32Array | null = null // frame -> operation that last used it, 0 after the clock passed
  dirty: Uint8Array | null = null // frame -> 0 when the page is as in the file, else CHANGED_PAGE, FROZEN and SAVED, see checkpoint.ts
  frames: u32 = 0
  taken: u32 = 1 // frames in use, frame 0 included
  hand: u32 = 1
  dirtyCount: u32 = 0
  dropped: u32 = 0 // pages that became free since the transaction began: taking it back may need as many new ones
  mostDirty: u32 = 0 // with more, a transaction could have too little room: a checkpoint must end first
  manyDirty: u32 = 0 // time to begin one, so that it can go on in steps
  operation: u32 = 1
  capacity: u32 = 0 // page numbers that `table` has room for

  // Trees: a table or an index is one, and its number is the index in these four
  roots: Uint32Array | null = null // NO_PAGE when it has no rows
  heights: Uint32Array | null = null
  rows: BigUint64Array | null = null
  changes: BigUint64Array | null = null // cursors compare it
  pages: u32 = 1
  freePage: u32 = NO_PAGE
  withRoom: Uint32Array | null = null // the first shared page with a free slot, for pieces of an eighth, a quarter and half a page
  path: Uint32Array | null = null // page numbers from the root, of the last descent
  slot: Uint32Array | null = null // which child was taken in each
  upper: Uint8Array | null = null // key that a split sends to the parent
  lower: Uint8Array | null = null // the one before it
  child: Uint8Array | null = null // 4 bytes: the page number beside that key
  longOne: Uint8Array | null = null // what the cell of a long value gets
  old: Uint32Array | null = null // grows with the transaction; first and last page and two pieces of each long value that this record replaced or removed
  oldCount: u32 = 0
  oldPages: u32 = 0 // at most so many pages change when they are freed

  // Log and files
  seq: u64 = 0n // of the last change
  status: i32 = OK // anything else: every call is refused until the next open
  pagesFile: i32 = -1
  journalFile: i32 = -1
  logFile0: i32 = -1
  logFile1: i32 = -1
  group: Uint8Array | null = null // records since the last commit
  groupEnd: u32 = 0
  inside: boolean = false // between `begin` and `end` or `undo`
  refused: i32 = OK // why a change of this transaction was refused; then all of it is
  time: u64 = 0n
  changeEnd: u32 = 0 // where its next change goes in `group`
  unlogged: boolean = false // it is too large for a record, so `end` brings `pages` to its state instead
  saving: boolean = false // changes of the tree keep what was there before
  undo: Uint8Array | null = null // grows with the transaction
  undoEnd: u32 = 0
  list: Uint8Array | null = null // the header of the journal
  generation: u64 = 0n
  seed: u32 = 0 // of the generation's checksums
  logEnd: u32 = 0 // where the next group goes
  logSize: u32 = 0
  durable: u64 = 0n // no change up to this one can be lost
  seen: u64 = 0n // the last change of any page used since `startSeeing`
  emptied: BigUint64Array | null = null // for each tree, the change that took its last row
  shared: boolean = false // others write the groups and sync them, so a change does not wait for the disk as long as there is room
  unsynced: boolean = false // a group is written, and the caller syncs its log
  checkpoints: u32 = 0
  groupLog: u32 = 0 // which log the last written group is in

  // The checkpoint that is open, see checkpoint.ts
  phase: u32 = 0 // 0: none is
  frozenSeq: u64 = 0n // it brings `pages` to the state after this change
  frozenPages: u32 = 0 // how many pages the database had then
  frozenCount: u32 = 0 // pages in the journal, the meta page is one
  scan: u32 = 0 // the next page to look at
  entry: u32 = 0 // the next one in the journal
  gather: Uint8Array | null = null // pages on their way to a file
  gathered: u32 = 0
  journalAt: i64 = 0n // where `gather` goes
  placed: u32 = 0 // pages of the journal that are in their places
  owed: u32 = 0 // pages to be written before the next changes, so that it ends in time
  headIsSafe: boolean = false // the header of the current log is on the disk
  syncing: SyncJob | null = null
  readOnly: boolean = false
  backup: Backup | null = null // the copy that is being made
  inJournal: Uint32Array | null = null // for reading only: page number -> its place in the journal, from 1, or 0
  inJournalAt: i64 = 0n // where the pages of the journal begin
  waits: boolean = false // a checkpoint waits for a sync that is under way: for tests, where each step must have its fixed place
  left: u32 = 0 // work until a query has to pause: 1 is now, 0 is never
  views: Views | null = null // states that queries still read, see view.ts
  savedEarly: u32 = 0 // pages that went to the journal because they were about to change
}

/** An empty engine without files. `frames` bounds its memory. */
export function newEngine(frames: u32): Engine {
  const e = new Engine()
  e.mem = alloc(u8, (frames + 1) * PAGE)
  e.tmp = alloc(u8, PAGE)
  e.owner = alloc(u32, frames + 1)
  e.stamp = alloc(u32, frames + 1)
  e.dirty = alloc(u8, frames + 1)
  e.frames = frames + 1
  // A transaction can change half of the pages in memory, or 64 MB, or a quarter if that is more.
  const half: u32 = e.frames / 2 >>> 0, quarter: u32 = e.frames / 4 >>> 0, enough: u32 = quarter > 4096 ? quarter : 4096
  e.mostDirty = e.frames - (half < enough ? half : enough)
  e.manyDirty = 2 * e.mostDirty / 3 >>> 0
  e.capacity = 64
  e.table = alloc(u32, 64)
  e.roots = alloc(u32, TREES)
  e.heights = alloc(u32, TREES)
  e.rows = alloc(u64, TREES)
  e.changes = alloc(u64, TREES)
  e.emptied = alloc(u64, TREES)
  e.path = alloc(u32, MAX_DEPTH)
  e.slot = alloc(u32, MAX_DEPTH)
  e.upper = alloc(u8, 1024)
  e.lower = alloc(u8, 1024)
  e.child = alloc(u8, 4)
  e.longOne = alloc(u8, LONG_CELL + 8)
  e.old = alloc(u32, 4 * FIRST_OLD)
  e.withRoom = alloc(u32, 3)
  e.group = alloc(u8, GROUP_ROOM)
  e.undo = alloc(u8, GROUP)
  e.gather = alloc(u8, GROUP)
  e.list = alloc(u8, journalHeaderSize(frames + 1))
  return e
}

export function freeEngine(e: Engine): void {
  if (e.gather !== null) free(e.gather)
  if (e.mem !== null) free(e.mem)
  if (e.tmp !== null) free(e.tmp)
  if (e.owner !== null) free(e.owner)
  if (e.stamp !== null) free(e.stamp)
  if (e.dirty !== null) free(e.dirty)
  if (e.table !== null) free(e.table)
  if (e.roots !== null) free(e.roots)
  if (e.heights !== null) free(e.heights)
  if (e.rows !== null) free(e.rows)
  if (e.changes !== null) free(e.changes)
  if (e.emptied !== null) free(e.emptied)
  if (e.path !== null) free(e.path)
  if (e.slot !== null) free(e.slot)
  if (e.upper !== null) free(e.upper)
  if (e.lower !== null) free(e.lower)
  if (e.child !== null) free(e.child)
  if (e.longOne !== null) free(e.longOne)
  if (e.old !== null) free(e.old)
  if (e.withRoom !== null) free(e.withRoom)
  if (e.group !== null) free(e.group)
  if (e.undo !== null) free(e.undo)
  if (e.list !== null) free(e.list)
  if (e.inJournal !== null) free(e.inJournal)
  if (e.views !== null) freeViews(e.views)
  free(e)
}

function freeViews(w: Views): void {
  for (let i: u32 = 0; i < MOST_VIEWS; i++) {
    const v = w.all![i]
    if (v.roots === null) continue
    free(v.roots!)
    free(v.heights!)
    free(v.rows!)
    free(v.changes!)
    free(v.emptied!)
  }
  free(w.all!)
  free(w.has!)
  free(w.kept!)
  free(w.page!)
  free(w.frame!)
  free(w.views!)
  free(w.was!)
  free(w)
}
