// Which apps may come in over the network. The file has the secret of the server and the public keys of the apps, so nobody can come in
// with what stands in it; whoever has it could only pretend to be this server.
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs"
import { dirname } from "node:path"
import { identity, keyOf, newSecret, written } from "../js/keys.mjs"

export const RIGHTS = ["", "read", "write", "manage"] // the numbers are those of `limit`
export interface App { name: string; right: number; key: string }
export interface Access { secret: string; apps: App[] }
export const isName = (s: string): boolean => /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/.test(s)

/** Null when there is no file yet. A file that is not as written here lets nobody in: it is an error. */
export function readAccess(file: string): Access | null {
  if (!existsSync(file)) return null
  const lines = readFileSync(file, "utf8").split("\n"), wrong = (n: number): never => { throw new Error(`${file}: line ${n} is wrong`) }
  if (lines[0] !== "emperordb-access-1") wrong(1)
  const first = (lines[1] ?? "").split(" "), apps: App[] = []
  if (first.length !== 2 || first[0] !== "server" || keyOf(first[1]) === null) wrong(2)
  for (let i = 2; i < lines.length; i++) {
    if (lines[i] === "" && i === lines.length - 1) break
    const p = lines[i].split(" "), right = RIGHTS.indexOf(p[2] ?? "")
    if (p.length !== 4 || p[0] !== "app" || !isName(p[1]) || right < 1 || keyOf(p[3]) === null || apps.some(a => a.name === p[1] || a.key === p[3])) wrong(i + 1)
    apps.push({ name: p[1], right, key: p[3] })
  }
  return { secret: first[1], apps }
}
/** Changes the file as one: whoever reads it sees the one from before or the new one. Two changes at once are refused. */
export function changeAccess(file: string, change: (a: Access) => void): Access {
  const next = file + ".new"
  let fd: number
  try { fd = openSync(next, "wx", 0o600) } catch (e) { throw new Error((e as { code?: string }).code === "EEXIST" ? `${next} is there: another change is under way. If not, delete it` : `${next} cannot be written`) }
  try {
    const a = readAccess(file) ?? { secret: written(newSecret()), apps: [] }
    change(a)
    writeSync(fd, `emperordb-access-1\nserver ${a.secret}\n${a.apps.map(x => `app ${x.name} ${RIGHTS[x.right]} ${x.key}\n`).join("")}`)
    fsyncSync(fd)
    renameSync(next, file)
    const folder = openSync(dirname(file), "r")
    fsyncSync(folder)
    closeSync(folder)
    return a
  } catch (e) { rmSync(next, { force: true }); throw e } finally { closeSync(fd) }
}
/** Lets an app in. What it needs is given back once and stands nowhere here. */
export function addApp(file: string, name: string, right: number, host: string, port: number): string {
  const secret = newSecret(), key = written(identity(secret).pub), a = changeAccess(file, x => {
    if (x.apps.some(y => y.name === name)) throw new Error(`${name} is there already. Remove it first to give it another key`)
    x.apps.push({ name, right, key })
  })
  return `emperordb://${name}:${written(secret)}@${host}:${port}/${written(identity(keyOf(a.secret)!).pub)}`
}
export function removeApp(file: string, name: string): void {
  if (!existsSync(file)) throw new Error(`there is no app ${name}`)
  changeAccess(file, x => {
    const at = x.apps.findIndex(y => y.name === name)
    if (at < 0) throw new Error(`there is no app ${name}`)
    x.apps.splice(at, 1)
  })
}
