import { describe, expect, it } from "vitest"
import type { EventEnvelope } from "../../core/types"
import {
  assessVoteRevisionAudit,
  expectedVoteRevision,
  planVoteRevisionRepair,
  storedVoteRevisionMatchesExpected,
  type ExpectedVoteRevision,
  type StoredVoteRevision,
  type VoteRevisionRepairPlan,
} from "../revision-audit"

const event = (seq: number, payload: Record<string, unknown>): EventEnvelope => ({
  seq,
  ts: `2026-08-20T12:00:${String(seq).padStart(2, "0")}.000Z`,
  kind: "VOTE_CAST",
  v: 1,
  actor: "fp-a",
  payload,
  sig: "sig",
  prev: "0".repeat(64),
  entityPrev: null,
  hash: "1".repeat(64),
})

const rowFor = (
  revision: NonNullable<ReturnType<typeof expectedVoteRevision>>,
  id: string,
): StoredVoteRevision => ({
  id,
  eventSeq: null,
  ownerType: revision.ownerType,
  ownerId: revision.ownerId,
  createdAt: revision.createdAt,
  targetType: revision.targetType,
  targetId: revision.targetId,
  fromVote: revision.fromVote,
  fromStake: revision.fromStake,
  fromReason: revision.fromReason ?? null,
  toVote: revision.toVote,
  toStake: revision.toStake,
  toReason: revision.toReason,
  flipped: revision.flipped,
})

const transition = (
  seq: number,
  fromVote: string,
  toVote: string,
  createdAt = new Date("2026-08-20T12:00:00.000Z"),
): ExpectedVoteRevision => ({
  eventSeq: seq,
  ownerType: "agent",
  ownerId: "a1",
  createdAt,
  targetType: "EDGE",
  targetId: "edge-1",
  fromVote,
  fromStake: 1,
  fromReason: `${fromVote} reason`,
  toVote,
  toStake: 1,
  toReason: `${toVote} reason`,
  flipped: fromVote !== toVote,
  certainty: "definite",
})

const emptyPlan = (): VoteRevisionRepairPlan => ({
  bind: [],
  bindRetimed: [],
  insert: [],
  deleteExactDuplicates: [],
  deleteLegacy: [],
  baselineUnbound: [],
  orphanedEventEra: [],
  ambiguous: [],
  conflicts: [],
})

