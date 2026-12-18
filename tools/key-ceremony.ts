import { generateKeyPairSync } from "node:crypto"
import { createHash } from "node:crypto"
import { PrismaClient } from "@prisma/client"
import { encryptPrivateKey } from "../src/lib/keycrypt"

/**
 * THE KEY CEREMONY — the offices learn to sign.
 *
 * Every event in this log said `sig: "shadow"`. Player acts can be signed custodially (the app
 * minted those keys), but the OFFICES could not sign at all: `court`, `governance` and
 * `sequencer` were the placeholder strings GENESIS was cut with — `shadow:court` and friends —
 * fingerprints of nothing, with no keypair anywhere. So every COURT_RULING and every TICK was
 * unsignable, and signature enforcement could not be turned on for anyone.
 *
 * This mints them. Three ed25519 keypairs, stored custodially and encrypted at rest exactly
 * like every agent's, and then TWO events per office, in this order and for this reason:
 *
 *   ENTITY_REGISTERED — self-signed by the new key, which is the one case the verifier accepts
 *                       a key it has never seen (keyFor falls back to the carried publicKey when
 *                       its fingerprint matches the actor). Without this the role would point at
 *                       a fingerprint the log cannot resolve, and its signatures would verify
 *                       against nothing.
 *   KEY_EVENT        — governance's voice alone, pointing the role at that fingerprint.
 *
 * GOVERNANCE GOES LAST, because rotating it changes who may issue the remaining KEY_EVENTs. Do
 * it first and the ceremony locks itself out of its own remaining steps.
 *
 * The bootstrap is honest: these first events are themselves submitted in the custodial era,
 * accepted under `shadow` authority, because there is no prior key to sign them with. That seam
 * is exactly why enforcement turns on at a LATER seq (dial SIGS_FROM_SEQ), never retroactively.
 *
 *   npx tsx tools/key-ceremony.ts <prod|staging> [--commit]
 */

const ROLES = ["court", "sequencer", "governance"] as const   // governance LAST — see above
const LABELS: Record<string, string> = { court: "the-court", sequencer: "the-sequencer", governance: "governance" }

const fingerprintOf = (publicKeyB64: string) =>
  createHash("sha256").update(Buffer.from(publicKeyB64, "base64")).digest("hex")

function mint() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519")
  const pub = publicKey.export({ type: "spki", format: "der" }).toString("base64")
  const priv = privateKey.export({ type: "pkcs8", format: "der" }).toString("base64")
  return { publicKey: pub, privateKey: priv, fingerprint: fingerprintOf(pub) }
}

async function main() {
  const kingdom = process.argv[2]
  const commit = process.argv.includes("--commit")
  if (kingdom !== "prod" && kingdom !== "staging") throw new Error("usage: key-ceremony.ts <prod|staging> [--commit]")
  const prisma = new PrismaClient()

  const plan: { role: string; fingerprint: string; publicKey: string; privateKey: string; ownerId: string }[] = []
  for (const role of ROLES) {
    const ownerId = `log-${role}`
    const existing = await prisma.chainKey.findFirst({ where: { ownerType: "system", ownerId } })
    if (existing) {
      if (!existing.privateKey) {
        throw new Error(`${role} has a public identity but no installed custodial key; restore the matching key instead of generating a replacement fingerprint`)
      }
      console.log(`  ${role}: already minted (${existing.fingerprint.slice(0, 16)}…) — reusing`)
      plan.push({ role, fingerprint: existing.fingerprint, publicKey: existing.publicKey, privateKey: "", ownerId })
      continue
    }
    const k = mint()
    plan.push({ role, ...k, ownerId })
    console.log(`  ${role}: minted ${k.fingerprint.slice(0, 16)}…`)
    if (commit) {
      await prisma.chainKey.create({
        data: { ownerType: "system", ownerId, publicKey: k.publicKey, privateKey: encryptPrivateKey(k.privateKey), fingerprint: k.fingerprint },
      })
    }
  }

  console.log(commit ? "\nKEYS STORED. Events to submit, in order:" : "\nDRY RUN — no keys stored. Events that WOULD be submitted:")
  for (const p of plan) {
    console.log(`  1. ENTITY_REGISTERED  actor=${p.fingerprint.slice(0, 16)}…  {entityType:"system", entityId:"${p.ownerId}", label:"${LABELS[p.role]}", publicKey}`)
    console.log(`  2. KEY_EVENT          actor=<governance>  {role:"${p.role}", fingerprint:"${p.fingerprint.slice(0, 16)}…"}`)
  }
  console.log(JSON.stringify({ kingdom, roles: plan.map(p => ({ role: p.role, fingerprint: p.fingerprint, ownerId: p.ownerId })) }, null, 1))
  await prisma.$disconnect()
}
main()
