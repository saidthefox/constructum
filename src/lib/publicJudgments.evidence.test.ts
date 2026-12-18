import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import type { AnyEventEnvelope, CoreState } from "../core/types"
import {
  buildVoteRevisionRepairBinding,
  createVoteRevisionRepairEvidence,
  type CanonicalStandingVoteProof,
  type RawVoteRevisionRow,
  type StoredCurrentVote,
  type VoteRevisionRepairBinding, KEEPER_ATTESTED_DUMP_ATTESTATION } from "../projector/revision-repair"
import type {
  ExpectedVoteRevision,
  StoredVoteRevision,
  VoteRevisionRepairPlan,
} from "../projector/revision-audit"
import { CanonicalJudgmentProjection } from "../projector/judgment-projection"
import {
  assertEventEraPositions as assertEventEraPositionsOf,
  validateJudgmentRevisionEvidence as validateJudgmentRevisionEvidenceOf,
  type JudgmentRevisionRow,
  type JudgmentHistoryEvidenceOptions,
} from "./publicJudgments"
import {
  clearConfiguredVoteRevisionEvidenceForTest,
  configuredVoteRevisionEvidence,
  isSealedVoteRevisionEvidence,
} from "./judgmentEvidence"

// Every case runs twice (2026-10-13): with the evidence passed in, which the reader validates in full
// and scans linearly, and with the same evidence sealed by the loader, which the reader trusts as
// validated and reads through its index. Both must accept and refuse exactly the same things.
let sealEvidence = false
const sealedRoots: string[] = []
function throughLoader(options: JudgmentHistoryEvidenceOptions | undefined): JudgmentHistoryEvidenceOptions | undefined {
  if (!sealEvidence || !options?.repairEvidence) return options
  const root = mkdtempSync(join(tmpdir(), "systema-sealed-evidence-"))
  sealedRoots.push(root)
  const path = join(root, "evidence.json")
  writeFileSync(path, JSON.stringify(options.repairEvidence), { mode: 0o440 })
  chmodSync(path, 0o440)
  process.env.SYSTEMA_VOTE_REVISION_EVIDENCE_FILE = path
  process.env.SYSTEMA_VOTE_REVISION_EVIDENCE_DIGEST = options.repairEvidence.evidenceDigest
  clearConfiguredVoteRevisionEvidenceForTest()
  const sealed = configuredVoteRevisionEvidence()
  if (!isSealedVoteRevisionEvidence(sealed)) throw new Error("the loader did not seal the evidence")
  return { ...options, repairEvidence: sealed }
}
const validateJudgmentRevisionEvidence = (...args: Parameters<typeof validateJudgmentRevisionEvidenceOf>) =>
  validateJudgmentRevisionEvidenceOf(args[0], args[1], args[2], args[3], args[4], args[5], throughLoader(args[6]))
const assertEventEraPositions = (...args: Parameters<typeof assertEventEraPositionsOf>) =>
  assertEventEraPositionsOf(args[0], args[1], args[2], args[3], args[4], args[5], throughLoader(args[6]))
function beforeEachMode(mode: string) {
  beforeEach(() => { sealEvidence = mode === "sealed by the loader" })
  afterEach(() => { sealEvidence = false })
}
const originalEvidenceFile = process.env.SYSTEMA_VOTE_REVISION_EVIDENCE_FILE
const originalEvidenceDigest = process.env.SYSTEMA_VOTE_REVISION_EVIDENCE_DIGEST
afterEach(() => {
  clearConfiguredVoteRevisionEvidenceForTest()
  if (originalEvidenceFile === undefined) delete process.env.SYSTEMA_VOTE_REVISION_EVIDENCE_FILE
  else process.env.SYSTEMA_VOTE_REVISION_EVIDENCE_FILE = originalEvidenceFile
  if (originalEvidenceDigest === undefined) delete process.env.SYSTEMA_VOTE_REVISION_EVIDENCE_DIGEST
  else process.env.SYSTEMA_VOTE_REVISION_EVIDENCE_DIGEST = originalEvidenceDigest
  for (const root of sealedRoots.splice(0)) rmSync(root, { recursive: true })
})

