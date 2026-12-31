import assert from "node:assert/strict"
import { authors, limit, rows } from "../workload.mjs"

const lists = Array.from({ length: authors }, (_, a) => rows.filter(r => r.author === a).slice(0, limit))

export async function time(read, operation, count, concurrency) {
  const sample = Array.from({ length: count }, (_, i) => rows[(i * 7919) % rows.length])
  const keys = sample.map(row => operation === "list" ? row.author : row.slug)
  const expected = sample.map(row => operation === "list" ? lists[row.author] : operation === "HTTP" ? JSON.stringify(row) : row)
  const answers = new Array(count), latency = new Float64Array(count)
  let next = 0
  async function worker() {
    while (next < count) {
      const i = next++, start = performance.now()
      answers[i] = await read(keys[i])
      latency[i] = performance.now() - start
    }
  }
  const start = performance.now()
  await Promise.all(Array.from({ length: concurrency }, worker))
  const ms = performance.now() - start
  assert.deepEqual(answers, expected, operation + " result mismatch")
  return { ms, p99: latency.sort()[Math.ceil(count * 0.99) - 1] }
}
