import { open, type Bucket } from "emperordb"

const db = open("data")
const settings: Bucket = db.bucket("settings")

settings.put("cover", "Night skies")
db.commit()
db.close()
