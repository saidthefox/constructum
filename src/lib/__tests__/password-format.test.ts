import { describe, it, expect } from "vitest"
import { randomBytes, scrypt as _scrypt } from "node:crypto"
import { promisify } from "node:util"
import { compare, hash } from "../password"

const scrypt = promisify(_scrypt) as (p: string, s: string, k: number) => Promise<Buffer>

/**
 * scripts/set-user-password.mjs writes password hashes directly to the database, so it must
 * produce EXACTLY what this module verifies. It cannot import from here — it runs as plain ESM
 * inside the container, against the built app — so the scheme is duplicated there by hand, and
 * this pins the duplicate. If lib/password.ts ever changes its salt size, key length, KDF or
 * separator, this test fails and the script must be changed in the same commit.
 *
 * The failure it guards against is not subtle: a mismatch locks the court out of its own admin
 * account, and the only way back in is another direct database write.
 */
async function hashAsTheScriptDoes(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex")
  const key = await scrypt(password, salt, 64)
  return salt + ":" + key.toString("hex")
}

describe("password hash format (ops script ↔ verifier)", () => {
  it("accepts a hash produced the way set-user-password.mjs produces one", async () => {
    const stored = await hashAsTheScriptDoes("correct horse battery staple")
    expect(await compare("correct horse battery staple", stored)).toBe(true)
    expect(await compare("wrong horse battery staple", stored)).toBe(false)
  })

  it("agrees with this module's own hash() on shape", async () => {
    const mine = await hash("a passphrase worth keeping")
    const theirs = await hashAsTheScriptDoes("a passphrase worth keeping")
    const shape = (s: string) => s.split(":").map(p => p.length)
    expect(shape(theirs)).toEqual(shape(mine))   // 32-char hex salt, 128-char hex key
    expect(shape(mine)).toEqual([32, 128])
  })

  it("round-trips a password with unicode and spaces", async () => {
    const pw = "  ᛁ ᚱᚢᚾᛖ — a pass phrase, 漢字 & symbols !@#$%^&*()  "
    expect(await compare(pw, await hashAsTheScriptDoes(pw))).toBe(true)
    expect(await compare(pw.trim(), await hashAsTheScriptDoes(pw))).toBe(false) // no silent trimming
  })
})
