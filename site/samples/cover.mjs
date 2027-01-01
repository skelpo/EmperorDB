import { open } from "emperordb"

const db = open("data")
const settings = db.bucket("settings")

settings.put("cover", "Night skies")
db.commit()
db.close()
