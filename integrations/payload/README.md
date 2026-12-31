# Payload adapter for EmperorDB

This experimental adapter maps simple Payload 3.97 collections to native EmperorDB 0.3.0 tables. It uses `emperordb/client` by default and supports [embedded mode](#embedded-mode) in a single process. Each collection has one table with numeric row IDs, JSON documents and native secondary indexes. Neither mode uses SQL.

## Try it

Use a fresh server directory outside the app. A local connection requires the same OS user on both processes. For remote use, provide an EmperorDB connection URL through the environment. The initial schema creation needs a connection with management rights. Keep credentials server-side.

    /path/to/emperordb-server /absolute/path/to/site-data

In the EmperorDB source checkout, run `npm ci` and `npm pack` in `integrations/payload`. Install the resulting tarball into a Payload 3.97 app with `npm install /path/to/emperordb-payload-0.2.0.tgz`. Use a Node version supported by Payload. The embedded tests use Node 26.5.1.

```ts
import { buildConfig } from 'payload'
import { emperorAdapter } from '@emperordb/payload'

export default buildConfig({
  secret: process.env.PAYLOAD_SECRET!,
  db: emperorAdapter({ url: process.env.EMPEROR_URL! }),
  collections: [{
    slug: 'articles',
    lockDocuments: false,
    fields: [
      { name: 'slug', type: 'text', unique: true, required: true },
      { name: 'title', type: 'text', required: true },
      { name: 'published', type: 'checkbox', index: true },
    ],
  }],
})
```

Set `EMPEROR_URL` to the server's data directory or its private connection URL. Set a separate random Payload secret. The tested interface is the Local API.

```ts
const article = await payload.create({
  collection: 'articles',
  data: { slug: 'hello', title: 'Hello', published: true },
})
await payload.findByID({ collection: 'articles', id: article.id })
await payload.find({ collection: 'articles', where: { published: { equals: true } } })
```

## Embedded mode

Use `emperorAdapter({ url: "/absolute/private/folder", embedded: true })` with Node 26.1+ and `--experimental-ffi`. Use a separate directory with one database owner. The adapter checks the prior document in an atomic transaction for changes and waits for `db.saved()` before acknowledging writes. In the default server mode, `url` is the server folder or a private TLS address. The server acknowledges durable writes.

## Scope

- Supports create, lookup, count, update and deletion for simple documents. Indexed equality, lists and supported AND/OR groups use native queries. Exact predicates enable filtered counts and ordered pages on required unique text fields. Other filters are evaluated on decoded documents before paging. Complex filters and sorts can scan all candidate documents. A page and its total count are separate reads.
- Handles simple top-level selection, AND/OR and scalar comparisons, membership, existence and text containment. Unsupported operators throw. The test checks a published-only access filter with `overrideAccess: false`. Use controlled test data. Full authentication, authorization, admin UI, file uploads, relationships and complex field semantics are unverified.
- Each change commits independently. Single-document updates and deletions use a condition against the document read by the adapter. There is no transaction spanning Payload hooks or multiple Local API calls. Hooks that fail after a write cannot undo it.
- Use numeric generated IDs, short indexed values, fixed schemas and fresh databases. No globals, versions, drafts, localization, custom IDs, compound indexes, joins or migration tooling. Changing field definitions may change the native table on open. Do not point it at existing production data.

## Test

From the repository's `integrations/payload` directory, run `npm ci` followed by the command below. Python 3 starts and restarts a disposable EmperorDB server.

    npm test -- /path/to/emperordb-server

See [benchmark setup](../CMS.md) for the PostgreSQL and SQLite comparisons.
