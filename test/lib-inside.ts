"use native"
// What lib.ts looks at behind the C interface.
import type { u32 } from "@perryts/native"
import type { emperor_db, emperor_table } from "../lib/emperordb.ts"
import type { Engine } from "../src/engine.ts"

export function engineOf(db: emperor_db): Engine { return db.e! }
export function treeOf(t: emperor_table): u32 { return t.t!.tree }
export function openTables(db: emperor_db): number { return db.tables }
