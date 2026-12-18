import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { AnyEventEnvelope, CoreState, Outcome } from "../../core/types"

const replay = vi.hoisted(() => vi.fn())
vi.mock("../../verifier/mixed-record", () => ({
  replayMixedRecord: (...args: unknown[]) => replay(...args),
}))

import {
  CanonicalJudgmentProjection,
  cachedCanonicalJudgmentProjection,
  clearCanonicalJudgmentReplayCache,
  loadJudgmentProjectionCheckpoint,
  replayCanonicalJudgments,
  seedCanonicalJudgmentReplay,
  writeJudgmentProjectionCheckpoint,
} from "../judgment-projection"

const genesis = {
  seq: 0, ts: "2026-08-16T00:00:00.000Z", kind: "GENESIS", actor: "sequencer", payload: {}, hash: "0".repeat(64),
} as unknown as AnyEventEnvelope
const cast = {
  seq: 1, ts: "2026-08-17T00:00:00.000Z", kind: "VOTE_CAST", actor: "fp-a",
  payload: { targetType: "EDGE", targetId: "edge-1", vote: "ADVANCE", stakeMilli: "1000", reasoning: "recorded" },
  prev: genesis.hash, hash: "1".repeat(64),
} as unknown as AnyEventEnvelope
const settle = {
  seq: 2, ts: "2026-08-17T01:00:00.000Z", kind: "VOTE_CAST", actor: "fp-b",
  payload: { targetType: "EDGE", targetId: "edge-1", vote: "ADVANCE", stakeMilli: "2000", reasoning: "agreed" },
  prev: cast.hash, hash: "2".repeat(64),
} as unknown as AnyEventEnvelope
const settlement: Outcome = {
  accepted: true, notes: [],
  fx: [
    { t: "vote", targetType: "EDGE", targetId: "edge-1", fp: "fp-a", payoutMilli: 1500n, stakeMilli: 1000n },
    { t: "vote", targetType: "EDGE", targetId: "edge-1", fp: "fp-b", payoutMilli: 1000n, stakeMilli: 2000n },
  ] as Outcome["fx"],
}
const snapshot = { votes: { "ENTRY:retained": { "fp-z": { dir: "STRIKE", stakeMilli: 1000n } } } } as unknown as CoreState

function ridden(): CanonicalJudgmentProjection {
  const projection = new CanonicalJudgmentProjection(snapshot)
  projection.observe(cast, { accepted: true, notes: [] })
  projection.observe(settle, settlement)
  return projection
}

let dir: string
beforeEach(() => {
  clearCanonicalJudgmentReplayCache()
  replay.mockReset().mockResolvedValue({})
  dir = mkdtempSync(join(tmpdir(), "judgment-checkpoint-"))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe("judgment projection checkpoint", () => {
  it("round-trips every position, including dates, payouts and the genesis-retained flag", () => {
    const before = ridden()
    const after = CanonicalJudgmentProjection.fromWire(JSON.parse(JSON.stringify(before.toWire())))
    expect(after.all()).toEqual(before.all())
    expect(after.get("fp-a", "EDGE", "edge-1")).toMatchObject({ status: "SETTLED", payout: 1.5, settledAt: new Date(settle.ts) })
    expect(after.get("fp-z", "ENTRY", "retained")).toMatchObject({ retainedAtGenesis: true, status: "OPEN" })
  })

  it("writes and loads a head-bound checkpoint, and refuses a tampered or torn one", () => {
    const path = join(dir, "judgment.json")
    writeJudgmentProjectionCheckpoint(path, ridden(), settle)
    const loaded = loadJudgmentProjectionCheckpoint(path)
    expect(loaded?.head).toEqual({ seq: 2, hash: settle.hash, ts: settle.ts })
    expect(loaded?.projection.all()).toEqual(ridden().all())

    const tampered = JSON.parse(readFileSync(path, "utf8"))
    tampered.projection.positions[0].payout = 999
    writeFileSync(path, `${JSON.stringify(tampered)}\n`)
    expect(() => loadJudgmentProjectionCheckpoint(path)).toThrow(/hash mismatch/)

    writeFileSync(path, readFileSync(path, "utf8").slice(0, -1))
    expect(() => loadJudgmentProjectionCheckpoint(path)).toThrow(/torn/)
    expect(loadJudgmentProjectionCheckpoint(join(dir, "absent.json"))).toBeNull()
  })

  it("seeds the replay cache so a public read never replays, and only at the exact head", async () => {
    const events = [genesis, cast, settle]
    expect(cachedCanonicalJudgmentProjection(events, snapshot, "/sealed/rulesets")).toBeNull()
    expect(seedCanonicalJudgmentReplay(events, snapshot, ridden(), { seq: 1, hash: cast.hash }, "/sealed/rulesets")).toBe(false)
    expect(seedCanonicalJudgmentReplay(events, snapshot, ridden(), { seq: 2, hash: settle.hash }, "/sealed/rulesets")).toBe(true)

    const served = await replayCanonicalJudgments(events, snapshot, "/sealed/rulesets")
    expect(replay).not.toHaveBeenCalled()
    expect(served.all()).toEqual(ridden().all())
    expect(cachedCanonicalJudgmentProjection(events, snapshot, "/sealed/rulesets")?.all()).toEqual(ridden().all())

    // A different snapshot object is a different proof; the seed must not be borrowed.
    await replayCanonicalJudgments(events, { votes: {} } as unknown as CoreState, "/sealed/rulesets")
    expect(replay).toHaveBeenCalledTimes(1)
  })
})
