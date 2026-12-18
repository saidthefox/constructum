import { beforeEach, describe, expect, it, vi } from "vitest"
import type { AnyEventEnvelope, CoreState } from "../../core/types"

const replay = vi.hoisted(() => vi.fn())
vi.mock("../../verifier/mixed-record", () => ({
  replayMixedRecord: (...args: unknown[]) => replay(...args),
}))

import {
  clearCanonicalJudgmentReplayCache,
  observeProjectedJudgmentOutcome,
  replayCanonicalJudgments,
} from "../judgment-projection"

const genesis = {
  seq: 0,
  ts: "2026-08-16T00:00:00.000Z",
  kind: "GENESIS",
  actor: "sequencer",
  payload: {},
  hash: "0".repeat(64),
} as unknown as AnyEventEnvelope

const cast = {
  seq: 1,
  ts: "2026-08-17T00:00:00.000Z",
  kind: "VOTE_CAST",
  actor: "fp-a",
  payload: {
    targetType: "EDGE",
    targetId: "edge-1",
    vote: "ADVANCE",
    stakeMilli: "1000",
    reasoning: "recorded",
  },
  prev: genesis.hash,
  hash: "1".repeat(64),
} as unknown as AnyEventEnvelope

const snapshot = (withVote: boolean): CoreState => ({
  votes: withVote ? {
    "EDGE:retained-edge": { "fp-a": { dir: "ADVANCE", stakeMilli: 1000n } },
  } : {},
} as unknown as CoreState)

beforeEach(() => {
  clearCanonicalJudgmentReplayCache()
  replay.mockReset().mockResolvedValue({})
})

describe("canonical judgment replay cache identity", () => {
  it("never reuses a proof across a different snapshot or altered record body", async () => {
    const events = [genesis, cast]
    const first = await replayCanonicalJudgments(events, snapshot(true), "/sealed/rulesets")
    expect(first.all()).toHaveLength(1)
    expect(replay).toHaveBeenCalledTimes(1)

    const differentSnapshot = await replayCanonicalJudgments(events, snapshot(false), "/sealed/rulesets")
    expect(differentSnapshot.all()).toHaveLength(0)
    expect(replay).toHaveBeenCalledTimes(2)

    const stableSnapshot = snapshot(false)
    await replayCanonicalJudgments(events, stableSnapshot, "/sealed/rulesets")
    await replayCanonicalJudgments(events, stableSnapshot, "/sealed/rulesets")
    expect(replay).toHaveBeenCalledTimes(3)

    await replayCanonicalJudgments([
      genesis,
      { ...cast, payload: { ...cast.payload, reasoning: "altered without rehashing" } },
    ], stableSnapshot, "/sealed/rulesets")
    expect(replay).toHaveBeenCalledTimes(4)

    await replayCanonicalJudgments(events, stableSnapshot, "/another-release/rulesets")
    expect(replay).toHaveBeenCalledTimes(5)
  })

  it("takes the command door's advance even when the door is a separate module graph", async () => {
    // Next compiles route handlers into their own bundles, so the door and the public read each
    // held a module-local cache. The door advanced its copy, the read never saw it, and every
    // event sent the next /api/act or /api/history through a full retained replay — about 110 s of
    // blocked event loop in production at seq 12,644 (2026-09-18).
    const events = [genesis, cast]
    const stableSnapshot = snapshot(true)
    const read = await replayCanonicalJudgments(events, stableSnapshot, "/sealed/rulesets")
    expect(read.all()).toHaveLength(1)
    expect(read.all()[0].status).toBe("OPEN")
    expect(replay).toHaveBeenCalledTimes(1)

    const settle = {
      seq: 2, ts: "2026-08-18T00:00:00.000Z", kind: "TICK", actor: "sequencer", payload: {},
      prev: cast.hash, hash: "2".repeat(64),
    } as unknown as AnyEventEnvelope
    const outcome = {
      fx: [{
        t: "vote", fp: "fp-a", targetType: "EDGE", targetId: "retained-edge",
        stakeMilli: "1000", payoutMilli: "1500",
      }],
    } as unknown as Parameters<typeof observeProjectedJudgmentOutcome>[1]

    vi.resetModules()
    const doorBundle = await import("../judgment-projection")
    doorBundle.observeProjectedJudgmentOutcome(settle, outcome)

    // The writer appends into the record array it already owns, so the read path asks for the new
    // head with the same event source.
    events.push(settle)
    const afterEvent = await replayCanonicalJudgments(events, stableSnapshot, "/sealed/rulesets")
    expect(replay, "the advanced proof must be a cache hit, not a second replay").toHaveBeenCalledTimes(1)
    expect(afterEvent.all()[0].status).toBe("SETTLED")
    expect(afterEvent.all()[0].payout).toBe(1.5)
  })

  it("does not enumerate or copy the record on a cache hit", async () => {
    let iterations = 0
    const events = new Proxy([genesis, cast], {
      get(target, property, receiver) {
        if (property === Symbol.iterator) iterations += 1
        return Reflect.get(target, property, receiver)
      },
    })
    const stableSnapshot = snapshot(false)

    await replayCanonicalJudgments(events, stableSnapshot, "/sealed/rulesets")
    expect(iterations).toBe(1)

    iterations = 0
    await replayCanonicalJudgments(events, stableSnapshot, "/sealed/rulesets")
    expect(iterations).toBe(0)
    expect(replay).toHaveBeenCalledTimes(1)
  })
})
