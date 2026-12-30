//! Tables, their rows and indexes, as src/table.ts, src/row.ts, src/key.ts and the reading part of src/catalog.ts.
//! The tables are there already: the TypeScript program has filled the database.
use twin::{bytes::*, cursor::*, engine::*, long::{read_value, value_size}, record::RECORD_HEADER, store::*, tree::{compare, find}};

pub const TEXT: u8 = 4;
const BOOL: u8 = 1;
const I32: u8 = 2;
const I64: u8 = 3;
const HEADER: usize = 12;
const OUTSIDE: u32 = 0x8000_0000;
const MAX_INLINE: usize = twin::record::MAX_INLINE as usize;
const MAX_KEY: usize = twin::record::MAX_KEY as usize;
const LOW: u64 = 1 << 63;

// ---- keys
pub fn key_i64(k: &mut Vec<u8>, v: i64) { k.extend_from_slice(&(v as u64 ^ LOW).to_be_bytes()) }
fn key_i32(k: &mut Vec<u8>, v: i32) { k.extend_from_slice(&(v as u32 ^ OUTSIDE).to_be_bytes()) }
pub fn key_text(k: &mut Vec<u8>, v: &[u8]) {
    for &x in v {
        k.push(x);
        if x == 0 { k.push(255) }
    }
    k.extend_from_slice(&[0, 0]);
}
pub fn turn_round(k: &mut [u8]) { for x in k { *x = !*x } }

// ---- rows
fn u32_at(r: &[u8], i: usize) -> u32 { u32::from_le_bytes(r[i..i + 4].try_into().unwrap()) }

pub struct Index { pub tree: u32, unique: bool, parts: Vec<(usize, bool)> }
pub struct Table {
    pub tree: u32,
    outside: u32,
    version: u16,
    kinds: Vec<u8>,
    optional: Vec<bool>,
    indexed: Vec<bool>,
    place: Vec<usize>,
    before: Vec<usize>,
    fixed: usize,
    pub indexes: Vec<Index>,
}
/// A row somewhere in memory, in the layout of its table.
#[derive(Clone, Copy)]
pub struct Row<'a> { pub t: &'a Table, pub b: &'a [u8] }
impl<'a> Row<'a> {
    pub fn is_null(self, f: usize) -> bool { self.b[HEADER + f / 8] & 1 << (f % 8) != 0 }
    pub fn i64(self, f: usize) -> i64 { i64::from_le_bytes(self.b[self.t.place[f]..][..8].try_into().unwrap()) }
    pub fn i32(self, f: usize) -> i32 { u32_at(self.b, self.t.place[f]) as i32 }
    pub fn bool(self, f: usize) -> bool { self.b[self.t.place[f]] != 0 }
    fn start(self, f: usize) -> usize {
        let before = self.t.before[f];
        if before == 0 { self.t.fixed } else { (u32_at(self.b, before) & !OUTSIDE) as usize }
    }
    fn end(self, f: usize) -> u32 { u32_at(self.b, self.t.place[f]) }
    pub fn is_outside(self, f: usize) -> bool { self.end(f) >= OUTSIDE }
    pub fn length(self, f: usize) -> usize { if self.is_outside(f) { u32_at(self.b, self.start(f)) as usize } else { self.end(f) as usize - self.start(f) } }
    /// A text that is in the row.
    pub fn text(self, f: usize) -> &'a [u8] { &self.b[self.start(f)..self.end(f) as usize] }
}

/// A value for a field of a new row.
#[derive(Clone, Copy)]
pub enum Value<'a> { Null, I32(i32), I64(i64), Text(&'a [u8]), Keep(u32), Outside(u32) }

