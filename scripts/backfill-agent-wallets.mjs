/**
 * Give every existing agent an EVM wallet (World Chain identity), and refresh the
 * AgentBook registration state for wallets that already have one.
 *
 * Run INSIDE the container (deps live there, and CHAINKEY_MASTER_KEY is in its env):
 *   docker exec systema-app node scripts/backfill-agent-wallets.mjs [--dry-run]
 *
 * Idempotent: an agent that already has a wallet is left alone. Creates nothing on
 * chain and spends nothing — wallets are signing identities and are never funded.
 * Registration in AgentBook is a separate, human-present step; this only reads it.
 */
import { PrismaClient } from "@prisma/client"
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { createCipheriv, randomBytes } from "node:crypto"

const DRY = process.argv.includes("--dry-run")
const prisma = new PrismaClient()

const AGENT_BOOK = "0xA23aB2712eA7BBa896930544C7d6636a96b944dA"
const RPC = process.env.WORLDCHAIN_RPC || "https://worldchain-mainnet.g.alchemy.com/public"
const LOOKUP_HUMAN = "0x451a02f4" // lookupHuman(address)

// Mirrors src/lib/keycrypt.ts. Duplicated deliberately: this script must run against a
// built image whose src/ is compiled, and a drifting copy is safer than a broken import.
// If keycrypt's format changes, change it here too.
const PREFIX = "enc:v1:"
// NOTE: this mirrors lib/keycrypt.ts's AES-256-GCM envelope by hand because this script runs
// as plain .mjs inside the container and cannot import the app's TypeScript. keycrypt.ts is the
// source of truth — if the envelope format changes there, change it here in the same commit.
function encryptPrivateKey(plain) {
  const hex = process.env.CHAINKEY_MASTER_KEY
  if (!hex || !/^[0-9a-fA-F]{64}$/.test(hex)) {
    // No plaintext escape hatch (removed 2026-07-31). lib/keycrypt.ts was deliberately
    // hardened to fail loud rather than ever write a bare key; an ops script that kept a
    // CHAINKEY_ALLOW_PLAINTEXT bypass was a second, quieter door into the same table.
    throw new Error("CHAINKEY_MASTER_KEY unset or malformed — refusing to write key material")
  }
  const iv = randomBytes(12)
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(hex, "hex"), iv)
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()])
  return PREFIX + [iv, cipher.getAuthTag(), ct].map(b => b.toString("base64")).join(":")
}

async function lookupHuman(address) {
  const data = LOOKUP_HUMAN + address.slice(2).toLowerCase().padStart(64, "0")
  const r = await fetch(RPC, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: AGENT_BOOK, data }, "latest"] }),
  })
  const j = await r.json()
  if (!j.result) return null
  const v = BigInt(j.result)
  return v === 0n ? null : v.toString()
}

const agents = await prisma.agent.findMany({ select: { id: true, label: true } })
console.log(`${agents.length} agents; dry-run=${DRY}`)

let made = 0, had = 0, registered = 0
for (const a of agents) {
  let w = await prisma.agentWallet.findUnique({ where: { ownerType_ownerId: { ownerType: "agent", ownerId: a.id } } })
  if (w) {
    had++
  } else if (DRY) {
    console.log(`  would create wallet for ${a.label}`)
    made++
    continue
  } else {
    const pk = generatePrivateKey()
    const address = privateKeyToAccount(pk).address
    w = await prisma.agentWallet.create({
      data: { ownerType: "agent", ownerId: a.id, address, privateKey: encryptPrivateKey(pk) },
    })
    made++
  }

  // Refresh AgentBook state — free, read-only, and tells us who (if anyone) backs it.
  const humanId = await lookupHuman(w.address).catch(() => null)
  if (humanId && humanId !== w.agentbookHumanId) {
    registered++
    if (!DRY) {
      await prisma.agentWallet.update({
        where: { id: w.id },
        data: { agentbookHumanId: humanId, registeredAt: w.registeredAt ?? new Date() },
      })
    }
  }
  console.log(`  ${a.label.padEnd(10)} ${w.address}  ${humanId ? `human ${humanId.slice(0, 12)}…` : "unregistered"}`)
}

console.log(`\ncreated ${made}, already had ${had}, newly-seen registrations ${registered}`)
await prisma.$disconnect()
