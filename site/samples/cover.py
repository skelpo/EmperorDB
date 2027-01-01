from emperordb import Database

with Database("data") as db:
    settings = db.bucket("settings")
    settings["cover"] = "Night skies"
    db.commit()
