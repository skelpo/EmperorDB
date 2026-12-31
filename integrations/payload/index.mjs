import { connect } from 'emperordb/client'
import { createDatabaseAdapter } from 'payload'
import { compile, paginate, project } from './query.mjs'

const encoded = name => Buffer.from(name).toString('hex')
// Preserve JavaScript string ordering in a byte-ordered index, including
// punctuation and surrogate pairs. Other scalar indexes are equality-only.
function key(value) {
  if (typeof value === 'string') return 's' + Buffer.from(value, 'utf16le').swap16().toString('hex')
  return value == null ? null : JSON.stringify(value)
}

function describe(config) {
  if (config.versions) throw new Error('Versions are unsupported: ' + config.slug)
  if (config.indexes?.length) throw new Error('Compound indexes are unsupported: ' + config.slug)
  const indexes = new Map(), ordered = new Map()
  const columns = ['id i64', 'document text'], constraints = []
  for (const field of config.flattenedFields) {
    if (field.name === 'id') {
      if (field.type !== 'number') throw new Error('Only numeric IDs are supported')
      continue
    }
    if (!field.unique && !field.index) continue
    if (field.localized || field.hasMany || ['array', 'blocks', 'group'].includes(field.type)) {
      if (field.unique) throw new Error('Unsupported unique field: ' + field.name)
      continue
    }
    const column = 'k' + encoded(field.name)
    indexes.set(field.name, column)
    columns.push(column + ' text null')
    constraints.push((field.unique ? 'unique ' : 'index ') + column)
    if (field.type === 'text' && field.unique && field.required) {
      constraints.push('index ' + column + ' desc')
      ordered.set(field.name, column)
      ordered.set('-' + field.name, column + ' desc')
    }
  }
  return { indexes, ordered, schema: [columns.join(', '), ...constraints].join('; ') }
}

function values(doc, indexes) {
  const { id, ...fields } = doc
  const row = { document: JSON.stringify(fields) }
  for (const [field, column] of indexes) row[column] = key(fields[field])
  return row
}

function decode(row) {
  const id = Number(row.id)
  if (!Number.isSafeInteger(id)) throw new RangeError('ID exceeds Payload numeric range')
  return { ...JSON.parse(row.document), id }
}

// Translate only predicates whose semantics survive encoding. Missing JSON
// properties and explicit null share an index key, so null tests stay in JS.
function plan(store, where = {}) {
  const all = []
  for (const [field, condition] of Object.entries(where)) {
    if (field === 'and' || field === 'or') {
      const branches = condition.map(part => plan(store, part))
      if (branches.some(x => !x)) return null
      if (field === 'and') all.push(...branches)
      else {
        if (branches.some(x => !x.where)) return null
        all.push({ any: branches.map(x => x.where) })
      }
      continue
    }
    const column = field === 'id' ? 'id' : store.indexes.get(field)
    if (!column) return null
    for (const [op, raw] of Object.entries(condition)) {
      if (!['equals', 'in'].includes(op)) return null
      const values = op === 'in' ? raw : [raw]
      if (values.some(v => v == null)) return null
      const ids = field === 'id'
      if (ids && values.some(v => !Number.isSafeInteger(v) && !(typeof v === 'string' && /^\d+$/.test(v) && Number.isSafeInteger(Number(v))))) return null
      const encoded = values.map(v => ids ? Number(v) : key(v))
      all.push({ where: { [column]: op === 'in' ? encoded : encoded[0] } })
    }
  }
  return all.length === 1 ? all[0] : { all }
}

