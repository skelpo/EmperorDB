// long-queries.mjs <server> <empty folder> <rows>: how long short requests wait on the server while long questions run. ALONE=1 measures only the questions.
import { spawn } from "node:child_process"
import { connect } from "../js/client.mjs"
const [program, folder, n] = process.argv.slice(2), N = Number(n), ABOUT = "id i64, customer i32, status text, total i32, createdAt i64; index customer; index status, createdAt"
const p = spawn(program, [folder, "--memory", "512"], { stdio: ["ignore", "pipe", "inherit"] }); process.on("exit", () => p.kill("SIGKILL"))
await new Promise(done => p.stdout.on("data", b => /^ready on/m.test(b) && done()))
const db = await connect(folder), orders = await db.table("orders", ABOUT), STATUS = ["open", "paid", "sent", "done"]
for (let i = 0; i < N; i += 5000) await db.transaction(t => { for (let k = 1; k <= 5000; k++) { const id = i + k; t.insert(orders, { id, customer: id * 7919 % 50000, status: STATUS[id % 4], total: id * 31 % 20000, createdAt: id * 1000 }) } })
const LONG = {
  "count with a condition": t => t.count({ where: { total: { ">": 19990 } } }),
  "revenue by status": t => t.group("status", { orders: "count", revenue: "sum total" }),
  "best 10 customers": t => t.group("customer", { spent: "sum total" }, { order: "spent desc", limit: 10 }),
  "largest 20 orders": t => t.find({ order: "total desc", limit: 20 }),
}
const quantile = (x, q) => x[Math.min(x.length - 1, Math.floor(x.length * q))], show = x => x.toFixed(x < 10 ? 2 : 0)
async function small(ms, on) { // four clients read, one changes
  const all = await Promise.all(Array.from({ length: 5 }, () => connect(folder))), ts = await Promise.all(all.map(c => c.table("orders", ABOUT))), took = [], end = performance.now() + ms
  await Promise.all(ts.map(async (t, k) => { let i = k; while (performance.now() < end || on?.()) { const id = 1 + (i += 104729) % N, at = performance.now(); if (k < 4) await t.get(id); else await t.update(id, { total: i % 20000 }); took.push(performance.now() - at) } }))
  for (const c of all) await c.close(); return took.sort((a, b) => a - b)
}
if (process.env.ALONE) { for (const [name, ask] of Object.entries(LONG)) { const t = []; for (let i = 0; i < 25; i++) { const at = performance.now(); await ask(orders); t.push(performance.now() - at) } t.sort((a, b) => a - b); console.log(`${name}: ${t[12].toFixed(1)} (best ${t[0].toFixed(1)})`) } await db.close(); process.exit(0) }
await small(300); let x = await small(1500); console.log(`short requests alone: usual ${show(quantile(x, .5))} ms, 99 % within ${show(quantile(x, .99))}, longest ${show(x.at(-1))}, ${Math.round(x.length / 1.5)} a second`)
for (const [name, ask] of Object.entries(LONG)) {
  const t0 = []; for (let i = 0; i < 3; i++) { const at = performance.now(); await ask(orders); t0.push(performance.now() - at) }
  let on = true, count = 0; const began = performance.now(), run = (async () => { while (performance.now() - began < 3000) { await ask(orders); count++ } })(); const took = await small(3000); await run
  const each = (performance.now() - began) / count
  console.log(`${name}: alone ${show(t0.sort((a, b) => a - b)[1])} ms, beside others ${show(each)} ms; short requests: usual ${show(quantile(took, .5))} ms, 99 % within ${show(quantile(took, .99))}, longest ${show(took.at(-1))}, ${Math.round(took.length / 3)} a second`)
}
await db.close(); process.exit(0)
