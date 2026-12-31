import type { Bucket, Database, Row, Table } from "emperordb"

// Only the selected framework needs to be installed in the application.
export function typeormTable<R extends object = Row>(db: Database,
  schema: { options: { name: string, columns: object } }): Table<R>
export function sequelizeTable<R extends object = Row>(db: Database,
  model: { getAttributes: Function, tableName: string }): Table<R>

interface CacheEntry {
  identifier?: string
  duration: number
  time?: number
  query?: string
  result?: unknown
}
interface Runner { isTransactionActive: boolean }
export function typeormCache(bucket: Bucket): () => {
  connect(): Promise<void>
  disconnect(): Promise<void>
  synchronize(): Promise<void>
  isExpired(entry: CacheEntry): boolean
  getFromCache(options: CacheEntry, runner?: Runner): Promise<CacheEntry | undefined>
  storeInCache(options: CacheEntry, previous?: CacheEntry, runner?: Runner): Promise<void>
  remove(identifiers: string[]): Promise<void>
  clear(): Promise<void>
}

export type EmperorOptions = (
  | { folder: string, memory?: number, db?: never }
  | { db: Database, folder?: never, memory?: never }
) & { tables?: (db: Database) => Record<string, Table<object>> }
export type EmperorContext<T extends object = Record<string, Table<Row>>> = {
  readonly db: Database
  readonly tables: Readonly<T>
}

export function expressEmperor(options: EmperorOptions): {
  (req: object, res: object, next: (error?: Error) => void): void
  close(): void
}
export function fastifyEmperor(app: object, options: EmperorOptions): Promise<void>
