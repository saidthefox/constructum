import { describe, expect, it } from "vitest"
import type { CoreState, EventEnvelope, Outcome } from "../../core/types"
import {
  MAX_FLOAT_INJECTIVE_MILLI,
  projectionStakeFromMilli,
  VoteRevisionHistory,
} from "../vote-revisions"

const baseState = (): CoreState => ({
  seq: 0, ts: "2026-08-16T00:00:00.000Z", dials: {}, keys: { court: "c", governance: "g", sequencer: "s" },
  actors: {}, attestations: {}, houses: {}, lineages: {}, credentialToHouse: {}, revokedCredentials: {}, acts: {}, challenges: {}, raids: {},
  amendments: {}, pendingActivations: [], laws: {}, burns: {}, flags: {}, nudges: {}, gallery: {}, ingots: {}, names: {}, votes: {}, stakes: {},
  supply: { coinMintedBase: 0n, coinBurnedBase: 0n, repMintedMilli: 0n, repBurnedMilli: 0n, escrowPoolBase: 0n },
})

const voteEvent = (seq: number, reasoning: string): EventEnvelope => ({
  seq, ts: `2026-08-20T00:00:${String(seq).padStart(2, "0")}.000Z`, kind: "VOTE_CAST", v: 1, actor: "fp-a",
  payload: { targetType: "CHALLENGE", targetId: "challenge:ENTRY:act:7", vote: "ADVANCE", stakeMilli: "1000", reasoning },
  sig: "sig", prev: "0".repeat(64), entityPrev: null, hash: "1".repeat(64),
})

const revealEvent = (seq: number, vote = "ADVANCE"): EventEnvelope => ({
  ...voteEvent(seq, ""),
  kind: "VOTE_REVEAL",
  payload: {
    targetType: "CHALLENGE", targetId: "challenge:ENTRY:act:7",
    vote, stakeMilli: "1000", salt: "revealed-salt",
  },
})

describe("vote revision companion history", () => {
  it("refuses integer-milli values that collapse across the legacy Float seam", () => {
    const boundary = projectionStakeFromMilli(MAX_FLOAT_INJECTIVE_MILLI)
    const neighbour = projectionStakeFromMilli(MAX_FLOAT_INJECTIVE_MILLI - 1n)
    expect(Object.is(boundary, neighbour)).toBe(false)
    expect(() => projectionStakeFromMilli(MAX_FLOAT_INJECTIVE_MILLI + 1n)).toThrow(/Float-injective/)
    expect(() => projectionStakeFromMilli(-1n)).toThrow(/Float-injective/)
    expect(() => projectionStakeFromMilli("1e3")).toThrow(/Float-injective/)
  })

  it("preserves colon-rich target ids and distinguishes unknown snapshot prose", () => {
    const snapshot = baseState()
    snapshot.votes["CHALLENGE:challenge:ENTRY:act:7"] = {
      "fp-a": { dir: "STRIKE", stakeMilli: 2000n, ts: snapshot.ts },
    }
    const history = new VoteRevisionHistory(snapshot)
    expect(history.before(voteEvent(1, "new"))).toEqual({
      voteBefore: { vote: "STRIKE", stake: 2 },
    })
  })

  it("carries event prose through settlement so a later recast retains the abandoned evidence", () => {
    const snapshot = baseState()
    const history = new VoteRevisionHistory(snapshot)
    const first = voteEvent(1, "first")
    const stateAfter = baseState()
    stateAfter.votes["CHALLENGE:challenge:ENTRY:act:7"] = {
      "fp-a": { dir: "ADVANCE", stakeMilli: 1000n, ts: first.ts },
    }
    history.observe(first, { accepted: true, notes: [] }, stateAfter)
    expect(history.before(voteEvent(2, "second"))).toEqual({
      voteBefore: { vote: "ADVANCE", stake: 1, reasoning: "first" },
    })
    const settlement: Outcome = { accepted: true, notes: [], fx: [{
      t: "vote", targetType: "CHALLENGE", targetId: "challenge:ENTRY:act:7", fp: "fp-a",
      payoutMilli: 0n, stakeMilli: 1000n,
    }] }
    history.observe({ ...first, seq: 2, kind: "TICK" }, settlement, baseState())
    expect(history.before(voteEvent(3, "fresh"))).toEqual({
      voteBefore: { vote: "ADVANCE", stake: 1, reasoning: "first" },
    })
  })

  it("hydrates snapshot prose only from an explicitly supplied baseline position", () => {
    const snapshot = baseState()
    snapshot.votes["CHALLENGE:challenge:ENTRY:act:7"] = {
      "fp-a": { dir: "STRIKE", stakeMilli: 2000n, ts: snapshot.ts },
    }
    const key = JSON.stringify(["fp-a", "CHALLENGE", "challenge:ENTRY:act:7"])
    const history = new VoteRevisionHistory(snapshot, new Map([[key, "genesis reason"]]))
    expect(history.before(voteEvent(1, "new"))).toEqual({
      voteBefore: { vote: "STRIKE", stake: 2, reasoning: "genesis reason" },
    })
  })

  it("retains a sealed reveal through dissent so a re-reveal has revision context", () => {
    const history = new VoteRevisionHistory(baseState())
    const first = revealEvent(1)
    const revealed = baseState()
    revealed.votes["CHALLENGE:challenge:ENTRY:act:7"] = {
      "fp-a": { dir: "ADVANCE", stakeMilli: 1000n, ts: first.ts },
    }
    history.observe(first, { accepted: true, notes: [] }, revealed)
    history.observe({ ...first, seq: 2, kind: "TICK" }, {
      accepted: true, notes: [], fx: [{
        t: "vote-void", targetType: "CHALLENGE", targetId: "challenge:ENTRY:act:7", fp: "fp-a",
      }],
    }, baseState())
    expect(history.before(revealEvent(3, "STRIKE"))).toEqual({
      voteBefore: { vote: "ADVANCE", stake: 1, reasoning: null },
    })
  })
})
