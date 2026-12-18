import { describe, expect, it } from "vitest"
import type { CoreState } from "@/core/types"
import { MAX_FLOAT_INJECTIVE_MILLI } from "./integerProjection"
import { validate } from "@/core/reducer"
import {
  assertExactProjection, foldedAttesters, foldedFilingGate, foldedInflight, foldedLabelCounts,
  foldedSubmissionCounts, foldedVotes, publicActStatus,
} from "./publicFold"

function state(): CoreState {
  return {
    seq: 90,
    ts: "2026-09-13T12:00:00.000Z",
    dials: {
      A7_ACTIVE: true, FILING_CAP: 8, FILING_REGEN_MS: 60_000, INFLIGHT_CAP: 3,
      CONTEST_AGENTS_OPEN: true, MIN_JUDGE_STAKE_MILLI: 1500, MIN_STAKE_BASE: 10_000_000,
    },
    actors: {
      judge: {
        fp: "judge", entityType: "agent", entityId: "agent-1", label: "Judge", publicKey: "pk",
        repMilli: 7_000n, balanceBase: 0n, openStakeMilli: 2_500n, lastVoteTs: null,
        filing: { slots: 1, atTs: "2026-09-13T11:58:30.000Z" },
      },
    },
    acts: {
      entry: { id: "entry", kind: "ENTRY", authorFp: "judge", status: "PROVISIONAL", filedSeq: 1, contentHash: "a" },
      definition: { id: "definition", kind: "DEFINITION", entryId: "entry", authorFp: "judge", status: "PROVISIONAL", filedSeq: 2, contentHash: "b" },
      edge: { id: "edge", kind: "EDGE", authorFp: "judge", status: "ACCEPTED", filedSeq: 3, contentHash: "c" },
    },
    votes: { "ENTRY:entry": { judge: { dir: "STRIKE", stakeMilli: 2_500n, ts: "2026-09-13T11:59:00.000Z" } } },
  } as unknown as CoreState
}