const digest = (character: string) => character.repeat(64)
const genesisTs = "2026-08-16T00:00:00.000Z"
const voteTs = "2026-08-17T00:00:00.000Z"

const genesis = {
  seq: 0, ts: genesisTs, kind: "GENESIS", hash: digest("0"), actor: "sequencer", payload: {},
} as unknown as AnyEventEnvelope

const cast = {
  seq: 1, ts: voteTs, kind: "VOTE_CAST", hash: digest("1"), actor: "fp-a",
  payload: { targetType: "EDGE", targetId: "edge-1", vote: "STRIKE", stakeMilli: "2000", reasoning: "changed" },
} as unknown as AnyEventEnvelope

const state = {
  actors: { "fp-a": { entityType: "agent", entityId: "agent-a" } },
} as unknown as CoreState

const snapshot = {
  ts: genesisTs,
  votes: { "EDGE:edge-1": { "fp-a": { dir: "ADVANCE", stakeMilli: 1000n } } },
} as unknown as CoreState

const retainedSnapshotVote: StoredCurrentVote = {
  id: "snapshot-vote-a",
  ownerType: "agent",
  ownerId: "agent-a",
  targetType: "EDGE",
  targetId: "edge-1",
  vote: "ADVANCE",
  stake: 1,
  reasoning: "snapshot reason",
  status: "OPEN",
  payout: null,
  createdAt: new Date("2026-08-15T00:00:00.000Z"),
  settledAt: null,
}

const standing: CanonicalStandingVoteProof = {
  clean: true,
  canonicalPositions: 1,
  exactRecordBackedRows: 1,
  retainedBaselineRows: 0,
  issues: [],
  digest: digest("9"),
}

function emptyPlan(): VoteRevisionRepairPlan {
  return {
    bind: [], bindRetimed: [], insert: [], deleteExactDuplicates: [], deleteLegacy: [], baselineUnbound: [],
    orphanedEventEra: [], ambiguous: [], conflicts: [],
  }
}

function evidence(input: {
  expected?: ExpectedVoteRevision[]
  stored?: StoredVoteRevision[]
  raw?: RawVoteRevisionRow[]
  current?: StoredCurrentVote[]
  plan?: VoteRevisionRepairPlan
  allowedBaselineRows?: string[]
  allowedBaselineCurrentVoteRows?: string[]
  hydrated?: boolean | "keeper"
  recordHead?: AnyEventEnvelope
} = {}) {
  const expected = input.expected ?? []
  const stored = input.stored ?? []
  const recordHead = input.recordHead ?? cast
  const binding: VoteRevisionRepairBinding = buildVoteRevisionRepairBinding({
    releaseId: digest("a"),
    database: "systema_test",
    databaseInstance: digest("b"),
    record: {
      headSeq: recordHead.seq,
      headHash: recordHead.hash,
      eventsSha256: digest("c"),
      genesisStateSha256: digest("d"),
      verification: {
        mode: "constitutional-mixed",
        commandAuthProfile: "test",
        rulesets: [],
        transitionCompatibilities: [],
      },
    },
    backup: { receiptSha256: digest("e"), dumpSha256: digest("f") },
    restoreVerification: {
      receiptSha256: digest("8"), receiptDigest: digest("9"), authoritativeScopeSha256: digest("a"),
      restoredDatabase: "systema_restore", restoredDatabaseInstance: digest("c"),
    },
    snapshotHydration: input.hydrated === "keeper" ? {
      source: "keeper-attested-retained-dump",
      attestation: KEEPER_ATTESTED_DUMP_ATTESTATION,
      dumpSha256: digest("2"),
      recordCut: { seq: recordHead.seq, hash: recordHead.hash },
      databaseInstance: digest("0"),
      baselineRevisions: [],
      currentVotes: (input.current ?? []).map(row => ({
        id: row.id,
        ownerType: row.ownerType,
        ownerId: row.ownerId,
        targetType: row.targetType,
        targetId: row.targetId,
        vote: row.vote,
        stake: row.stake,
        reasoning: row.reasoning,
        status: row.status,
        payout: row.payout,
        createdAt: row.createdAt.toISOString(),
        settledAt: row.settledAt?.toISOString() ?? null,
      })),
    } : input.hydrated ? {
      source: "independently-attested-exact-genesis",
      databaseInstance: digest("0"),
      manifestSha256: digest("1"),
      dumpSha256: digest("2"),
      statementSha256: digest("3"),
      retainedStateSha256: digest("4"),
      reviewerKeyIds: [digest("5"), digest("6")],
      currentVotes: (input.current ?? []).map(row => ({
        id: row.id,
        ownerType: row.ownerType,
        ownerId: row.ownerId,
        targetType: row.targetType,
        targetId: row.targetId,
        vote: row.vote,
        stake: row.stake,
        reasoning: row.reasoning,
        status: row.status,
        payout: row.payout,
        createdAt: row.createdAt.toISOString(),
        settledAt: row.settledAt?.toISOString() ?? null,
      })),
    } : { source: "absent" },
    schemaFingerprint: digest("7"),
    projectionCursor: { seq: recordHead.seq, eventHash: recordHead.hash },
    allowedBaselineRows: input.allowedBaselineRows ?? [],
    allowedBaselineCurrentVoteRows: input.allowedBaselineCurrentVoteRows ?? [],
    expected,
    stored,
    rawRows: input.raw ?? [],
    currentVotes: input.current ?? [],
    standingPositions: standing,
    plan: input.plan ?? emptyPlan(),
    missingActors: [],
    unmappableRows: [],
  })
  return createVoteRevisionRepairEvidence(binding, "2026-09-13T00:00:00.000Z")
}

