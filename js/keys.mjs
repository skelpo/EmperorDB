// Keys of apps and servers: Ed25519, as SSH has them. TLS wants a certificate around a key; this makes one that says nothing but the key.
import { createPrivateKey, createPublicKey, randomBytes, sign } from "node:crypto"

const der = (tag, ...parts) => { const b = Buffer.concat(parts), n = b.length; return Buffer.concat([Buffer.from(n < 128 ? [tag, n] : n < 256 ? [tag, 0x81, n] : [tag, 0x82, n >> 8, n & 255]), b]) }
const ED25519 = der(0x30, der(6, Buffer.from([0x2b, 0x65, 0x70]))), PRIVATE = Buffer.from("302e020100300506032b657004220420", "hex"), PUBLIC = Buffer.from("302a300506032b6570032100", "hex")
const NAME = der(0x30, der(0x31, der(0x30, der(6, Buffer.from([0x55, 4, 3])), der(12, Buffer.from("emperordb")))))
const TIME = der(0x30, der(0x17, Buffer.from("200101000000Z")), der(0x18, Buffer.from("99991231235959Z"))) // a key is good until it is removed
/** All that is signed. Only the key differs from one certificate to the next. */
const body = pub => der(0x30, der(0xa0, der(2, Buffer.from([2]))), der(2, Buffer.from([1])), ED25519, NAME, TIME, NAME, PUBLIC, pub)
const around = (pub, signature) => der(0x30, body(pub), ED25519, der(3, Buffer.from([0]), signature)), SIZE = around(Buffer.alloc(32), Buffer.alloc(64)).length
const pem = (name, b) => `-----BEGIN ${name}-----\n${b.toString("base64").match(/.{1,64}/g).join("\n")}\n-----END ${name}-----\n`

/** A new secret: 32 random bytes, of which all else is made. */
export const newSecret = () => randomBytes(32)
/** What TLS needs of a secret, and its public key. */
export function identity(secret) {
  if (secret.length !== 32) throw new TypeError("EmperorDB: a key has 32 bytes")
  const pkcs = Buffer.concat([PRIVATE, secret]), key = createPrivateKey({ key: pkcs, format: "der", type: "pkcs8" }), pub = createPublicKey(key).export({ type: "spki", format: "der" }).subarray(PUBLIC.length)
  return { key: pem("PRIVATE KEY", pkcs), cert: pem("CERTIFICATE", around(pub, sign(null, body(pub), key))), pub: Buffer.from(pub) }
}
/**
 * The public key of the other side, or null when its certificate is not byte for byte as above. So there is only one place where a
 * key can be, and a certificate with somebody else's key at another place is none. That the other side has the secret too, TLS has checked.
 */
export function keyIn(certificate) {
  if (!certificate || certificate.length !== SIZE) return null
  const all = Buffer.from(certificate), at = SIZE - 67 - ED25519.length - 32, pub = all.subarray(at, at + 32)
  return around(pub, all.subarray(SIZE - 64)).equals(all) ? pub : null
}
export const written = b => Buffer.from(b).toString("base64url")
/** The 32 bytes of a key in letters, or null. */
export const keyOf = text => { if (!/^[A-Za-z0-9_-]{43}$/.test(text)) return null; const b = Buffer.from(text, "base64url"); return b.length === 32 && written(b) === text ? b : null }
