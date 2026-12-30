//! The app: the same routes, checks and answers as ../../app/app.ts, without its cache.
use crate::{out::*, table::*};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use serde_json::Value as Json;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use twin::{cursor::seek, engine::*, store::*};

pub struct Answer { pub status: u16, pub body: Vec<u8> }
type Reply = Result<Answer, Answer>; // the second for whatever ends a request early

pub struct App {
    types_table: Table, roles: Table, users: Table, sessions: Table, content: Table, relations: Table, revisions: Table, menus: Table, menu_items: Table,
    types: Vec<Type>,
    last_revision: i64,
    clock: Option<String>,
    size: usize, // of the last large answer, so that the next one has room at once
}
struct Auth { user: i64, caps: Json }
struct After { time: Option<String>, id: i64 }

fn refuse(status: u16, code: &str, message: &str) -> Answer { Answer { status, body: serde_json::json!({ "error": { "code": code, "message": message } }).to_string().into_bytes() } }
fn problem(field: &str, constraint: &str, message: &str) -> Json { serde_json::json!({ "field": field, "constraint": constraint, "message": message }) }
fn invalid(status: u16, message: &str, errors: Vec<Json>) -> Answer {
    let code = if status == 409 { "conflict" } else { "validationError" };
    Answer { status, body: serde_json::json!({ "error": { "code": code, "message": message, "details": { "errors": errors } } }).to_string().into_bytes() }
}
fn failed(e: &Engine, what: &str) -> Answer {
    eprintln!("{what}, status {}", e.status);
    refuse(500, "internalError", "Internal server error")
}
fn has(list: Option<&Json>, what: &str) -> bool { list.and_then(Json::as_array).is_some_and(|a| a.iter().any(|x| x == what)) }
impl Auth {
    fn can(&self, action: &str, slug: &str, owner: Option<i64>) -> bool {
        if has(self.caps["global"].as_array().map(|_| &self.caps["global"]), "*") { return true }
        let caps = self.caps["types"].get(slug).or_else(|| self.caps["types"].get("*"));
        has(caps, action) || (action == "update" && has(caps, "updateOwn") && owner == Some(self.user))
    }
}
/// `Number(s)`; None for NaN.
fn js_number(s: &str) -> Option<f64> {
    let s = s.trim();
    if s.is_empty() { return Some(0.0) }
    if s.bytes().any(|c| c.is_ascii_alphabetic() && c != b'e' && c != b'E') { return None }
    s.parse().ok()
}
fn whole(x: Option<f64>) -> Option<i64> { x.filter(|v| v.fract() == 0.0 && v.abs() <= 9007199254740991.0).map(|v| v as i64) }
fn utf16(s: &str) -> usize { s.encode_utf16().count() }
/// `String(v)`
fn js_string(v: &Json) -> String {
    match v { Json::String(s) => s.clone(), Json::Array(a) => a.iter().map(|x| if x.is_null() { String::new() } else { js_string(x) }).collect::<Vec<_>>().join(","), Json::Object(_) => "[object Object]".into(), x => x.to_string() }
}
fn check_page(fields: &Json, defs: &[Field], seo: &Json, title: &str) -> Vec<Json> {
    let mut out = vec![];
    for d in defs {
        let v = &fields[&d.name];
        if v.is_null() || v == "" {
            if d.required { out.push(problem(&d.name, "required", &format!("Field '{}' is required", d.name))) }
            continue;
        }
        let n = utf16(&js_string(v));
        if let Some(min) = d.min.filter(|&m| n < m) { out.push(problem(&d.name, "minLength", &format!("Field '{}' must be at least {min} characters", d.name))) }
        if let Some(max) = d.max.filter(|&m| n > m) { out.push(problem(&d.name, "maxLength", &format!("Field '{}' must be at most {max} characters", d.name))) }
    }
    let about = &seo["metaDescription"];
    let n = if about.is_null() { 0 } else { utf16(js_string(about).trim()) };
    if n == 0 { out.push(problem("seo.metaDescription", "required", "metaDescription required to publish")) }
    else if !(70..=160).contains(&n) { out.push(problem("seo.metaDescription", "length", "metaDescription must be 70-160 characters")) }
    if utf16(title) > 70 { out.push(problem("title", "maxLength", "title should be 70 chars or fewer")) }
    out
}
fn is_slug(s: &str) -> bool {
    let ok = |c: u8| c.is_ascii_lowercase() || c.is_ascii_digit();
    let b = s.as_bytes();
    !b.is_empty() && b.len() <= 75 && ok(b[0]) && ok(b[b.len() - 1]) && b.iter().all(|&c| ok(c) || c == b'-')
}
fn read_cursor(s: &str) -> Option<After> {
    let b = URL_SAFE_NO_PAD.decode(s.trim_end_matches('=')).ok()?;
    let x: Json = serde_json::from_slice(&b).ok()?;
    Some(After { id: x["id"].as_i64()?, time: x["publishedAt"].as_str().map(String::from) })
}
/// `YYYY-MM-DD HH:MM:SS` of now, in UTC.
fn time_now() -> String {
    let s = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs();
    let (days, s) = ((s / 86400) as i64 + 719468, s % 86400);
    let era = days / 146097;
    let doe = days % 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let (d, m) = (doy - (153 * mp + 2) / 5 + 1, if mp < 10 { mp + 3 } else { mp - 9 });
    let y = yoe + era * 400 + (m <= 2) as i64;
    format!("{y:04}-{m:02}-{d:02} {:02}:{:02}:{:02}", s / 3600, s / 60 % 60, s % 60)
}

