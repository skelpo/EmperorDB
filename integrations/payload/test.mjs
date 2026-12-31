import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { buildConfig, getPayload } from 'payload'
import { emperorAdapter } from './index.mjs'

const step = process.argv[2]
const config = buildConfig({
  secret: randomBytes(32).toString('hex'),
  db: emperorAdapter({ url: process.env.EMPEROR_DIRECTORY, embedded: process.env.EMPEROR_MODE === "embedded" }),
  telemetry: false,
  collections: [{
    slug: 'articles', lockDocuments: false,
    access: { read: () => ({ published: { equals: true } }) },
    fields: [
      { name: 'slug', type: 'text', unique: true, required: true },
      { name: 'title', type: 'text', required: true },
      { name: 'published', type: 'checkbox', index: true },
      { name: 'rank', type: 'number' },
    ],
  }],
})
const app = await getPayload({ config })
const collection = 'articles'
try {
  if (step === 'seed') {
    for (let rank = 1; rank <= 12; ++rank) {
      await app.create({ collection, data: { title: 'Title ' + rank, slug: 'article-' + rank, published: rank % 2 === 0, rank } })
    }
    const doc = await app.findByID({ collection, id: 12 })
    assert.equal(doc.slug, 'article-12')
    await app.update({ collection, id: doc.id, data: { title: 'Edited 🌍' } })
    await assert.rejects(app.create({ collection, data: { title: 'Duplicate', slug: doc.slug } }))
  } else {
    const where = { slug: { equals: 'article-12' } }
    const result = await app.find({ collection, where, overrideAccess: false })
    assert.equal(result.docs[0].title, 'Edited 🌍')
    assert.equal(result.docs[0].rank, 12)
    const page = await app.find({ collection, overrideAccess: false, page: 2, limit: 2, sort: '-rank' })
    assert.equal(page.totalDocs, 6)
    assert.deepEqual(page.docs.map(d => d.rank), [8, 6])
    assert.equal((await app.count({ collection, where: { rank: { greater_than: 9 } } })).totalDocs, 3)
    const hidden = await app.find({ collection, overrideAccess: false, where: { slug: { equals: 'article-1' } } })
    assert.equal(hidden.totalDocs, 0)
    const sorted = await app.find({ collection, sort: '-slug', page: 2, limit: 3 })
    assert.deepEqual(sorted.docs.map(d => d.slug), ['article-6', 'article-5', 'article-4'])
    assert.equal(sorted.totalDocs, 12)
    const either = await app.find({ collection, where: { or: [
      { slug: { equals: 'article-1' } }, { slug: { equals: 'article-2' } },
    ] }, select: { title: true } })
    assert.equal(either.totalDocs, 2)
    assert.equal((await app.count({ collection, overrideAccess: false, where: { slug: { in: ['article-1', 'article-2'] } } })).totalDocs, 1)
    const filtered = await app.find({ collection, overrideAccess: false, sort: '-slug', page: 2, limit: 2 })
    assert.deepEqual(filtered.docs.map(d => d.slug), ['article-4', 'article-2'])
    assert.equal(filtered.totalDocs, 6)
    assert.equal(either.docs[0].slug, undefined)
    await assert.rejects(app.db.find({ collection, where: { slug: { notSupported: 'abc' } } }), /Unsupported/)
    await app.delete({ collection, id: 12 })
    assert.equal((await app.count({ collection })).totalDocs, 11)
  }
  console.log('Payload', step, 'passed')
} finally {
  await app.destroy()
}
