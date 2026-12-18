import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from "crypto"

/**
 * Envelope encryption for custodial chain keys at rest.
 *
 * ChainKey.privateKey used to sit in Postgres as plaintext base64 PKCS8 — one
 * database dump away from every signing identity we hold. Now each key is
 * AES-256-GCM-wrapped under CHAINKEY_MASTER_KEY (32-byte hex), which lives only
 * in the app's env (docker-compose ← .env, backed up by backup-env-to-macmini):
 * stealing the keys takes the database AND the app environment.
 *
 * Stored form: `enc:v1:<iv b64>:<tag b64>:<ciphertext b64>`.
 *
 * FAIL LOUD (2026-07-27, phase 2 hardening): this module used to degrade
 * silently — a missing master key stored plaintext with one console.warn, and a
 * legacy plaintext row passed through unnoticed, so a partially-protected table
 * was indistinguishable from a protected one. Both databases are fully wrapped
 * (migration: scripts/encrypt-chainkeys.mjs, idempotent), so now: no valid
 * master key = refuse to touch keys at all, and a plaintext row = an error
 * naming the migration. CHAINKEY_ALLOW_PLAINTEXT=1 is the explicit dev-only
 * escape hatch and must never be set in production.
 */

const PREFIX = "enc:v1:"
const allowPlaintext = () => process.env.CHAINKEY_ALLOW_PLAINTEXT === "1"

function masterKey(): Buffer {
  const hex = process.env.CHAINKEY_MASTER_KEY
  if (!hex || !/^[0-9a-f]{64}$/i.test(hex)) {
    throw new Error(
      "CHAINKEY_MASTER_KEY unset or malformed (need 64 hex chars) — refusing to handle chain keys. " +
      "Set it, or set CHAINKEY_ALLOW_PLAINTEXT=1 (dev only, never production).")
  }
  return Buffer.from(hex, "hex")
}

export function encryptSecret(plain: string): string {
  if (allowPlaintext() && !process.env.CHAINKEY_MASTER_KEY) return plain
  const key = masterKey()
  const iv = randomBytes(12)
  const cipher = createCipheriv("aes-256-gcm", key, iv)
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()])
  return PREFIX + [iv, cipher.getAuthTag(), ct].map(b => b.toString("base64")).join(":")
}

export function decryptSecret(stored: string): string {
  if (!stored.startsWith(PREFIX)) {
    if (allowPlaintext()) return stored
    throw new Error(
      "plaintext chain key encountered but the table should be fully wrapped — " +
      "run scripts/encrypt-chainkeys.mjs (idempotent), or set CHAINKEY_ALLOW_PLAINTEXT=1 (dev only).")
  }
  const key = masterKey()
  const [iv, tag, ct] = stored.slice(PREFIX.length).split(":")
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"))
  decipher.setAuthTag(Buffer.from(tag, "base64"))
  return Buffer.concat([decipher.update(Buffer.from(ct, "base64")), decipher.final()]).toString("utf8")
}

/**
 * A stable secret derived from the master key for one labelled purpose (HMAC-SHA256, hex). Used
 * where a retry must reproduce the same hidden value — a sealed judgment's salt for one caller
 * idempotency key (Amendment 16, Part B) — without storing it first. Domain-separated by `label`;
 * never the master key itself. Dev plaintext mode falls back to an unkeyed digest, like the rest.
 */
export function deriveSecret(label: string): string {
  if (allowPlaintext() && !process.env.CHAINKEY_MASTER_KEY) return createHash("sha256").update(`dev-only|${label}`).digest("hex")
  return createHmac("sha256", masterKey()).update(`systema.derived-secret.v1|${label}`).digest("hex")
}

/** Backwards-compatible names at the custodial signing-key choke points. */
export const encryptPrivateKey = encryptSecret
export const decryptPrivateKey = decryptSecret
