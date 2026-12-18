import { beforeEach, describe, expect, it, vi } from "vitest"
import type { AnyEventEnvelope, CoreState, Outcome } from "../../core/types"

/**
 * The 2026-09-27/28 writer halts: a public read at a head one past the judgment cache started a full
 * retained replay on the request thread, which starved the in-flight projection transaction. Two
 * properties close that: the cache advances the moment the writer has the event (before the
 * transaction), and a cache-miss replay yields to the event loop as it folds.
 */
const replay = vi.hoisted(() => vi.fn())
vi.mock("../../verifier/mixed-record", () => ({
  replayMixedRecord: (...args: unknown[]) => replay(...args),
}))

import {
  cachedCanonicalJudgmentProjection,
  clearCanonicalJudgmentReplayCache,
  observeProjectedJudgmentOutcome,
  replayCanonicalJudgments,
  seedCanonicalJudgmentReplay,
  CanonicalJudgmentProjection,
} from "../judgment-projection"

const genesis = { seq: 0, ts: "2026-08-16T00:00:00.000Z", kind: "GENESIS", actor: "sequencer", payload: {}, hash: "0".repeat(64) } as unknown as AnyEventEnvelope
const vote = (seq: number, prev: string, fp: string) => ({
  seq, ts: new Date(Date.UTC(2026, 7, 17, 0, 0, seq)).toISOString(), kind: "VOTE_CAST", actor: fp,
  payload: { targetType: "EDGE", targetId: "edge-1", vote: "ADVANCE", stakeMilli: "1000", reasoning: "r" },
  prev, hash: String(seq).repeat(64).slice(0, 64),
} as unknown as AnyEventEnvelope)
const accepted: Outcome = { accepted: true, notes: [] }
const snapshot = { votes: {} } as unknown as CoreState
const rulesets = "/sealed/rulesets"

beforeEach(() => { clearCanonicalJudgmentReplayCache(); replay.mockReset().mockResolvedValue({}) })

describe("judgment cache versus the projection transaction", () => {
  it("a read at the head the writer just appended hits once the cache is advanced, without any replay", async () => {
    const e1 = vote(1, genesis.hash, "fp-a")
    const events = [genesis, e1]
    const ridden = new CanonicalJudgmentProjection(snapshot)
    ridden.observe(e1, accepted)
    expect(seedCanonicalJudgmentReplay(events, snapshot, ridden, { seq: 1, hash: e1.hash }, rulesets)).toBe(true)

    // The writer appends e2 to the same events array, then (fix) advances the cache BEFORE projecting.
    const e2 = vote(2, e1.hash, "fp-b")
    events.push(e2)
    expect(cachedCanonicalJudgmentProjection(events, snapshot, rulesets)).toBeNull() // the window that used to replay
    observeProjectedJudgmentOutcome(e2, accepted)
    const hit = cachedCanonicalJudgmentProjection(events, snapshot, rulesets)
    expect(hit).not.toBeNull()
    expect(hit!.get("fp-b", "EDGE", "edge-1")).toMatchObject({ status: "OPEN" })
    const served = await replayCanonicalJudgments(events, snapshot, rulesets)
    expect(served.all()).toEqual(hit!.all())
    expect(replay).not.toHaveBeenCalled()
  })

  it("a cache-miss replay yields to the event loop while it folds", async () => {
    const events: AnyEventEnvelope[] = [genesis]
    let prev = genesis.hash
    for (let seq = 1; seq <= 600; seq++) { const e = vote(seq, prev, `fp-${seq % 7}`); events.push(e); prev = e.hash }
    let immediateRan = false
    replay.mockImplementation(async (_events: unknown, options: { onFact?: (step: { event: AnyEventEnvelope; outcome: Outcome; state: CoreState }) => Promise<void> | void }) => {
      setImmediate(() => { immediateRan = true })
      for (let i = 1; i < events.length; i++) {
        await options.onFact?.({ event: events[i], outcome: accepted, state: snapshot })
        // an unyielding replay would run all 600 facts before the immediate callback
        if (i === 300) expect(immediateRan, "the replay yielded before half the record").toBe(true)
      }
      return {}
    })
    const projection = await replayCanonicalJudgments(events, snapshot, rulesets)
    expect(projection.all().length).toBeGreaterThan(0)
    expect(replay).toHaveBeenCalledTimes(1)
  })
})