describe("record-derived judge-vote revision audit", () => {
  it("preserves a reason-only revision once its prior event prose is known", () => {
    const revision = expectedVoteRevision(
      event(12, { targetType: "EDGE", targetId: "edge-1", vote: "ADVANCE", stakeMilli: "1000", reasoning: "better" }),
      { voteBefore: { vote: "ADVANCE", stake: 1, reasoning: "first" } },
      { ownerType: "agent", ownerId: "a1" },
    )
    expect(revision).toMatchObject({
      eventSeq: 12,
      fromVote: "ADVANCE",
      fromReason: "first",
      toVote: "ADVANCE",
      toReason: "better",
      flipped: false,
      certainty: "definite",
    })
    expect(storedVoteRevisionMatchesExpected(revision!, rowFor(revision!, "reason-row"))).toBe(true)
    expect(storedVoteRevisionMatchesExpected(revision!, {
      ...rowFor(revision!, "bad-reason-row"), fromReason: "invented",
    })).toBe(false)
    expect(storedVoteRevisionMatchesExpected(revision!, {
      ...rowFor(revision!, "near-stake-row"), toStake: revision!.toStake + 0.0004,
    })).toBe(false)
  })

  it("selects one deterministic survivor and identifies exact replay duplicates", () => {
    const revision = expectedVoteRevision(
      event(12, { targetType: "EDGE", targetId: "edge-1", vote: "STRIKE", stakeMilli: "2000", reasoning: "reconsidered" }),
      { voteBefore: { vote: "ADVANCE", stake: 1, reasoning: "first" } },
      { ownerType: "agent", ownerId: "a1" },
    )!
    const plan = planVoteRevisionRepair(
      [revision],
      [rowFor(revision, "row-z"), rowFor(revision, "row-a")],
      "2026-08-16T00:00:00.000Z",
    )
    expect(plan.bind).toEqual([{ id: "row-a", eventSeq: 12 }])
    expect(plan.deleteExactDuplicates).toEqual([{ id: "row-z", duplicateOf: "row-a", eventSeq: 12 }])
    expect(plan.conflicts).toEqual([])
  })

  it("binds a legacy row stamped a moment before its fact, but only when it is unambiguous", () => {
    const revision = expectedVoteRevision(
      event(12, { targetType: "EDGE", targetId: "edge-1", vote: "STRIKE", stakeMilli: "2000", reasoning: "reconsidered" }),
      { voteBefore: { vote: "ADVANCE", stake: 1, reasoning: "first" } },
      { ownerType: "agent", ownerId: "a1" },
    )!
    const early = (id: string, ms: number, patch: Record<string, unknown> = {}) => ({
      ...rowFor(revision, id), createdAt: new Date(revision.createdAt.getTime() - ms), ...patch,
    })
    const cut = "2026-08-16T00:00:00.000Z"
    const plan = planVoteRevisionRepair([revision], [early("row-early", 40)], cut)
    expect(plan.bindRetimed).toEqual([{ id: "row-early", eventSeq: 12, createdAt: revision.createdAt.toISOString() }])
    expect(plan.insert).toEqual([])
    expect(plan.orphanedEventEra).toEqual([])

    // Two candidates, a changed column, or more than a second apart stay unresolved.
    expect(planVoteRevisionRepair([revision], [early("a", 40), early("b", 60)], cut).bindRetimed).toEqual([])
    const edited = planVoteRevisionRepair([revision], [early("row-edited", 40, { toReason: "invented" })], cut)
    expect(edited.bindRetimed).toEqual([])
    expect(edited.insert).toHaveLength(1)
    expect(edited.orphanedEventEra).toEqual(["row-edited"])
    expect(planVoteRevisionRepair([revision], [early("row-late", 1_500)], cut).bindRetimed).toEqual([])
    expect(assessVoteRevisionAudit(plan).blockers.bindRetimed).toBe(1)
  })

  it("deletes only the three keeper-approved legacy shapes, and only when asked", () => {
    const revision = expectedVoteRevision(
      event(12, { targetType: "EDGE", targetId: "edge-1", vote: "STRIKE", stakeMilli: "2000", reasoning: "reconsidered" }),
      { voteBefore: { vote: "ADVANCE", stake: 1, reasoning: "first" } },
      { ownerType: "agent", ownerId: "a1" },
    )!
    const cut = "2026-08-16T00:00:00.000Z"
    const survivor = rowFor(revision, "survivor")
    const staleCopy = { ...rowFor(revision, "stale"), fromReason: "stale prose" }
    const retimedCopy = { ...rowFor(revision, "retimed"), createdAt: new Date(revision.createdAt.getTime() - 30) }
    const freshAt = new Date(revision.createdAt.getTime() + 60_000)
    const unrevisedCast = {
      ownerType: "agent" as const, ownerId: "a1", eventSeq: 13, createdAt: freshAt,
      targetType: "EDGE", targetId: "edge-1", vote: "ADVANCE", stake: 3, reasoning: "fresh jury",
    }
    const castCopy = {
      ...rowFor(revision, "cast-copy"), createdAt: new Date(freshAt.getTime() - 25),
      fromVote: "STRIKE", fromStake: 2, fromReason: "reconsidered", toVote: "ADVANCE", toStake: 3, toReason: "fresh jury",
    }
    const invented = { ...castCopy, id: "invented", toReason: "not what was cast" }
    const rows = [survivor, staleCopy, retimedCopy, castCopy, invented]

    const withheld = planVoteRevisionRepair([revision], rows, cut, { unrevisedCasts: [unrevisedCast] })
    expect(withheld.deleteLegacy).toEqual([])
    expect(withheld.ambiguous.flatMap(item => item.rowIds)).toEqual(["stale"])
    expect(withheld.orphanedEventEra).toEqual(["cast-copy", "invented", "retimed"])

    const plan = planVoteRevisionRepair([revision], rows, cut, {
      deleteUnbackedLegacyRevisions: true, unrevisedCasts: [unrevisedCast],
    })
    expect(plan.bind).toEqual([{ id: "survivor", eventSeq: 12 }])
    expect(plan.deleteLegacy).toEqual([
      { id: "stale", eventSeq: 12, kind: "stale-reason-copy" },
      { id: "cast-copy", eventSeq: 13, kind: "unrevised-cast-copy" },
      { id: "retimed", eventSeq: 12, kind: "retimed-copy" },
    ])
    expect(plan.ambiguous).toEqual([])
    expect(plan.orphanedEventEra).toEqual(["invented"])
    expect(assessVoteRevisionAudit(plan).blockers.deleteLegacy).toBe(3)
  })

  it("allocates A-to-B, B-to-A, A-to-B rows at one timestamp before finding duplicates", () => {
    const aToBFirst = transition(12, "A", "B")
    const bToA = transition(13, "B", "A")
    const aToBSecond = transition(14, "A", "B")
    const plan = planVoteRevisionRepair(
      [aToBFirst, bToA, aToBSecond],
      [
        rowFor(aToBSecond, "row-b"),
        rowFor(bToA, "row-c"),
        rowFor(aToBFirst, "row-a"),
      ],
      "2026-08-16T00:00:00.000Z",
    )

    expect(plan.bind).toEqual([
      { id: "row-a", eventSeq: 12 },
      { id: "row-c", eventSeq: 13 },
      { id: "row-b", eventSeq: 14 },
    ])
    expect(plan.insert).toEqual([])
    expect(plan.deleteExactDuplicates).toEqual([])
    expect(plan.ambiguous).toEqual([])
  })

  it("respects same-shape multiplicity before planning an excess deletion or missing insertion", () => {
    const first = transition(12, "A", "B")
    const second = transition(14, "A", "B")
    const excess = planVoteRevisionRepair(
      [first, second],
      [rowFor(first, "row-c"), rowFor(first, "row-a"), rowFor(second, "row-b")],
      "2026-08-16T00:00:00.000Z",
    )
    expect(excess.bind).toEqual([
      { id: "row-a", eventSeq: 12 },
      { id: "row-b", eventSeq: 14 },
    ])
    expect(excess.deleteExactDuplicates).toEqual([
      { id: "row-c", duplicateOf: "row-a", eventSeq: 12 },
    ])
    expect(excess.insert).toEqual([])

    const missing = planVoteRevisionRepair(
      [first, second, transition(16, "A", "B")],
      [rowFor(first, "row-b"), rowFor(second, "row-a")],
      "2026-08-16T00:00:00.000Z",
    )
    expect(missing.bind).toEqual([
      { id: "row-a", eventSeq: 12 },
      { id: "row-b", eventSeq: 14 },
    ])
    expect(missing.insert.map(item => item.eventSeq)).toEqual([16])
    expect(missing.deleteExactDuplicates).toEqual([])
  })

  it("never fabricates snapshot-era prose when no historical row survives", () => {
    const uncertain = expectedVoteRevision(
      event(12, { targetType: "EDGE", targetId: "edge-1", vote: "ADVANCE", stakeMilli: "1000", reasoning: "possibly unchanged" }),
      { voteBefore: { vote: "ADVANCE", stake: 1 } },
      { ownerType: "agent", ownerId: "a1" },
    )!
    expect(uncertain.certainty).toBe("snapshot-reason-ambiguous")
    const plan = planVoteRevisionRepair([uncertain], [], "2026-08-16T00:00:00.000Z")
    expect(plan.bind).toEqual([])
    expect(plan.insert).toEqual([])
    expect(plan.ambiguous).toEqual([{
      eventSeq: 12, rowIds: [],
      reason: "snapshot predecessor prose is absent; hydrate from an independently attested exact-genesis vote row",
    }])
  })

  it("treats every unknown snapshot predecessor as ambiguous, including flips and restakes", () => {
    for (const payload of [
      { targetType: "EDGE", targetId: "edge-1", vote: "STRIKE", stakeMilli: "1000", reasoning: "flip" },
      { targetType: "EDGE", targetId: "edge-1", vote: "ADVANCE", stakeMilli: "2000", reasoning: "restake" },
    ]) {
      const uncertain = expectedVoteRevision(
        event(12, payload),
        { voteBefore: { vote: "ADVANCE", stake: 1 } },
        { ownerType: "agent", ownerId: "a1" },
      )!
      expect(uncertain.certainty).toBe("snapshot-reason-ambiguous")
      const candidate = { ...rowFor(uncertain, "candidate"), fromReason: "an unproved predecessor" }
      const plan = planVoteRevisionRepair([uncertain], [candidate], "2026-08-16T00:00:00.000Z")
      expect(plan.bind).toEqual([])
      expect(plan.insert).toEqual([])
      expect(plan.ambiguous).toEqual([expect.objectContaining({ eventSeq: 12, rowIds: ["candidate"] })])
    }
  })

  it("reports mismatched bound evidence and event-era orphans without mutating either", () => {
    const revision = expectedVoteRevision(
      event(12, { targetType: "EDGE", targetId: "edge-1", vote: "STRIKE", stakeMilli: "2000" }),
      { voteBefore: { vote: "ADVANCE", stake: 1, reasoning: null } },
      { ownerType: "agent", ownerId: "a1" },
    )!
    const wrong = { ...rowFor(revision, "bound"), eventSeq: 12, toVote: "ADVANCE" }
    const orphan = { ...rowFor(revision, "orphan"), createdAt: new Date("2026-08-21T00:00:00.000Z") }
    const plan = planVoteRevisionRepair([revision], [wrong, orphan], "2026-08-16T00:00:00.000Z")
    expect(plan.conflicts).toEqual([{ eventSeq: 12, rowId: "bound", reason: "bound row disagrees with its VOTE_CAST" }])
    expect(plan.orphanedEventEra).toEqual(["orphan"])
  })

  it("classifies baseline rows against the snapshot cut, not a later envelope time", () => {
    const revision = transition(12, "A", "B")
    const captureGap = {
      ...rowFor(revision, "capture-gap"),
      createdAt: new Date("2026-08-20T12:00:05.000Z"),
    }
    const snapshotCut = planVoteRevisionRepair([], [captureGap], "2026-08-20T12:00:00.000Z")
    expect(snapshotCut.baselineUnbound).toEqual([])
    expect(snapshotCut.orphanedEventEra).toEqual(["capture-gap"])

    // Supplying the later GENESIS-envelope time would incorrectly launder this row into baseline.
    const envelopeTime = planVoteRevisionRepair([], [captureGap], "2026-08-20T12:00:10.000Z")
    expect(envelopeTime.baselineUnbound).toEqual(["capture-gap"])
  })

  it("fails the audit gate for every repair/finding class and only permits named baseline rows", () => {
    expect(assessVoteRevisionAudit(emptyPlan())).toMatchObject({ clean: true, exitCode: 0 })

    const baseline = emptyPlan()
    baseline.baselineUnbound.push("founding-row")
    expect(assessVoteRevisionAudit(baseline)).toMatchObject({
      clean: false,
      exitCode: 1,
      unexpectedBaselineUnbound: ["founding-row"],
    })
    expect(assessVoteRevisionAudit(baseline, { allowedBaselineRows: ["founding-row"] })).toMatchObject({
      clean: true,
      exitCode: 0,
      allowedBaselineUnbound: ["founding-row"],
    })
    expect(assessVoteRevisionAudit(baseline, { allowedBaselineRows: ["typo"] })).toMatchObject({
      clean: false,
      exitCode: 1,
      unknownAllowedBaselineRows: ["typo"],
    })

    const mutations: Array<[keyof VoteRevisionRepairPlan, unknown]> = [
      ["bind", { id: "row", eventSeq: 1 }],
      ["insert", transition(1, "A", "B")],
      ["deleteExactDuplicates", { id: "row-2", duplicateOf: "row-1", eventSeq: 1 }],
      ["orphanedEventEra", "row"],
      ["ambiguous", { eventSeq: 1, rowIds: ["row"], reason: "ambiguous" }],
      ["conflicts", { eventSeq: 1, rowId: "row", reason: "conflict" }],
    ]
    for (const [field, finding] of mutations) {
      const plan = emptyPlan()
      ;(plan[field] as unknown[]).push(finding)
      expect(assessVoteRevisionAudit(plan), field).toMatchObject({ clean: false, exitCode: 1 })
    }
    expect(assessVoteRevisionAudit(emptyPlan(), { missingActors: 1 })).toMatchObject({ clean: false, exitCode: 1 })
    expect(assessVoteRevisionAudit(emptyPlan(), { unmappableRows: 1 })).toMatchObject({ clean: false, exitCode: 1 })
  })
})
