// What `find`, `count`, `sum` and `group` ask: conditions, and which index has the rows. Nothing here calls the library.
import { bytes, mustFit } from "./values.mjs"

export const EQUAL = 1, OTHER = 2, LESS = 3, AT_MOST = 4, MORE_THAN = 5, AT_LEAST = 6, HAS = 7, STARTS = 8, IS_NULL = 9, NOT_NULL = 10
const WORDS = { "=": EQUAL, "!=": OTHER, "<": LESS, "<=": AT_MOST, ">": MORE_THAN, ">=": AT_LEAST, has: HAS, starts: STARTS }
const MOST_WAYS = 1000 // groups that one `any` can become, and ways to choose from several lists
const wrong = what => { throw new TypeError("EmperorDB: " + what) }

/** [[field, whether it goes down], …] for each index in a description, and its text. */
export function indexesOf(description) {
  return description.replace(/'(?:[^']|'')*'/g, "").split(";").slice(1).map(part => part.trim().match(/^(?:unique|index)\s+([^]+)$/)?.[1]).filter(Boolean).map(partsOf)
}
const known = new Map() // a program has few different orders, and asks for them again and again
/** The parts of no order. */
export const NO_PARTS = Object.assign([], { text: "" })
/** [[field, whether it goes down], …] of an order or an index, and as `text` the same as one text. Nobody may change it. */
export function partsOf(text) {
  const old = known.get(text)
  if (old !== undefined) return old
  const parts = text.split(",").map(part => { const [name, way] = part.trim().split(/\s+/); return [name, way === "desc"] })
  parts.text = parts.map(([name, down]) => name + (down ? " desc" : "")).join(", ")
  if (known.size < 1000) known.set(text, parts)
  return parts
}

const isPlain = v => typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Uint8Array)
/** The conditions of one `where`, as groups: all groups must hold, and of each at least one condition. A group of none never does. */
function groupsOf(kinds, where) {
  if (!isPlain(where)) wrong("`where` is an object, like { name: \"Ana\" }")
  const groups = []
  for (const [name, asked] of Object.entries(where)) {
    const kind = kinds.get(name) ?? wrong(`there is no field ${name}`)
    const one = (op, v) => {
      if (v === null) return op === EQUAL ? { name, kind, op: IS_NULL } : op === OTHER ? { name, kind, op: NOT_NULL } : wrong(`${name}: null can only be asked for with = and !=`)
      if (op >= HAS && kind !== "text" && kind !== "bytes") wrong(`${name} is ${kind}: only a text can be asked what it has or how it starts`)
      mustFit(name, kind, v)
      return { name, kind, op, v: kind === "i64" ? BigInt(v) : kind === "text" || kind === "bytes" ? bytes(v) : v }
    }
    const each = (op, v) => {
      if (!Array.isArray(v)) groups.push([one(op, v)])
      else if (op === EQUAL) groups.push(without2(v.map(x => one(op, x))))
      else if (op === OTHER) for (const x of v) groups.push([one(op, x)])
      else wrong(`${name}: a list only goes with = and !=`)
    }
    if (!isPlain(asked)) { each(EQUAL, asked); continue }
    if (Object.keys(asked).length === 0) wrong(`${name}: {} asks nothing`)
    for (const [word, v] of Object.entries(asked)) each(Object.hasOwn(WORDS, word) ? WORDS[word] : wrong(`${name}: there is no ${word}, only ${Object.keys(WORDS).join(" ")}`), v)
  }
  return groups
}
const same = c => c.name + ":" + c.op + ":" + (c.v instanceof Uint8Array ? c.v.join() : String(c.v))
/** No condition twice, or an index would bring its rows twice. */
const without2 = list => [...new Map(list.map(c => [same(c), c])).values()]

