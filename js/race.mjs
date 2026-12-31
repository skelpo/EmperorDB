// js/race.mjs <empty folder>: several programs copy their databases into the same new folder at the same moment, while others try to
// open it. One copy wins and is whole; the others find the folder in use or a database in it, and touch nothing.
import { spawn } from "node:child_process"
import { mkdirSync, rmSync } from "node:fs"
import { EmperorError, open } from "./emperordb.mjs"

const [folder, who, start] = process.argv.slice(2), KEYS = 3000, COPIES = 5, LOOKS = 3
/** Whose copy it is, if every key says the same. */
function owner(db) {
  const b = db.bucket("b"), mine = b.getText("k0")
  for (let i = 0; i < KEYS; i++) if (b.getText("k" + i) !== mine) throw new Error(`key ${i} is not of ${mine}`)
  return mine
}
if (who !== undefined) {
  const db = who === "look" ? null : open(`${folder}/${who}`)
  while (Date.now() < Number(start));
  try {
    if (db !== null) { db.backup(folder + "/copy"); console.log("copied " + who) }
    else for (let i = 0; Date.now() < Number(start) + 1500; i++) try { const c = open(folder + "/copy", { readOnly: i % 2 === 0, create: false }); console.log("saw " + owner(c)); c.close(); break } catch (e) { if (!(e instanceof EmperorError) || (e.status !== 1 && e.status !== 9)) throw e }
  } catch (e) { console.log(e instanceof EmperorError && (e.status === 7 || e.status === 9) ? "refused " + e.status : "WRONG " + e) }
  db?.close()
} else {
  let bad = 0, saw = 0, inUse = 0
  for (let i = 0; i < COPIES; i++) { const db = open(`${folder}/${i}`), b = db.bucket("b"); for (let k = 0; k < KEYS; k++) b.put("k" + k, String(i).repeat(300)); db.close() }
  for (let round = 0; round < 8; round++) {
    rmSync(folder + "/copy", { recursive: true, force: true })
    if (round % 2 === 0) mkdirSync(folder + "/copy")
    const at = Date.now() + 700, out = await Promise.all([...Array(COPIES).keys(), ...Array(LOOKS).fill("look")].map(w => new Promise(done => {
      const p = spawn(process.execPath, ["--experimental-ffi", "--no-warnings", import.meta.filename, folder, String(w), String(at)]); let text = ""
      p.stdout.on("data", d => text += d); p.stderr.on("data", d => text += d); p.on("close", () => done(text.trim()))
    })))
    const won = out.filter(o => o.startsWith("copied")), db = open(folder + "/copy", { create: false }), whose = owner(db); db.close()
    saw += out.filter(o => o.startsWith("saw")).length; inUse += out.filter(o => o === "refused 9").length
    if (won.length !== 1 || whose !== won[0].slice(7).repeat(300) || out.some(o => o !== "" && !/^(copied \d|refused [79]|saw (\d)\2{299})$/.test(o))) { bad++; console.log(`round ${round}: ${out.map(o => o.slice(0, 200)).join(" | ")}, the copy is of ${whose.slice(0, 5)}`) }
  }
  console.log(`race: 8 rounds of ${COPIES} copies, ${inUse} found the folder in use, ${saw} programs opened the new copy, ${bad} bad`)
  if (bad > 0 || inUse === 0 || saw === 0) process.exit(1)
}
