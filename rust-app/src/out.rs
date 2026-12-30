//! Answers, written as JSON straight into a buffer.
use crate::table::{Row, Table, Value};
use twin::engine::Engine;

pub fn number(o: &mut Vec<u8>, v: i64) {
    let (mut b, mut i, mut x) = ([0u8; 20], 20, v.unsigned_abs());
    loop {
        i -= 1;
        b[i] = 48 + (x % 10) as u8;
        x /= 10;
        if x == 0 { break }
    }
    if v < 0 { i -= 1; b[i] = b'-' }
    o.extend_from_slice(&b[i..]);
}
/// The inside of a text as JSON.stringify writes it.
pub fn escaped(o: &mut Vec<u8>, s: &[u8]) {
    let mut from = 0;
    for (i, &c) in s.iter().enumerate() {
        if c >= 32 && c != b'"' && c != b'\\' { continue }
        o.extend_from_slice(&s[from..i]);
        from = i + 1;
        let short = match c { b'"' | b'\\' => c, 8 => b'b', 9 => b't', 10 => b'n', 12 => b'f', 13 => b'r', _ => 0 };
        if short != 0 { o.extend_from_slice(&[b'\\', short]) } else { o.extend_from_slice(format!("\\u{c:04x}").as_bytes()) }
    }
    o.extend_from_slice(&s[from..]);
}
pub fn quoted(o: &mut Vec<u8>, s: &[u8]) {
    o.push(b'"');
    escaped(o, s);
    o.push(b'"');
}
fn text(o: &mut Vec<u8>, r: Row, f: usize) { if r.is_null(f) { o.extend_from_slice(b"null") } else { quoted(o, r.text(f)) } }
/// `YYYY-MM-DD HH:MM:SS` as ISO time.
fn time(o: &mut Vec<u8>, r: Row, f: usize) {
    if r.is_null(f) { return o.extend_from_slice(b"null") }
    let s = r.text(f);
    o.push(b'"');
    o.extend_from_slice(&s[..10]);
    o.push(b'T');
    o.extend_from_slice(&s[11..]);
    o.extend_from_slice(b"Z\"");
}
fn long(o: &mut Vec<u8>, r: Row, f: usize) { if r.is_null(f) { o.extend_from_slice(b"null") } else { number(o, r.i64(f)) } }

pub struct Type { pub id: i32, pub slug: String, pub routable: bool, pub pattern: Option<String>, pub fields: Vec<Field>, pub revision: i32 }
pub struct Field { pub name: String, pub required: bool, pub min: Option<usize>, pub max: Option<usize> }

