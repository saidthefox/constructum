import { describe, expect, it } from "vitest"
import type { CoreState, EventEnvelope, Outcome } from "../../core/types"
import { CanonicalJudgmentProjection } from "../judgment-projection"
import { MAX_FLOAT_INJECTIVE_MILLI, projectionSignedAmountFromMilli } from "../vote-revisions"

const state = (): CoreState => ({
  ts: "2026-08-16T00:00:00.000Z",
  votes: {},
} as unknown as CoreState)

const event = (
  seq: number,
  kind = "VOTE_CAST",
  payload: Record<string, unknown> = {
    targetType: "EDGE", targetId: "edge-1", vote: "ADVANCE", stakeMilli: "2000", reasoning: "because",
  },
): EventEnvelope => ({
  seq,
  ts: `2026-08-17T00:00:0${seq}.000Z`,
  kind,
  v: 1,
  actor: "fp-a",
  payload,
  sig: "sig",
  prev: "0".repeat(64),
  entityPrev: null,
  hash: String(seq).repeat(64),
})

describe("canonical judgment companion projection", () => {
  it("derives lifecycle fields from retained outcome effects and reopens on recast", () => {
    const projection = new CanonicalJudgmentProjection(state())
    const cast = event(1)
    projection.observe(cast, { accepted: true, notes: [] })
    expect(projection.get("fp-a", "EDGE", "edge-1")).toMatchObject({
      vote: "ADVANCE", stake: 2, reasoning: "because", createdAt: new Date(cast.ts),
      status: "OPEN", payout: null, settledAt: null, retainedAtGenesis: false,
    })

    const settle = event(2, "TICK", {})
    const settlement: Outcome = { accepted: true, notes: [], fx: [{
      t: "vote", targetType: "EDGE", targetId: "edge-1", fp: "fp-a",
      stakeMilli: 2000n, payoutMilli: -1250n,
    }] }
    projection.observe(settle, settlement)
    expect(projection.get("fp-a", "EDGE", "edge-1")).toMatchObject({
      createdAt: new Date(cast.ts), status: "SETTLED", payout: -1.25,
      settledAt: new Date(settle.ts), lastLifecycleSeq: 2,
    })

    const recast = event(3, "VOTE_CAST", {
      targetType: "EDGE", targetId: "edge-1", vote: "STRIKE", stakeMilli: "3000", reasoning: "changed",
    })
    projection.observe(recast, { accepted: true, notes: [] })
    expect(projection.get("fp-a", "EDGE", "edge-1")).toMatchObject({
      vote: "STRIKE", stake: 3, reasoning: "changed", createdAt: new Date(cast.ts),
      status: "OPEN", payout: null, settledAt: null,
    })
  })

  it("keeps retained row identity/prose explicitly unknown while still deriving void lifecycle", () => {
    const snapshot = state()
    snapshot.votes["EDGE:edge-1"] = {
      "fp-a": { dir: "ADVANCE", stakeMilli: 2000n, ts: snapshot.ts },
    }
    const projection = new CanonicalJudgmentProjection(snapshot)
    const retained = projection.get("fp-a", "EDGE", "edge-1")!
    expect(retained).toEqual(expect.objectContaining({
      retainedAtGenesis: true,
      status: "OPEN",
    }))
    expect(retained).not.toHaveProperty("createdAt")
    expect(retained).not.toHaveProperty("reasoning")
    projection.observe(event(1, "TICK", {}), { accepted: true, notes: [], fx: [{
      t: "vote-void", targetType: "EDGE", targetId: "edge-1", fp: "fp-a",
    }] })
    expect(projection.get("fp-a", "EDGE", "edge-1")).toEqual(expect.objectContaining({
      status: "VOIDED", payout: null, settledAt: null, lastLifecycleSeq: 1,
    }))
  })

  it("refuses malformed and lossy settlement effects", () => {
    const boundary = projectionSignedAmountFromMilli(-MAX_FLOAT_INJECTIVE_MILLI)
    const neighbour = projectionSignedAmountFromMilli(-MAX_FLOAT_INJECTIVE_MILLI + 1n)
    expect(Object.is(boundary, neighbour)).toBe(false)
    expect(() => projectionSignedAmountFromMilli(MAX_FLOAT_INJECTIVE_MILLI + 1n)).toThrow(/injective integer-milli range/)
    const projection = new CanonicalJudgmentProjection(state())
    projection.observe(event(1), { accepted: true, notes: [] })
    expect(() => projection.observe(event(2, "TICK", {}), { accepted: true, notes: [], fx: [{
      t: "vote", targetType: "EDGE", targetId: "edge-1", fp: "fp-a",
      stakeMilli: 2001n, payoutMilli: 0n,
    }] })).toThrow(/standing stake/)
  })
})