function init(payload, url, embedded) {
  let db
  const tables = new Map()
  function collection(slug) {
    const store = tables.get(slug)
    if (!store) throw new Error('No EmperorDB collection: ' + slug)
    return store
  }

  async function matching({ collection: slug, where, id }) {
    const { table, indexes } = collection(slug)
    const { matches, mandatory } = compile(where)
    const lookup = id ?? mandatory.get('id')
    if (lookup != null) {
      const numeric = Number(lookup)
      if (!Number.isSafeInteger(numeric) || numeric < 1) return []
      const row = await table.get(numeric)
      return row && matches(decode(row)) ? [row] : []
    }
    const filters = {}
    for (const [field, column] of indexes) {
      if (mandatory.has(field)) filters[column] = key(mandatory.get(field))
    }
    const question = plan(collection(slug), where) ?? { where: filters }
    const rows = await table.find({ ...question, fields: ['id', 'document'] })
    return rows.filter(row => matches(decode(row)))
  }

  // Recheck the document inside the same atomic change in both modes.
  async function mutate(table, rows, replacement) {
    if (embedded) {
      db.transaction(() => {
        for (const row of rows) {
          if (table.get(row.id)?.document !== row.document) throw new Error('Concurrent document change')
          if (replacement) table.update(row.id, replacement)
          else table.delete(row.id)
        }
      })
      await db.saved()
    } else {
      await db.transaction(tx => {
        for (const row of rows) {
          tx.expect(table, row.id, { document: row.document })
          if (replacement) tx.update(table, row.id, replacement)
          else tx.delete(table, row.id)
        }
      })
    }
  }

  async function change(args, remove) {
    const { table, indexes } = collection(args.collection)
    const rows = await matching(args)
    const row = rows[0]
    if (!row) return null
    const doc = decode(row)
    if (!remove) {
      const data = args.data
      if (Object.keys(data).some(k => k.startsWith('$'))) throw new Error('Unsupported update operator')
      Object.assign(doc, data, { id: doc.id })
    }
    const result = project(doc, args.select)
    await mutate(table, [row], remove ? null : values(doc, indexes))
    return result
  }

  return createDatabaseAdapter({
    name: 'emperordb', payload, defaultIDType: 'number',
    async connect() {
      if (payload.config.globals.length || payload.config.localization)
        throw new Error('Globals and localization are unsupported')
      db = embedded ? (await import('emperordb')).open(url, { memory: 64 }) : await connect(url)
      try {
        for (const config of payload.config.collections) {
          const { schema, indexes, ordered } = describe(config)
          const table = await db.table('payload_' + encoded(config.slug), schema)
          tables.set(config.slug, { indexes, ordered, table, timestamps: config.timestamps })
        }
      } catch (error) {
        await db.close()
        throw error
      }
    },
    async destroy() {
      tables.clear()
      await db?.close()
    },
    async create({ collection: slug, data, select, customID }) {
      if (customID != null || data.id != null) throw new Error('Custom IDs are unsupported')
      const { table, indexes, timestamps } = collection(slug)
      const now = new Date().toISOString()
      const doc = timestamps ? { createdAt: now, updatedAt: now, ...data } : data
      const result = project(doc, select)
      const id = Number(await table.insert(values(doc, indexes)))
      if (embedded) await db.saved()
      return { ...result, id }
    },
    async find(args) {
      const store = collection(args.collection)
      compile(args.where) // validate the full expression before choosing any fast path
      const sort = [args.sort].flat()
      const order = sort.length === 1 && store.ordered.get(sort[0])
      const query = plan(store, args.where)
      if (order && query && args.limit > 0 && args.pagination !== false) {
        const skip = args.skip ?? ((args.page ?? 1) - 1) * args.limit
        const rows = await store.table.find({ ...query, order, skip, limit: args.limit, fields: ['id', 'document'] })
        return paginate(rows.map(decode), args, await store.table.count(query), true)
      }
      return paginate((await matching(args)).map(decode), args)
    },
    async findOne(args) {
      const [row] = await matching(args)
      return row ? project(decode(row), args.select) : null
    },
    async count(args) {
      const store = collection(args.collection)
      compile(args.where)
      const query = plan(store, args.where)
      const totalDocs = query ? await store.table.count(query) : (await matching(args)).length
      return { totalDocs }
    },
    updateOne: args => change(args, false),
    deleteOne: args => change(args, true),
    async deleteMany(args) {
      const { table } = collection(args.collection)
      const rows = await matching(args)
      if (!rows.length) return
      await mutate(table, rows)
    },
  })
}

export function emperorAdapter({ url, embedded = false }) {
  if (!url) throw new Error('Supply an EmperorDB directory or server URL')
  return { name: 'emperordb', defaultIDType: 'number', init: ({ payload }) => init(payload, url, embedded) }
}
