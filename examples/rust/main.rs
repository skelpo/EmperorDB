use emperordb::{fields, Database, Error, Result};

fn main() -> Result<()> {
    let folder = std::env::args_os().nth(1).ok_or(Error::BadArgument)?;
    let db = Database::open(folder)?;
    let settings = db.bucket("settings")?;
    settings.put("theme", "dark")?;
    println!("theme: {}", settings.get_text("theme")?.unwrap_or_default());

    let posts = db.table(
        "posts",
        "id i64, slug text, title text, views i32 = 0, note text null; unique slug; index views desc",
    )?;
    db.transaction(|| {
        for (slug, title, views) in [
            ("hello", "Hello", 0),
            ("second", "Second post", 0),
            ("third", "Third post", 7),
        ] {
            posts.insert(fields! { "slug" => slug, "title" => title, "views" => views })?;
        }
        Ok(())
    })?;
    db.commit()?;

    match posts.insert(fields! { "slug" => "hello", "title" => "Another" }) {
        Err(Error::Exists) => println!("the slug hello is taken"),
        other => {
            other?;
        }
    }

    let second = posts.get(2)?.ok_or(Error::NotFound)?;
    let views = second.i32("views")?.ok_or(Error::BadArgument)?;
    println!(
        "2 {}, {views} views, {}",
        second.text("title")?.unwrap_or_default(),
        second.text("note")?.unwrap_or("no note")
    );

    let first = posts
        .query("slug")?
        .eq("hello")?
        .first()?
        .ok_or(Error::NotFound)?;
    posts.update(
        first.id,
        fields! {
            "title" => "Hello again", "views" => 10, "note" => "pinned"
        },
    )?;
    let first = posts.get(first.id)?.ok_or(Error::NotFound)?;
    let views = first.i32("views")?.ok_or(Error::BadArgument)?;
    println!(
        "hello: {views} views, note: {}",
        first.text("note")?.unwrap_or_default()
    );

    for (i, row) in posts.query("views desc")?.rows().enumerate() {
        let row = row?;
        let views = row.i32("views")?.ok_or(Error::BadArgument)?;
        println!(
            "{}. {} ({views})",
            i + 1,
            row.text("title")?.unwrap_or_default()
        );
    }
    posts.delete(2)?;
    println!("{} posts left", posts.len()?);
    db.commit()
}
