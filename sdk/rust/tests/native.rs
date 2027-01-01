#![forbid(unsafe_code)]

use emperordb::{fields, Database, Error, Mode, Op, Options, Result, Value};
use std::{
    fs,
    path::PathBuf,
    sync::atomic::{AtomicUsize, Ordering},
};

struct Temp(PathBuf);
impl Temp {
    fn new() -> Self {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let path = std::env::temp_dir().join(format!(
            "emperordb-sdk-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
    fn open(&self) -> Result<Database> {
        Database::open(self.0.join("data"))
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn binary_data_scans_and_reopen() -> Result<()> {
    let dir = Temp::new();
    let db = dir.open()?;
    let b = db.bucket("日本語")?;
    let large = vec![42; 550_000];
    b.put(b"\0a", b"")?;
    b.put(b"\0b", b"\xff\x01")?;
    b.put("c", &large)?;
    b.put("d", "🦊")?;
    assert_eq!(b.get("missing")?, None);
    assert_eq!(b.get(b"\0a")?, Some(vec![]));
    assert_eq!(b.get_text(b"\0b"), Err(Error::InvalidUtf8));
    let pairs = b.scan(b"\0b")?.collect::<Result<Vec<_>>>()?;
    assert_eq!(pairs.len(), 3);
    assert_eq!(pairs[0].0, b"\0b");
    assert_eq!(pairs[1].1, large);
    assert!(b.delete("d")?);
    assert!(!b.delete("d")?);
    db.commit()?;
    db.close()?;
    let db = dir.open()?;
    let b = db.bucket("日本語")?;
    assert_eq!(b.get("c")?, Some(large));
    assert_eq!(b.get("d")?, None);
    Ok(())
}

#[test]
fn typed_tables_and_owned_rows() -> Result<()> {
    let dir = Temp::new();
    let db = dir.open()?;
    let schema="id i64, slug text, views i32=0, live bool, stamp i64, data bytes, note text null, label text = 'a,b;it''s'; unique slug; index views desc";
    let posts = db.table("posts", schema)?;
    assert!(matches!(db.table("posts", schema), Err(Error::InUse)));
    let blob = vec![0xff; 400_000];
    let id = posts
        .insert(fields! {"slug"=>"news","stamp"=>i64::MAX,"live"=>true,"data"=>blob.clone()})?;
    let row = posts.get(id)?.unwrap();
    assert_eq!(row.id, id);
    assert_eq!(row.i32("views")?, Some(0));
    assert_eq!(row.i64("stamp")?, Some(i64::MAX));
    assert_eq!(row.bool("live")?, Some(true));
    assert_eq!(row.get("views")?, &Value::I32(0));
    assert_eq!(row.get("stamp")?, &Value::I64(i64::MAX));
    assert_eq!(row.get("live")?, &Value::Bool(true));
    assert_eq!(row.text("label")?, Some("a,b;it's"));
    assert_eq!(row.text("note")?, None);
    assert!(matches!(row.text("live"), Err(Error::WrongType(_))));
    assert!(matches!(row.get("bad"), Err(Error::UnknownField(_))));
    posts.update(id, fields! {"note"=>"hello","views"=>42})?;
    assert_eq!(
        posts
            .query("slug")?
            .eq("news")?
            .first()?
            .unwrap()
            .text("note")?,
        Some("hello")
    );
    posts.update(id, fields! {"note"=>Value::Null})?;
    assert_eq!(posts.get(id)?.unwrap().text("note")?, None);
    assert!(posts.delete(id)?);
    assert!(!posts.delete(id)?);
    assert!(posts.get(id)?.is_none());
    drop(posts);
    db.close()?;
    assert_eq!(row.bytes("data")?, Some(blob.as_slice()));
    Ok(())
}

#[test]
fn transaction_across_table_and_bucket() -> Result<()> {
    let dir = Temp::new();
    let db = dir.open()?;
    let b = db.bucket("settings")?;
    let t = db.table("posts", "id i64, slug text; unique slug")?;
    db.transaction(|| {
        b.put("cover", "first")?;
        t.insert(fields! {"slug"=>"first"})?;
        Ok(())
    })?;
    db.commit()?;
    assert_eq!(
        db.transaction(|| {
            b.put("cover", "second")?;
            t.insert(fields! {"slug"=>"second"})?;
            t.insert(fields! {"slug"=>"first"})
        }),
        Err(Error::Exists)
    );
    let panic = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let _: Result<()> = db.transaction(|| {
            b.delete("cover")?;
            t.delete(1)?;
            panic!("abort transaction")
        });
    }));
    assert!(panic.is_err());
    assert_eq!(b.get_text("cover")?.as_deref(), Some("first"));
    assert_eq!(t.len()?, 1);
    assert_eq!(
        db.transaction(|| db.transaction(|| Ok(()))),
        Err(Error::BadArgument)
    );
    db.commit()
}

#[test]
fn native_queries_and_totals() -> Result<()> {
    let dir = Temp::new();
    let db = dir.open()?;
    let posts = db.table(
        "posts",
        "id i64, topic text, views i32, note text null; index topic, views desc; index views",
    )?;
    for (topic, v) in [("A", 20), ("B", 5), ("A", 12), ("C", 1)] {
        posts.insert(fields! {"topic"=>topic,"views"=>v})?;
    }
    let rows = posts
        .query("topic, views desc")?
        .eq("A")?
        .rows()
        .collect::<Result<Vec<_>>>()?;
    assert_eq!(rows.iter().map(|r| r.id).collect::<Vec<_>>(), [1, 3]);
    assert_eq!(posts.query("views")?.until(12)?.from(5)?.count()?, 2);
    assert_eq!(posts.query("views")?.eq(12)?.or_range()?.eq(1)?.count()?, 2);
    assert_eq!(
        posts
            .query("")?
            .filter("note", Op::Eq, Value::Null)?
            .filter("views", Op::Gt, 10)?
            .count()?,
        2
    );
    assert_eq!(
        posts
            .query("")?
            .any([("topic", Op::Eq, "B".into()), ("topic", Op::Eq, "C".into())])?
            .order_by("views desc")?
            .page(1, 1)?
            .first()?
            .unwrap()
            .id,
        4
    );
    let groups = posts.query("")?.group_by(&["topic"], &["views"])?;
    let a = groups
        .iter()
        .find(|g| g.key["topic"] == Value::from("A"))
        .unwrap();
    assert_eq!(a.rows, 2);
    let t = a.totals["views"];
    assert_eq!((t.sum, t.min, t.max, t.non_null), (32, 12, 20, 2));
    assert_eq!(
        posts.query("")?.group_by(&[], &["views"])?[0].totals["views"].sum,
        38
    );
    assert!(posts.query("bogus")?.first().is_err());
    Ok(())
}

#[test]
fn backup_read_only_and_thread_transfer() -> Result<()> {
    let dir = Temp::new();
    let db = dir.open()?;
    let b = db.bucket("a")?;
    b.put("k", "value")?;
    db.commit()?;
    db.checkpoint()?;
    let dest = dir.0.join("backup");
    db.backup(&dest)?;
    std::thread::spawn(move || db.close()).join().unwrap()?;
    let db = Database::open_with(
        &dest,
        Options {
            mode: Mode::ReadOnly,
            memory_mb: 8,
        },
    )?;
    let b = db.bucket("a")?;
    assert_eq!(b.get_text("k")?.as_deref(), Some("value"));
    assert_eq!(b.put("k", "wrong"), Err(Error::ReadOnly));
    db.close()
}

#[test]
fn invalid_inputs_and_index_build() -> Result<()> {
    let dir = Temp::new();
    assert!(matches!(
        Database::open_with(
            dir.0.join("missing"),
            Options {
                mode: Mode::Existing,
                ..Default::default()
            }
        ),
        Err(Error::NotFound)
    ));
    assert!(matches!(Database::open("x\0y"), Err(Error::BadArgument)));
    let db = dir.open()?;
    assert!(matches!(db.bucket(""), Err(Error::BadArgument)));
    let b = db.bucket("b")?;
    assert!(b.put("", "empty").is_err());
    assert!(b.get([1; 1025]).is_err());
    assert!(matches!(
        db.table("bad", "not valid"),
        Err(Error::InvalidSchema(_))
    ));
    let t = db.table("t", "id i64, amount i32")?;
    assert!(t.insert(fields! {"amount"=>"x"}).is_err());
    for x in 0..10 {
        t.insert(fields! {"amount"=>x})?;
    }
    drop(t);
    let t = db.table("t", "id i64, amount i32; index amount")?;
    while !t.tidy(2)? {}
    assert_eq!(t.query("amount")?.eq(5)?.first()?.unwrap().id, 6);
    Ok(())
}

#[test]
fn background_save() -> Result<()> {
    use std::time::{Duration, Instant};
    let dir = Temp::new();
    let db = dir.open()?;
    let b = db.bucket("settings")?;
    for value in ["first", "second"] {
        b.put("cover", value)?;
        let target = db.last_change();
        let start = Instant::now();
        let mut status = db.save_start()?;
        while status.is_pending() {
            assert!(start.elapsed() < Duration::from_secs(10));
            std::thread::sleep(Duration::from_millis(1));
            status = db.save_done()?;
        }
        assert!(db.safe_change() >= target);
    }
    db.close()?;
    assert_eq!(
        dir.open()?
            .bucket("settings")?
            .get_text("cover")?
            .as_deref(),
        Some("second")
    );
    Ok(())
}
