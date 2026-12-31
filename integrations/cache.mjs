import { createHash } from "node:crypto"

// TypeORM includes the parameters in "query". Hash the whole string so long SQL
// statements also fit the bucket's key limit. Named entries have a separate key space.
function key({ identifier, query }) {
  const name = identifier ? "id:" + identifier : "query:" + query
  return createHash("sha256").update(name).digest()
}

/** TypeORM QueryResultCache provider. The caller owns the database and dedicates
 * one bucket to each data source. Never cache uncommitted SQL transaction results. */
export function typeormCache(bucket) {
  return () => ({
    async connect() {},
    async disconnect() {},
    async synchronize() {},
    isExpired(entry) {
      return Number(entry.time) + Number(entry.duration) <= Date.now()
    },
    async getFromCache(options, runner) {
      if (runner?.isTransactionActive) return
      const k = key(options), text = await bucket.getText(k)
      if (text === null) return
      const entry = JSON.parse(text)
      if (this.isExpired(entry)) await bucket.delete(k)
      else if (entry.query === options.query) return entry
    },
    async storeInCache(options, previous, runner) {
      if (runner?.isTransactionActive) return
      const k = key(options), text = JSON.stringify(options)
      if (Buffer.byteLength(text) > 256 * 1024) await bucket.delete(k)
      else await bucket.put(k, text)
    },
    async remove(identifiers) {
      for (const identifier of identifiers) await bucket.delete(key({ identifier }))
    },
    async clear() {
      for await (const [k] of bucket.entries()) await bucket.delete(k)
    }
  })
}
