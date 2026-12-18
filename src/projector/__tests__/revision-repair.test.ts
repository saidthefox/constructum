import { describe, expect, it } from "vitest"
import type { CoreState, EventEnvelope } from "../../core/types"
import {
  planVoteRevisionRepair,
  type ExpectedVoteRevision,
  type StoredVoteRevision,
  type VoteRevisionRepairPlan,
} from "../revision-audit"
import {
  assertBackupReceiptForCut,
  assertExactRecordCut,
  assertVoteRevisionRepairApplicable,
  assertVoteRevisionRepairEvidence,
  assertVoteRevisionRepairPostcondition,
  assertVoteRevisionRestoreVerificationReceipt,
  attestedBaselineRevisionIds,
  buildVoteRevisionRepairBinding,
  createVoteRevisionRepairEvidence,
  createVoteRevisionRestoreVerificationReceipt,
  deriveKeeperAttestedDumpBaseline,
  KEEPER_ATTESTED_DUMP_ATTESTATION,
  proveCanonicalStandingVotes,
  voteRevisionAuthoritativeScopeDigest,
  type CanonicalStandingVoteProof,
  type RawVoteRevisionRow,
  type VoteRevisionRepairBinding,
} from "../revision-repair"
import { CanonicalJudgmentProjection } from "../judgment-projection"

const hash = (digit: string) => digit.repeat(64)
const at = new Date("2026-08-20T12:00:00.000Z")

const event = (seq: number, reasoning: string, vote = "ADVANCE"): EventEnvelope => ({
  seq,
  ts: new Date(at.getTime() + seq * 1_000).toISOString(),
  kind: "VOTE_CAST",
  v: 1,
  actor: "fp-a",
  payload: { targetType: "EDGE", targetId: "edge-1", vote, stakeMilli: "1000", reasoning },
  sig: "sig",
  prev: hash("0"),
  entityPrev: null,
  hash: hash(String(seq % 9 + 1)),
})

const revision = (
  seq: number,
  fromReason: string,
  toReason: string,
  createdAt = at,
): ExpectedVoteRevision => ({
  eventSeq: seq,
  createdAt,
  targetType: "EDGE",
  targetId: "edge-1",
  ownerType: "agent",
  ownerId: "agent-a",
  fromVote: "ADVANCE",
  fromStake: 1,
  fromReason,
  toVote: "ADVANCE",
  toStake: 1,
  toReason,
  flipped: false,
  certainty: "definite",
})

const stored = (wanted: ExpectedVoteRevision, id: string): StoredVoteRevision => ({
  id,
  eventSeq: null,
  ownerType: wanted.ownerType,
  ownerId: wanted.ownerId,
  targetType: wanted.targetType,
  targetId: wanted.targetId,
  fromVote: wanted.fromVote,
  fromStake: wanted.fromStake,
  fromReason: wanted.fromReason ?? null,
  toVote: wanted.toVote,
  toStake: wanted.toStake,
  toReason: wanted.toReason,
  flipped: wanted.flipped,
  createdAt: wanted.createdAt,
})

const raw = (row: StoredVoteRevision): RawVoteRevisionRow => ({
  id: row.id,
  eventSeq: row.eventSeq,
  targetType: row.targetType,
  targetId: row.targetId,
  agentId: row.ownerType === "agent" ? row.ownerId : null,
  userId: row.ownerType === "user" ? row.ownerId : null,
  fromVote: row.fromVote,
  fromStake: row.fromStake,
  fromReason: row.fromReason,
  toVote: row.toVote,
  toStake: row.toStake,
  toReason: row.toReason,
  flipped: row.flipped,
  createdAt: row.createdAt,
})

const cleanStanding = (): CanonicalStandingVoteProof => ({
  clean: true,
  canonicalPositions: 1,
  exactRecordBackedRows: 1,
  retainedBaselineRows: 0,
  issues: [],
  digest: hash("a"),
})