/** Everything that `how` asks for as groups. `any` has some `where`s, of which one must hold; `all` has questions, and all must hold. */
export function conditionsOf(kinds, { where = {}, any, all }) {
  const groups = groupsOf(kinds, where)
  if (all !== undefined) {
    if (!Array.isArray(all)) wrong("`all` is a list, like [{ any: [{ name: \"Ana\" }, { paid: true }] }, { where: { total: 5 } }]")
    for (const one of all) { knows(one, "where", "any", "all"); groups.push(...conditionsOf(kinds, one)) }
  }
  if (any === undefined) return groups
  if (!Array.isArray(any)) wrong("`any` is a list, like [{ name: \"Ana\" }, { paid: true }]")
  // (a and b) or (c and d) is (a or c) and (a or d) and (b or c) and (b or d).
  let ways = [[]]
  for (const w of any) {
    const more = groupsOf(kinds, w)
    if (ways.length * more.length > MOST_WAYS) wrong("`any` has too many conditions in one of its parts")
    ways = more.flatMap(group => ways.map(way => [...way, ...group]))
  }
  return [...groups, ...ways.map(without2)]
}

/** Whether this is a question whose plan depends only on the names in `where`: each field has one value, and nothing else is asked. */
export function isPlainQuestion({ where = {}, any, all }) {
  if (any !== undefined || all !== undefined || !isPlain(where)) return false
  for (const name of Object.keys(where)) { const v = where[name]; if (v === undefined || (typeof v === "object" && !(v instanceof Uint8Array))) return false }
  return true
}

const MOST_TEXT = 500 // a key of an index has at most 1024 bytes; where a range could go past that, it stays a condition
/** Of two numbers that both are a lowest (1) or highest (-1) value, whether the first one leaves fewer rows. */
const closer = (a, b, way) => !(a.v instanceof Uint8Array) && (way > 0 ? a.v > b.v : a.v < b.v)
/**
 * Which index has the rows, what its fields must be, and what is left to check. The rule: the index whose first fields have the
 * most values given, where one value is a little better than a list; then one with a range for the next field; then one that has the
 * order already. The first one wins.
 */
export function planOf(id, indexes, groups, order, limited) {
  const equal = new Map(), lists = new Map(), low = new Map(), high = new Map()
  for (const group of groups) {
    const [c] = group
    if (group.length === 1) {
      if ((c.op === EQUAL || c.op === IS_NULL) && !equal.has(c.name)) equal.set(c.name, group)
      if ((c.op === MORE_THAN || c.op === AT_LEAST) && (!low.has(c.name) || closer(c, low.get(c.name)[0], 1))) low.set(c.name, group)
      if ((c.op === LESS || c.op === AT_MOST) && (!high.has(c.name) || closer(c, high.get(c.name)[0], -1))) high.set(c.name, group)
    } else if (group.length > 1 && group.every(x => x.name === c.name && (x.op === EQUAL || x.op === IS_NULL)) && !lists.has(c.name)) lists.set(c.name, group)
  }
  let best = null
  const ids = [[id, false]]
  for (const parts of [ids, ...indexes]) {
    const [first] = parts[0]
    // An index of which the first field is neither asked for nor in the order cannot help.
    if (parts !== ids && !equal.has(first) && !lists.has(first) && !low.has(first) && !high.has(first) && !order.some(([name]) => name === first)) continue
    // `keys` has the values for each of the first fields, and the rows are read for every way to choose one of each: `ways`.
    const plan = { index: first === id && parts.length === 1 && !parts[0][1] ? "" : parts.text, keys: [], ways: 1, lists: 0, from: null, until: null, ordered: false }
    let i = 0, size = 0
    const used = new Set()
    for (; i < parts.length; i++) {
      const [name] = parts[i], group = equal.get(name) ?? lists.get(name)
      if (group === undefined || (plan.ways > 1 && plan.ways * group.length > MOST_WAYS)) break
      plan.keys.push(group)
      used.add(group)
      plan.ways *= group.length
      if (group.length > 1) plan.lists++
      size += Math.max(...group.map(c => c.v?.length ?? 0))
    }
    if (i < parts.length) {
      const [name, down] = parts[i], fits = group => group !== undefined && size + (group[0].v.length ?? 0) <= MOST_TEXT ? group : null
      const lowest = fits(low.get(name)), highest = fits(high.get(name))
      plan.from = (down ? highest : lowest)?.[0] ?? null
      plan.until = (down ? lowest : highest)?.[0] ?? null
      // A null comes before all values, so it is in a range without a lowest one.
      if (lowest?.[0].op === AT_LEAST) used.add(lowest)
      if (lowest !== null && highest?.[0].op === AT_MOST) used.add(highest)
    }
    // The order that the rows have, when a field with one value does not count
    const rest = parts.slice(i), wanted = order.filter(([name]) => !equal.has(name))
    plan.ordered = plan.lists === 0 && wanted.length <= rest.length && wanted.every(([name, down], k) => rest[k][0] === name && rest[k][1] === down)
    plan.left = groups.filter(group => !used.has(group))
    const range = plan.from !== null && plan.until !== null ? 3 : plan.from !== null || plan.until !== null ? 2 : 0
    plan.worth = 8 * plan.keys.length - 2 * plan.lists + range + (plan.ordered && order.length > 0 && (limited || plan.keys.length > 0) ? 1 : 0) + (plan.index === "" && plan.keys.length === 1 ? 1000 : 0)
    if (best === null || plan.worth > best.worth) best = plan
  }
  return best
}