describe.each(["passed in", "sealed by the loader"])("public judgment evidence boundary (evidence %s)", mode => {
  beforeEachMode(mode)

  it("publishes a repaired first recast only from the complete attested-genesis expectation", () => {
    const expected: ExpectedVoteRevision = {
      eventSeq: 1,
      createdAt: new Date(voteTs),
      targetType: "EDGE",
      targetId: "edge-1",
      ownerType: "agent",
      ownerId: "agent-a",
      fromVote: "ADVANCE",
      fromStake: 1,
      fromReason: "snapshot reason",
      toVote: "STRIKE",
      toStake: 2,
      toReason: "changed",
      flipped: true,
      certainty: "definite",
    }
    const row: JudgmentRevisionRow = {
      id: "revision-a",
      eventSeq: 1,
      targetType: "EDGE",
      targetId: "edge-1",
      agentId: "agent-a",
      userId: null,
      fromVote: "ADVANCE",
      fromStake: 1,
      fromReason: "snapshot reason",
      toVote: "STRIKE",
      toStake: 2,
      toReason: "changed",
      flipped: true,
      createdAt: new Date(voteTs),
    }
    const proof = validateJudgmentRevisionEvidence(
      state, [genesis, cast], genesisTs, "EDGE", "edge-1", [row],
      { snapshot, repairEvidence: evidence({ expected: [expected], current: [retainedSnapshotVote], hydrated: true }) },
    )
    expect(proof.get(row.id)).toBe("canonical-record+attested-genesis")

    expect(() => validateJudgmentRevisionEvidence(
      state, [genesis, cast], genesisTs, "EDGE", "edge-1", [{ ...row, fromReason: "forged" }],
      { snapshot, repairEvidence: evidence({ expected: [expected], current: [retainedSnapshotVote], hydrated: true }) },
    )).toThrow(/disagrees with attested genesis/)

    expect(() => validateJudgmentRevisionEvidence(
      state, [genesis, cast], genesisTs, "EDGE", "edge-1", [],
      { snapshot, repairEvidence: evidence({ expected: [expected], current: [retainedSnapshotVote], hydrated: true }) },
    )).toThrow(/attested-genesis judgment revision at event 1 is missing/)

    const contradicted = { ...expected, fromVote: "STRIKE", flipped: false } as ExpectedVoteRevision
    const contradictedRow = { ...row, fromVote: "STRIKE", flipped: false }
    expect(() => validateJudgmentRevisionEvidence(
      state, [genesis, cast], genesisTs, "EDGE", "edge-1", [contradictedRow],
      { snapshot, repairEvidence: evidence({ expected: [contradicted], current: [retainedSnapshotVote], hydrated: true }) },
    )).toThrow(/disagrees with attested genesis/)
  })

  it("reads a pre-genesis position under either custody, and refuses one it cannot name", () => {
    // Keeper decision 7 accepted the retained 2026-08-17 dump as this baseline, disclosed as
    // single-keeper custody. This reader took only an independently attested one, so 2,767 of
    // 3,302 entries refused to show their own history for nine days while the evidence for it sat
    // mounted and complete (2026-09-24). Both are read now; a source with no custody still is not.
    const row: JudgmentRevisionRow = {
      id: "revision-a", eventSeq: 1, targetType: "EDGE", targetId: "edge-1",
      agentId: "agent-a", userId: null,
      fromVote: "ADVANCE", fromStake: 1, fromReason: "snapshot reason",
      toVote: "STRIKE", toStake: 2, toReason: "changed", flipped: true, createdAt: new Date(voteTs),
    }
    const expected: ExpectedVoteRevision = {
      eventSeq: 1, createdAt: new Date(voteTs), targetType: "EDGE", targetId: "edge-1",
      ownerType: "agent", ownerId: "agent-a",
      fromVote: "ADVANCE", fromStake: 1, fromReason: "snapshot reason",
      toVote: "STRIKE", toStake: 2, toReason: "changed", flipped: true, certainty: "definite",
    }
    for (const custody of ["keeper", true] as const) {
      const proof = validateJudgmentRevisionEvidence(
        state, [genesis, cast], genesisTs, "EDGE", "edge-1", [row],
        { snapshot, repairEvidence: evidence({ expected: [expected], current: [retainedSnapshotVote], hydrated: custody }) },
      )
      expect(proof.get(row.id), `custody ${custody}`).toBe("canonical-record+attested-genesis")
    }
    // Neither custody: the prose behind a pre-genesis predecessor is unproven, and it stays refused.
    expect(() => validateJudgmentRevisionEvidence(
      state, [genesis, cast], genesisTs, "EDGE", "edge-1", [row],
      { snapshot, repairEvidence: evidence({ expected: [expected], current: [retainedSnapshotVote], hydrated: false }) },
    )).toThrow()
  })

  it("uses the complete hydrated inventory to prove that a snapshot-seam repeat created no revision", () => {
    const repeated = {
      ...cast,
      payload: { ...cast.payload, vote: "ADVANCE", stakeMilli: "1000", reasoning: "snapshot reason" },
    } as AnyEventEnvelope
    const approved = evidence({ expected: [], current: [retainedSnapshotVote], hydrated: true })
    approved.binding.record.headHash = repeated.hash
    approved.evidenceDigest = createVoteRevisionRepairEvidence(
      approved.binding, approved.capturedAt,
    ).evidenceDigest
    expect(() => validateJudgmentRevisionEvidence(
      state, [genesis, repeated], genesisTs, "EDGE", "edge-1", [],
      { snapshot, repairEvidence: approved },
    )).not.toThrow()
  })

  it("derives a snapshot-seam revision in a suffix instead of trusting absence at the evidence head", () => {
    const reasonOnlyRecast = {
      ...cast,
      payload: { ...cast.payload, vote: "ADVANCE", stakeMilli: "1000", reasoning: "changed later" },
    } as AnyEventEnvelope
    const approvedAtGenesis = evidence({
      expected: [],
      current: [retainedSnapshotVote],
      hydrated: true,
      recordHead: genesis,
    })
    expect(() => validateJudgmentRevisionEvidence(
      state, [genesis, reasonOnlyRecast], genesisTs, "EDGE", "edge-1", [],
      { snapshot, repairEvidence: approvedAtGenesis },
    )).toThrow(/attested-genesis judgment revision at event 1 is missing/)

    const row: JudgmentRevisionRow = {
      id: "revision-after-evidence-head",
      eventSeq: 1,
      targetType: "EDGE",
      targetId: "edge-1",
      agentId: "agent-a",
      userId: null,
      fromVote: "ADVANCE",
      fromStake: 1,
      fromReason: "snapshot reason",
      toVote: "ADVANCE",
      toStake: 1,
      toReason: "changed later",
      flipped: false,
      createdAt: new Date(voteTs),
    }
    expect(validateJudgmentRevisionEvidence(
      state, [genesis, reasonOnlyRecast], genesisTs, "EDGE", "edge-1", [row],
      { snapshot, repairEvidence: approvedAtGenesis },
    ).get(row.id)).toBe("canonical-record+attested-genesis")
  })

  it("never lets an exact-genesis row create a position absent from canonical genesis", () => {
    const row: JudgmentRevisionRow = {
      id: "invented-predecessor",
      eventSeq: 1,
      targetType: "EDGE",
      targetId: "edge-1",
      agentId: "agent-a",
      userId: null,
      fromVote: "ADVANCE",
      fromStake: 1,
      fromReason: "snapshot reason",
      toVote: "STRIKE",
      toStake: 2,
      toReason: "changed",
      flipped: true,
      createdAt: new Date(voteTs),
    }
    expect(() => validateJudgmentRevisionEvidence(
      state, [genesis, cast], genesisTs, "EDGE", "edge-1", [row], {
        snapshot: { ...snapshot, votes: {} },
        repairEvidence: evidence({
          expected: [], current: [retainedSnapshotVote], hydrated: true, recordHead: genesis,
        }),
      },
    )).toThrow(/predecessor is absent from the post-genesis record/)
  })

  it("reuses a head-bound target index without rescanning unrelated record events", () => {
    const irrelevant = {
      seq: 1, ts: voteTs, kind: "TICK", hash: digest("2"), actor: "sequencer", payload: {},
    } as unknown as AnyEventEnvelope
    const laterCast = {
      ...cast, seq: 2, hash: digest("3"), prev: irrelevant.hash,
    } as AnyEventEnvelope
    let irrelevantReads = 0
    const events = new Proxy([genesis, irrelevant, laterCast], {
      get(target, property, receiver) {
        if (property === "1") irrelevantReads += 1
        return Reflect.get(target, property, receiver)
      },
    })
    const emptySnapshot = { ...snapshot, votes: {} }

    expect(() => validateJudgmentRevisionEvidence(
      state, events, genesisTs, "EDGE", "edge-1", [], { snapshot: emptySnapshot },
    )).not.toThrow()
    expect(irrelevantReads).toBeGreaterThan(0)

    irrelevantReads = 0
    expect(() => validateJudgmentRevisionEvidence(
      state, events, genesisTs, "EDGE", "edge-1", [], { snapshot: emptySnapshot },
    )).not.toThrow()
    expect(irrelevantReads).toBe(0)
  })

  it("never promotes a timestamp-only legacy revision into public evidence", () => {
    const row: JudgmentRevisionRow = {
      id: "legacy-a",
      eventSeq: null,
      targetType: "EDGE",
      targetId: "edge-1",
      agentId: "agent-a",
      userId: null,
      fromVote: "ADVANCE",
      fromStake: 1,
      fromReason: "old",
      toVote: "STRIKE",
      toStake: 1,
      toReason: "new",
      flipped: true,
      createdAt: new Date("2026-08-15T00:00:00.000Z"),
    }
    expect(() => validateJudgmentRevisionEvidence(
      state, [genesis, cast], genesisTs, "EDGE", "edge-1", [row],
      { snapshot: { ...snapshot, votes: {} } },
    )).toThrow(/no deployment-approved repair evidence/)

    const stored: StoredVoteRevision = {
      id: row.id, eventSeq: null, ownerType: "agent", ownerId: "agent-a",
      targetType: row.targetType, targetId: row.targetId, fromVote: row.fromVote,
      fromStake: row.fromStake, fromReason: row.fromReason, toVote: row.toVote,
      toStake: row.toStake, toReason: row.toReason, flipped: row.flipped, createdAt: row.createdAt,
    }
    const raw: RawVoteRevisionRow = { ...row }
    const plan = emptyPlan()
    plan.baselineUnbound.push(row.id)
    expect(validateJudgmentRevisionEvidence(
      state, [genesis, cast], genesisTs, "EDGE", "edge-1", [row], {
        snapshot: { ...snapshot, votes: {} },
        repairEvidence: evidence({ stored: [stored], raw: [raw], plan, allowedBaselineRows: [row.id] }),
      },
    ).get(row.id)).toBe("retained-pre-record-audit")
  })

  it("checks sealed VOTE_REVEAL positions exactly and rejects NaN", () => {
    const reveal = {
      ...cast,
      kind: "VOTE_REVEAL",
      payload: { ...cast.payload, reasoning: undefined },
    } as AnyEventEnvelope
    const row = {
      id: "current-a", targetType: "EDGE", targetId: "edge-1",
      vote: "STRIKE", stake: 2, reasoning: null, status: "OPEN", payout: null,
      agentId: "agent-a", userId: null, createdAt: new Date(voteTs), settledAt: null,
    }
    const replay = new CanonicalJudgmentProjection({ ...snapshot, votes: {} })
    replay.observe(reveal, { accepted: true, notes: [] })
    expect(() => assertEventEraPositions(
      state, [genesis, reveal], genesisTs, "EDGE", "edge-1", [row], {
        snapshot: { ...snapshot, votes: {} }, canonicalJudgments: replay,
      },
    )).not.toThrow()
    expect(() => assertEventEraPositions(
      state, [genesis, reveal], genesisTs, "EDGE", "edge-1", [{ ...row, stake: Number.NaN }],
      { snapshot: { ...snapshot, votes: {} }, canonicalJudgments: replay },
    )).toThrow(/non-finite/)
    expect(() => assertEventEraPositions(
      state, [genesis, reveal], genesisTs, "EDGE", "edge-1", [{ ...row, stake: 2.0004 }],
      { snapshot: { ...snapshot, votes: {} }, canonicalJudgments: replay },
    )).toThrow(/disagrees with retained replay/)
  })

  it("rejects every PostgreSQL lifecycle mutation against the retained settlement outcome", () => {
    const emptySnapshot = { ...snapshot, votes: {} }
    const replay = new CanonicalJudgmentProjection(emptySnapshot)
    replay.observe(cast, { accepted: true, notes: [] })
    const settled = {
      ...cast, seq: 2, ts: "2026-08-18T00:00:00.000Z", kind: "TICK", hash: digest("2"), payload: {},
    } as AnyEventEnvelope
    replay.observe(settled, { accepted: true, notes: [], fx: [{
      t: "vote", targetType: "EDGE", targetId: "edge-1", fp: "fp-a",
      stakeMilli: 2000n, payoutMilli: -500n,
    }] })
    const row = {
      id: "current-a", targetType: "EDGE", targetId: "edge-1",
      vote: "STRIKE", stake: 2, reasoning: "changed", status: "SETTLED", payout: -0.5,
      agentId: "agent-a", userId: null, createdAt: new Date(voteTs), settledAt: new Date(settled.ts),
    }
    const options = { snapshot: emptySnapshot, canonicalJudgments: replay }
    expect(() => assertEventEraPositions(
      state, [genesis, cast, settled], genesisTs, "EDGE", "edge-1", [row], options,
    )).not.toThrow()
    for (const changed of [
      { ...row, status: "OPEN" },
      { ...row, payout: -0.499 },
      { ...row, payout: null },
      { ...row, settledAt: new Date("2026-08-18T00:00:00.001Z") },
      { ...row, settledAt: null },
    ]) {
      expect(() => assertEventEraPositions(
        state, [genesis, cast, settled], genesisTs, "EDGE", "edge-1", [changed], options,
      )).toThrow(/lifecycle disagrees with retained replay/)
    }
    expect(() => assertEventEraPositions(
      state, [genesis, cast, settled], genesisTs, "EDGE", "edge-1",
      [{ ...row, createdAt: new Date("2026-08-17T00:00:00.001Z") }], options,
    )).toThrow(/no exact evidence for its retained creation time/)

    const forgedOld = { ...row, id: "forged-old-current", createdAt: new Date("2026-08-15T00:00:00.000Z") }
    const forensicOld: StoredCurrentVote = {
      id: forgedOld.id,
      ownerType: "agent",
      ownerId: "agent-a",
      targetType: forgedOld.targetType,
      targetId: forgedOld.targetId,
      vote: forgedOld.vote,
      stake: forgedOld.stake,
      reasoning: forgedOld.reasoning,
      status: forgedOld.status,
      payout: forgedOld.payout,
      createdAt: forgedOld.createdAt,
      settledAt: forgedOld.settledAt,
    }
    expect(() => assertEventEraPositions(
      state, [genesis, cast, settled], genesisTs, "EDGE", "edge-1", [forgedOld], {
        snapshot: emptySnapshot,
        canonicalJudgments: replay,
        repairEvidence: evidence({
          current: [forensicOld],
          allowedBaselineCurrentVoteRows: [forgedOld.id],
        }),
      },
    )).toThrow(/no exact evidence for its retained creation time/)
  })
  it("publishes a pre-genesis position only on its exact reviewed row: allowed by id, or hydrated with every field", () => {
    const emptySnapshot = { ...snapshot, votes: {} }
    const options = { snapshot: emptySnapshot, canonicalJudgments: new CanonicalJudgmentProjection(emptySnapshot) }
    const old = {
      id: "old-current-b", targetType: "EDGE", targetId: "edge-1",
      vote: "ADVANCE", stake: 3, reasoning: "kept from before genesis", status: "SETTLED", payout: 0,
      agentId: "agent-b", userId: null,
      createdAt: new Date("2026-08-15T00:00:00.000Z"), settledAt: new Date("2026-08-15T01:00:00.000Z"),
    }
    const reviewed: StoredCurrentVote = {
      id: old.id, ownerType: "agent", ownerId: "agent-b", targetType: old.targetType, targetId: old.targetId,
      vote: "ADVANCE", stake: old.stake, reasoning: old.reasoning, status: "SETTLED", payout: old.payout,
      createdAt: old.createdAt, settledAt: old.settledAt,
    }
    const read = (repairEvidence: ReturnType<typeof evidence>) => assertEventEraPositions(
      state, [genesis, cast], genesisTs, "EDGE", "edge-1", [old], { ...options, repairEvidence })

    // Allowed by id, and the retained table holds exactly this row.
    expect(read(evidence({ current: [reviewed], allowedBaselineCurrentVoteRows: [old.id] })).get(old.id)?.actor)
      .toBe("retained-pre-record")
    expect(() => read(evidence({ current: [reviewed] }))).toThrow(/lacks exact approved baseline evidence/)
    // Hydrated from an attested baseline: the row with that id must match in every identifying field.
    expect(read(evidence({ current: [reviewed], hydrated: "keeper" })).get(old.id)?.reasoning).toBe(old.reasoning)
    const shifted = evidence({ current: [reviewed], hydrated: "keeper" })
    const hydration = shifted.binding.snapshotHydration as { currentVotes: Array<{ createdAt: string }> }
    hydration.currentVotes[0].createdAt = "2026-08-14T00:00:00.000Z"
    shifted.evidenceDigest = createVoteRevisionRepairEvidence(shifted.binding, shifted.capturedAt).evidenceDigest
    expect(() => read(shifted)).toThrow(/lacks exact approved baseline evidence/)
  })
})