const binding = (
  plan: VoteRevisionRepairPlan,
  expected: ExpectedVoteRevision[],
  rows: StoredVoteRevision[],
  standing = cleanStanding(),
): VoteRevisionRepairBinding => buildVoteRevisionRepairBinding({
  releaseId: hash("f"),
  database: "systema_test",
  databaseInstance: hash("9"),
  record: {
    headSeq: 20,
    headHash: hash("b"),
    eventsSha256: hash("c"),
    genesisStateSha256: hash("d"),
    verification: {
      mode: "constitutional-mixed",
      commandAuthProfile: "test-auth",
      rulesets: [],
      transitionCompatibilities: [],
    },
  },
  backup: { receiptSha256: hash("e"), dumpSha256: hash("f") },
  restoreVerification: {
    receiptSha256: hash("2"), receiptDigest: hash("3"), authoritativeScopeSha256: hash("4"),
    restoredDatabase: "systema_restore", restoredDatabaseInstance: hash("8"),
  },
  schemaFingerprint: hash("1"),
  projectionCursor: { seq: 20, eventHash: hash("b") },
  allowedBaselineRows: [],
  expected,
  stored: rows,
  rawRows: rows.map(raw),
  standingPositions: standing,
  plan,
  missingActors: [],
  unmappableRows: [],
})

