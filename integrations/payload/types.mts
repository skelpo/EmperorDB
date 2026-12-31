import { buildConfig } from 'payload'
import { emperorAdapter } from './index.mjs'

void buildConfig({
  secret: 'example',
  db: emperorAdapter({ url: '/tmp/example' }),
  collections: [{ slug: 'articles', fields: [{ name: 'title', type: 'text' }] }],
})