const CONTENT_BY_SLUG: usize = 0;
const CONTENT_LIST: usize = 1;

impl App {
    pub unsafe fn open(e: &mut Engine, clock: Option<String>) -> Option<App> {
        let mut a = App {
            types_table: Table::open(e, "types")?, roles: Table::open(e, "roles")?, users: Table::open(e, "users")?, sessions: Table::open(e, "sessions")?, content: Table::open(e, "content")?,
            relations: Table::open(e, "relations")?, revisions: Table::open(e, "revisions")?, menus: Table::open(e, "menus")?, menu_items: Table::open(e, "items")?,
            types: vec![], last_revision: 0, clock, size: 4096,
        };
        a.last_revision = *e.row_count(a.revisions.tree) as i64;
        let (mut b, mut schema) = (vec![], vec![]);
        for id in a.ids(e, &a.types_table, 1, &[]) {
            if !a.types_table.get(e, id, &mut b) { return None }
            let r = Row { t: &a.types_table, b: &b };
            schema.clear();
            a.types_table.add_text(e, r, 4, &mut schema);
            let schema: Json = serde_json::from_slice(&schema).ok()?;
            let size = |f: &Json, what: &str| f["validation"][what].as_u64().map(|x| x as usize);
            let fields = schema["fields"].as_array()?.iter().map(|f| Field { name: js_string(&f["name"]), required: f["required"] == true, min: size(f, "minLength"), max: size(f, "maxLength") }).collect();
            let s = |f| String::from_utf8_lossy(r.text(f)).into_owned();
            a.types.push(Type { id: r.i64(0) as i32, slug: s(1), routable: r.bool(2), pattern: (!r.is_null(3)).then(|| s(3)), fields, revision: r.i32(5) });
        }
        Some(a)
    }
    unsafe fn ids(&self, e: &mut Engine, t: &Table, i: usize, k: &[u8]) -> Vec<i64> {
        let (mut c, mut out) = (new_cursor_here(), vec![]);
        seek(e, &mut c, t.indexes[i].tree, k.as_ptr(), k.len() as u32);
        while let Some(id) = next_id(e, &mut c, k) { out.push(id) }
        out
    }
    fn now(&self) -> String { self.clock.clone().unwrap_or_else(time_now) }