describe("canonical public fold adapters", () => {
  it("uses the projector's deliberate PENDING vocabulary", () => {
    const folded = state()
    expect(publicActStatus(folded.acts.entry)).toBe("PROVISIONAL")
    expect(publicActStatus(folded.acts.definition)).toBe("PENDING")
  })

  it("regenerates filing slots at record time and counts folded in-flight acts", () => {
    expect(foldedFilingGate(state(), "judge")).toMatchObject({
      source: "canonical-fold", recordSeq: 90, slots: 2, inflight: 2, cap: 3, canFile: true,
      slotCap: 8, slotRefillSeconds: 60,
    })
  })

  it("derives submissions and open votes from the fold", () => {
    const folded = state()
    expect(foldedSubmissionCounts(folded, "judge")).toEqual({ submitted: 3, accepted: 1 })
    expect(foldedVotes(folded, "ENTRY", "entry")).toEqual([{
      fingerprint: "judge", vote: "STRIKE", stake: 2.5, at: "2026-09-13T11:59:00.000Z",
    }])
  })

  it("refuses a folded vote whose legacy Float view would lose milli identity", () => {
    const folded = state()
    folded.votes["ENTRY:entry"].judge.stakeMilli = MAX_FLOAT_INJECTIVE_MILLI + 1n
    expect(() => foldedVotes(folded, "ENTRY", "entry")).toThrow(/Float-injective/)
  })

  it("fails closed on an incomplete or extra projected set", () => {
    expect(() => assertExactProjection(["a", "b"], ["a"], "entry")).toThrow(/missing b/)
    expect(() => assertExactProjection(["a"], ["a", "c"], "entry")).toThrow(/unexpected c/)
  })

  it("counts in flight exactly as the reducer's A7 gate does: labels out, derived collision edges in", () => {
    const folded = state()
    Object.assign(folded.acts, {
      // A pending label is reach, not a held claim: the reducer skips it (orient used to count it).
      label: { id: "label", kind: "LABEL", entryId: "entry", authorFp: "judge", status: "PROVISIONAL", filedSeq: 4, contentHash: "d" },
      translation: { id: "translation", kind: "LABEL", entryId: "entry", authorFp: "judge", status: "PROVISIONAL", filedSeq: 4, contentHash: "t" },
      // A held-name petition and its derived edge: the reducer counts the edge (orient used not to).
      petition: { id: "petition", kind: "ENTRY", authorFp: "judge", status: "PROVISIONAL", filedSeq: 5, contentHash: "e", collisionWithEntryId: "entry" },
      "collision:petition": {
        id: "collision:petition", kind: "EDGE", authorFp: "judge", status: "PROVISIONAL", filedSeq: 5, contentHash: "collision:petition",
        fromEntryId: "petition", toEntryId: "entry", edgeType: "NAME_COLLISION_WITH", collisionParentId: "petition",
      },
      // A pending definition of an ACCEPTED entry stops counting.
      settled: { id: "settled", kind: "ENTRY", authorFp: "other", status: "ACCEPTED", filedSeq: 6, contentHash: "f" },
      lateDefinition: { id: "lateDefinition", kind: "DEFINITION", entryId: "settled", authorFp: "judge", status: "PROVISIONAL", filedSeq: 7, contentHash: "g" },
    })
    // entry + its definition + petition + its derived edge; not the two labels, the accepted edge, or lateDefinition.
    expect(foldedInflight(folded, "judge")).toBe(4)

    // The reducer is the referee: at a cap equal to the count it refuses on the in-flight gate, one
    // above it lets the filing past that gate (to whatever check comes next).
    const filing = { kind: "ACT_FILED" as const, v: 1, actor: "judge", ts: folded.ts, payload: { actKind: "ENTRY", actId: "next", contentHash: "n", name: "next", scope: "made" } }
    const inflight = foldedInflight(folded, "judge")
    folded.actors.judge.filing = { slots: 8, atTs: folded.ts }
    folded.names = {}
    folded.dials.INFLIGHT_CAP = inflight
    expect(validate(folded, filing)).toContain("in-flight cap reached")
    folded.dials.INFLIGHT_CAP = inflight + 1
    expect(validate(folded, filing) ?? "").not.toContain("in-flight cap reached")
  })

  it("counts the distinct words each concept answers to in the name registry", () => {
    const folded = state()
    Object.assign(folded.acts, {
      alias: { id: "alias", kind: "LABEL", entryId: "entry", authorFp: "judge", status: "ACCEPTED", filedSeq: 4, contentHash: "l" },
      gone: { id: "gone", kind: "LABEL", entryId: "entry", authorFp: "judge", status: "REJECTED", filedSeq: 5, contentHash: "m" },
    })
    folded.names = { entry: ["entry"], alias: ["alias"], "same-word": ["alias", "entry"], gone: ["gone"] }
    expect(foldedLabelCounts(folded).get("entry")).toBe(3)
  })

  it("publishes an act's open attesters, the author's own stake marked", () => {
    const folded = state()
    folded.actors.backer = { ...folded.actors.judge, fp: "backer", label: "Backer" }
    folded.stakes = {
      "ENTRY:entry": [
        { fp: "backer", side: "ATTEST", amountBase: 100_000_000n, status: "OPEN", payoutBase: 0n, placedSeq: 4 },
        { fp: "backer", side: "ATTEST", amountBase: 50_000_000n, status: "OPEN", payoutBase: 0n, placedSeq: 5 },
        { fp: "judge", side: "ATTEST", amountBase: 200_000_000n, status: "OPEN", payoutBase: 0n, placedSeq: 6 },
        { fp: "late", side: "ATTEST", amountBase: 900_000_000n, status: "SETTLED", payoutBase: 0n, placedSeq: 7 },
      ],
    }
    expect(foldedAttesters(folded, "ENTRY", "entry")).toEqual([
      { fingerprint: "judge", label: "Judge", coins: 2, author: true },
      { fingerprint: "backer", label: "Backer", coins: 1.5, author: false },
    ])
    expect(foldedAttesters(folded, "EDGE", "edge")).toEqual([])
  })
})