/** All ways to choose one of each group, in their order. */
export const waysOf = keys => keys.reduce((ways, group) => ways.flatMap(way => group.map(one => [...way, one])), [[]])

/** One value for all that mean the same: 1 and 1n, and two arrays with the same bytes. */
export const asKey = v => typeof v === "number" ? BigInt(v) : v instanceof Uint8Array ? "bytes " + v.join() : v
const TOTALS = { sum: 0, min: 1, max: 2, count: 3 }
/** { revenue: "sum total", orders: "count", free: "sum stock - reserved" } as [name, field or null, what, field whose sum is taken off or undefined]. */
export function totalsOf(kinds, totals) {
  return Object.entries(totals).map(([as, text]) => {
    const [word, field, sign, less, ...more] = String(text).trim().split(/\s+/)
    if (!Object.hasOwn(TOTALS, word) || more.length > 0 || (field === undefined && word !== "count") || (sign !== undefined && (word !== "sum" || sign !== "-" || less === undefined))) wrong(`${as}: "${text}" is not "count", or "sum", "min", "max" or "count" and a field, or "sum one - another"`)
    for (const name of [field, less]) if (name !== undefined && !["bool", "i32", "i64"].includes(kinds.get(name))) wrong(`${as}: ${kinds.has(name) ? `${name} is ${kinds.get(name)}, and only numbers have totals` : `there is no field ${name}`}`)
    return [as, field ?? null, TOTALS[word], less]
  })
}
/** The fields that these totals need, each once. */
export const summedOf = all => [...new Set(all.flatMap(([, field, , less]) => [field, less]).filter(name => name !== null && name !== undefined))]
/** A total as the library wants it: its number, which value of it, and the total that is taken off, or -1. */
export const valueOf = (wanted, [, name, what, less]) => name === null ? [0, 4, -1] : [wanted.indexOf(name), what, less === undefined ? -1 : wanted.indexOf(less)]
/** What `order` and `having` of a group ask of its totals: [[total, whether it goes down], …] and [[total, operation, number], …]. */
export function choiceOf(all, { order, having = {} }) {
  const find = (word, name) => all.find(([as]) => as === name) ?? wrong(`${word}: there is no total ${name}, only ${all.map(a => a[0]).join(", ") || "none"}`)
  const by = order === undefined ? [] : partsOf(String(order)).map(([name, down]) => [find("order", name), down])
  if (isPlain(having)) for (const name of Object.keys(having)) find("having", name)
  const must = groupsOf(new Map(all.map(([as]) => [as, "i64"])), having).map(group => {
    if (group.length !== 1 || group[0].op > AT_LEAST) wrong("having: a total can be compared with one number")
    return [find("having", group[0].name), group[0].op, group[0].v]
  })
  if (by.length > 8 || must.length > 8) wrong("a group takes at most 8 conditions and 8 parts of an order")
  return { by, must }
}
const knowsOf = (how, names) => { if (!isPlain(how)) wrong("this is no question: it is an object, like { where: { name: \"Ana\" } }"); for (const name of Object.keys(how)) if (!names.includes(name)) wrong(`there is no \`${name}\` here, only ${names.join(", ")}`) }
export const knows = (how, ...names) => knowsOf(how, names)
export const amount = (name, n) => typeof n === "bigint" ? amount(name, Number(n)) : Number.isSafeInteger(n) && n >= 0 ? BigInt(n) : wrong(`\`${name}\` is a whole number from 0 on`)

