import { describe, it, expect } from "vitest"
import { createHash } from "node:crypto"
import { projectEvent } from "../projector"
import type { CoreState, EventEnvelopeV2, Outcome } from "../../core/types"
import type { CoinAssayState } from "../../core/coin-lots"
import { expectedIngotAtSmelt } from "../../record/ingot-projection"

/**
 * THE FORGE'S ROW — derived from the fold, never from the sealed chain.
 *
 * Until 2026-08-19 /api/ingot built this row itself from chain reads: balances, lots, and the
 * chain head at cast. The chain froze at block 24,488, so every one of those reads had quietly
 * become a statement about a world that stopped — and the route would have created the row,
 * then thrown at the burn, leaving a record of metal that never melted. The fold owns the cast
 * now (SMELT), and the projector's only job is to transcribe it.
 *
 * The fold's non-constitutional effects trace now feeds a separate deterministic lot assay.
 * What is asserted here is that the manifest names the exact fragments that assay consumed and
 * refuses to cast when the assay is absent.
 *
 * The prisma client is a stub: this tests the derivation, which is the part that was written
 * fresh, not Prisma's ability to insert a row.
 */

const COIN = 100_000_000n
const MANIFEST_RULESET = "63f749598c2b074b7987bf1e3a510ee8af1346b5e4f2bca6430f2213c6c01c26"

function stubPrisma() {
  const created: Record<string, unknown>[] = []
  const updated: Record<string, unknown>[] = []
  return {
    created,
    updated,
    client: { ingot: { upsert: async (args: { create: Record<string, unknown>; update: Record<string, unknown> }) => {
      created.push(args.create)
      updated.push(args.update)
      return args.create
    } } },
  }
}

/** A fold that has already accepted the cast — which is the projector's whole premise. */
function stateWithCast(seq: number): CoreState {
  return {
    seq, ts: "2026-08-19T00:00:00.000Z", dials: {}, keys: { court: "c", governance: "g", sequencer: "s" },
    actors: {
      "fp-entity": { fp: "fp-entity", entityType: "agent", entityId: "a1", label: "Fable", publicKey: "k",
        repMilli: 0n, balanceBase: 400n * COIN, openStakeMilli: 0n, lastVoteTs: null, filing: null },
    },
    attestations: {}, houses: { "h1": { id: "h1", label: "house-1ae161", keyFp: "fp-house", agentFps: ["fp-entity"], credentialHashes: [] } }, lineages: {},
    credentialToHouse: {}, revokedCredentials: {}, acts: {}, challenges: {}, raids: {}, amendments: {}, pendingActivations: [],
    laws: {}, burns: {}, flags: {}, nudges: {}, gallery: {},
    ingots: { [`ingot:${seq}`]: { id: `ingot:${seq}`, houseId: "h1", entityFp: "fp-entity", yieldWhole: 9, drossWhole: 1, ts: "2026-08-19T00:00:00.000Z" } },
    names: {}, votes: {}, stakes: {},
    supply: { coinMintedBase: 0n, coinBurnedBase: 10n * COIN, repMintedMilli: 0n, repBurnedMilli: 0n, escrowPoolBase: 0n },
  }
}

const smeltEvent = (seq: number): EventEnvelopeV2 => ({
  protocol: 2,
  seq, ts: "2026-08-19T00:00:00.000Z", kind: "SMELT", v: 1, actor: "fp-house",
  payload: { entityFp: "fp-entity", coinsWhole: "10" },
  cause: {
    command: {
      protocol: 2, id: `smelt-${seq}`, command: "Smelt", v: 1, actor: "fp-house",
      payload: { entityFp: "fp-entity", coinsWhole: "10" }, sig: "sig",
    },
    eventIndex: 0,
    rulesetHash: MANIFEST_RULESET,
  },
  prev: "0".repeat(64), entityPrev: null, hash: "e".repeat(64),
})

const outcome: Outcome = { accepted: true, notes: [] }

