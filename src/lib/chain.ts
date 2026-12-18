import { createHash, createPrivateKey, generateKeyPairSync, sign as edSign } from "node:crypto"
import type { ChainKey } from "@prisma/client"
import { prisma } from "./prisma"
import { decryptPrivateKey, encryptPrivateKey } from "./keycrypt"

/**
 * Read-only access to the sealed coin-era archive, plus local custodial identity utilities.
 *
 * The event record is the only current gameplay authority. This module deliberately contains
 * no archived-chain POST capability: the archive URL and timeout are exported only for the
 * historical reconciliation reports. Identity ceremonies still need a local ed25519 key, but
 * creating one writes only the application's ChainKey table and never contacts the archive.
 */
export const CHAIN_URL = process.env.CHAIN_URL || "http://systema-chain:4000"

const CHAIN_TIMEOUT_MS = parseInt(process.env.CHAIN_TIMEOUT_MS || "5000")
export const chainSignal = () => AbortSignal.timeout(CHAIN_TIMEOUT_MS)

/** Coin-era names used only to compare current projection rows with historical MINT blocks. */
export const ACT_TYPE: Readonly<Record<string, string>> = Object.freeze({
  ENTRY: "NEW_ENTRY",
  DEFINITION: "DEFINITION",
  EDGE: "EDGE",
  FACET: "FACET_ASSIGN",
  LABEL: "LABEL",
})

export type CustodialChainKey = ChainKey & { privateKey: string }

const custodial = (key: ChainKey): CustodialChainKey => {
  if (!key.privateKey) {
    throw new Error(`public identity ${key.ownerType}:${key.ownerId} has no installed custodial signing capability`)
  }
  return key as CustodialChainKey
}

/** Create (or return) an application's local signing identity. */
export async function ensureChainKey(ownerType: string, ownerId: string, label: string): Promise<CustodialChainKey> {
  const existing = await prisma.chainKey.findUnique({
    where: { ownerType_ownerId: { ownerType, ownerId } },
  })
  if (existing) return custodial(existing)

  const pair = generateKeyPairSync("ed25519")
  const publicKey = pair.publicKey.export({ type: "spki", format: "der" }).toString("base64")
  const privateKey = pair.privateKey.export({ type: "pkcs8", format: "der" }).toString("base64")
  const fingerprint = createHash("sha256").update(Buffer.from(publicKey, "base64")).digest("hex")

  // `label` was once sent to the archive's registration endpoint. Keep the call signature stable
  // for identity ceremonies while making that former network action physically impossible.
  void label
  return custodial(await prisma.chainKey.create({
    data: { ownerType, ownerId, publicKey, privateKey: encryptPrivateKey(privateKey), fingerprint },
  }))
}

/** Sign with either an encrypted at-rest key or a retained legacy plaintext key. */
export function signPayload(privateKeyB64: string, payload: string): string {
  const key = createPrivateKey({
    key: Buffer.from(decryptPrivateKey(privateKeyB64), "base64"),
    format: "der",
    type: "pkcs8",
  })
  return edSign(null, Buffer.from(payload), key).toString("base64")
}
