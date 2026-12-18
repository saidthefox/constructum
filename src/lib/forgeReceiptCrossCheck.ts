import { ForgeReceiptMalformedError, type DecodedForgeReceipt } from "@/lib/forgeReceipt"

/**
 * The receipt door used to believe one RPC provider: a provider that lied could have the court
 * sign a forge or melt the chain does not hold. Production now asks a second, independent
 * provider for the same transaction and admits only what every provider decodes identically,
 * each against its own finalized head.
 *
 * - Any provider that cannot answer (transport, not indexed, not finalized) makes the whole
 *   answer "try again": the caller keeps its cursor.
 * - Every provider calling the transaction malformed for the same reason is a fact about the
 *   transaction (permanent).
 * - Anything else — one provider decoding facts another refuses, or different facts — is a
 *   disagreement. It is never permanent, because the honest provider may be the one that is
 *   behind; the bridge keeps it red until the providers agree.
 */
export class ForgeReceiptDisagreementError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "ForgeReceiptDisagreementError"
  }
}

const canonical = (value: unknown): string => JSON.stringify(value, (_key, item) => {
  if (typeof item === "bigint") return item.toString()
  if (item && typeof item === "object" && !Array.isArray(item)) {
    return Object.fromEntries(Object.entries(item as Record<string, unknown>).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
  }
  return item
})

export async function crossCheckForgeReceipts(
  answers: ReadonlyArray<() => Promise<DecodedForgeReceipt[]>>,
): Promise<DecodedForgeReceipt[]> {
  if (answers.length === 0) throw new Error("no receipt RPC provider is configured")
  const settled = await Promise.allSettled(answers.map(answer => answer()))
  const transient = settled.find(result => result.status === "rejected" && !(result.reason instanceof ForgeReceiptMalformedError))
  if (transient) throw (transient as PromiseRejectedResult).reason
  const refusals = settled.filter((result): result is PromiseRejectedResult => result.status === "rejected")
  if (refusals.length === settled.length) {
    const reasons = new Set(refusals.map(result => (result.reason as Error).message))
    if (reasons.size === 1) throw refusals[0].reason
    throw new ForgeReceiptDisagreementError(`receipt RPC providers refuse the transaction for different reasons: ${[...reasons].join(" | ")}`)
  }
  if (refusals.length > 0) {
    throw new ForgeReceiptDisagreementError(
      `receipt RPC providers disagree: ${refusals.length} of ${settled.length} refuse the transaction (${(refusals[0].reason as Error).message})`,
    )
  }
  const decoded = (settled as PromiseFulfilledResult<DecodedForgeReceipt[]>[]).map(result => result.value)
  const first = canonical(decoded[0])
  if (decoded.some(answer => canonical(answer) !== first)) {
    throw new ForgeReceiptDisagreementError("receipt RPC providers decode different Forge facts for the transaction")
  }
  return decoded[0]
}

/** Two providers are independent only if they are different hosts. */
export function receiptProviderHost(url: string): string {
  return new URL(url).hostname.toLowerCase()
}
