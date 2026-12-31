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
type Name<R> = Extract<keyof R, string>
/** What a field must be: a value, one of a list, or for example { ">=": 10, "<": 20 } or { has: "ana" }. */
export type Asked<V> = V | V[] | { "="?: V | V[]; "!="?: V | V[]; "<"?: V; "<="?: V; ">"?: V; ">="?: V; has?: string | Uint8Array; starts?: string | Uint8Array }
export type Where<R> = { [K in keyof R]?: Asked<R[K] extends bigint | null ? R[K] | number : R[K]> }
/** What a total of a group must be: a number, or for example { ">=": 10, "<": 20 }. */
export type TotalCondition = number | bigint | { "="?: number | bigint; "!="?: number | bigint; "<"?: number | bigint; "<="?: number | bigint; ">"?: number | bigint; ">="?: number | bigint }
export type Which<R> = { where?: Where<R>; any?: Where<R>[]; all?: Which<R>[] }
export type Question<R> = Which<R> & { order?: string; limit?: number; skip?: number; fields?: Name<R>[] }
export interface Bring<T> { readonly needs?: string; bring(rows: object[], as: string, id: string): void; readonly type?: T }
export class Table<R extends object = Row> {
  insert(values: Partial<R>): bigint
  update(id: number | bigint, values: Partial<R>): boolean
  get(id: number | bigint): R | null
  delete(id: number | bigint): boolean
  readonly rows: number
  where(index?: string, equal?: Value[], more?: { from?: Value }): Generator<R>
  first(index: string, equal?: Value[], more?: { from?: Value }): R | null
  find<B = {}>(how?: Question<R> & { with?: { [as in keyof B]: Bring<B[as]> } }): (R & B)[]
  findOne<B = {}>(how?: Question<R> & { with?: { [as in keyof B]: Bring<B[as]> } }): (R & B) | null
  count(how?: Question<R> & { with?: object }): number
  sum(field: Name<R>, how?: Which<R>): bigint
  group(by: string | string[], totals?: Record<string, string>, how?: Which<R> & { limit?: number; skip?: number; per?: number | bigint; order?: string; having?: Record<string, TotalCondition> }): Row[]
  how(how?: Question<R>): { index: string; equal: number; list: number; range: boolean; checks: number; sorts: boolean }
  by(field: string, how?: Which<R> & { key?: Name<R>; fields?: Name<R>[]; with?: Record<string, Bring<any>> }): Bring<R | null>
  of(field: Name<R>, how?: Which<R> & { key?: string; order?: string; fields?: Name<R>[]; with?: Record<string, Bring<any>> }): Bring<R[]>
  tidy(most?: number): boolean
  close(): void
}