fn url(o: &mut Vec<u8>, types: &[Type], r: Row) {
    let Some(pattern) = types.iter().find(|t| t.id == r.i32(1) && t.routable).and_then(|t| t.pattern.as_deref()) else { return o.extend_from_slice(b"null") };
    o.push(b'"');
    let from = o.len();
    let mut add = |s: &[u8]| for &c in s { if c != b'/' || o.len() == from || o[o.len() - 1] != b'/' { o.push(c) } };
    if r.text(4) != b"en" {
        add(b"/");
        add(r.text(4));
        add(b"/");
    }
    match pattern.split_once(":slug") {
        Some((head, tail)) => { add(head.as_bytes()); add(r.text(3)); add(tail.as_bytes()) }
        None => add(pattern.as_bytes()),
    }
    o.push(b'"');
}
/// A page without its last brace.
pub unsafe fn page(e: &mut Engine, t: &Table, types: &[Type], r: Row, o: &mut Vec<u8>) {
    o.extend_from_slice(b"{\"id\":");
    number(o, r.i64(0));
    o.extend_from_slice(b",\"type\":");
    text(o, r, 2);
    o.extend_from_slice(b",\"slug\":");
    text(o, r, 3);
    o.extend_from_slice(b",\"locale\":");
    text(o, r, 4);
    o.extend_from_slice(b",\"translationGroupId\":");
    number(o, r.i64(5));
    o.extend_from_slice(b",\"status\":");
    text(o, r, 6);
    o.extend_from_slice(b",\"title\":");
    text(o, r, 7);
    o.extend_from_slice(b",\"fields\":");
    t.add_text(e, r, 8, o);
    o.extend_from_slice(b",\"seo\":");
    t.add_text(e, r, 9, o);
    o.extend_from_slice(b",\"ai\":");
    t.add_text(e, r, 10, o);
    o.extend_from_slice(b",\"authorId\":");
    long(o, r, 11);
    o.extend_from_slice(b",\"publishedAt\":");
    time(o, r, 12);
    o.extend_from_slice(b",\"scheduledAt\":");
    time(o, r, 13);
    o.extend_from_slice(b",\"revision\":");
    number(o, r.i32(14) as i64);
    o.extend_from_slice(b",\"schemaRevision\":");
    number(o, r.i32(15) as i64);
    o.extend_from_slice(b",\"createdAt\":");
    time(o, r, 16);
    o.extend_from_slice(b",\"updatedAt\":");
    time(o, r, 17);
    o.extend_from_slice(b",\"url\":");
    url(o, types, r);
}
/// All columns of a page as JSON, by their names: what a revision keeps.
pub fn snapshot(values: &[Value; 18], o: &mut Vec<u8>) {
    const NAMES: [&str; 18] = ["id", "typeId", "typeSlug", "slug", "locale", "translationGroupId", "status", "title", "fields", "seo", "ai", "authorId", "publishedAt", "scheduledAt", "revision", "schemaRevision", "createdAt", "updatedAt"];
    for (i, v) in values.iter().enumerate() {
        o.extend_from_slice(if i == 0 { b"{\"" } else { b",\"" });
        o.extend_from_slice(NAMES[i].as_bytes());
        o.extend_from_slice(b"\":");
        match *v { Value::I32(x) => number(o, x as i64), Value::I64(x) => number(o, x), Value::Text(x) => quoted(o, x), _ => o.extend_from_slice(b"null") }
    }
    o.push(b'}');
}
/// The label in `locale`, else in English, of a JSON object of texts; it is copied as it is.
fn label(o: &mut Vec<u8>, b: &[u8], locale: &[u8]) {
    let end_of = |at: usize| { let mut i = at + 1; while b[i] != b'"' { i += if b[i] == b'\\' { 2 } else { 1 } } i };
    let (mut i, mut found): (usize, &[u8]) = (1, b"");
    while i < b.len() && b[i] == b'"' {
        let end = end_of(i);
        let (name, v) = (&b[i + 1..end], end + 2);
        let last = end_of(v);
        if name == locale { found = &b[v + 1..last]; break }
        if name == b"en" { found = &b[v + 1..last] }
        i = last + 2;
    }
    o.push(b'"');
    o.extend_from_slice(found);
    o.push(b'"');
}
/// The items below `parent`, from the rows of a menu in their order.
pub fn items(o: &mut Vec<u8>, t: &Table, rows: &[Vec<u8>], parent: Option<i64>, locale: &[u8]) {
    o.push(b'[');
    let mut any = false;
    for b in rows {
        let r = Row { t, b };
        if (!r.is_null(2)).then(|| r.i64(2)) != parent { continue }
        if any { o.push(b',') }
        any = true;
        o.extend_from_slice(b"{\"id\":");
        number(o, r.i64(0));
        o.extend_from_slice(b",\"label\":");
        label(o, r.text(3), locale);
        o.extend_from_slice(b",\"url\":");
        text(o, r, 4);
        o.extend_from_slice(b",\"contentId\":");
        long(o, r, 5);
        o.extend_from_slice(b",\"target\":");
        text(o, r, 6);
        o.extend_from_slice(b",\"sortOrder\":");
        number(o, r.i32(7) as i64);
        o.extend_from_slice(b",\"children\":");
        items(o, t, rows, Some(r.i64(0)), locale);
        o.push(b'}');
    }
    o.push(b']');
}
