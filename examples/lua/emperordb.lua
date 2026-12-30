-- The library, and three small helpers. EMPERORDB says where the library is.
local ffi = require("ffi")
local here = arg[0]:match("^(.*)/[^/]*$") or "."
local file = io.open(here .. "/emperordb.h") or assert(io.open(here .. "/../../include/emperordb.h"))
-- LuaJIT reads the declarations of the header, without the lines for the preprocessor.
local header = file:read("*a"):gsub("/%*.-%*/", ""):gsub("\n#[^\n]*", ""):gsub('extern "C" {', ""):gsub("\n}", ""):gsub("EMPEROR_BYTES", "const char *"):gsub("EMPEROR_OUT", "char *")
file:close()
ffi.cdef(header)
local c = ffi.load(os.getenv("EMPERORDB"))

local function must(status) if status ~= 0 then error("EmperorDB: status " .. status, 2) end end
local function set_text(row, field, text) must(c.emperor_set_text(row, field, text, #text)) end
local function get_text(row, field)
  local n = c.emperor_get_text(row, field, nil, 0)
  if n < 0 then return nil end
  local out = ffi.new("char[?]", n + 1)
  c.emperor_get_text(row, field, out, n)
  return ffi.string(out, n)
end

return { ffi = ffi, c = c, must = must, set_text = set_text, get_text = get_text, OK = 0, EXISTS = 7, CREATE = 1 }
