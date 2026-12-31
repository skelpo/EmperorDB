import type { Client, Table, Row } from "emperordb/client"
export { typeormTable, sequelizeTable, typeormCache } from "./index.mjs"
export type EmperorOptions = { db: Client, tables?: (db: Client) => Record<string, Table<object>> }
export type EmperorContext<T extends object = Record<string, Table<Row>>> = {
  readonly db: Client
  readonly tables: Readonly<T>
}
export function expressEmperor(options: EmperorOptions): {
  (req: object, res: object, next: (error?: Error) => void): void
  close(): void
}
export function fastifyEmperor(app: object, options: EmperorOptions): Promise<void>
