import { describe, expect, it } from "vitest"
import { encodeAbiParameters, encodeEventTopics, parseAbi, parseAbiParameters, type Address, type Hex } from "viem"
import { decodeForgeReceipts, ForgeReceiptMalformedError, type ForgeChainConfig } from "./forgeReceipt"

const INGOT = `0x${"1".repeat(40)}` as Address
const MOLT = `0x${"2".repeat(40)}` as Address
const TO = `0x${"3".repeat(40)}` as Address
const H = (digit: string) => `0x${digit.repeat(64)}` as Hex
const config: ForgeChainConfig = { chainId: 4801, ingotContract: INGOT, moltContract: MOLT }
const ingotAbi = parseAbi([
  "event Smelted(uint256 indexed tokenId, bytes32 indexed sourceId, address indexed to, uint64 eventSeq, bytes32 eventHash, bytes32 manifestHash, bytes32 rulesetHash, uint128 consumedBase, uint128 yieldBase, uint128 drossBase, uint64 pinSeq, bytes32 pinDigest)",
  "event Melted(uint256 indexed tokenId, bytes32 indexed sourceId, address indexed by, uint128 yieldBase, bytes32 manifestHash)",
])
const moltAbi = parseAbi([
  "event Poured(uint256 indexed ingotId, bytes32 indexed sourceId, address indexed to, uint128 yieldBase, uint256 amount, bytes32 manifestHash)",
])

function receipt(logs: object[], blockNumber = 90n) {
  return { status: "success", transactionHash: H("a"), blockNumber, blockHash: H("b"), logs } as never
}

function smeltedLog(tokenId = 11n, logIndex = 2) {
  return {
    address: INGOT, logIndex,
    topics: encodeEventTopics({ abi: ingotAbi, eventName: "Smelted", args: { tokenId, sourceId: H("f"), to: TO } }),
    data: encodeAbiParameters(
      parseAbiParameters("uint64, bytes32, bytes32, bytes32, uint128, uint128, uint128, uint64, bytes32"),
      [tokenId + 70n, H("4"), H("5"), H("6"), 200_000_000n, 100_000_000n, 100_000_000n, 81n, H("7")],
    ),
  }
}

// IngotV3.melt calls MOLT.pourOnMelt before it emits Melted, so Poured comes first in the receipt.
function meltLogs(overrides: { amount?: bigint; pouredSource?: Hex; tokenId?: bigint; first?: number; by?: Address } = {}) {
  const source = H("f"), manifest = H("5"), yieldBase = 100_000_000n
  const tokenId = overrides.tokenId ?? 11n, first = overrides.first ?? 3, by = overrides.by ?? TO
  return [{
    address: MOLT, logIndex: first,
    topics: encodeEventTopics({ abi: moltAbi, eventName: "Poured", args: { ingotId: tokenId, sourceId: overrides.pouredSource ?? source, to: by } }),
    data: encodeAbiParameters(parseAbiParameters("uint128, uint256, bytes32"), [yieldBase, overrides.amount ?? 1_000_000_000_000_000_000n, manifest]),
  }, {
    address: INGOT, logIndex: first + 1,
    topics: encodeEventTopics({ abi: ingotAbi, eventName: "Melted", args: { tokenId, sourceId: source, by } }),
    data: encodeAbiParameters(parseAbiParameters("uint128, bytes32"), [yieldBase, manifest]),
  }]
}

describe("fixed-ABI forge receipt decoder", () => {
  it("extracts only the canonical Smelted fact", () => {
    const result = decodeForgeReceipts(receipt([smeltedLog()]), 100n, config)
    expect(result).toEqual([{ kind: "INGOT_FORGED", logIndex: 2, payload: expect.objectContaining({
      ingotId: "ingot:81", chainId: "4801", contract: INGOT, tokenId: "11",
      sourceId: H("f"), logIndex: "2", consumedBase: "200000000",
    }) }])
  })

  it("rejects non-final and empty receipts, and says which refusals are about the transaction", () => {
    expect(() => decodeForgeReceipts(receipt([smeltedLog()], 101n), 100n, config)).toThrow("not finalized")
    let notFinal: unknown
    try { decodeForgeReceipts(receipt([smeltedLog()], 101n), 100n, config) } catch (error) { notFinal = error }
    expect(notFinal).not.toBeInstanceOf(ForgeReceiptMalformedError)
    expect(() => decodeForgeReceipts(receipt([]), 100n, config)).toThrow(ForgeReceiptMalformedError)
    expect(() => decodeForgeReceipts(receipt([]), 100n, config)).toThrow("no v2")
  })

  it("decodes every forge in a batched transaction, each under its own log index", () => {
    const result = decodeForgeReceipts(receipt([smeltedLog(12n, 9), smeltedLog(11n, 2)]), 100n, config)
    expect(result.map(fact => [fact.kind, fact.logIndex, fact.payload.tokenId, fact.payload.ingotId])).toEqual([
      ["INGOT_FORGED", 2, "11", "ingot:81"],
      ["INGOT_FORGED", 9, "12", "ingot:82"],
    ])
  })

  it("requires matching Melted and Poured logs from the configured pair", () => {
    const result = decodeForgeReceipts(receipt(meltLogs()), 100n, config)
    expect(result).toEqual([{ kind: "INGOT_MELTED", logIndex: 4, payload: expect.objectContaining({
      tokenId: "11", sourceId: H("f"), ingotLogIndex: "4", moltLogIndex: "3",
      moltAmount: "1000000000000000000",
    }) }])
    expect(() => decodeForgeReceipts(receipt(meltLogs().slice(1)), 100n, config)).toThrow("incomplete")
    expect(() => decodeForgeReceipts(receipt(meltLogs().slice(0, 1)), 100n, config)).toThrow("incomplete")
    expect(() => decodeForgeReceipts(receipt(meltLogs({ pouredSource: H("e") })), 100n, config)).toThrow("disagree")
    expect(() => decodeForgeReceipts(receipt(meltLogs({ pouredSource: H("e") })), 100n, config)).toThrow(ForgeReceiptMalformedError)
  })

  it("pairs each melt with its own pour when one transaction melts two owners' ingots", () => {
    const other = `0x${"4".repeat(40)}` as Address
    const logs = [...meltLogs({ tokenId: 11n, first: 3 }), ...meltLogs({ tokenId: 12n, first: 7, by: other, amount: 5n })]
    const result = decodeForgeReceipts(receipt([logs[2], logs[0], logs[3], logs[1]]), 100n, config)
    expect(result.map(fact => [fact.payload.tokenId, fact.payload.ingotLogIndex, fact.payload.moltLogIndex, fact.payload.by, fact.payload.moltAmount]))
      .toEqual([
        ["11", "4", "3", TO, "1000000000000000000"],
        ["12", "8", "7", other, "5"],
      ])
  })

  it("orders a forge before a melt of the same token in one transaction", () => {
    const result = decodeForgeReceipts(receipt([...meltLogs({ first: 5 }), smeltedLog(11n, 2)]), 100n, config)
    expect(result.map(fact => [fact.kind, fact.logIndex])).toEqual([["INGOT_FORGED", 2], ["INGOT_MELTED", 6]])
  })
})
