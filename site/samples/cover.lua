local emperor = require("emperordb")

local db = emperor.open("data")
local settings = db:bucket("settings")
settings:put("cover", "Night skies")
db:commit()
db:close()