    /// One request, from its parts to the answer, without waiting for anything. What it has seen is in `e.seen` afterwards.
    pub unsafe fn handle(&mut self, e: &mut Engine, method: &str, path: &str, query: &str, token: Option<&str>, body: &[u8]) -> Answer {
        e.seen = 0;
        let p: Vec<_> = path.split('/').skip(1).map(|s| percent_encoding::percent_decode_str(s).decode_utf8_lossy()).collect();
        let p: Vec<&str> = p.iter().map(|s| &**s).collect();
        let mut q: HashMap<String, String> = HashMap::new();
        for (k, v) in form_urlencoded::parse(query.as_bytes()) { q.entry(k.into_owned()).or_insert_with(|| v.into_owned()); }
        let answer = match (method, &p[..]) {
            ("GET", ["api", "v1", "content"]) => self.list(e, &q, token),
            ("GET", ["api", "v1", "content", "by-slug", t, slug]) => self.page(e, t, slug, &q, token),
            ("PATCH", ["api", "v1", "content", "by-id", id]) => self.update(e, id, token, body),
            ("POST", ["api", "v1", "content", "by-id", id, "publish"]) => self.publish(e, id, token),
            ("GET", ["api", "v1", "menus", slug]) => self.menu(e, slug, &q),
            _ => Err(refuse(404, "notFound", "Route not found")),
        };
        if e.status != OK { return failed(e, "the database has a fault") }
        let answer = answer.unwrap_or_else(|x| x);
        if answer.body.len() > self.size { self.size = answer.body.len() }
        answer
    }
    unsafe fn auth(&self, e: &mut Engine, token: Option<&str>) -> Option<Auth> {
        let token = token.filter(|t| t.len() == 64)?;
        let id: String = Sha256::digest(token.as_bytes()).iter().map(|b| format!("{b:02x}")).collect();
        let (mut k, mut b) = (vec![], vec![]);
        key_text(&mut k, id.as_bytes());
        let at = self.sessions.first(e, 0, &k)?;
        let s = self.sessions.find(e, at)?;
        if s.text(3) <= self.now().as_bytes() { return None }
        let user = s.i64(2);
        let u = self.users.find(e, user)?;
        if u.text(4) != b"active" { return None }
        let role = u.i64(3);
        if !self.roles.get(e, role, &mut b) { return None }
        let mut caps = vec![];
        self.roles.add_text(e, Row { t: &self.roles, b: &b }, 2, &mut caps);
        Some(Auth { user, caps: serde_json::from_slice(&caps).ok()? })
    }
    /// A page with its last brace, and with those that it relates to.
    unsafe fn inflate(&self, e: &mut Engine, r: Row, relations: bool, o: &mut Vec<u8>) {
        page(e, &self.content, &self.types, r, o);
        if relations {
            o.extend_from_slice(b",\"relations\":{");
            let (mut k, mut c, mut field, mut link, mut other) = (vec![], new_cursor_here(), vec![], vec![], vec![]);
            key_i64(&mut k, r.i64(0));
            seek(e, &mut c, self.relations.indexes[0].tree, k.as_ptr(), k.len() as u32);
            let mut any = false;
            while let Some(id) = next_id(e, &mut c, &k) {
                if !self.relations.get(e, id, &mut link) { continue }
                let l = Row { t: &self.relations, b: &link };
                if !self.content.get(e, l.i64(3), &mut other) { continue }
                if any && field == l.text(2) { o.push(b',') } else {
                    if any { o.extend_from_slice(b"],") }
                    field = l.text(2).to_vec();
                    any = true;
                    quoted(o, &field);
                    o.extend_from_slice(b":[");
                }
                page(e, &self.content, &self.types, Row { t: &self.content, b: &other }, o);
                o.push(b'}');
            }
            if any { o.push(b']') }
            o.push(b'}');
        }
        o.push(b'}');
    }
    fn room(&self) -> Vec<u8> { Vec::with_capacity(self.size + 256) }

