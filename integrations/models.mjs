// Compile the model once, before opening the table. Opening a description can change
// existing indexes, so reject unsupported definitions instead of dropping parts of them.
const kinds = new Map([
  [Number, "i32"], ["int", "i32"], ["integer", "i32"], ["smallint", "i32"],
  [BigInt, "i64"], ["bigint", "i64"], [Boolean, "bool"], ["boolean", "bool"], ["bool", "bool"],
  [String, "text"], ["string", "text"], ["varchar", "text"], ["text", "text"],
  [Buffer, "bytes"], ["blob", "bytes"], ["bytea", "bytes"]
])

function check(ok, what) {
  if (!ok) throw new TypeError("EmperorDB: unsupported " + what)
}

function identifier(name) {
  check(typeof name === "string" && /^[A-Za-z_][A-Za-z_0-9]*$/.test(name) && !(name in Object.prototype),
    "name " + name)
  return name
}

function field({ name, type, primary, nullable, value }) {
  const kind = kinds.get(typeof type === "string" ? type.toLowerCase() : type)
  check(kind, "type for " + name)
  if (primary) {
    check(name === "id" && (kind === "i32" || kind === "i64") && !nullable && value === undefined, "primary key " + name)
    return "id i64"
  }
  const start = identifier(name) + " " + kind
  if (value === undefined || (nullable && value === null)) return start + (nullable ? " null" : "")
  // The native description allows either null or a default.
  check(!nullable, "default on nullable field " + name)
  if (kind === "text" && typeof value === "string") return start + " = '" + value.replaceAll("'", "''") + "'"
  check((kind === "bool" && typeof value === "boolean") ||
    (kind === "i32" && Number.isSafeInteger(value)) ||
    (kind === "i64" && (Number.isSafeInteger(value) || typeof value === "bigint")), "default for " + name)
  return start + " = " + value
}

function table(db, name, columns, indexes) {
  const primary = columns.filter(c => c.primary)
  check(primary.length === 1, "model without a single integer id")
  const fields = [primary[0], ...columns.filter(c => !c.primary)].map(field)
  const parts = [fields.join(", ")], seen = new Map()
  for (const { keys, unique } of indexes) {
    check(Array.isArray(keys) && keys.length, "index on " + name)
    const index = keys.map(key => {
      const { name: col, order = "ASC", ...extra } = typeof key === "string" ? { name: key } : key
      check(columns.some(c => c.name === col), "index field " + col)
      check(["ASC", "DESC"].includes(order) && !Object.keys(extra).length, "index options on " + col)
      return identifier(col) + (order === "DESC" ? " desc" : "")
    }).join(", ")
    if (seen.has(index)) {
      check(seen.get(index) === !!unique, "conflicting indexes on " + index)
      continue
    }
    seen.set(index, !!unique)
    parts.push((unique ? "unique " : "index ") + index)
  }
  return db.table(identifier(name), parts.join("; "))
}

/** A TypeORM EntitySchema, without initializing a SQL DataSource. */
export function typeormTable(db, schema) {
  const options = schema.options
  check(options?.columns && !options.schema && !options.database && !options.checks?.length &&
    !options.foreignKeys?.length && !Object.keys(options.relations ?? {}).length &&
    !Object.keys(options.embeddeds ?? {}).length, "TypeORM schema")
  const indexes = []
  const columns = Object.entries(options.columns).map(([name, c]) => {
    check((!c.name || c.name === name) && !c.transformer && !c.array && !c.enum && !c.unsigned &&
      !c.createDate && !c.updateDate && !c.deleteDate && !c.version && !c.asExpression &&
      !c.foreignKey && !c.readonly && !c.onUpdate && !c.collation && c.select !== false && c.insert !== false && c.update !== false &&
      (!c.generated || (c.primary && [true, "increment", "rowid"].includes(c.generated))), "TypeORM column " + name)
    if (c.unique) indexes.push({ keys: [name], unique: true })
    return { name, type: c.type, primary: c.primary, nullable: c.nullable, value: c.default }
  })
  for (const i of options.indices ?? []) {
    check(!i.where && !i.sparse && !i.spatial && !i.fulltext && !i.nullFiltered && i.synchronize !== false,
      "TypeORM index " + i.name)
    indexes.push({ keys: i.columns, unique: i.unique })
  }
  for (const u of options.uniques ?? []) indexes.push({ keys: u.columns, unique: true })
  return table(db, options.tableName ?? options.name, columns, indexes)
}

/** A Sequelize 6 model class. Model definition alone is enough. */
export function sequelizeTable(db, model) {
  check(typeof model.getAttributes === "function" && !model.options.timestamps && !model.options.paranoid &&
    !model.options.version && !model.options.schema, "Sequelize model (use timestamps: false)")
  check(!Object.keys(model.options.defaultScope ?? {}).length && !model.scoped, "Sequelize scope")
  const columns = Object.entries(model.getAttributes()).map(([name, c]) => {
    check(c.field === name && !c.references && !c.get && !c.set && !c.type.options?.unsigned &&
      (!c.autoIncrement || c.primaryKey), "Sequelize column " + name)
    return { name, type: c.type.key, primary: c.primaryKey,
      nullable: !c.primaryKey && c.allowNull !== false, value: c.defaultValue }
  })
  const indexes = Object.values(model.uniqueKeys).map(u => ({ keys: u.fields, unique: true }))
  for (const i of model.options.indexes) {
    check(!i.where && (!i.type || i.type === "UNIQUE"), "Sequelize index " + i.name)
    indexes.push({ keys: i.fields, unique: i.unique || i.type === "UNIQUE" })
  }
  return table(db, model.tableName, columns, indexes)
}
