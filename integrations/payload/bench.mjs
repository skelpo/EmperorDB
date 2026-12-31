import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { buildConfig, getPayload } from 'payload'
import { postgresAdapter } from '@payloadcms/db-postgres'
import { sqliteAdapter } from '@payloadcms/db-sqlite'
import { emperorAdapter } from './index.mjs'

const [engine, phase, samples, size, file] = process.argv.slice(2)
const root = process.env.DB_HOST
const collection = 'articles'
const db = {
  embedded: () => emperorAdapter({ url: process.env.EMPEROR_DIRECTORY, embedded: true }),
  emperor: () => emperorAdapter({ url: process.env.EMPEROR_DIRECTORY }),
  pgsql: () => postgresAdapter({ pool: { host: root, idleTimeoutMillis: 1000, database: 'payload', user: 'postgres' }, push: phase === 'seed' }),
  sqlite: () => sqliteAdapter({ client: { url: 'file:' + root + '/payload.sqlite' }, push: phase === 'seed' }),
}[engine]()
const config = buildConfig({
  db, secret: randomBytes(32).toString('hex'), telemetry: false,
  collections: [{
    slug: collection, lockDocuments: false,
    fields: [
      { name: 'slug', type: 'text', unique: true, required: true },
      { name: 'title', type: 'text', required: true },
      { name: 'body', type: 'textarea' },
    ],
  }],
})
const app = await getPayload({ config })
const slug = id => 'article-' + String(id).padStart(4, '0')
const results = {}
try {
  if (engine === 'sqlite') {
    await app.db.client.execute('PRAGMA synchronous=FULL')
    await app.db.client.execute('PRAGMA fullfsync=ON')
  }
  if (phase === 'seed') {
    for (let id = 1; id <= size; ++id) {
      const row = await app.create({ collection, data: { slug: slug(id), title: 'Title ' + id, body: 'Article. '.repeat(100) } })
      assert.equal(row.id, id)
    }
    await writeFile(file, 'ok')
  } else if (phase === 'verify') {
    assert.equal((await app.findByID({ collection, id: Number(size) })).title, 'Edit ' + samples)
    await writeFile(file, 'ok')
  } else {
    for (const op of ['id', 'slug', 'list', 'edit']) {
      const times = []
      for (let i = -3; i < samples; i++) {
        const n = phase * samples + i + 1
        const id = 1 + Math.abs(n * 37) % (size - 1)
        const start = performance.now()
        let row
        if (op === 'id') row = await app.findByID({ collection, id })
        if (op === 'slug') row = (await app.find({ collection, where: { slug: { equals: slug(id) } }, limit: 1 })).docs[0]
        if (op === 'list') row = await app.find({ collection, sort: '-slug', limit: 10 })
        if (op === 'edit') row = await app.update({ collection, id: Number(size), data: { title: 'Edit ' + n } })
        const ms = performance.now() - start
        if (op === 'list') {
          assert.equal(row.totalDocs, Number(size))
          assert.deepEqual(row.docs.map(x => x.id), Array.from({ length: 10 }, (_, j) => size - j))
        } else {
          assert.equal(row.title, op === 'edit' ? 'Edit ' + n : 'Title ' + id)
        }
        if (i >= 0) times.push(ms)
      }
      results[op] = times
    }
    await writeFile(file, JSON.stringify(results))
  }
} finally {
  await app.destroy()
}
