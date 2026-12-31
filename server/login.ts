// Passwords, as PROTOCOL.md has them. What the server keeps of one is not enough to log in with.
import { createHash, createHmac, pbkdf2Sync, randomBytes, timingSafeEqual } from "node:crypto"
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, writeSync } from "node:fs"

const ROUNDS = 100_000, MINE = 92 // where the proof of the client starts
export interface Login { salt: Buffer; rounds: number; stored: Buffer; server: Buffer }
const hmac = (key: Uint8Array, what: Uint8Array | string): Buffer => createHmac("sha256", key).update(what).digest()

export function loginOf(password: string): Login {
  const salt = randomBytes(16), key = pbkdf2Sync(password, salt, ROUNDS, 32, "sha256")
  return { salt, rounds: ROUNDS, stored: createHash("sha256").update(hmac(key, "Client Key")).digest(), server: hmac(key, "Server Key") }
}
/** What every greeting starts with; the loop adds the random bytes. */
export function greeting(l: Login): Buffer {
  const b = Buffer.alloc(28)
  b.write("EMPEROR", 0, "latin1")
  b[7] = 1
  l.salt.copy(b, 8)
  b.writeUInt32LE(l.rounds, 24)
  return b
}
/** The proof of the server for these 124 bytes, or null when that of the client is wrong. */
export function check(l: Login, said: Buffer): Buffer | null {
  const all = said.subarray(0, MINE), mask = hmac(l.stored, all), client = Buffer.alloc(32)
  for (let i = 0; i < 32; i++) client[i] = said[MINE + i] ^ mask[i]
  return timingSafeEqual(createHash("sha256").update(client).digest(), l.stored) ? hmac(l.server, all) : null
}

/** The login in this file. Without the file a password is made up, which is given back once. */
export function loginIn(file: string): { login: Login; password: string | null } {
  if (existsSync(file)) {
    const [version, rounds, salt, stored, server] = readFileSync(file, "utf8").trim().split(" "), hex = (s: string | undefined, n: number): Buffer => {
      if (s === undefined || !new RegExp(`^[0-9a-f]{${2 * n}}$`).test(s)) throw new Error(`${file} is not a login. Move it away, and the next start makes a new password`)
      return Buffer.from(s, "hex")
    }
    if (version !== "emperordb-login-1" || !/^[1-9][0-9]{3,8}$/.test(rounds ?? "")) hex(undefined, 0)
    return { login: { salt: hex(salt, 16), rounds: Number(rounds), stored: hex(stored, 32), server: hex(server, 32) }, password: null }
  }
  const password = randomBytes(18).toString("base64url"), l = loginOf(password), fd = openSync(file, "wx", 0o600)
  writeSync(fd, `emperordb-login-1 ${l.rounds} ${l.salt.toString("hex")} ${l.stored.toString("hex")} ${l.server.toString("hex")}\n`)
  fsyncSync(fd)
  closeSync(fd)
  return { login: l, password }
}