    unsafe fn page(&self, e: &mut Engine, type_slug: &str, slug: &str, q: &HashMap<String, String>, token: Option<&str>) -> Reply {
        if !self.types.iter().any(|t| t.slug == type_slug) { return Err(refuse(404, "notFound", &format!("Unknown content type: {type_slug}"))) }
        let (locale, relations) = (q.get("locale").map_or("en", |s| s), wants_relations(q));
        let none = || refuse(404, "notFound", "Content not found");
        let (mut k, mut b) = (Vec::with_capacity(64), Vec::with_capacity(4096));
        for s in [type_slug, slug, locale] { key_text(&mut k, s.as_bytes()) }
        let id = self.content.first(e, CONTENT_BY_SLUG, &k).ok_or_else(none)?;
        if !self.content.get(e, id, &mut b) { return Err(none()) }
        let r = Row { t: &self.content, b: &b };
        if r.text(6) != b"published" {
            let auth = self.auth(e, token).ok_or_else(none)?;
            let own = !r.is_null(11) && r.i64(11) == auth.user;
            if !auth.can(if own { "readDrafts" } else { "readOthersDrafts" }, type_slug, None) { return Err(refuse(403, "forbidden", "Cannot read drafts of this type")) }
        }
        let mut o = self.room();
        o.extend_from_slice(b"{\"data\":");
        self.inflate(e, r, relations, &mut o);
        o.push(b'}');
        Ok(Answer { status: 200, body: o })
    }
    unsafe fn list(&self, e: &mut Engine, q: &HashMap<String, String>, token: Option<&str>) -> Reply {
        let bad = |m: &str| refuse(422, "validationError", m);
        let type_slug = q.get("type").ok_or_else(|| bad("Query parameter `type` is required"))?;
        if !self.types.iter().any(|t| t.slug == *type_slug) { return Err(refuse(404, "notFound", &format!("Unknown content type: {type_slug}"))) }
        if q.get("sort").is_some_and(|s| s != "-publishedAt") { return Err(bad("Only -publishedAt is supported")) }
        let status = q.get("status").map_or("published", |s| s);
        if !["draft", "review", "published", "archived"].contains(&status) { return Err(bad("Unknown status")) }
        let (locale, relations) = (q.get("locale").map_or("en", |s| s), wants_relations(q));
        let limit = q.get("limit").map_or(Some(20), |s| whole(js_number(s))).map_or(20, |n| n.clamp(1, 100)) as usize;
        let mut author = match q.get("authorId") { Some(s) => Some(whole(js_number(s)).ok_or_else(|| bad("authorId must be a number"))?), None => None };
        if status != "published" {
            let auth = self.auth(e, token).ok_or_else(|| refuse(401, "unauthorized", "Authentication required for draft reads"))?;
            if !auth.can("readDrafts", type_slug, None) { return Err(refuse(403, "forbidden", &format!("No readDrafts capability for {type_slug}"))) }
            if !auth.can("readOthersDrafts", type_slug, None) { author = Some(auth.user) }
        }
        let after = q.get("cursor").and_then(|s| read_cursor(s));
        let t = &self.content;
        let mut k = Vec::with_capacity(128);
        for s in [type_slug, status, locale] { key_text(&mut k, s.as_bytes()) }
        let start = |a: &After| { // where the entry with these values is
            let (mut s, n) = (k.clone(), k.len());
            match &a.time { Some(time) => { s.push(1); key_text(&mut s, time.as_bytes()) } None => s.push(0) }
            key_i64(&mut s, a.id);
            turn_round(&mut s[n..]);
            s
        };
        let from = match &after { Some(a) if a.time.is_some() => start(a), _ => k.clone() };
        let (mut c, tree) = (new_cursor_here(), t.indexes[CONTENT_LIST].tree);
        seek(e, &mut c, tree, from.as_ptr(), from.len() as u32);
        let (mut o, mut b, mut count, mut more, mut jumped, mut last) = (self.room(), Vec::with_capacity(4096), 0, false, false, (None, 0));
        o.extend_from_slice(b"{\"data\":[");
        while let Some(id) = next_id(e, &mut c, &k) {
            if !t.get(e, id, &mut b) { return Err(failed(e, "an entry has no row")) }
            let r = Row { t, b: &b };
            if let Some(a) = &after {
                if a.time.is_some() { if id == a.id && !r.is_null(12) { continue } }
                else if id >= a.id {
                    if !jumped && r.is_null(12) { jumped = true; let s = start(a); seek(e, &mut c, tree, s.as_ptr(), s.len() as u32) }
                    continue;
                }
            }
            if author.is_some() && (r.is_null(11) || Some(r.i64(11)) != author) { continue }
            if count == limit { more = true; break }
            if count > 0 { o.push(b',') }
            count += 1;
            self.inflate(e, r, relations, &mut o);
            last = ((!r.is_null(12)).then(|| String::from_utf8_lossy(r.text(12)).into_owned()), id);
        }
        o.extend_from_slice(b"],\"pagination\":{\"nextCursor\":");
        if more {
            o.push(b'"');
            o.extend_from_slice(URL_SAFE_NO_PAD.encode(serde_json::json!({ "publishedAt": last.0, "id": last.1 }).to_string()).as_bytes());
            o.extend_from_slice(b"\",\"hasMore\":true}}");
        } else { o.extend_from_slice(b"null,\"hasMore\":false}}") }
        Ok(Answer { status: 200, body: o })
    }
    unsafe fn menu(&self, e: &mut Engine, slug: &str, q: &HashMap<String, String>) -> Reply {
        let none = || refuse(404, "notFound", "Menu not found");
        let (mut k, mut b) = (vec![], vec![]);
        key_text(&mut k, slug.as_bytes());
        let id = self.menus.first(e, 0, &k).ok_or_else(none)?;
        if !self.menus.get(e, id, &mut b) { return Err(none()) }
        k.clear();
        key_i64(&mut k, id);
        let mut rows = vec![];
        for id in self.ids(e, &self.menu_items, 0, &k) {
            let mut b = vec![];
            if self.menu_items.get(e, id, &mut b) { rows.push(b) }
        }
        let (r, mut o) = (Row { t: &self.menus, b: &b }, Vec::with_capacity(8192));
        o.extend_from_slice(b"{\"data\":{\"slug\":");
        quoted(&mut o, r.text(1));
        o.extend_from_slice(b",\"label\":");
        quoted(&mut o, r.text(2));
        o.extend_from_slice(b",\"items\":");
        items(&mut o, &self.menu_items, &rows, None, q.get("locale").map_or("en", |s| s).as_bytes());
        o.extend_from_slice(b"}}");
        Ok(Answer { status: 200, body: o })
    }

