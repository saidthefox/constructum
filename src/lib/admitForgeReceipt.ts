import type { Address, Hex } from "viem"
import { foldState, submitCommand } from "@/command/door"
import {
  FORGE_CHAIN_ID, FORGE_INGOT_CONTRACT, FORGE_MOLT_CONTRACT, FORGE_RECEIPTS_OPEN,
} from "@/core/forge-receipts"
import { dialBool } from "@/core/dials"
import { fetchFinalizedForgeReceipts, ForgeReceiptMalformedError } from "@/lib/forgeReceipt"
import { crossCheckForgeReceipts, receiptProviderHost } from "@/lib/forgeReceiptCrossCheck"
import { courtFp } from "@/lib/recordRuntime"

const TX_HASH = /^0x[0-9a-fA-F]{64}$/
const ADDRESS = /^0x[0-9a-f]{40}$/

/**
 * `permanent` means the transaction itself can never be admitted as it stands: a malformed
 * receipt, or a fact the reducer refused. The bridge may set such a transaction aside (and keeps
 * offering it) instead of stopping every later receipt behind it. Everything else — RPC trouble,
 * finality, a closed door or dial — is weather and must be retried, never skipped.
 */
export class ForgeReceiptAdmissionError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly permanent = false,
    readonly receipts: AdmittedForgeLog[] = [],
  ) {
    super(message)
    this.name = "ForgeReceiptAdmissionError"
  }
}

export interface AdmittedForgeLog {
  admitted: "INGOT_FORGED" | "INGOT_MELTED"
  logIndex: string
  ingotId: unknown
  seq: number | undefined
  replayed: boolean
}

export function forgeReceiptErrorStatus(error: unknown): number {
  if (error instanceof ForgeReceiptAdmissionError) return error.status
  if (error instanceof ForgeReceiptMalformedError) return 422
  const message = error instanceof Error ? error.message : String(error)
  return /not finalized|not found|could not be found/i.test(message) ? 409 : 502
}

/** The JSON body for a failed admission: the reason, whether it is permanent, and any logs of
 * the same transaction that were admitted before the failure. */
export function forgeReceiptErrorBody(error: unknown) {
  const message = error instanceof Error ? error.message : String(error)
  const permanent = error instanceof ForgeReceiptMalformedError ||
    (error instanceof ForgeReceiptAdmissionError && error.permanent)
  return {
    error: message,
    permanent,
    ...(error instanceof ForgeReceiptAdmissionError && error.receipts.length ? { receipts: error.receipts } : {}),
  }
}

// Refusals that describe this instance rather than the fact: the writer is down or the door
// failed mid-flight. Anything else the door refuses is the reducer speaking about the receipt.
const TRANSIENT_REFUSAL = /^(the command door is closed|v1 command door failed|protocol policy invalid)/

/**
 * Admit every Forge fact in one finalized V2/V3 transaction through the live app process that
 * owns the record writer. The caller contributes only a transaction hash; every admitted field
 * is fetched from the configured chain and decoded against the fixed contract ABI. Each log is
 * submitted in log order under its own `forge-receipt:<chain>:<tx>:<logIndex>` id, so a retry
 * after a partial admission replays what landed and admits the rest.
 */
