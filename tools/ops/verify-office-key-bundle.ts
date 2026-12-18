import { createHash, createPrivateKey, createPublicKey } from "node:crypto"
import { readFileSync } from "node:fs"

type OfficeKey = {
  ownerId: string
  fingerprint: string
  publicKey: string
  privateKeyPkcs8B64: string
}

const expected = (process.env.SYSTEMA_EXPECTED_OFFICE_FINGERPRINTS ?? "").trim().split(/\s+/).filter(Boolean).sort()
if (expected.length !== 3 || new Set(expected).size !== expected.length || expected.some((item) => !/^[0-9a-f]{64}$/.test(item))) {
  throw new Error("exactly three distinct lowercase office fingerprints are required")
}

const document = JSON.parse(readFileSync(0, "utf8")) as { keys?: OfficeKey[] }
if (!Array.isArray(document.keys) || document.keys.length !== 3) throw new Error("office bundle must contain exactly three keys")
const requiredOwners = ["log-court", "log-governance", "log-sequencer"]
const seenOwners = document.keys.map((key) => key.ownerId).sort()
if (JSON.stringify(seenOwners) !== JSON.stringify(requiredOwners)) throw new Error("office bundle owner roster is incomplete or duplicated")

const found: string[] = []
for (const key of document.keys) {
  if (!/^[0-9a-f]{64}$/.test(key.fingerprint)) throw new Error("office fingerprint is malformed")
  const privateKey = createPrivateKey({ key: Buffer.from(key.privateKeyPkcs8B64, "base64"), format: "der", type: "pkcs8" })
  const publicKey = createPublicKey(privateKey).export({ format: "der", type: "spki" }).toString("base64")
  const fingerprint = createHash("sha256").update(Buffer.from(publicKey, "base64")).digest("hex")
  if (publicKey !== key.publicKey || fingerprint !== key.fingerprint) {
    throw new Error(`office private key does not match ${key.ownerId}`)
  }
  found.push(fingerprint)
}
found.sort()
if (JSON.stringify(found) !== JSON.stringify(expected)) throw new Error("office bundle does not match the configured public roster")
process.stdout.write(JSON.stringify({ valid: true, officesChecked: found.length }))
