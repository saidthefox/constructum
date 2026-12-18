import { PrismaClient } from "@prisma/client"
import { decryptPrivateKey } from "../src/lib/keycrypt"

/**
 * EXPORT THE OFFICES' KEYS — the one thing the log cannot replace.
 *
 * `replicate-log.sh` copies the RECORD, and the record is enough to rebuild the kingdom's
 * state — but not its authority. The office keys live in Postgres, encrypted under a master key
 * that lives on the same box, and `KEY_EVENT` is governance's voice ALONE. So losing that
 * database loses every office key at once, including the only one that can install replacements:
 * the log would be left with offices that cannot sign and no lawful way to give them new keys.
 * The only remedy would be re-cutting genesis — the heavy trust-seam operation this whole
 * migration exists to stop needing.
 *
 * This prints the three keys as plaintext JSON on stdout, for the caller to encrypt IMMEDIATELY
 * to something the DL380 cannot read. Nothing is written to disk here on purpose: a temp file of
 * unencrypted office keys is exactly the artifact you forget to delete.
 *
 *   npx tsx tools/export-office-keys.ts | openssl enc ... > bundle.enc
 */
async function main() {
  const prisma = new PrismaClient()
  const rows = await prisma.chainKey.findMany({
    where: { ownerType: "system", ownerId: { in: ["log-court", "log-governance", "log-sequencer"] } },
    select: { ownerId: true, fingerprint: true, publicKey: true, privateKey: true },
  })
  if (rows.length !== 3) throw new Error(`expected 3 office keys, found ${rows.length} — refusing to write a partial bundle`)
  if (rows.some(row => !row.privateKey)) {
    throw new Error("one or more office identities have no installed custodial key — refusing to write a partial authority bundle")
  }
  console.log(JSON.stringify({
    what: "Systema Constructum office keys (court, governance, sequencer)",
    exported: new Date().toISOString(),
    restore: "Put these back in chain_key (owner_type=system, owner_id as given, private_key re-encrypted "
           + "under the destination's CHAINKEY_MASTER_KEY). The log already names these fingerprints as its "
           + "offices; no KEY_EVENT is needed if the same keys return.",
    keys: rows.map(r => {
      if (!r.privateKey) throw new Error(`office ${r.ownerId} has no installed custodial key`)
      return {
        ownerId: r.ownerId, fingerprint: r.fingerprint, publicKey: r.publicKey,
        privateKeyPkcs8B64: decryptPrivateKey(r.privateKey),
      }
    }),
  }, null, 1))
  await prisma.$disconnect()
}
main()
