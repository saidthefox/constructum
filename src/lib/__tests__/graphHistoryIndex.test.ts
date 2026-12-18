import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { AnyEventEnvelope, CoreState } from "../../core/types"

const harness = vi.hoisted(() => ({
  state: vi.fn(),
  events: vi.fn(),
  genesis: vi.fn(),
  replay: vi.fn(),
}))
vi.mock("@/lib/recordRuntime", () => ({
  commandState: () => harness.state(),
  commandEvents: () => harness.events(),
  commandGenesisState: () => harness.genesis(),
}))
vi.mock("@/lib/prisma", () => ({
  prisma: {
    entry: { findMany: async () => [{ id: "e1", canonicalName: "signal", createdAt: new Date("2026-08-01T00:00:00Z"), status: "ACCEPTED", facets: [] }] },
    definition: { findMany: async () => [] },
    edge: { findMany: async () => [] },
  },
}))
vi.mock("@/verifier/mixed-record", () => ({ replayMixedRecord: (...args: unknown[]) => harness.replay(...args) }))

import { acceptedAt } from "@/lib/historicalGraph"
import {
  HISTORY_CUT_EVERY,
  historyIndex,
  installGraphHistoryCheckpoint,
  loadGraphHistoryCheckpoint,
  observeGraphHistoryState,
  replayGraphHistory,
  resetGraphHistoryIndex,
  selfCheckGraphHistory,
  writeGraphHistoryCheckpoint,
} from "../graphHistoryIndex"

const stateAt = (seq: number, acts: Record<string, { kind: string; status: string }>): CoreState =>
  ({ seq, ts: new Date(Date.UTC(2026, 7, 16, 0, seq)).toISOString(), acts } as unknown as CoreState)

const head = (seq: number) => ({ seq, hash: "a".repeat(64), ts: stateAt(seq, {}).ts })

