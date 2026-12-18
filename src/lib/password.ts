// scrypt password hashing (node:crypto). Named for what it IS since 2026-07-31 — the file
// was called bcrypt.ts for months and no bcrypt dependency has ever existed here
// Using Node.js crypto for simplicity

import { randomBytes, scrypt, timingSafeEqual } from "crypto"

export async function hash(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex")
  
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 64, (err, derivedKey) => {
      // `return` — without it, a scrypt error rejected the promise and then fell through to
      // derivedKey.toString() on undefined, throwing inside the crypto callback where there is no
      // caller to catch it. compare() below already had the return; this one was missed.
      if (err) return reject(err)
      resolve(salt + ":" + derivedKey.toString("hex"))
    })
  })
}

export async function compare(password: string, hashedPassword: string): Promise<boolean> {
  // A malformed or legacy-format stored hash is a failed login, not a crash — without
  // these guards Buffer.from/timingSafeEqual throw and the caller 500s instead of 401ing.
  const parts = hashedPassword.split(":")
  const salt = parts[0]
  const hash = parts[1]
  if (!salt || !hash || !/^[0-9a-f]{128}$/i.test(hash)) return false

  return new Promise((resolve, reject) => {
    scrypt(password, salt, 64, (err, derivedKey) => {
      if (err) return reject(err)
      resolve(timingSafeEqual(Buffer.from(hash, "hex"), derivedKey))
    })
  })
}