    /// The row to change, and who asks for it.
    unsafe fn to_change(&self, e: &mut Engine, id: &str, token: Option<&str>, action: &str) -> Result<(Vec<u8>, Auth), Answer> {
        let auth = self.auth(e, token).ok_or_else(|| refuse(401, "unauthorized", "Authentication required"))?;
        let id = whole(js_number(id)).filter(|&i| i > 0).ok_or_else(|| refuse(400, "badRequest", "Invalid id"))?;
        let mut b = Vec::with_capacity(4096);
        if !self.content.get(e, id, &mut b) { return Err(refuse(404, "notFound", "Content not found")) }
        let r = Row { t: &self.content, b: &b };
        if !auth.can(action, &String::from_utf8_lossy(r.text(2)), (!r.is_null(11)).then(|| r.i64(11))) {
            return Err(refuse(403, "forbidden", &format!("No {action} capability for {}", String::from_utf8_lossy(r.text(2)))));
        }
        Ok((b, auth))
    }
    unsafe fn update(&mut self, e: &mut Engine, id: &str, token: Option<&str>, body: &[u8]) -> Reply {
        let (was, auth) = self.to_change(e, id, token, "update")?;
        let patch: Json = serde_json::from_slice(body).unwrap_or(Json::Null);
        if ["status", "publishedAt", "scheduledAt"].iter().any(|x| patch.get(x).is_some()) { return Err(refuse(403, "forbidden", "No publish capability; use the publish endpoint")) }
        let now = self.now();
        let mut next: [Option<Value>; 18] = [None; 18];
        if let Some(s) = patch["slug"].as_str() {
            if !is_slug(s) { return Err(invalid(422, "slug must be URL-safe", vec![problem("slug", "format", "slug must be URL-safe")])) }
            next[3] = Some(Value::Text(s.as_bytes()));
        }
        if let Some(s) = patch["title"].as_str() { next[7] = Some(Value::Text(s.as_bytes())) }
        let texts = ["fields", "seo", "ai"].map(|x| patch.get(x).map(Json::to_string));
        for (i, s) in texts.iter().enumerate() { if let Some(s) = s { next[8 + i] = Some(Value::Text(s.as_bytes())) } }
        if texts[0].is_some() {
            let id = Row { t: &self.content, b: &was }.i32(1);
            next[15] = self.types.iter().find(|t| t.id == id).map(|t| Value::I32(t.revision));
        }
        self.store(e, &was, next, &now, &auth, "update")
    }
    unsafe fn publish(&mut self, e: &mut Engine, id: &str, token: Option<&str>) -> Reply {
        let (was, auth) = self.to_change(e, id, token, "publish")?;
        let r = Row { t: &self.content, b: &was };
        let (mut fields, mut seo) = (vec![], vec![]);
        self.content.add_text(e, r, 8, &mut fields);
        self.content.add_text(e, r, 9, &mut seo);
        let parse = |b: &[u8]| serde_json::from_slice::<Json>(b).unwrap_or(Json::Null);
        let defs = self.types.iter().find(|t| t.id == r.i32(1)).map_or(&[][..], |t| &t.fields);
        let errors = check_page(&parse(&fields), defs, &parse(&seo), &String::from_utf8_lossy(r.text(7)));
        if !errors.is_empty() { return Err(invalid(422, "Publish blocked by validation", errors)) }
        let (now, mut next) = (self.now(), [None; 18]);
        next[6] = Some(Value::Text(b"published"));
        if r.is_null(12) { next[12] = Some(Value::Text(now.as_bytes())) }
        self.store(e, &was, next, &now, &auth, "publish")
    }
    /// The new row and its revision, both or none. `next` has the columns that differ.
    unsafe fn store<'a>(&mut self, e: &mut Engine, was: &'a [u8], mut next: [Option<Value<'a>>; 18], now: &'a str, auth: &Auth, reason: &str) -> Reply {
        let t = &self.content;
        let r = Row { t, b: was };
        next[14] = Some(Value::I32(r.i32(14) + 1));
        next[17] = Some(Value::Text(now.as_bytes()));
        // All of the texts, for the revision; those outside that stay need not be written again.
        let mut texts: [Vec<u8>; 18] = Default::default();
        for (f, text) in texts.iter_mut().enumerate() { if next[f].is_none() && !r.is_null(f) && matches!(f, 2..=4 | 6..=10 | 12 | 13 | 16) { t.add_text(e, r, f, text) } }
        let mut all = [Value::Null; 18];
        for f in 0..18 {
            all[f] = match next[f] {
                Some(v) => v,
                None if r.is_null(f) => Value::Null,
                None => match f { 0 | 5 | 11 => Value::I64(r.i64(f)), 1 | 14 | 15 => Value::I32(r.i32(f)), _ => Value::Text(&texts[f]) },
            };
        }
        let mut kept = all;
        for f in 7..=10 { if next[f].is_none() && !r.is_null(f) && r.is_outside(f) { kept[f] = Value::Keep(r.length(f) as u32) } }
        let mut shot = Vec::with_capacity(24_000);
        snapshot(&all, &mut shot);
        if begin(e, 0) != OK { return Err(failed(e, "a transaction cannot start")) }
        let mut status = t.save(e, &kept, Some(was));
        if status == EXISTS {
            undo(e);
            return Err(invalid(409, "slug already taken", vec![problem("slug", "unique", "slug already taken")]));
        }
        if status == OK {
            let revision = [Value::I64(self.last_revision + 1), all[0], all[14], Value::Text(&shot), Value::I64(auth.user), Value::Text(reason.as_bytes()), Value::Text(now.as_bytes())];
            status = self.revisions.save(e, &revision, None);
        }
        if status != OK { undo(e); return Err(failed(e, "a page was refused")) }
        if end(e) != OK { return Err(failed(e, "a transaction failed")) }
        self.last_revision += 1;
        let (mut o, mut b) = (self.room(), vec![]);
        if !self.content.get(e, r.i64(0), &mut b) { return Err(failed(e, "a saved page is not there")) }
        o.extend_from_slice(b"{\"data\":");
        self.inflate(e, Row { t: &self.content, b: &b }, false, &mut o);
        o.push(b'}');
        Ok(Answer { status: 200, body: o })
    }
}
fn wants_relations(q: &HashMap<String, String>) -> bool { q.get("include").is_some_and(|s| s.split(',').any(|x| x == "relations")) }