let dir: string
beforeEach(() => {
  resetGraphHistoryIndex()
  dir = mkdtempSync(join(tmpdir(), "graph-history-"))
  harness.state.mockReset()
  harness.events.mockReset()
  harness.genesis.mockReset()
  harness.replay.mockReset()
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe("fold-riding history cuts", () => {
  it("captures a cut only at every hundredth event and assigns bit positions once", () => {
    installGraphHistoryCheckpoint({ head: head(0), roster: [], recordCuts: [], archive: null })
    observeGraphHistoryState(stateAt(0, { e1: { kind: "ENTRY", status: "PROVISIONAL" } }))
    observeGraphHistoryState(stateAt(57, { e1: { kind: "ENTRY", status: "ACCEPTED" } }))
    observeGraphHistoryState(stateAt(HISTORY_CUT_EVERY, {
      e1: { kind: "ENTRY", status: "ACCEPTED" },
      d1: { kind: "DEFINITION", status: "PROVISIONAL" },
      x1: { kind: "LABEL", status: "ACCEPTED" },
    }))
    observeGraphHistoryState(stateAt(2 * HISTORY_CUT_EVERY, {
      d1: { kind: "DEFINITION", status: "ACCEPTED" },
      e1: { kind: "ENTRY", status: "REJECTED" },
      g1: { kind: "EDGE", status: "ACCEPTED" },
    }))
    writeGraphHistoryCheckpoint(join(dir, "h.json"), head(2 * HISTORY_CUT_EVERY))
    const loaded = loadGraphHistoryCheckpoint(join(dir, "h.json"))!
    expect(loaded.recordCuts.map(cut => cut.seq)).toEqual([0, HISTORY_CUT_EVERY, 2 * HISTORY_CUT_EVERY])
    // Roster order is first appearance; labels are not graph acts; positions never move.
    expect(loaded.roster).toEqual([{ id: "e1", kind: "ENTRY" }, { id: "d1", kind: "DEFINITION" }, { id: "g1", kind: "EDGE" }])
    const [c0, c1, c2] = loaded.recordCuts
    expect(acceptedAt(c0, 0)).toBe(false)
    expect(acceptedAt(c1, 0)).toBe(true)
    expect(acceptedAt(c1, 1)).toBe(false)
    expect(acceptedAt(c2, 0)).toBe(false)
    expect(acceptedAt(c2, 1)).toBe(true)
    expect(acceptedAt(c2, 2)).toBe(true)
    // An older cut has no bit for a younger act, which reads as not yet accepted.
    expect(acceptedAt(c0, 2)).toBe(false)
  })

  it("refuses a checkpoint whose cuts run past its head, and a tampered one", () => {
    installGraphHistoryCheckpoint({ head: head(0), roster: [], recordCuts: [], archive: null })
    observeGraphHistoryState(stateAt(HISTORY_CUT_EVERY, { e1: { kind: "ENTRY", status: "ACCEPTED" } }))
    expect(() => writeGraphHistoryCheckpoint(join(dir, "h.json"), head(HISTORY_CUT_EVERY - 1))).toThrow(/checkpoint head/)
    writeGraphHistoryCheckpoint(join(dir, "h.json"), head(HISTORY_CUT_EVERY))
    const tampered = JSON.parse(readFileSync(join(dir, "h.json"), "utf8"))
    tampered.roster.push({ id: "smuggled", kind: "ENTRY" })
    writeFileSync(join(dir, "h.json"), `${JSON.stringify(tampered)}\n`)
    expect(() => loadGraphHistoryCheckpoint(join(dir, "h.json"))).toThrow(/hash mismatch/)
    expect(loadGraphHistoryCheckpoint(join(dir, "absent.json"))).toBeNull()
  })

  it("serves seeded cuts without replaying, with archive cuts first and the live head", async () => {
    const roster = [{ id: "e1", kind: "ENTRY" as const }]
    installGraphHistoryCheckpoint({
      head: head(HISTORY_CUT_EVERY),
      roster,
      recordCuts: [
        { seq: 0, ts: stateAt(0, {}).ts, accepted: Buffer.from([0]), provisional: Buffer.from([1]), era: "record", certainty: "canonical" },
        { seq: HISTORY_CUT_EVERY, ts: stateAt(HISTORY_CUT_EVERY, {}).ts, accepted: Buffer.from([1]), provisional: Buffer.from([0]), era: "record", certainty: "canonical" },
      ],
      archive: { seam: { block: 3, hash: "b".repeat(64), ts: "2026-08-01T00:00:00.000Z" }, cuts: [
        { seq: -1, ts: "2026-07-01T00:00:00.000Z", accepted: Buffer.from([0]), era: "founding", certainty: "reconstructed" },
      ] },
    })
    harness.state.mockReturnValue(stateAt(HISTORY_CUT_EVERY + 7, { e1: { kind: "ENTRY", status: "ACCEPTED", filedSeq: 3 } as never }))
    const index = await historyIndex()
    expect(harness.replay).not.toHaveBeenCalled()
    expect(index.cuts.map(cut => cut.era)).toEqual(["founding", "record", "record"])
    expect(index.headSeq).toBe(HISTORY_CUT_EVERY)
    expect(index.entryBit.get("e1")).toBe(0)
    expect(index.archiveAvailable).toBe(true)
    expect(index.entries).toHaveLength(1)
  })

  it("adopts a fresh fold when the ridden cuts disagree, and reports agreement otherwise", async () => {
    installGraphHistoryCheckpoint({ head: head(0), roster: [], recordCuts: [], archive: null })
    observeGraphHistoryState(stateAt(0, { e1: { kind: "ENTRY", status: "PROVISIONAL" } }))
    observeGraphHistoryState(stateAt(HISTORY_CUT_EVERY, { e1: { kind: "ENTRY", status: "ACCEPTED" } }))
    const agree = await selfCheckGraphHistory({
      headSeq: HISTORY_CUT_EVERY, stateHash: "x",
      roster: [{ id: "e1", kind: "ENTRY" }],
      recordCuts: [
        { seq: 0, ts: stateAt(0, {}).ts, accepted: Buffer.from([0]), provisional: Buffer.from([1]) },
        { seq: HISTORY_CUT_EVERY, ts: stateAt(HISTORY_CUT_EVERY, {}).ts, accepted: Buffer.from([1]), provisional: Buffer.from([0]) },
      ],
    })
    expect(agree.ok).toBe(true)
    const disagree = await selfCheckGraphHistory({
      headSeq: HISTORY_CUT_EVERY, stateHash: "x",
      roster: [{ id: "e1", kind: "ENTRY" }],
      recordCuts: [
        { seq: 0, ts: stateAt(0, {}).ts, accepted: Buffer.from([1]), provisional: Buffer.from([0]) },
        { seq: HISTORY_CUT_EVERY, ts: stateAt(HISTORY_CUT_EVERY, {}).ts, accepted: Buffer.from([1]), provisional: Buffer.from([0]) },
      ],
    })
    expect(disagree.ok).toBe(false)
    expect(disagree.detail).toMatch(/disagree/)
    harness.state.mockReturnValue(stateAt(HISTORY_CUT_EVERY, { e1: { kind: "ENTRY", status: "ACCEPTED", filedSeq: 0 } as never }))
    const index = await historyIndex()
    expect(acceptedAt(index.cuts[0], 0)).toBe(true)
  })

  it("rebuilds from a replay with the same cut rule when nothing is persisted", async () => {
    const events = [{ seq: 0, hash: "0".repeat(64) }, { seq: HISTORY_CUT_EVERY, hash: "1".repeat(64) }] as unknown as AnyEventEnvelope[]
    harness.replay.mockImplementation(async (_events: unknown, options: {
      onGenesis?: (state: CoreState) => void
      onFact?: (step: { event: AnyEventEnvelope; outcome: unknown; state: CoreState }) => Promise<void>
    }) => {
      options.onGenesis?.(stateAt(0, { e1: { kind: "ENTRY", status: "PROVISIONAL" } }))
      for (let seq = 1; seq <= HISTORY_CUT_EVERY; seq++) {
        await options.onFact?.({ event: { seq } as AnyEventEnvelope, outcome: {}, state: stateAt(seq, { e1: { kind: "ENTRY", status: seq === HISTORY_CUT_EVERY ? "ACCEPTED" : "PROVISIONAL" } }) })
      }
      return { state: stateAt(HISTORY_CUT_EVERY, {}) }
    })
    const replayed = await replayGraphHistory(events, {} as CoreState, "/sealed/rulesets")
    expect(replayed.recordCuts.map(cut => cut.seq)).toEqual([0, HISTORY_CUT_EVERY])
    expect(acceptedAt(replayed.recordCuts[1], 0)).toBe(true)
    expect(replayed.headSeq).toBe(HISTORY_CUT_EVERY)
  })
})