const QUESTION = ["where", "any", "all", "order", "limit", "skip", "fields", "with"], NO_JOIN = Object.freeze([]), WHOLE_ROWS = Object.freeze({ only: undefined, join: NO_JOIN })
/** Parent fields needed for related rows travel with the projection and are removed after the last relation. */
export function selectionOf(kinds, id, how) {
  knowsOf(how, QUESTION)
  const { fields, with: others } = how
  if (how.limit !== undefined) amount("limit", how.limit)
  if (how.skip !== undefined) amount("skip", how.skip)
  if (others === undefined && fields === undefined) return WHOLE_ROWS
  const join = others === undefined ? NO_JOIN : Object.entries(others).map(([as, bring]) => {
    if (typeof bring?.bring !== "function") wrong(`with ${as}: say other.by("field") or other.of("field")`)
    if (kinds.has(as)) wrong(`with ${as}: the row has a field ${as} already`)
    return [as, bring, bring.needs ?? id]
  })
  const check = name => { if (!kinds.has(name)) wrong(`there is no field ${name}`) }
  fields?.forEach(check)
  for (const [, , name] of join) check(name)
  const only = fields === undefined ? undefined : [...fields, ...join.map(j => j[2])]
  return { only, join }
}

export function projectRows(rows, fields, join) {
  if (fields !== undefined) for (const [, , name] of join) if (!fields.includes(name)) for (const row of rows) delete row[name]
  return rows
}

/** One lookup per relation, on either kind of table. The caller runs the lookup synchronously or awaits it. */
export function relationOf(kinds, id, field, how, many, load) {
  if (many) knows(how, "where", "any", "all", "order", "fields", "with", "key")
  else knows(how, "where", "any", "all", "fields", "with", "key")
  const { key, ...question } = how, child = many ? field : key ?? id
  if (!kinds.has(child)) wrong(`there is no field ${child}`)
  return { needs: many ? key : field, bring(rows, as, primary) {
    const parent = many ? key ?? primary : field, found = new Map()
    for (const row of rows) if (row[parent] !== null) found.set(asKey(row[parent]), row[parent])
    const ids = [...found.values()]
    if (ids.length === 0) { for (const row of rows) row[as] = many ? [] : null; return }
    if (Object.hasOwn(question.where ?? {}, child)) wrong(`${child} is what the rows are brought by, so it cannot be in \`where\``)
    const lookup = { ...question, where: { ...question.where, [child]: ids } }
    if (how.fields !== undefined) lookup.fields = [...how.fields, child]
    return load(lookup, children => {
      for (const k of found.keys()) found.set(k, many ? [] : null)
      for (const row of children) {
        const k = asKey(row[child])
        if (many) found.get(k).push(row)
        else found.set(k, row)
        if (how.fields !== undefined && !how.fields.includes(child)) delete row[child]
      }
      for (const row of rows) row[as] = found.get(asKey(row[parent])) ?? (many ? [] : null)
    })
  } }
}

export function explain(plan, order) {
  return { index: plan.index, equal: plan.keys.length - plan.lists, list: plan.lists > 0 ? plan.ways : 0, range: plan.from !== null || plan.until !== null, checks: plan.left.length, sorts: order.length > 0 && !plan.ordered }
}
