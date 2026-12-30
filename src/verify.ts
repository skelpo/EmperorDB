// Whether a database is whole. Regular TypeScript, for tools and tests: it reads everything.
import { copyTableName, freeTables, newTables, nextTable, tableAt, tableNameLength, type Tables } from "./catalog.ts"
import { tableProblem, treeProblem } from "./check.ts"
import { storeStatus } from "./access.ts"
import { OK, type Engine } from "./engine.ts"

const TREE = ["", "a page cannot be read", "a page has the wrong type", "a page is used twice", "keys are out of order", "the space of a page is counted wrong",
  "cells overlap", "the number of rows is wrong", "a page is lost", "an inner page has a key too many", "a page is newer than the last change",
  "a long value is not whole", "a shared page is counted wrong"]
const TABLE = ["", "it cannot be read", "a row cannot be read", "a row is not in an index", "a long text is missing", "an index has entries without rows", "there are texts without rows"]

function nameOf(all: Tables): string {
  const name = new Uint8Array(tableNameLength(all))
  copyTableName(all, name)
  return new TextDecoder().decode(name)
}

/** "" when it is, else what is wrong first. The status of the engine can say more. */
export function check(e: Engine): string {
  const tree = treeProblem(e)
  if (tree !== 0) return TREE[tree]
  const all = newTables()
  let found = ""
  while (found === "" && nextTable(e, all)) {
    const problem = tableProblem(e, tableAt(all))
    if (problem !== 0) found = `table ${nameOf(all)}: ${TABLE[problem]}`
  }
  freeTables(all)
  return found !== "" || storeStatus(e) === OK ? found : "the definition of a table cannot be read"
}