export async function admitForgeReceipt(txHashInput: unknown) {
  if (typeof txHashInput !== "string" || !TX_HASH.test(txHashInput)) {
    throw new ForgeReceiptAdmissionError("txHash must be a 0x-prefixed 32-byte transaction hash", 400)
  }
  const initial = foldState()
  if (!initial) throw new ForgeReceiptAdmissionError("the command door is closed", 503)
  if (!dialBool(initial.dials, FORGE_RECEIPTS_OPEN)) {
    throw new ForgeReceiptAdmissionError("external forge receipts are not open (dial)", 409)
  }
  const chainId = initial.dials[FORGE_CHAIN_ID]
  const ingotContract = initial.dials[FORGE_INGOT_CONTRACT]
  const moltContract = initial.dials[FORGE_MOLT_CONTRACT]
  if (typeof chainId !== "number" || !Number.isSafeInteger(chainId) || chainId <= 0 ||
      typeof ingotContract !== "string" || !ADDRESS.test(ingotContract) ||
      typeof moltContract !== "string" || !ADDRESS.test(moltContract)) {
    throw new ForgeReceiptAdmissionError("the recorded forge realm is incomplete or malformed", 409)
  }
  const rpcUrl = process.env.FORGE_RPC_URL
  if (!rpcUrl) throw new ForgeReceiptAdmissionError("forge receipt RPC is not configured", 503)
  // Production admits a receipt only when a second, independent provider decodes the same facts.
  const crossCheckUrl = process.env.FORGE_RECEIPT_CROSSCHECK_RPC_URL || ""
  if (!crossCheckUrl && process.env.FORGE_LIFECYCLE_ENVIRONMENT === "prod") {
    throw new ForgeReceiptAdmissionError("the second, independent receipt RPC (FORGE_RECEIPT_CROSSCHECK_RPC_URL) is not configured", 503)
  }
  if (crossCheckUrl) {
    let independent = false
    try { independent = receiptProviderHost(crossCheckUrl) !== receiptProviderHost(rpcUrl) } catch { /* unparsable */ }
    if (!independent) {
      throw new ForgeReceiptAdmissionError("FORGE_RECEIPT_CROSSCHECK_RPC_URL must be a valid URL on a different host from FORGE_RPC_URL", 503)
    }
  }

  const txHash = txHashInput.toLowerCase() as Hex
  const chain = { chainId, ingotContract: ingotContract as Address, moltContract: moltContract as Address }
  const decoded = await crossCheckForgeReceipts(
    [rpcUrl, ...(crossCheckUrl ? [crossCheckUrl] : [])].map(url => () => fetchFinalizedForgeReceipts(txHash, url, chain)),
  )
  const receipts: AdmittedForgeLog[] = []
  for (const fact of decoded) {
    let payload = fact.payload
    if (fact.kind === "INGOT_MELTED") {
      // Fold again for each log: a forge admitted a moment ago in this same transaction is the
      // ingot this melt must resolve to.
      const state = foldState()
      if (!state) throw new ForgeReceiptAdmissionError("the command door is closed", 503, false, receipts)
      const matches = Object.values(state.ingots).filter(ingot =>
        ingot.forge?.chainId === String(chainId) &&
        ingot.forge.contract === ingotContract &&
        ingot.forge.tokenId === payload.tokenId &&
        ingot.forge.sourceId === payload.sourceId &&
        ingot.forge.manifestHash === payload.manifestHash,
      )
      if (matches.length !== 1) {
        throw new ForgeReceiptAdmissionError(
          `melt receipt (log ${fact.logIndex}) resolves to ${matches.length} admitted ingots`, 422, true, receipts)
      }
      payload = { ingotId: matches[0].id, ...payload }
    }
    const id = `forge-receipt:${chainId}:${txHash}:${fact.logIndex}`
    const result = await submitCommand(fact.kind, courtFp(), payload, id)
    if (!result.accepted) {
      const reason = result.reason ?? "forge receipt was refused"
      const transient = TRANSIENT_REFUSAL.test(reason)
      throw new ForgeReceiptAdmissionError(
        `log ${fact.logIndex}: ${reason}`, transient ? 503 : 422, !transient, receipts)
    }
    receipts.push({
      admitted: fact.kind,
      logIndex: String(fact.logIndex),
      ingotId: payload.ingotId,
      seq: result.seq,
      replayed: result.replayed === true,
    })
  }
  const first = receipts[0]
  return {
    // The first log's fields stay at the top level for callers written for one log per
    // transaction; `receipts` names every log admitted.
    admitted: first.admitted,
    txHash,
    ingotId: first.ingotId,
    seq: first.seq,
    replayed: receipts.every(receipt => receipt.replayed),
    receipts,
  }
}
