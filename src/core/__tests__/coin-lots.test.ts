import { describe, expect, it } from "vitest"
import {
  applyCoinEffects,
  archiveAmountBase,
  assayBalance,
  consumeLotsLifo,
  initCoinAssay,
  replayArchiveLots,
  type ArchiveBlock,
  type BedrockManifest,
  type MutableLot,
} from "../coin-lots"

const block = (idx: number, amount: number, hash = String(idx).padStart(64, "0")): ArchiveBlock => ({
  idx,
  ts: `2026-01-01T00:00:${String(idx % 60).padStart(2, "0")}.000Z`,
  block_type: amount < 0 ? "SPEND" : "MINT",
  act_type: "TEST",
  act_id: `act-${idx}`,
  act_hash: "a".repeat(64),
  fingerprint: "fp",
  amount,
  prev_hash: "b".repeat(64),
  hash,
  entity_prev_hash: null,
})

const manifest = (): BedrockManifest => ({
  schema: "systema.bedrock-provenance.v1",
  rule: {
    lotCreation: "every positive archive block prints one lot",
    consumption: "LIFO",
    legacyAmountScale: { beforeBlock: 503, multiplier: "100000000" },
  },
  source: {
    archive: { verify: { valid: true, height: 2, entities: 1 }, terminus: { block: 2, hash: "2".repeat(64), ts: "2026-01-01T00:00:02.000Z" } },
    genesisSnapshot: { ts: "2026-01-01T00:00:03.000Z", bytes: 1, sha256: "3".repeat(64), stateHash: "4".repeat(64) },
    eventGenesis: { seq: 0, hash: "5".repeat(64), ts: "2026-01-01T00:00:04.000Z" },
  },
  seam: {
    archiveThrough: { block: 2, hash: "2".repeat(64), ts: "2026-01-01T00:00:02.000Z" },
    nextArchiveBlock: null,
    statement: "test seam",
  },
  entities: [{
    fingerprint: "fp",
    label: "test",
    entityType: "agent",
    importedGenesisBalanceBase: "7",
    terminalMiniChainHead: { block: 2, hash: "2".repeat(64), ts: "2026-01-01T00:00:02.000Z" },
    lots: [{
      id: "bedrock:block:2", block: 2, blockHash: "2".repeat(64), ts: "2026-01-01T00:00:02.000Z",
      actType: "TEST", actId: "act-2", actHash: "a".repeat(64), printedBase: "10", remainingBase: "7",
    }],
  }],
  reconciliation: { entityCount: 1, lotCount: 1, archiveLotsBalanceBase: "7", importedGenesisBalanceBase: "7", deltaBase: "0" },
})

describe("bedrock lot reconstruction", () => {
  it("applies the legacy whole-coin scale only before block 503", () => {
    expect(archiveAmountBase(block(502, 2))).toBe(200_000_000n)
    expect(archiveAmountBase(block(503, 2))).toBe(2n)
  })

  it("replays Amendment 9 strictly LIFO and keeps partial lots", () => {
    const lots = replayArchiveLots([block(503, 5), block(504, 7), block(505, -9)], 505)
    expect(lots.map(lot => [lot.id, lot.remainingBase])).toEqual([["bedrock:block:503", "3"]])
  })

  it("fails closed on archive underflow", () => {
    expect(() => replayArchiveLots([block(503, -1)], 503)).toThrow("underflow")
  })
})

describe("event-era lot assay", () => {
  it("prints deterministic event lots and records exact SMELT fragments newest-first", () => {
    const assay = initCoinAssay(manifest(), "f".repeat(64))
    applyCoinEffects(assay, { seq: 1, hash: "6".repeat(64) }, [
      { t: "rep" },
      { t: "coin-credit", fp: "fp", amountBase: 5n, reason: "REWARD" },
      { t: "coin-debit", fp: "fp", amountBase: 9n, reason: "SMELT", ref: "ingot:1" },
    ])
    expect(assayBalance(assay, "fp")).toBe(3n)
    expect(assay.smelts["ingot:1"].fragments.map(fragment => [fragment.lotId, fragment.amountBase])).toEqual([
      ["event:1:0", 5n],
      ["bedrock:block:2", 4n],
    ])
  })

  it("consumes a partial lot without losing its origin", () => {
    const stack: MutableLot[] = [{
      id: "event:7:0", printedBase: 10n, remainingBase: 10n,
      origin: { era: "event", seq: 7, effectIndex: 0, eventHash: "7".repeat(64), reason: "TEST" },
    }]
    const fragments = consumeLotsLifo(stack, 4n)
    expect(fragments[0].origin.era).toBe("event")
    expect(stack[0].remainingBase).toBe(6n)
  })
})
