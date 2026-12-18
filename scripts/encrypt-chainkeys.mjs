// One-time (idempotent) migration: wrap every plaintext ChainKey.privateKey in
// AES-256-GCM under CHAINKEY_MASTER_KEY. Run inside the app container, which has
// the Prisma client, DATABASE_URL, and the master key:
//   docker exec systema-app node scripts/encrypt-chainkeys.mjs
// Rows already wrapped (enc:v1:…) are skipped, so re-running is safe. Decryption
// is lazy in the app (src/lib/keycrypt.ts) — deploy order doesn't matter.
import { PrismaClient } from "@prisma/client"
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto"

const PREFIX = "enc:v1:"
const hex = process.env.CHAINKEY_MASTER_KEY
if (!hex || !/^[0-9a-f]{64}$/i.test(hex)) {
  console.error("CHAINKEY_MASTER_KEY unset or malformed (need 64 hex chars) — refusing to run")
  process.exit(1)
}
const master = Buffer.from(hex, "hex")

function encrypt(plainB64) {
  const iv = randomBytes(12)
  const c = createCipheriv("aes-256-gcm", master, iv)
  const ct = Buffer.concat([c.update(plainB64, "utf8"), c.final()])
  return PREFIX + [iv, c.getAuthTag(), ct].map(b => b.toString("base64")).join(":")
}
function decrypt(stored) {
  const [iv, tag, ct] = stored.slice(PREFIX.length).split(":")
  const d = createDecipheriv("aes-256-gcm", master, Buffer.from(iv, "base64"))
  d.setAuthTag(Buffer.from(tag, "base64"))
  return Buffer.concat([d.update(Buffer.from(ct, "base64")), d.final()]).toString("utf8")
}

const prisma = new PrismaClient()
const rows = await prisma.chainKey.findMany({ select: { id: true, privateKey: true, fingerprint: true } })
let wrapped = 0, skipped = 0
for (const r of rows) {
  if (r.privateKey.startsWith(PREFIX)) { skipped++; continue }
  const stored = encrypt(r.privateKey)
  if (decrypt(stored) !== r.privateKey) { // paranoia: never store what we can't open
    console.error(`round-trip failed for ${r.fingerprint.slice(0, 12)}… — aborting`)
    process.exit(1)
  }
  await prisma.chainKey.update({ where: { id: r.id }, data: { privateKey: stored } })
  wrapped++
}
console.log(`chain keys: ${wrapped} wrapped, ${skipped} already encrypted, ${rows.length} total`)
await prisma.$disconnect()
