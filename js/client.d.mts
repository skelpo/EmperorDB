import type { Row, Value } from "./emperordb.mjs"
export type { Row, Value }
export class EmperorError extends Error { status: number }
/** The connection was lost. A change that was under way may have been made or not. */
export class ConnectionError extends Error {}
/** A condition of a transaction did not hold, so nothing was changed. */
export class ConflictError extends Error { condition: number }
/** `where` is the folder of the database of a server on this machine, or the address emperordb://… that the server has shown for this app. */
export function connect(where: string, how?: { connections?: number }): Promise<Client>
export class Client {
  ping(): Promise<void>
  table<R extends object = Row>(name: string, description: string): Promise<Table<R>>
  bucket(name: string): Promise<Bucket>
  transaction(work: (t: Transaction) => void): Promise<bigint[]>
  backup(name: string): Promise<void>
  close(): Promise<void>
  [Symbol.asyncDispose](): Promise<void>
}
export interface Transaction {
  expect<R extends object>(table: Table<R>, id: number | bigint, values?: Partial<R>): void
  expectNone<R extends object>(table: Table<R>, id: number | bigint): void
  insert<R extends object>(table: Table<R>, values: Partial<R>): void
  update<R extends object>(table: Table<R>, id: number | bigint, values: Partial<R>): void
  add<R extends object>(table: Table<R>, id: number | bigint, values: Partial<R>): void
  delete<R extends object>(table: Table<R>, id: number | bigint): void
  put(bucket: Bucket, key: string | Uint8Array, value: string | Uint8Array): void
  remove(bucket: Bucket, key: string | Uint8Array): void
}
export class Bucket {
  put(key: string | Uint8Array, value: string | Uint8Array): Promise<void>
  get(key: string | Uint8Array): Promise<Uint8Array | null>
  getText(key: string | Uint8Array): Promise<string | null>
  delete(key: string | Uint8Array): Promise<boolean>
  entries(from?: string | Uint8Array): AsyncGenerator<[key: Uint8Array, value: Uint8Array]>
}
export class Table<R extends object = Row> {
  insert(values: Partial<R>): Promise<bigint>
  update(id: number | bigint, values: Partial<R>): Promise<boolean>
  add(id: number | bigint, values: Partial<R>): Promise<boolean>
  get(id: number | bigint): Promise<R | null>
  delete(id: number | bigint): Promise<boolean>
  count(): Promise<number>
  where(index?: string, equal?: Value[], more?: { from?: Value }): AsyncGenerator<R>
  list(index?: string, equal?: Value[], more?: { from?: Value; limit?: number }): Promise<R[]>
  first(index: string, equal?: Value[], more?: { from?: Value }): Promise<R | null>
}
