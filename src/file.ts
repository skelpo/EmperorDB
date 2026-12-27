"use native"
// Reading a page. Step b has no files yet: every page is in memory.
import { type i32, type u32 } from "@perryts/native"
import { DAMAGED, Engine } from "./engine.ts"

export function loadPage(e: Engine, number: u32, g: u32): i32 { return DAMAGED }
