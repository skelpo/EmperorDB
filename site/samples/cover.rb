require "emperordb"

EmperorDB.open("data") do |db|
  settings = db.bucket("settings")
  settings["cover"] = "Night skies"
  db.commit
end
