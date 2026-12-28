// The CMS's cache in the app: finished answers, and which changes make each of them stale.
import type { Answer } from "./app.ts"

const MOST = 10_000

export class Cache {
  /** Goes up with every change, so that an answer that was made during one is not kept. */
  generation = 0
  private readonly answers = new Map<string, { answer: Answer; deps: string[] }>()
  private readonly users = new Map<string, Set<string>>() // what they depend on -> keys

  get(key: string): Answer | null { return this.answers.get(key)?.answer ?? null }

  set(key: string, answer: Answer, deps: string[]): void {
    if (this.answers.size >= MOST) this.remove(this.answers.keys().next().value!) // the oldest
    this.answers.set(key, { answer, deps })
    for (const d of deps) {
      const keys = this.users.get(d)
      if (keys === undefined) this.users.set(d, new Set([key])); else keys.add(key)
    }
  }

  drop(deps: string[]): void {
    this.generation++
    for (const d of deps) for (const key of [...this.users.get(d) ?? []]) this.remove(key)
  }

  private remove(key: string): void {
    const x = this.answers.get(key)
    if (x === undefined) return
    this.answers.delete(key)
    for (const d of x.deps) {
      const keys = this.users.get(d)!
      keys.delete(key)
      if (keys.size === 0) this.users.delete(d)
    }
  }
}
