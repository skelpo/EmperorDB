import type { Client, Bucket as RemoteBucket, Table as RemoteTable } from "emperordb/client"
import type { Bucket, Database, Row, Table } from "emperordb"

// Only the selected framework needs to be installed in the application.
export function typeormTable<R extends object = Row>(db: Database,
  schema: { options: { name: string, columns: object } }): Table<R>
export function sequelizeTable<R extends object = Row>(db: Database,
  model: { getAttributes: Function, tableName: string }): Table<R>

export function typeormTable<R extends object = Row>(db: Client,
  schema: { options: { name: string, columns: object } }): Promise<RemoteTable<R>>
export function sequelizeTable<R extends object = Row>(db: Client,
  model: { getAttributes: Function, tableName: string }): Promise<RemoteTable<R>>

interface CacheEntry {
  identifier?: string
  duration: number
  time?: number
  query?: string
  result?: unknown
}
interface Runner { isTransactionActive: boolean }
export function typeormCache(bucket: Bucket | RemoteBucket): () => {
  connect(): Promise<void>
  disconnect(): Promise<void>
  synchronize(): Promise<void>
  isExpired(entry: CacheEntry): boolean
  getFromCache(options: CacheEntry, runner?: Runner): Promise<CacheEntry | undefined>
  storeInCache(options: CacheEntry, previous?: CacheEntry, runner?: Runner): Promise<void>
  remove(identifiers: string[]): Promise<void>
  clear(): Promise<void>
}

export type EmperorOptions = { db: Client, folder?: never, tables?: (db: Client) => Record<string, RemoteTable<object>> } | ((
  | { folder: string, memory?: number, db?: never }
  | { db: Database, folder?: never, memory?: never }
) & { tables?: (db: Database) => Record<string, Table<object>> })
export type EmperorContext<T extends object = Record<string, Table<Row>>, D extends Database | Client = Database> = {
  readonly db: D
  readonly tables: Readonly<T>
}

export function expressEmperor(options: EmperorOptions): {
  (req: object, res: object, next: (error?: Error) => void): void
  close(): void
}
export function fastifyEmperor(app: object, options: EmperorOptions): Promise<void>
