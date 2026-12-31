import { createServer } from "node:net"

// One line per query and reply. Only the two indexed prefixes needed by this
// workload are available. The wire format carries the i64 id as a decimal string.
function query(posts, { index, equal, limit }) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
    !(index === "slug" && typeof equal === "string" ||
      index === "author, slug" && Number.isSafeInteger(equal))) throw new Error("bad query")
  const result = []
  for (const row of posts.where(index, [equal])) {
    row.id = String(row.id)
    result.push(row)
    if (result.length === limit) break
  }
  return result
}

export function listen(posts) {
  const sockets = new Set()
  const server = createServer(socket => {
    sockets.add(socket)
    socket.on("close", () => sockets.delete(socket))
    socket.on("error", () => socket.destroy())
    socket.setNoDelay().setEncoding("utf8")
    let pending = ""
    socket.on("data", chunk => {
      pending += chunk
      if (pending.length > 4096) return socket.destroy()
      let end
      while ((end = pending.indexOf("\n")) !== -1) {
        try {
          const answer = query(posts, JSON.parse(pending.slice(0, end)))
          if (!socket.write(JSON.stringify(answer) + "\n")) socket.pause()
        } catch { return socket.destroy() }
        pending = pending.slice(end + 1)
      }
    })
    socket.on("drain", () => socket.resume())
  })
  const stop = () => {
    server.close()
    for (const socket of sockets) socket.destroy()
  }
  server.listen(0, "127.0.0.1")
  return { server, stop }
}
