import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { AnyEventEnvelope, CoreState } from "../core/types"
import * as repair from "../projector/revision-repair"
import type { RawVoteRevisionRow } from "../projector/revision-repair"
import type { StoredVoteRevision, VoteRevisionRepairPlan } from "../projector/revision-audit"
import { clearConfiguredVoteRevisionEvidenceForTest, configuredVoteRevisionEvidence } from "./judgmentEvidence"
import { validateJudgmentRevisionEvidence, type JudgmentRevisionRow } from "./publicJudgments"

// Count every full validation of repair evidence, wherever it happens (the loader or the reader).
vi.mock("../projector/revision-repair", async importOriginal => {
  const original = await importOriginal<typeof import("../projector/revision-repair")>()
  return { ...original, assertVoteRevisionRepairEvidence: vi.fn(original.assertVoteRevisionRepairEvidence) }
})
const fullValidations = () => vi.mocked(repair.assertVoteRevisionRepairEvidence).mock.calls.length

const digest = (character: string) => character.repeat(64)
const genesisTs = "2026-08-16T00:00:00.000Z"
const genesis = { seq: 0, ts: genesisTs, kind: "GENESIS", hash: digest("0"), actor: "sequencer", payload: {} } as unknown as AnyEventEnvelope
const cast = {
  seq: 1, ts: "2026-08-17T00:00:00.000Z", kind: "VOTE_CAST", hash: digest("1"), actor: "fp-a",
  payload: { targetType: "EDGE", targetId: "edge-1", vote: "STRIKE", stakeMilli: "2000", reasoning: "changed" },
} as unknown as AnyEventEnvelope
const state = { actors: { "fp-a": { entityType: "agent", entityId: "agent-a" } } } as unknown as CoreState
const snapshot = { ts: genesisTs, votes: {} } as unknown as CoreState

// One retained pre-genesis revision: it is published only on the reviewed repair evidence.
const row: JudgmentRevisionRow = {
  id: "legacy-a", eventSeq: null, targetType: "EDGE", targetId: "edge-1", agentId: "agent-a", userId: null,
  fromVote: "ADVANCE", fromStake: 1, fromReason: "old", toVote: "STRIKE", toStake: 1, toReason: "new", flipped: true,
  createdAt: new Date("2026-08-15T00:00:00.000Z"),
}

function evidence() {
  const stored: StoredVoteRevision = {
    id: row.id, eventSeq: null, ownerType: "agent", ownerId: "agent-a", targetType: row.targetType, targetId: row.targetId,
    fromVote: row.fromVote, fromStake: row.fromStake, fromReason: row.fromReason, toVote: row.toVote, toStake: row.toStake,
    toReason: row.toReason, flipped: row.flipped, createdAt: row.createdAt,
  }
  const plan: VoteRevisionRepairPlan = {
    bind: [], bindRetimed: [], insert: [], deleteExactDuplicates: [], deleteLegacy: [], baselineUnbound: [row.id],
    orphanedEventEra: [], ambiguous: [], conflicts: [],
  }
  return repair.createVoteRevisionRepairEvidence(repair.buildVoteRevisionRepairBinding({
    releaseId: digest("a"), database: "systema_test", databaseInstance: digest("b"),
    record: {
      headSeq: cast.seq, headHash: cast.hash, eventsSha256: digest("c"), genesisStateSha256: digest("d"),
      verification: { mode: "constitutional-mixed", commandAuthProfile: "test", rulesets: [], transitionCompatibilities: [] },
    },
    backup: { receiptSha256: digest("e"), dumpSha256: digest("f") },
    restoreVerification: {
      receiptSha256: digest("8"), receiptDigest: digest("9"), authoritativeScopeSha256: digest("a"),
      restoredDatabase: "systema_restore", restoredDatabaseInstance: digest("c"),
    },
    schemaFingerprint: digest("7"), projectionCursor: { seq: cast.seq, eventHash: cast.hash },
    allowedBaselineRows: [row.id], expected: [], stored: [stored], rawRows: [{ ...row } as RawVoteRevisionRow],
    standingPositions: {
      clean: true, canonicalPositions: 0, exactRecordBackedRows: 0, retainedBaselineRows: 0, issues: [], digest: digest("9"),
    },
    plan, missingActors: [], unmappableRows: [],
  }), "2026-09-13T00:00:00.000Z")
}

const roots: string[] = []
const originalFile = process.env.SYSTEMA_VOTE_REVISION_EVIDENCE_FILE
const originalDigest = process.env.SYSTEMA_VOTE_REVISION_EVIDENCE_DIGEST

function loadSealed() {
  const root = mkdtempSync(join(tmpdir(), "systema-sealed-evidence-"))
  roots.push(root)
  const value = evidence()
  const path = join(root, "evidence.json")
  writeFileSync(path, JSON.stringify(value), { mode: 0o440 })
  chmodSync(path, 0o440)
  process.env.SYSTEMA_VOTE_REVISION_EVIDENCE_FILE = path
  process.env.SYSTEMA_VOTE_REVISION_EVIDENCE_DIGEST = value.evidenceDigest
  return configuredVoteRevisionEvidence()!
}

afterEach(() => {
  clearConfiguredVoteRevisionEvidenceForTest()
  vi.mocked(repair.assertVoteRevisionRepairEvidence).mockClear()
  if (originalFile === undefined) delete process.env.SYSTEMA_VOTE_REVISION_EVIDENCE_FILE
  else process.env.SYSTEMA_VOTE_REVISION_EVIDENCE_FILE = originalFile
  if (originalDigest === undefined) delete process.env.SYSTEMA_VOTE_REVISION_EVIDENCE_DIGEST
  else process.env.SYSTEMA_VOTE_REVISION_EVIDENCE_DIGEST = originalDigest
  for (const root of roots.splice(0)) rmSync(root, { recursive: true })
})

describe("sealed repair evidence (2026-10-13: one old act's history blocked the app ~6 s)", () => {
  const read = (repairEvidence: ReturnType<typeof evidence>, events = [genesis, cast]) =>
    validateJudgmentRevisionEvidence(state, events, genesisTs, "EDGE", "edge-1", [row], { snapshot, repairEvidence })

  it("validates the loaded evidence once, not again on every read that relies on it", () => {
    const sealed = loadSealed()
    expect(fullValidations()).toBe(1)
    for (let i = 0; i < 5; i++) expect(read(sealed).get(row.id)).toBe("retained-pre-record-audit")
    expect(fullValidations()).toBe(1)
  })

  it("still validates evidence that did not come through the loader, on every read", () => {
    const passedIn = evidence()
    for (let i = 0; i < 3; i++) expect(read(passedIn).get(row.id)).toBe("retained-pre-record-audit")
    expect(fullValidations()).toBe(3)
    const tampered = evidence()
    tampered.binding.allowedBaselineRows.push("another-row")
    expect(() => read(tampered)).toThrow(/digest mismatch/)
  })

  it("still refuses sealed evidence for a record it does not belong to", () => {
    const sealed = loadSealed()
    const otherCast = { ...cast, hash: digest("2") } as AnyEventEnvelope
    expect(() => read(sealed, [genesis, otherCast])).toThrow(/does not belong to this canonical record prefix/)
  })
})
