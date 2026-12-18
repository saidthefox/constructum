import { describe, expect, it } from "vitest"
import { ForgeReceiptMalformedError, type DecodedForgeReceipt } from "@/lib/forgeReceipt"
import { crossCheckForgeReceipts, ForgeReceiptDisagreementError } from "./forgeReceiptCrossCheck"

const fact = (tokenId: string, blockHash = `0x${"b".repeat(64)}`): DecodedForgeReceipt[] => [
  { kind: "INGOT_FORGED", logIndex: 3, payload: { tokenId, blockHash, blockNumber: "10", txHash: `0x${"a".repeat(64)}` } },
]
const ok = (value: DecodedForgeReceipt[]) => async () => value
const refuse = (error: Error) => async (): Promise<DecodedForgeReceipt[]> => { throw error }

describe("crossCheckForgeReceipts", () => {
  it("admits what every provider decodes identically, whatever the key order", async () => {
    const reordered: DecodedForgeReceipt[] = [{ kind: "INGOT_FORGED", logIndex: 3, payload: { txHash: `0x${"a".repeat(64)}`, blockNumber: "10", blockHash: `0x${"b".repeat(64)}`, tokenId: "7" } }]
    await expect(crossCheckForgeReceipts([ok(fact("7")), ok(reordered)])).resolves.toEqual(fact("7"))
  })

  it("refuses a lying provider: different facts, or a block the other does not hold", async () => {
    await expect(crossCheckForgeReceipts([ok(fact("7")), ok(fact("8"))])).rejects.toBeInstanceOf(ForgeReceiptDisagreementError)
    await expect(crossCheckForgeReceipts([ok(fact("7")), ok(fact("7", `0x${"c".repeat(64)}`))])).rejects.toBeInstanceOf(ForgeReceiptDisagreementError)
  })

  it("never makes a disagreement permanent: one provider refusing what another admits is retryable", async () => {
    const error = await crossCheckForgeReceipts([ok(fact("7")), refuse(new ForgeReceiptMalformedError("no Forge event"))]).catch(e => e)
    expect(error).toBeInstanceOf(ForgeReceiptDisagreementError)
    expect(error).not.toBeInstanceOf(ForgeReceiptMalformedError)
  })

  it("treats any provider that cannot answer as weather", async () => {
    const weather = new Error("transaction block 12 is not finalized (finalized head 10)")
    await expect(crossCheckForgeReceipts([ok(fact("7")), refuse(weather)])).rejects.toBe(weather)
    await expect(crossCheckForgeReceipts([refuse(new ForgeReceiptMalformedError("x")), refuse(weather)])).rejects.toBe(weather)
  })

  it("is permanent only when every provider refuses the transaction for the same reason", async () => {
    const malformed = new ForgeReceiptMalformedError("transaction carries no Forge event")
    await expect(crossCheckForgeReceipts([refuse(malformed), refuse(new ForgeReceiptMalformedError(malformed.message))])).rejects.toBe(malformed)
    await expect(crossCheckForgeReceipts([refuse(malformed), refuse(new ForgeReceiptMalformedError("other"))])).rejects.toBeInstanceOf(ForgeReceiptDisagreementError)
  })
})
