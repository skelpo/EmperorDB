import { expressEmperor, fastifyEmperor } from "emperordb-plugins"
import Fastify from "fastify"
import express from "express"
import { once } from "node:events"
export const authors = 200, limit = 10
export const rows = Array.from({ length: 10000 }, (_, i) => ({
  id: i + 1, slug: "post-" + String(i + 1).padStart(5, "0"), author: i % authors,
  title: "Article " + (i + 1), views: i * 7, note: i % 3 ? null : "An editor’s note"
}))

// All three paths produce the same public fields, with ids small enough for JSON numbers.
export function post({ id, slug, author, title, views, note }) {
  return { id: Number(id), slug, author, title, views, note }
}
export function native(posts) {
  return {
    one: slug => posts.first("slug", [slug]),
    list(author) {
      const result = []
      for (const row of posts.where("author, slug", [author])) {
        result.push(row)
        if (result.length === limit) break
      }
      return result
    }
  }
}

export async function serve(framework, store, lookup) {
  const app = framework === "Express" ? express() : Fastify()
  const handler = async req => post(await (store
    ? req.emperor.tables.posts.first("slug", [req.params.slug])
    : lookup(req.params.slug)))
  let server, close
  if (framework === "Express") {
    const middleware = store && expressEmperor(store)
    if (middleware) app.use(middleware)
    app.get("/posts/:slug", async (req, res) => res.json(await handler(req)))
    server = app.listen(0, "127.0.0.1")
    await once(server, "listening")
    close = async () => { await server[Symbol.asyncDispose](); middleware?.close() }
  } else {
    if (store) app.register(fastifyEmperor, store)
    app.get("/posts/:slug", handler)
    await app.listen({ port: 0, host: "127.0.0.1" })
    server = app.server
    close = () => app.close()
  }
  const url = "http://127.0.0.1:" + server.address().port + "/posts/"
  return {
    url,
    async read(slug) {
      const response = await fetch(url + slug)
      if (response.status !== 200) throw new Error(await response.text())
      return response.text()
    },
    close
  }
}

