import { createPublicClient, http, type Address } from "viem"
import { FORGE_CHAIN_ID, FORGE_INGOT_CONTRACT } from "@/core/forge-receipts"
import { probeErc721Receiver, type ReceiverReader } from "@/lib/erc721Receiver"

const ADDRESS = /^0x[0-9a-f]{40}$/
const UNCHECKABLE = "the Forge cannot check this recipient on chain right now; nothing was burned"

export type ForgeRecipientCheck =
  | { ok: true; address: string; kind: "no-code" | "receiver" }
  | { ok: false; status: number; error: string }

/**
 * The claim's recipient is fixed before the coins burn and the Ingot mints with `_safeMint`, so a
 * contract that refuses ERC-721 makes the claim unforgeable for ever (and, before this check, held
 * every later claim's relay behind it). Ask the chain first and burn nothing on any doubt. This
 * is a door check, not a rule: the reducer cannot read the chain, and a replay never re-asks.
 */
export async function checkForgeRecipient(
  dials: Record<string, unknown>,
  claimTo: unknown,
  rpcUrl = process.env.FORGE_RPC_URL,
  reader?: ReceiverReader & { getChainId(): Promise<number> },
): Promise<ForgeRecipientCheck> {
  const address = typeof claimTo === "string" ? claimTo : ""
  if (!ADDRESS.test(address) || /^0x0{40}$/.test(address)) {
    return { ok: false, status: 400, error: "claimTo must be a lowercase nonzero EVM address" }
  }
  const chainId = dials[FORGE_CHAIN_ID]
  const ingot = dials[FORGE_INGOT_CONTRACT]
  if (typeof chainId !== "number" || typeof ingot !== "string" || !ADDRESS.test(ingot) || (!rpcUrl && !reader)) {
    return { ok: false, status: 503, error: UNCHECKABLE }
  }
  try {
    const client = reader ??
      createPublicClient({ transport: http(rpcUrl!, { timeout: 10_000, retryCount: 1 }) }) as unknown as
        ReceiverReader & { getChainId(): Promise<number> }
    if (await client.getChainId() !== chainId) return { ok: false, status: 503, error: UNCHECKABLE }
    const verdict = await probeErc721Receiver(client, ingot as Address, address as Address)
    if (!verdict.accepts) {
      return {
        ok: false, status: 409,
        error: `this address cannot receive an ingot: ${verdict.reason}. Nothing was burned; choose a wallet address instead.`,
      }
    }
    return { ok: true, address, kind: verdict.kind }
  } catch {
    return { ok: false, status: 503, error: UNCHECKABLE }
  }
}
