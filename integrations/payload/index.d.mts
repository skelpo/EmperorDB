import type { Config } from 'payload'

/** Directory of the local EmperorDB server or its emperordb:// connection string. */
export function emperorAdapter(options: { url: string, embedded?: boolean }): Config['db']