impl Table {
    /// The table with this name in the catalog.
    pub unsafe fn open(e: &mut Engine, name: &str) -> Option<Table> {
        let mut key = vec![1u8];
        key.extend_from_slice(name.as_bytes());
        let at = find(e, 0, key.as_ptr(), key.len() as u32);
        if at == 0 { return None }
        let mut d = vec![0u8; value_size(e.mem, at) as usize];
        if !read_value(e, at, d.as_mut_ptr()) || d[0] != 1 { return None }
        let u16_at = |i: usize| u16::from_le_bytes([d[i], d[i + 1]]) as usize;
        let (count, versions) = (u16_at(2), u16_at(12));
        let mut t = Table { tree: u32_at(&d, 4), outside: u32_at(&d, 8), version: versions as u16, kinds: vec![], optional: vec![], indexed: vec![false; count], place: vec![], before: vec![], fixed: 0, indexes: vec![] };
        let (mut i, mut place, mut text) = (16 + 2 * versions, HEADER + count.div_ceil(8), 0);
        for _ in 0..count {
            let kind = d[i];
            t.kinds.push(kind);
            t.optional.push(d[i + 1] == 1);
            t.place.push(place);
            t.before.push(text);
            if kind == TEXT { text = place }
            place += match kind { BOOL => 1, I64 => 8, _ => 4 };
            i += 3 + d[i + 2] as usize;
        }
        t.fixed = place;
        for _ in 0..d[1] {
            let n = d[i + 6] as usize;
            let parts: Vec<_> = (0..n).map(|p| (d[i + 8 + 2 * p] as usize, d[i + 9 + 2 * p] == 1)).collect();
            for p in &parts { t.indexed[p.0] = true }
            if d[i + 4] != 0 { return None } // still being built
            t.indexes.push(Index { tree: u32_at(&d, i), unique: d[i + 5] == 1, parts });
            i += 8 + 2 * n + d[i + 7] as usize;
        }
        Some(t)
    }
    /// The bytes of a row, until the next call of the engine.
    pub unsafe fn find<'a>(&'a self, e: &mut Engine, id: i64) -> Option<Row<'a>> {
        let k = (id as u64 ^ LOW).to_be_bytes();
        let at = find(e, self.tree, k.as_ptr(), 8);
        if at == 0 { return None }
        let b = std::slice::from_raw_parts(e.mem.add(at as usize + 12), r16(e.mem, at + 2) as usize);
        if u16::from_le_bytes([b[0], b[1]]) != self.version { e.status = DAMAGED; return None } // no older ones here
        Some(Row { t: self, b })
    }
    /// Copies a row.
    pub unsafe fn get(&self, e: &mut Engine, id: i64, out: &mut Vec<u8>) -> bool {
        let Some(r) = self.find(e, id) else { return false };
        out.clear();
        out.extend_from_slice(r.b);
        true
    }
    /// Adds a text of the row, wherever it is.
    pub unsafe fn add_text(&self, e: &mut Engine, r: Row, f: usize, out: &mut Vec<u8>) {
        if !r.is_outside(f) { return out.extend_from_slice(r.text(f)) }
        let k = text_key(r.i64(0), f);
        let at = find(e, self.outside, k.as_ptr(), 9);
        if at == 0 {
            if e.status == OK { e.status = DAMAGED }
            return;
        }
        let n = value_size(e.mem, at) as usize;
        out.reserve(n);
        if read_value(e, at, out.as_mut_ptr().add(out.len())) { out.set_len(out.len() + n) }
    }
    /// The id of the first entry of index `i` that starts with these bytes.
    pub unsafe fn first(&self, e: &mut Engine, i: usize, k: &[u8]) -> Option<i64> {
        let mut c = new_cursor_here();
        seek(e, &mut c, self.indexes[i].tree, k.as_ptr(), k.len() as u32);
        next_id(e, &mut c, k)
    }
    fn index_key(&self, x: &Index, r: Row, k: &mut Vec<u8>) {
        k.clear();
        for &(f, down) in &x.parts {
            let from = k.len();
            if self.optional[f] { k.push(!r.is_null(f) as u8) }
            if !r.is_null(f) {
                match self.kinds[f] { BOOL => k.push(r.bool(f) as u8), I32 => key_i32(k, r.i32(f)), I64 => key_i64(k, r.i64(f)), _ => key_text(k, r.text(f)) }
            }
            if down { turn_round(&mut k[from..]) }
        }
        key_i64(k, r.i64(0));
    }
    fn write(&self, values: &[Value], seq: u64) -> Vec<u8> {
        let mut b = vec![0u8; self.fixed];
        b[0..2].copy_from_slice(&self.version.to_le_bytes());
        b[4..12].copy_from_slice(&seq.to_le_bytes());
        for (f, v) in values.iter().enumerate() {
            let at = self.place[f];
            match *v {
                Value::I32(x) => b[at..at + 4].copy_from_slice(&x.to_le_bytes()),
                Value::I64(x) => b[at..at + 8].copy_from_slice(&x.to_le_bytes()),
                Value::Null => {
                    b[HEADER + f / 8] |= 1 << (f % 8);
                    if self.kinds[f] == TEXT { let end = b.len() as u32; b[at..at + 4].copy_from_slice(&end.to_le_bytes()) }
                }
                Value::Text(x) => { b.extend_from_slice(x); let end = b.len() as u32; b[at..at + 4].copy_from_slice(&end.to_le_bytes()) }
                Value::Keep(n) | Value::Outside(n) => {
                    b.extend_from_slice(&n.to_le_bytes());
                    let end = b.len() as u32 | OUTSIDE;
                    b[at..at + 4].copy_from_slice(&end.to_le_bytes());
                }
            }
        }
        b
    }
    /// Adds a row, or replaces the one with this id when `old` has it. Inside a transaction. A `Keep` stays outside as it is.
    pub unsafe fn save(&self, e: &mut Engine, values: &[Value], old: Option<&[u8]>) -> i32 {
        let Value::I64(id) = values[0] else { return BAD_ARGUMENT };
        let id_key = (id as u64 ^ LOW).to_be_bytes();
        if old.is_none() && find(e, self.tree, id_key.as_ptr(), 8) != 0 { return EXISTS }
        let mut size = self.fixed + values.iter().map(|v| match v { Value::Text(x) => x.len(), Value::Keep(_) => 4, _ => 0 }).sum::<usize>();
        let mut placed = values.to_vec();
        while size > MAX_INLINE { // the longest go outside
            let mut longest: Option<(usize, usize)> = None;
            for (f, v) in placed.iter().enumerate() {
                if let Value::Text(x) = v { if x.len() > longest.map_or(4, |l| l.1) && !self.indexed[f] { longest = Some((f, x.len())) } }
            }
            let Some((f, n)) = longest else { return TOO_LARGE };
            placed[f] = Value::Outside(n as u32);
            size -= n - 4;
        }
        let row = self.write(&placed, if e.change_end == e.group_end + RECORD_HEADER { e.seq + 1 } else { e.seq });
        let (new, old) = (Row { t: self, b: &row }, old.map(|b| Row { t: self, b }));
        let (mut k, mut ok) = (Vec::with_capacity(256), Vec::with_capacity(256));
        for x in &self.indexes {
            self.index_key(x, new, &mut k);
            if k.len() > MAX_KEY { return TOO_LARGE }
            if !x.unique || x.parts.iter().any(|p| new.is_null(p.0)) { continue }
            if let Some(o) = old { self.index_key(x, o, &mut ok); if ok == k { continue } }
            let mut c = new_cursor_here();
            seek(e, &mut c, x.tree, k.as_ptr(), k.len() as u32 - 8);
            if next_id(e, &mut c, &k[..k.len() - 8]).is_some() { return EXISTS }
            if e.status != OK { return e.status }
        }
        for (f, v) in placed.iter().enumerate() {
            if self.kinds[f] != TEXT { continue }
            let tk = text_key(id, f);
            let status = match (v, values[f]) {
                (Value::Outside(_), Value::Text(x)) => put(e, self.outside, tk.as_ptr(), 9, x.as_ptr(), x.len() as u32, 0),
                (Value::Text(_) | Value::Null, _) if old.is_some_and(|o| !o.is_null(f) && o.is_outside(f)) => del(e, self.outside, tk.as_ptr(), 9, 0),
                _ => OK,
            };
            if status != OK { return status }
        }
        for x in &self.indexes {
            self.index_key(x, new, &mut k);
            if let Some(o) = old {
                self.index_key(x, o, &mut ok);
                if ok == k { continue }
                let status = del(e, x.tree, ok.as_ptr(), ok.len() as u32, 0);
                if status != OK { return status }
            }
            let status = put(e, x.tree, k.as_ptr(), k.len() as u32, k.as_ptr(), 0, 0);
            if status != OK { return status }
        }
        put(e, self.tree, id_key.as_ptr(), 8, row.as_ptr(), row.len() as u32, 0)
    }
}
fn text_key(id: i64, f: usize) -> [u8; 9] {
    let mut k = [f as u8; 9];
    k[..8].copy_from_slice(&(id as u64 ^ LOW).to_be_bytes());
    k
}
pub fn new_cursor_here() -> Cursor { *new_cursor() }
/// The id of the next entry, as long as its key starts with `k`.
pub unsafe fn next_id(e: &mut Engine, c: &mut Cursor, k: &[u8]) -> Option<i64> {
    let at = next(e, c);
    if at == 0 { return None }
    let (m, n) = (e.mem as *const u8, r16(e.mem, at));
    if n < k.len() as u32 || compare(m, at + 4, k.len() as u32, k.as_ptr(), 0, k.len() as u32) != 0 { return None }
    Some((be64(m, at + n - 4) ^ LOW) as i64)
}