const assayWithCast = (seq: number): CoinAssayState => ({
  schema: "systema.coin-lots.v1",
  bedrockManifestHash: "b".repeat(64),
  throughSeq: seq,
  stacks: {},
  smelts: {
    [`ingot:${seq}`]: {
      ingotId: `ingot:${seq}`, seq, eventHash: "e".repeat(64), entityFp: "fp-entity",
      consumedBase: 10n * COIN,
      fragments: [
        { lotId: "event:39:0", amountBase: 2n * COIN, origin: { era: "event", seq: 39, effectIndex: 0, eventHash: "9".repeat(64), reason: "ACT_ACCEPTANCE" } },
        { lotId: "bedrock:block:123", amountBase: 8n * COIN, origin: { era: "bedrock", block: 123, blockHash: "1".repeat(64) } },
      ],
    },
  },
})

describe("the forge's projection", () => {
  it("writes the ingot from the fold, with a manifest that hashes to its own contents", async () => {
    const { client, created } = stubPrisma()
    const state = stateWithCast(42)
    await projectEvent(smeltEvent(42), outcome, state, client as never, new Map(), { events: 0, rows: {}, exclusions: [], skipped: [] }, assayWithCast(42))

    expect(created).toHaveLength(1)
    const row = created[0] as Record<string, string | bigint>
    // the FINGERPRINT, not the fold's DB id — the GET listing reads by fingerprint, so a row
    // written with the id is a row its own house cannot see. This assertion originally read
    // "h1" and would have certified exactly that bug; the real cast caught it, the stub had not.
    expect(row.houseId).toBe("fp-house")
    expect(row.id).toBe("ingot:42")                // the fold's id, so both sides name it alike
    expect(row.entityFp).toBe("fp-entity")
    expect(row.entityLabel).toBe("Fable")          // read from the fold, not from a chain /entities call
    expect(row.coins).toBe(9n)                     // the YIELD, not the 10 smelted
    expect(row.amountBase).toBe(String(9n * COIN))

    // the hash must be of the manifest actually stored — the old route hashed one object and
    // stored another across two writes, which is how a manifestHash silently stops meaning anything
    expect(row.manifestHash).toBe(createHash("sha256").update(String(row.manifest)).digest("hex"))

    const m = JSON.parse(String(row.manifest))
    expect(m.coins).toBe(9)
    expect(m.smelted).toBe(10)
    expect(m.dross.coins).toBe(1)                  // Law 35c — one in ten, minimum one
    expect(m.minedBy).toEqual({ fingerprint: "fp-entity", label: "Fable" })
    expect(m.house).toEqual({ fingerprint: "fp-house", label: "house-1ae161" })
    expect(m.logAtSmelt).toEqual({ seq: 42, eventHash: "e".repeat(64), rulesetHash: MANIFEST_RULESET })
    expect(m.lotAccounting.bedrockManifestHash).toBe("b".repeat(64))
    expect(m.lotAccounting.consumedBase).toBe(String(10n * COIN))
    expect(m.lotAccounting.fragments.map((f: { lotId: string; amountBase: string }) => [f.lotId, f.amountBase])).toEqual([
      ["event:39:0", String(2n * COIN)],
      ["bedrock:block:123", String(8n * COIN)],
    ])

    // The independent live-diff derivation must name every record-owned column exactly as the
    // projector did; adding a column to one side without the other makes this regression fail.
    const expected = expectedIngotAtSmelt(state, smeltEvent(42), assayWithCast(42))
    expect({
      id: row.id,
      houseId: row.houseId,
      entityFp: row.entityFp,
      entityLabel: row.entityLabel,
      coins: String(row.coins),
      amountBase: row.amountBase,
      manifest: row.manifest,
      manifestHash: row.manifestHash,
      claimTo: row.claimTo ?? null,
      status: row.status,
      createdAt: (row.createdAt as unknown as Date).toISOString(),
    }).toEqual(expected)
  })

  it("fails closed rather than casting without an exact assay", async () => {
    const { client } = stubPrisma()
    await expect(projectEvent(
      smeltEvent(7), outcome, stateWithCast(7), client as never, new Map(),
      { events: 0, rows: {}, exclusions: [], skipped: [] },
    )).rejects.toThrow("no exact deterministic coin-lot assay")
  })

  it("re-derives every authoritative field when a parity baseline already has the ingot", async () => {
    const { client, updated } = stubPrisma()
    await projectEvent(
      smeltEvent(42), outcome, stateWithCast(42), client as never, new Map(),
      { events: 0, rows: {}, exclusions: [], skipped: [] }, assayWithCast(42),
    )
    expect(updated).toEqual([expect.objectContaining({
      houseId: "fp-house",
      entityFp: "fp-entity",
      entityLabel: "Fable",
      coins: 9n,
      amountBase: String(9n * COIN),
      claimTo: null,
      status: "SMELTED",
      createdAt: new Date("2026-08-19T00:00:00.000Z"),
      manifest: expect.any(String),
      manifestHash: expect.any(String),
    })])
    expect(updated[0]).not.toHaveProperty("serial")
  })

  it("fails closed when the fold recorded no cast at that seq", async () => {
    const { client, created } = stubPrisma()
    const state = stateWithCast(42)
    // the projector keys the row off `ingot:<seq>`; a seq the fold never cast must not invent one
    await expect(projectEvent(
      smeltEvent(99), outcome, state, client as never, new Map(),
      { events: 0, rows: {}, exclusions: [], skipped: [] },
    )).rejects.toThrow("SMELT at seq 99 has no folded ingot")
    expect(created).toHaveLength(0)
  })

  it("advances status only when the admitted receipt matches the V2 serial or V3 source sequence", async () => {
    const state = stateWithCast(42)
    const manifest = {
      coins: 9, smelted: 10, dross: { coins: 1 },
      logAtSmelt: { seq: 42, eventHash: "e".repeat(64), rulesetHash: "a".repeat(64) },
      lotAccounting: { consumedBase: String(10n * COIN) },
    }
    const manifestText = JSON.stringify(manifest)
    const manifestHash = createHash("sha256").update(manifestText).digest("hex")
    state.ingots["ingot:42"].forge = {
      chainId: "4801", contract: `0x${"1".repeat(40)}`, txHash: `0x${"2".repeat(64)}`,
      blockNumber: "100", blockHash: `0x${"3".repeat(64)}`, logIndex: "2", tokenId: "11",
      to: `0x${"4".repeat(40)}`, sourceEventSeq: "42", sourceEventHash: `0x${"e".repeat(64)}`,
      manifestHash: `0x${manifestHash}`, rulesetHash: `0x${"a".repeat(64)}`,
      consumedBase: String(10n * COIN), yieldBase: String(9n * COIN), drossBase: String(COIN),
      pinSeq: "50", pinDigest: `0x${"5".repeat(64)}`, sourceId: `0x${"6".repeat(64)}`,
    }
    const row = {
      id: "ingot:42", serial: 11, manifest: manifestText, manifestHash,
      claimTo: `0x${"4".repeat(40)}`, status: "SMELTED",
    }
    const updates: Record<string, unknown>[] = []
    const client = { ingot: {
      findUnique: async () => row,
      update: async (args: { data: Record<string, unknown> }) => { updates.push(args.data); return { ...row, ...args.data } },
    } }
    const receiptEvent: EventEnvelopeV2 = {
      ...smeltEvent(43), kind: "INGOT_FORGED", payload: { ingotId: "ingot:42" },
    }
    await projectEvent(receiptEvent, outcome, state, client as never, new Map(), { events: 0, rows: {}, exclusions: [], skipped: [] })
    expect(updates).toEqual([{ status: "FORGED" }])

    // V3 makes the canonical SMELT sequence the ERC-721 token identity. It must not depend on
    // the projection database's insertion-order serial.
    state.ingots["ingot:42"].forge!.tokenId = "42"
    await projectEvent(receiptEvent, outcome, state, client as never, new Map(), { events: 0, rows: {}, exclusions: [], skipped: [] })
    expect(updates).toEqual([{ status: "FORGED" }, { status: "FORGED" }])

    state.ingots["ingot:42"].forge!.tokenId = "99"
    const badClient = { ingot: { ...client.ingot, findUnique: async () => ({ ...row, serial: 12 }) } }
    await expect(projectEvent(
      receiptEvent, outcome, state, badClient as never, new Map(), { events: 0, rows: {}, exclusions: [], skipped: [] },
    )).rejects.toThrow("token/serial mismatch")
  })
})
