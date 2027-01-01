use emperordb::{Database, Result};

fn main() -> Result<()> {
    let db = Database::open("data")?;
    let settings = db.bucket("settings")?;

    settings.put("cover", "Night skies")?;
    db.commit()
}
