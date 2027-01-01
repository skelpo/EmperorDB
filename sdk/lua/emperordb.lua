local ffi = require("ffi")
local c = require("emperordb.native")
local M = { null = {} }
local DB, Bucket, Table = {}, {}, {}
DB.__index, Bucket.__index, Table.__index = DB, Bucket, Table

local function check(code)
  if code ~= 0 then error("EmperorDB status " .. code, 2) end
end

local function found(code)
  if code == 1 then return false end
  check(code)
  return true
end

local function read(fn, ...)
  local args = {...}
  local function take(p, n)
    args[#args + 1] = p
    args[#args + 1] = n
    local got = fn(unpack(args))
    args[#args] = nil
    args[#args] = nil
    return got
  end
  local buf = ffi.new("char[256]")
  local n = take(buf, 256)
  if n == -1 then return nil end
  if n < 0 then error("EmperorDB read failed") end
  if n > 256 then
    buf = ffi.new("char[?]", n)
    assert(take(buf, n) == n)
  end
  return ffi.string(buf, n)
end

local function using(handle, free, fn)
  local ok, value = pcall(fn, handle)
  free(handle)
  if not ok then error(value, 0) end
  return value
end

function M.open(path, readOnly)
  local h = c.emperor_open(path, #path, 0, readOnly and 2 or 1)
  local code = c.emperor_status(h)
  if code ~= 0 then c.emperor_close(h); check(code) end
  return setmetatable({h=h, tables={}}, DB)
end

local function live(db)
  assert(db.h, "Closed database")
  return db.h
end

function DB:close()
  if not self.h then return end
  assert(not self.active, "Transaction active")
  for _, t in ipairs(self.tables) do c.emperor_table_close(t) end
  local code = c.emperor_close(self.h)
  self.h = nil
  check(code)
end

function DB:commit() check(c.emperor_commit(live(self))) end
local function saved(code)
  if code == 11 then return false end
  check(code)
  return true
end
function DB:save_start() return saved(c.emperor_save_start(live(self))) end
function DB:save_done() return saved(c.emperor_save_done(live(self))) end
function DB:checkpoint() check(c.emperor_checkpoint(live(self))) end
function DB:backup(path) check(c.emperor_backup(live(self), path, #path)) end
function DB:transaction(fn)
  check(c.emperor_begin(live(self)))
  self.active = true
  local ok, value = pcall(fn, self)
  self.active = false
  if not ok then check(c.emperor_undo(self.h)); error(value, 0) end
  check(c.emperor_end(self.h))
  return value
end

function DB:bucket(name)
  local id = c.emperor_bucket(live(self), name, #name)
  assert(id ~= 0, "Invalid bucket")
  return setmetatable({db=self, id=id}, Bucket)
end
function Bucket:get(key) return read(c.emperor_get, live(self.db), self.id, key, #key) end
function Bucket:put(key, value) check(c.emperor_put(live(self.db), self.id, key, #key, value, #value)) end
function Bucket:delete(key) return found(c.emperor_delete(live(self.db), self.id, key, #key)) end

function DB:table(name, schema)
  local t = c.emperor_table_open(live(self), name, #name, schema, #schema)
  local code = c.emperor_table_status(t)
  if code ~= 0 then c.emperor_table_close(t); check(code) end
  table.insert(self.tables, t)
  local decl = schema:gsub("'[^']*'", ""):match("^[^;]+")
  local fields = {}
  for col in decl:gmatch("[^,]+") do
    local key, kind = col:match("^%s*([%w_]+)%s+([%w_]+)")
    fields[key] = {c.emperor_field(t, key, #key), kind}
  end
  return setmetatable({db=self, h=t, fields=fields}, Table)
end

local function row(t, fn)
  live(t.db)
  return using(c.emperor_row_new(t.h), c.emperor_row_free, fn)
end
local function integer(value, kind)
  if kind == "i64" and ffi.istype("int64_t", value) then return value end
  local low, high = -9007199254740991, 9007199254740991
  if kind == "i32" then low, high = -2147483648, 2147483647 end
  assert(type(value) == "number" and value >= low and value <= high and value % 1 == 0,
    "expected an exact " .. kind .. " integer")
  return value
end
local function apply(op, args, kind, value)
  if value == M.null then kind = "null"
  elseif kind == "text" or kind == "bytes" then
    kind = "text"
    assert(type(value) == "string")
    args[#args+1] = value
    args[#args+1] = #value
  else
    if kind ~= "bool" then integer(value, kind) end
    args[#args+1] = value
  end
  check(c["emperor_"..op.."_"..kind](unpack(args)))
end
local function set(t, r, fields, update)
  for key, value in pairs(fields) do
    local i, kind = unpack(assert(t.fields[key]))
    assert(not update or i ~= 0)
    apply("set", {r,i}, kind, value)
  end
end
local function snapshot(t, r)
  local result = {}
  for key, field in pairs(t.fields) do
    local i, kind = unpack(field)
    if c.emperor_is_null(r,i) then result[key] = M.null
    elseif kind == "text" or kind == "bytes" then result[key] = read(c.emperor_get_text,r,i)
    else result[key] = c["emperor_get_"..kind](r,i) end
  end
  return result
end
function Table:insert(fields)
  return row(self, function(r)
    set(self,r,fields)
    check(c.emperor_insert(r))
    return c.emperor_row_id(r)
  end)
end
function Table:update(id, fields)
  row(self, function(r)
    check(c.emperor_set_i64(r,0,integer(id,"i64")))
    set(self,r,fields,true)
    check(c.emperor_update(r))
  end)
end
function Table:get(id)
  return row(self, function(r)
    if found(c.emperor_read(r,integer(id,"i64"))) then return snapshot(self,r) end
  end)
end
function Table:delete(id)
  live(self.db)
  return found(c.emperor_delete_row(self.h,integer(id,"i64")))
end
local function query(t, index, fn)
  live(t.db)
  return using(c.emperor_query_new(t.h,index,#index),c.emperor_query_free,fn)
end
function Table:find(index, ...)
  local values = {...}
  index = index or ""
  return query(self,index,function(q)
    local columns = index:gmatch("[^,]+")
    for _, v in ipairs(values) do
      local key = assert(columns()):match("^%s*([%w_]+)")
      apply("where",{q},self.fields[key][2],v)
    end
    return row(self,function(r)
      local rows = {}
      while found(c.emperor_query_next(q,r)) do table.insert(rows,snapshot(self,r)) end
      return rows
    end)
  end)
end
function Table:build_indexes()
  live(self.db)
  local code
  repeat code = c.emperor_table_tidy(self.h, 1000) until code ~= 11
  check(code)
end

function Table:sum(field)
  return query(self,"",function(q)
    check(c.emperor_group_by(q,"",0,1))
    local i = c.emperor_group_total(q,self.fields[field][1])
    assert(i >= 0)
    return row(self,function(r)
      if not found(c.emperor_query_next(q,r)) then return 0 end
      return c.emperor_group_value(q,i,0)
    end)
  end)
end
return M
