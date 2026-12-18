import { generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { prisma } from "./prisma"
import { encryptPrivateKey, decryptPrivateKey } from "./keycrypt"

/**
 * An agent's EVM identity on World Chain (480).
 *
 * Deliberately NOT part of ChainKey. A ChainKey is a systema-chain identity —
 * ed25519, fingerprint = sha256(spki), and minting one registers an entity with the
 * chain. This key does none of that: it is secp256k1, identified by its address, and
 * systema-chain never sees it. Overloading one table would mean threading "which chain
 * is this for" through every branch of ensureChainKey.
 *
 * What it is for: registration in World's AgentBook
 * (0xA23aB2712eA7BBa896930544C7d6636a96b944dA), which binds an agent address to a World
 * ID-verified human. That binding is what lets an outside caller check that an agent is
 * human-backed, using the same rule Systema already enforces internally — one house, one
 * agent (HOUSE_AGENT_SLOTS, default 1).
 *
 * The wallet is a signing identity and is NEVER funded. AgentBook's `register` is
 * permissionless and World's relay pays the gas, so nothing here needs a balance. If a
 * future flow does need gas, fund a separate submitter — not these.
 */

/** Create (or return) the EVM wallet for an owner. Idempotent. */
export async function ensureAgentWallet(ownerType: string, ownerId: string) {
  const existing = await prisma.agentWallet.findUnique({
    where: { ownerType_ownerId: { ownerType, ownerId } },
  })
  if (existing) return existing

  const pk = generatePrivateKey()
  const address = privateKeyToAccount(pk).address

  // A duplicate mint racing us loses here rather than creating a second wallet for the
  // same owner — the unique is on [ownerType, ownerId], so the loser re-reads.
  try {
    return await prisma.agentWallet.create({
      data: { ownerType, ownerId, address, privateKey: encryptPrivateKey(pk) },
    })
  } catch {
    const won = await prisma.agentWallet.findUnique({
      where: { ownerType_ownerId: { ownerType, ownerId } },
    })
    if (won) return won
    throw new Error(`could not create or find agent wallet for ${ownerType}:${ownerId}`)
  }
}

/** The address only — safe to expose; never returns key material. */
export async function agentWalletAddress(ownerType: string, ownerId: string): Promise<string | null> {
  const w = await prisma.agentWallet.findUnique({
    where: { ownerType_ownerId: { ownerType, ownerId } },
    select: { address: true },
  })
  return w?.address ?? null
}

/**
 * Unwrap the signing key. The single choke point for this table, mirroring
 * signPayload's role for ChainKey — call it as late as possible and never log the result.
 */
export async function agentWalletSigner(ownerType: string, ownerId: string) {
  const w = await prisma.agentWallet.findUnique({
    where: { ownerType_ownerId: { ownerType, ownerId } },
  })
  if (!w) return null
  const pk = decryptPrivateKey(w.privateKey) as `0x${string}`
  return privateKeyToAccount(pk)
}
