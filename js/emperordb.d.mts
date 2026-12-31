export type Value = null | boolean | number | bigint | string | Uint8Array
export type Row = Record<string, Value>
export class EmperorError extends Error { status: number }
export function open(folder: string, how?: { memory?: number; create?: boolean; readOnly?: boolean }): Database
export class Database {
  commit(): void
  saved(): Promise<void>
  transaction<T>(work: () => T): T
  table<R extends object = Row>(name: string, description: string): Table<R>
  bucket(name: string): Bucket
  backup(folder: string): void
  close(): void
  [Symbol.dispose](): void
}
export class Bucket {
  put(key: string | Uint8Array, value: string | Uint8Array): void
  get(key: string | Uint8Array): Uint8Array | null
  getText(key: string | Uint8Array): string | null
  delete(key: string | Uint8Array): boolean
  entries(from?: string | Uint8Array): Generator<[key: Uint8Array, value: Uint8Array]>
}
export class Table<R extends object = Row> {
  insert(values: Partial<R>): bigint
  update(id: number | bigint, values: Partial<R>): boolean
  get(id: number | bigint): R | null
  delete(id: number | bigint): boolean
  readonly rows: number
  where(index?: string, equal?: Value[], more?: { from?: Value }): Generator<R>
  first(index: string, equal?: Value[], more?: { from?: Value }): R | null
  tidy(most?: number): boolean
  close(): void
}