describe("stopped-door vote-revision repair evidence", () => {
  it("permits only the mechanically proved repeat/reason-only repair set", () => {
    const first = revision(12, "first", "second")
    const second = revision(13, "second", "third")
    const rows = [stored(first, "survivor"), stored(first, "duplicate")]
    const plan = planVoteRevisionRepair([first, second], rows, "2026-08-16T00:00:00.000Z")

    expect(plan.bind).toEqual([{ id: "duplicate", eventSeq: 12 }])
    expect(plan.deleteExactDuplicates).toEqual([{ id: "survivor", duplicateOf: "duplicate", eventSeq: 12 }])
    expect(plan.insert.map(item => item.eventSeq)).toEqual([13])
    const current = binding(plan, [first, second], rows)
    expect(() => assertVoteRevisionRepairApplicable(current)).not.toThrow()
    expect(current.forensic.classifications).toEqual([
      { id: "duplicate", classes: ["canonical-survivor-to-bind"] },
      { id: "survivor", classes: ["exact-duplicate-to-delete"] },
    ])
  })

  it("keeps ambiguous and orphan evidence in the private snapshot and refuses to launder it", () => {
    const uncertain: ExpectedVoteRevision = {
      ...revision(12, "unknown", "new"),
      fromReason: undefined,
      certainty: "snapshot-reason-ambiguous",
    }
    const candidate = stored({ ...uncertain, fromReason: "claimed old prose" }, "ambiguous-row")
    const orphan = { ...stored(revision(13, "new", "newer"), "orphan-row"), createdAt: new Date("2026-08-21T00:00:00.000Z") }
    const plan = planVoteRevisionRepair([uncertain], [candidate, orphan], "2026-08-16T00:00:00.000Z")
    const current = binding(plan, [uncertain], [candidate, orphan])

    expect(current.forensic.rows.map(row => row.id)).toEqual(["ambiguous-row", "orphan-row"])
    expect(current.forensic.classifications).toEqual([
      { id: "ambiguous-row", classes: ["unresolved-ambiguous"] },
      { id: "orphan-row", classes: ["unresolved-event-era-orphan"] },
    ])
    expect(() => assertVoteRevisionRepairApplicable(current)).toThrow(/ambiguous=1.*orphanedEventEra=1|orphanedEventEra=1.*ambiguous=1/)
  })

  it("detects evidence tampering and any database/plan drift between dry-run and apply", () => {
    const wanted = revision(12, "first", "second")
    const row = stored(wanted, "row-a")
    const original = binding(planVoteRevisionRepair([wanted], [row], "2026-08-16T00:00:00.000Z"), [wanted], [row])
    const evidence = createVoteRevisionRepairEvidence(original, "2026-09-13T00:00:00.000Z")
    expect(() => assertVoteRevisionRepairEvidence(evidence, original)).not.toThrow()

    const tampered = structuredClone(evidence)
    tampered.binding.plan.bind[0].eventSeq = 999
    expect(() => assertVoteRevisionRepairEvidence(tampered)).toThrow(/digest mismatch/)

    const retimed = structuredClone(evidence)
    retimed.capturedAt = "2026-09-13T00:00:01.000Z"
    expect(() => assertVoteRevisionRepairEvidence(retimed)).toThrow(/digest mismatch/)

    const drifted = structuredClone(original)
    drifted.projectionCursor.seq++
    expect(() => assertVoteRevisionRepairEvidence(evidence, drifted)).toThrow(/drifted/)
  })

  it("requires a stopped, exact-cut database backup rather than a moving-window dump", () => {
    const receipt = {
      schema: "systema.postgres-backup.v1" as const,
      takenAt: "2026-09-13T00:00:00.000Z",
      database: "systema_test",
      databaseInstance: hash("9"),
      dumpSha256: hash("a"),
      projectionWindow: {
        before: { seq: 20, eventHash: hash("b") },
        after: { seq: 20, eventHash: hash("b") },
      },
    }
    const expected = {
      database: "systema_test", databaseInstance: hash("9"),
      seq: 20, hash: hash("b"), artifactSha256: hash("a"),
    }
    expect(() => assertBackupReceiptForCut(receipt, expected)).not.toThrow()
    expect(() => assertBackupReceiptForCut({
      ...receipt,
      projectionWindow: { ...receipt.projectionWindow, after: { seq: 21, eventHash: hash("c") } },
    }, expected)).toThrow(/not an exact, stopped snapshot/)
    expect(() => assertBackupReceiptForCut({ ...receipt, dumpSha256: hash("d") }, expected)).toThrow()
    expect(() => assertBackupReceiptForCut({ ...receipt, databaseInstance: hash("8") }, expected)).toThrow()
  })

  it("binds apply to an exact authoritative-scope comparison from a distinct restored database", () => {
    const wanted = revision(12, "first", "second")
    const storedRow = stored(wanted, "revision-a")
    const rawRow = raw(storedRow)
    const currentVote = {
      id: "current-a", ownerType: "agent" as const, ownerId: "agent-a",
      targetType: "EDGE", targetId: "edge-1", vote: "ADVANCE", stake: 1,
      reasoning: "second", status: "OPEN", payout: null,
      createdAt: new Date("2026-08-20T00:00:00.000Z"), settledAt: null,
    }
    const scopeInput = {
      projectionCursor: { seq: 20, eventHash: hash("b") },
      schemaFingerprint: hash("1"),
      ownerByFingerprint: new Map([
        ["fp-b", { ownerType: "user" as const, ownerId: "user-b" }],
        ["fp-a", { ownerType: "agent" as const, ownerId: "agent-a" }],
      ]),
      rawRevisionRows: [rawRow],
      currentVotes: [currentVote],
    }
    const scope = voteRevisionAuthoritativeScopeDigest(scopeInput)
    expect(voteRevisionAuthoritativeScopeDigest({
      ...scopeInput,
      ownerByFingerprint: new Map([...scopeInput.ownerByFingerprint].reverse()),
      rawRevisionRows: [...scopeInput.rawRevisionRows].reverse(),
      currentVotes: [...scopeInput.currentVotes].reverse(),
    })).toBe(scope)
    expect(voteRevisionAuthoritativeScopeDigest({
      ...scopeInput, currentVotes: [{ ...currentVote, status: "SETTLED" }],
    })).not.toBe(scope)
    expect(voteRevisionAuthoritativeScopeDigest({
      ...scopeInput, currentVotes: [{ ...currentVote, createdAt: new Date(currentVote.createdAt.getTime() + 1) }],
    })).not.toBe(scope)
    expect(voteRevisionAuthoritativeScopeDigest({
      ...scopeInput, rawRevisionRows: [{ ...rawRow, fromReason: "altered" }],
    })).not.toBe(scope)

    const receipt = createVoteRevisionRestoreVerificationReceipt({
      verifiedAt: "2026-09-13T00:00:00.000Z",
      dumpSha256: hash("d"), backupReceiptSha256: hash("e"),
      headSeq: 20, headHash: hash("b"),
      targetDatabase: "systema_test", targetDatabaseInstance: hash("9"), targetScopeSha256: scope,
      restoredDatabase: "systema_restore", restoredDatabaseInstance: hash("8"), restoredScopeSha256: scope,
    })
    const expected = {
      dumpSha256: hash("d"), backupReceiptSha256: hash("e"), headSeq: 20, headHash: hash("b"),
      targetDatabase: "systema_test", targetDatabaseInstance: hash("9"), targetScopeSha256: scope,
      restoredDatabase: "systema_restore", restoredDatabaseInstance: hash("8"),
    }
    expect(() => assertVoteRevisionRestoreVerificationReceipt(receipt, expected)).not.toThrow()
    expect(() => assertVoteRevisionRestoreVerificationReceipt(receipt, {
      ...expected, targetScopeSha256: hash("7"),
    })).toThrow(/does not match the stopped repair cut/)
    expect(() => createVoteRevisionRestoreVerificationReceipt({
      ...expected, restoredScopeSha256: hash("7"), verifiedAt: "2026-09-13T00:00:00.000Z",
    })).toThrow(/exact disposable restore/)
    expect(() => createVoteRevisionRestoreVerificationReceipt({
      ...expected, restoredScopeSha256: scope, restoredDatabaseInstance: hash("9"),
      verifiedAt: "2026-09-13T00:00:00.000Z",
    })).toThrow(/exact disposable restore/)
    expect(() => assertVoteRevisionRestoreVerificationReceipt({
      ...receipt, receiptDigest: hash("0"),
    })).toThrow(/digest mismatch/)
  })

  it("proves standing judgment prose on both sides and detects record or row drift", () => {
    const genesis = { ...event(0, "genesis"), kind: "GENESIS" as const, hash: hash("0") }
    const cast = event(1, "recorded reason")
    const events = [genesis, cast]
    const owners = new Map([["fp-a", { ownerType: "agent" as const, ownerId: "agent-a" }]])
    const row = {
      id: "current-a",
      ownerType: "agent" as const,
      ownerId: "agent-a",
      targetType: "EDGE",
      targetId: "edge-1",
      vote: "ADVANCE",
      stake: 1,
      reasoning: "recorded reason",
      status: "OPEN",
      payout: null,
      createdAt: new Date(cast.ts),
      settledAt: null,
    }
    const replay = new CanonicalJudgmentProjection({ votes: {} } as never)
    replay.observe(cast, { accepted: true, notes: [] })
    const options = { canonicalPositions: replay.all() }
    const proof = proveCanonicalStandingVotes(events, owners, [row], "2026-08-19T00:00:00.000Z", options)
    expect(proof).toMatchObject({ clean: true, canonicalPositions: 1, exactRecordBackedRows: 1 })
    expect(proveCanonicalStandingVotes(events, owners, [{ ...row, reasoning: "tampered" }], "2026-08-19T00:00:00.000Z", options))
      .toMatchObject({ clean: false, issues: [expect.objectContaining({ kind: "content-mismatch" })] })
    expect(proveCanonicalStandingVotes(events, owners, [{ ...row, stake: 1.0004 }], "2026-08-19T00:00:00.000Z", options))
      .toMatchObject({ clean: false, issues: [expect.objectContaining({ kind: "content-mismatch" })] })
    expect(proveCanonicalStandingVotes(events, owners, [{ ...row, payout: Number.NaN }], "2026-08-19T00:00:00.000Z", options))
      .toMatchObject({ clean: false, issues: expect.arrayContaining([expect.objectContaining({ kind: "content-mismatch" })]) })
    expect(proveCanonicalStandingVotes(events, owners, [{ ...row, status: "SETTLED" }], "2026-08-19T00:00:00.000Z", options))
      .toMatchObject({ clean: false, issues: [expect.objectContaining({ kind: "content-mismatch" })] })
    expect(proveCanonicalStandingVotes(events, owners, [{ ...row, createdAt: new Date(row.createdAt.getTime() + 1) }], "2026-08-19T00:00:00.000Z", options))
      .toMatchObject({ clean: false, issues: [expect.objectContaining({ kind: "content-mismatch" })] })
    const backdated = { ...row, id: "forged-old-current", createdAt: new Date("2026-08-18T00:00:00.000Z") }
    expect(proveCanonicalStandingVotes(events, owners, [backdated], "2026-08-19T00:00:00.000Z", {
      ...options,
      allowedBaselineRowIds: [backdated.id],
    })).toMatchObject({
      clean: false,
      issues: expect.arrayContaining([expect.objectContaining({ kind: "content-mismatch" })]),
    })
    // The same old row is accepted when the baseline attests its exact identity and creation time.
    expect(proveCanonicalStandingVotes(events, owners, [backdated], "2026-08-19T00:00:00.000Z", {
      ...options,
      attestedBaselineRows: [{ ...backdated, reasoning: "older prose", status: "VOIDED" }],
    })).toMatchObject({ clean: true, exactRecordBackedRows: 1 })
    expect(proveCanonicalStandingVotes(events, owners, [backdated], "2026-08-19T00:00:00.000Z", {
      ...options,
      attestedBaselineRows: [{ ...backdated, createdAt: new Date("2026-08-17T00:00:00.000Z") }],
    })).toMatchObject({ clean: false })
    expect(() => assertExactRecordCut(events, 1, cast.hash)).not.toThrow()
    expect(() => assertExactRecordCut(events, 2, cast.hash)).toThrow(/approved cut/)
  })

  it("fails closed when two canonical signers collapse onto one public owner position", () => {
    const first = event(1, "same visible position")
    const second = { ...event(2, "same visible position"), actor: "fp-b" }
    const owners = new Map([
      ["fp-a", { ownerType: "agent" as const, ownerId: "agent-a" }],
      ["fp-b", { ownerType: "agent" as const, ownerId: "agent-a" }],
    ])
    const replay = new CanonicalJudgmentProjection({ votes: {} } as never)
    replay.observe(first, { accepted: true, notes: [] })
    replay.observe(second, { accepted: true, notes: [] })
    const row = {
      id: "current-a",
      ownerType: "agent" as const,
      ownerId: "agent-a",
      targetType: "EDGE",
      targetId: "edge-1",
      vote: "ADVANCE",
      stake: 1,
      reasoning: "same visible position",
      status: "OPEN",
      payout: null,
      createdAt: new Date(first.ts),
      settledAt: null,
    }

    expect(proveCanonicalStandingVotes(
      [first, second], owners, [row], "2026-08-19T00:00:00.000Z",
      { canonicalPositions: replay.all() },
    )).toMatchObject({
      clean: false,
      issues: expect.arrayContaining([expect.objectContaining({ kind: "canonical-owner-collision" })]),
    })
  })

  it("rejects a forged old current vote unless its exact row is attested or explicitly reviewed", () => {
    const genesis = { ...event(0, "genesis"), kind: "GENESIS" as const, hash: hash("0") }
    const old = {
      id: "forged-old-row",
      ownerType: "agent" as const,
      ownerId: "agent-a",
      targetType: "EDGE",
      targetId: "unrecorded-edge",
      vote: "ADVANCE",
      stake: 1,
      reasoning: "invented history",
      status: "SETTLED",
      payout: 1,
      createdAt: new Date("2026-08-15T00:00:00.000Z"),
      settledAt: new Date("2026-08-15T01:00:00.000Z"),
    }
    const owners = new Map([["fp-a", { ownerType: "agent" as const, ownerId: "agent-a" }]])
    expect(proveCanonicalStandingVotes([genesis], owners, [old], "2026-08-16T00:00:00.000Z"))
      .toMatchObject({ clean: false, issues: [expect.objectContaining({ kind: "unproved-baseline-row" })] })
    expect(proveCanonicalStandingVotes([genesis], owners, [old], "2026-08-16T00:00:00.000Z", {
      allowedBaselineRowIds: [old.id],
    })).toMatchObject({ clean: true, retainedBaselineRows: 1 })
    expect(proveCanonicalStandingVotes([genesis], owners, [old], "2026-08-16T00:00:00.000Z", {
      attestedBaselineRows: [{ ...old }],
    })).toMatchObject({ clean: true, retainedBaselineRows: 1 })
    expect(proveCanonicalStandingVotes([genesis], owners, [old], "2026-08-16T00:00:00.000Z", {
      allowedBaselineRowIds: ["missing-old-row"],
    })).toMatchObject({ clean: false, issues: expect.arrayContaining([
      expect.objectContaining({ kind: "unknown-baseline-allowlist" }),
    ]) })
  })

  it("does not treat hydrated snapshot prose as attestation of a forged retained row", () => {
    const genesis = { ...event(0, "genesis"), kind: "GENESIS" as const, hash: hash("0") }
    const owners = new Map([["fp-a", { ownerType: "agent" as const, ownerId: "agent-a" }]])
    const snapshot = {
      ts: "2026-08-16T00:00:00.000Z",
      votes: { "EDGE:edge-1": { "fp-a": { dir: "ADVANCE" as const, stakeMilli: 1000n } } },
    } as unknown as NonNullable<Parameters<typeof proveCanonicalStandingVotes>[4]>["snapshot"]
    const row = {
      id: "forged-snapshot-row",
      ownerType: "agent" as const,
      ownerId: "agent-a",
      targetType: "EDGE",
      targetId: "edge-1",
      vote: "ADVANCE",
      stake: 1,
      reasoning: "real prose copied onto a forged row",
      status: "OPEN",
      payout: null,
      createdAt: new Date("2026-08-15T00:00:00.000Z"),
      settledAt: null,
    }
    const reasons = new Map([[JSON.stringify(["fp-a", "EDGE", "edge-1"]), row.reasoning]])
    const replay = new CanonicalJudgmentProjection(snapshot!, reasons)
    const canonicalPositions = replay.all()

    expect(proveCanonicalStandingVotes([genesis], owners, [row], snapshot!.ts, {
      snapshot,
      snapshotReasons: reasons,
      canonicalPositions,
    })).toMatchObject({ clean: false, issues: [expect.objectContaining({ kind: "unproved-baseline-row" })] })
    expect(proveCanonicalStandingVotes([genesis], owners, [row], snapshot!.ts, {
      snapshot,
      snapshotReasons: reasons,
      attestedBaselineRows: [{ ...row }],
      canonicalPositions,
    })).toMatchObject({ clean: true, retainedBaselineRows: 1 })
    expect(proveCanonicalStandingVotes([genesis], owners, [{ ...row, status: "SETTLED" }], snapshot!.ts, {
      snapshot,
      snapshotReasons: reasons,
      attestedBaselineRows: [{ ...row, status: "SETTLED" }],
      canonicalPositions,
    })).toMatchObject({ clean: false, issues: [expect.objectContaining({ kind: "content-mismatch" })] })
  })

  it("requires the post-repair plan to be clean and the standing proof byte-identical", () => {
    const empty: VoteRevisionRepairPlan = {
      bind: [], bindRetimed: [], insert: [], deleteExactDuplicates: [], deleteLegacy: [], baselineUnbound: [],
      orphanedEventEra: [], ambiguous: [], conflicts: [],
    }
    const before = cleanStanding()
    expect(() => assertVoteRevisionRepairPostcondition(empty, [], before, { ...before })).not.toThrow()
    expect(() => assertVoteRevisionRepairPostcondition(empty, [], before, { ...before, digest: hash("b") }))
      .toThrow(/changed during/)
    expect(() => assertVoteRevisionRepairPostcondition({ ...empty, insert: [revision(12, "a", "b")] }, [], before, before))
      .toThrow(/postcondition failed/)
  })

  describe("keeper-attested retained dump baseline", () => {
    const genesisTs = "2026-08-16T17:13:04.901Z"
    const snapshot = {
      ts: genesisTs,
      actors: {
        "fp-a": { entityType: "agent", entityId: "agent-a" }, "fp-b": { entityType: "agent", entityId: "agent-b" },
        "fp-office": { entityType: "system", entityId: "system-user" },
      },
      votes: {
        "EDGE:edge-1": { "fp-a": { dir: "ADVANCE", stakeMilli: 1000n, ts: genesisTs } },
        "EDGE:edge-2": { "fp-b": { dir: "STRIKE", stakeMilli: 2000n, ts: genesisTs } },
      },
    } as unknown as CoreState
    const envelope = (seq: number, ts: string, kind = "TICK", payload: Record<string, unknown> = {}, actor = "fp-a"): EventEnvelope => ({
      seq, ts, kind, v: 1, actor, payload, sig: "sig", prev: hash("0"), entityPrev: null, hash: hash(String(seq % 9 + 1)),
    })
    const events = [
      envelope(0, "2026-08-16T17:13:50.190Z", "GENESIS"),
      envelope(1, "2026-08-16T18:00:00.000Z", "VOTE_CAST",
        { targetType: "EDGE", targetId: "edge-2", vote: "ADVANCE", stakeMilli: "2000", reasoning: "changed" }, "fp-b"),
      envelope(2, "2026-08-17T04:18:23.155Z"),
    ]
    const owners = new Map<string, { ownerType: "agent" | "user"; ownerId: string }>([
      ["fp-a", { ownerType: "agent", ownerId: "agent-a" }],
      ["fp-b", { ownerType: "agent", ownerId: "agent-b" }],
      ["fp-office", { ownerType: "user", ownerId: "system-user" }],
    ])
    const vote = (id: string, owner: string, targetId: string, voteDir: string, stake: number, reasoning: string, createdAt: string) => ({
      id, ownerType: "agent" as const, ownerId: owner, targetType: "EDGE", targetId, vote: voteDir, stake,
      reasoning, status: "OPEN", payout: null, createdAt: new Date(createdAt), settledAt: null,
    })
    const oldRevision = stored(revision(0, "before", "after", new Date("2026-08-01T00:00:00.000Z")), "rev-old")
    const input = {
      events, snapshot, cutSeq: 1, owners,
      votes: [
        vote("v1", "agent-a", "edge-1", "ADVANCE", 1, "genesis prose", "2026-08-01T00:00:00.000Z"),
        // Re-cast between genesis and the dump: its prose is not the genesis predecessor.
        vote("v2", "agent-b", "edge-2", "ADVANCE", 2, "changed", "2026-08-02T00:00:00.000Z"),
      ],
      revisions: [oldRevision, stored(revision(1, "x", "y", new Date("2026-08-16T18:00:00.000Z")), "rev-event")],
    }

    it("hydrates only untouched genesis positions and attests pre-genesis revisions", () => {
      const derived = deriveKeeperAttestedDumpBaseline(input)
      expect([...derived.reasons.values()]).toEqual(["genesis prose"])
      expect(derived.currentVotes).toHaveLength(2)
      expect(derived.baselineRevisions.map(row => row.id)).toEqual(["rev-old"])
      expect(KEEPER_ATTESTED_DUMP_ATTESTATION).toContain("no second reconstruction reviewer")
    })

    it("recovers a re-cast position's genesis prose only from the one revision row matching its first cast", () => {
      const witness = {
        id: "rev-first-touch", eventSeq: null, ownerType: "agent" as const, ownerId: "agent-b",
        targetType: "EDGE", targetId: "edge-2", fromVote: "STRIKE", fromStake: 2, fromReason: "genesis prose b",
        toVote: "ADVANCE", toStake: 2, toReason: "changed", flipped: true, createdAt: new Date("2026-08-16T17:59:59.960Z"),
      }
      const withWitness = deriveKeeperAttestedDumpBaseline({ ...input, revisions: [...input.revisions, witness] })
      expect(withWitness.reasons.get(JSON.stringify(["fp-b", "EDGE", "edge-2"]))).toBe("genesis prose b")
      for (const patch of [{ toReason: "other" }, { fromVote: "ADVANCE" }, { createdAt: new Date("2026-08-16T17:59:58.000Z") }]) {
        const derived = deriveKeeperAttestedDumpBaseline({ ...input, revisions: [...input.revisions, { ...witness, ...patch }] })
        expect(derived.reasons.has(JSON.stringify(["fp-b", "EDGE", "edge-2"]))).toBe(false)
      }
      const twice = deriveKeeperAttestedDumpBaseline({ ...input, revisions: [...input.revisions, witness, { ...witness, id: "rev-copy" }] })
      expect(twice.reasons.has(JSON.stringify(["fp-b", "EDGE", "edge-2"]))).toBe(false)
    })

    it("refuses a dump holding later rows, a disagreeing owner, or an untouched position that moved", () => {
      expect(() => deriveKeeperAttestedDumpBaseline({
        ...input, votes: [...input.votes, vote("late", "agent-a", "edge-9", "ADVANCE", 1, "late", "2026-08-17T05:00:00.000Z")],
      })).toThrow(/written after its record cut/)
      expect(() => deriveKeeperAttestedDumpBaseline({
        ...input, owners: new Map([["fp-a", { ownerType: "agent" as const, ownerId: "someone-else" }]]),
      })).toThrow(/owner mapping disagrees/)
      expect(() => deriveKeeperAttestedDumpBaseline({
        ...input, owners: new Map([["fp-office", { ownerType: "agent" as const, ownerId: "system-user" }]]),
      })).toThrow(/owner mapping disagrees/)
      expect(() => deriveKeeperAttestedDumpBaseline({
        ...input, votes: [vote("v1", "agent-a", "edge-1", "STRIKE", 1, "forged", "2026-08-01T00:00:00.000Z")],
      })).toThrow(/disagrees with the genesis snapshot position/)
    })

    it("admits a live pre-genesis revision only when its whole row equals the attested row", () => {
      const live = [oldRevision, { ...oldRevision, id: "rev-tampered" }, { ...oldRevision, id: "rev-other", fromReason: "edited" }]
      const attested = [oldRevision, { ...oldRevision, id: "rev-tampered", toReason: "original" }]
      expect(attestedBaselineRevisionIds(live, attested, genesisTs)).toEqual(["rev-old"])
    })
  })
})
