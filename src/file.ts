"use native"
// Reading a page from the file.
import { type i32, type u32 } from "@perryts/native"
import { diskRead } from "./disk.ts"
import { DAMAGED, Engine, IO_ERROR, OK } from "./engine.ts"
import { PAGE, pageIsWhole } from "./page.ts"

export function loadPage(e: Engine, number: u32, g: u32): i32 {
  const got = diskRead(e.pagesFile, e.mem!, g, PAGE, BigInt(number) * 16384n)
  if (got < 0) return IO_ERROR
  return got === PAGE && pageIsWhole(e.mem!, g, number) ? OK : DAMAGED
}
