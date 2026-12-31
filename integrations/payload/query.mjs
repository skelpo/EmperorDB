// Build the predicate before fetching rows so that unsupported access filters
// cannot silently match (even with an empty collection or a short-circuited OR).
function predicate(op, value) {
  switch (op) {
    case 'equals': return x => x === value
    case 'not_equals': return x => x !== value
    case 'exists': return x => (x != null) === (value === true || value === 'true')
    case 'greater_than': return x => x != null && x > value
    case 'greater_than_equal': return x => x != null && x >= value
    case 'less_than': return x => x != null && x < value
    case 'less_than_equal': return x => x != null && x <= value
    case 'in':
    case 'not_in': {
      if (!Array.isArray(value)) throw new TypeError('Expected an array for ' + op)
      return x => value.includes(x) === (op === 'in')
    }
    case 'contains': return x => typeof x === 'string' && x.toLowerCase().includes(String(value).toLowerCase())
    default: throw new Error('Unsupported EmperorDB filter: ' + op)
  }
}

function scalar(field, value) {
  if (value !== null && typeof value === 'object') throw new Error('Expected scalar: ' + field)
  if (field === 'id' && typeof value === 'string' && /^\d+$/.test(value)) return Number(value)
  return value
}

export function compile(where = {}, mandatory = new Map()) {
  const tests = []
  for (const [field, condition] of Object.entries(where)) {
    if (field === 'and' || field === 'or') {
      const group = condition.map(sub => compile(sub, field === 'and' ? mandatory : new Map()).matches)
      tests.push(doc => field === 'and' ? group.every(f => f(doc)) : group.some(f => f(doc)))
      continue
    }
    if (field.includes('.') || !condition || typeof condition !== 'object' || !Object.keys(condition).length)
      throw new Error('Unsupported EmperorDB field filter: ' + field)
    for (const [op, raw] of Object.entries(condition)) {
      const value = Array.isArray(raw) ? raw.map(x => scalar(field, x)) : scalar(field, raw)
      const check = predicate(op, value)
      if (op === 'equals' && value != null) mandatory.set(field, value)
      tests.push(doc => check(Object.hasOwn(doc, field) ? doc[field] : undefined))
    }
  }
  return { matches: doc => tests.every(f => f(doc)), mandatory }
}

export function project(doc, select) {
  if (!doc || !select || !Object.keys(select).length) return doc
  const values = Object.values(select)
  if (values.some(v => typeof v !== 'boolean')) throw new Error('Nested select is unsupported')
  const include = values.includes(true)
  return Object.fromEntries(Object.entries(doc).filter(([field]) =>
    field === 'id' || (include ? select[field] === true : select[field] !== false)))
}

export function paginate(docs, { sort, limit = 10, page = 1, pagination = true, skip, select }, totalDocs = docs.length, paged = false) {
  const fields = [sort ?? '-createdAt'].flat()
  docs.sort((a, b) => {
    for (const order of fields) {
      const desc = order.startsWith('-')
      const key = desc ? order.slice(1) : order
      if (key.includes('.')) throw new Error('Nested sort is unsupported')
      const x = a[key], y = b[key]
      if (x === y || (x == null && y == null)) continue
      return (x == null || x < y ? -1 : 1) * (desc ? -1 : 1)
    }
    return b.id - a.id
  })
  if (!pagination || !limit) { limit = totalDocs; page = 1 }
  const totalPages = limit ? Math.max(1, Math.ceil(totalDocs / limit)) : 1
  const start = skip ?? (page - 1) * limit
  return {
    docs: (paged ? docs : docs.slice(start, start + limit)).map(doc => project(doc, select)),
    totalDocs, totalPages, page, limit, pagingCounter: start + 1,
    hasPrevPage: page > 1, hasNextPage: page < totalPages,
    prevPage: page > 1 ? page - 1 : null, nextPage: page < totalPages ? page + 1 : null,
  }
}
