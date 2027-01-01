import assert from "node:assert/strict"
import { once } from "node:events"
import { mkdtempSync, rmSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { connect, ConnectionError } from "../js/client.mjs"

test("client deadlines are optional non-negative integer milliseconds", async () => {
  for (const option of ["connectTimeoutMs", "requestTimeoutMs"]) {
    for (const value of [-1, 0.1, Infinity, 2 ** 31, "1"]) {
      await assert.rejects(connect("data", { [option]: value }), RangeError)
    }
  }
})

test("a timeout fails all pending requests without replay and permits a fresh connection",
  { timeout: 5000, skip: process.platform === "win32" }, async t => {
  const dir = mkdtempSync(join(tmpdir(), "edb-"))
  let connections = 0
  const server = createServer(socket => {
    socket.on("error", () => {})
    const n = ++connections
    if (n === 1) return
    socket.write("EMPEROR\x01")
    // Respond to the first ping only.
    socket.once("data", () => socket.write(Buffer.from([5,0,0,0,1,0,0,0,0])))
  })
  t.after(() => { server.close(); rmSync(dir, { recursive: true, force: true }) })
  server.listen(join(dir, "socket"))
  await once(server, "listening")
  await assert.rejects(connect(dir, { connectTimeoutMs: 100 }), /connection timed out/)
  const db = await connect(dir, { requestTimeoutMs: 100 })
  try {
    const replies = await Promise.allSettled([db.ping(), db.ping()])
    for (const { reason } of replies) {
      assert(reason instanceof ConnectionError)
      assert.match(reason.message, /request timed out/)
    }
    assert.equal(connections, 2)
    await db.ping()
    assert.equal(connections, 3)
  } finally { await db.close() }
})
