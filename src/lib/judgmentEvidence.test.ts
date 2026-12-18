import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  buildVoteRevisionRepairBinding,
  createVoteRevisionRepairEvidence,
  type CanonicalStandingVoteProof,
} from "../projector/revision-repair"
import type { VoteRevisionRepairPlan } from "../projector/revision-audit"
import {
  clearConfiguredVoteRevisionEvidenceForTest,
  configuredVoteRevisionEvidence,
  isSealedVoteRevisionEvidence,
} from "./judgmentEvidence"

const digest = (character: string) => character.repeat(64)
const roots: string[] = []
const originalFile = process.env.SYSTEMA_VOTE_REVISION_EVIDENCE_FILE
const originalDigest = process.env.SYSTEMA_VOTE_REVISION_EVIDENCE_DIGEST

function evidence() {
  const plan: VoteRevisionRepairPlan = {
    bind: [], bindRetimed: [], insert: [], deleteExactDuplicates: [], deleteLegacy: [], baselineUnbound: [],
    orphanedEventEra: [], ambiguous: [], conflicts: [],
  }
  const standing: CanonicalStandingVoteProof = {
    clean: true, canonicalPositions: 0, exactRecordBackedRows: 0,
    retainedBaselineRows: 0, issues: [], digest: digest("9"),
  }
  return createVoteRevisionRepairEvidence(buildVoteRevisionRepairBinding({
    releaseId: digest("a"), database: "systema_test", databaseInstance: digest("b"),
    record: {
      headSeq: 0, headHash: digest("0"), eventsSha256: digest("c"), genesisStateSha256: digest("d"),
      verification: {
        mode: "constitutional-mixed", commandAuthProfile: "test", rulesets: [], transitionCompatibilities: [],
      },
    },
    backup: { receiptSha256: digest("e"), dumpSha256: digest("f") },
    restoreVerification: {
      receiptSha256: digest("1"), receiptDigest: digest("2"), authoritativeScopeSha256: digest("3"),
      restoredDatabase: "systema_restore", restoredDatabaseInstance: digest("4"),
    },
    schemaFingerprint: digest("7"), projectionCursor: { seq: 0, eventHash: digest("0") },
    allowedBaselineRows: [], expected: [], stored: [], rawRows: [], standingPositions: standing,
    plan, missingActors: [], unmappableRows: [],
  }), "2026-09-13T00:00:00.000Z")
}

afterEach(() => {
  clearConfiguredVoteRevisionEvidenceForTest()
  if (originalFile === undefined) delete process.env.SYSTEMA_VOTE_REVISION_EVIDENCE_FILE
  else process.env.SYSTEMA_VOTE_REVISION_EVIDENCE_FILE = originalFile
  if (originalDigest === undefined) delete process.env.SYSTEMA_VOTE_REVISION_EVIDENCE_DIGEST
  else process.env.SYSTEMA_VOTE_REVISION_EVIDENCE_DIGEST = originalDigest
  for (const root of roots.splice(0)) rmSync(root, { recursive: true })
})

describe("configured judgment repair evidence", () => {
  it("requires a canonical read-only file and the separately pinned digest", () => {
    const root = mkdtempSync(join(tmpdir(), "systema-judgment-evidence-"))
    roots.push(root)
    const value = evidence()
    const path = join(root, "evidence.json")
    writeFileSync(path, JSON.stringify(value), { mode: 0o440 })
    chmodSync(path, 0o440)
    process.env.SYSTEMA_VOTE_REVISION_EVIDENCE_FILE = path
    process.env.SYSTEMA_VOTE_REVISION_EVIDENCE_DIGEST = value.evidenceDigest

    expect(configuredVoteRevisionEvidence()?.evidenceDigest).toBe(value.evidenceDigest)
    clearConfiguredVoteRevisionEvidenceForTest()
    process.env.SYSTEMA_VOTE_REVISION_EVIDENCE_DIGEST = digest("8")
    expect(() => configuredVoteRevisionEvidence()).toThrow(/deployment-approved digest/)

    clearConfiguredVoteRevisionEvidenceForTest()
    process.env.SYSTEMA_VOTE_REVISION_EVIDENCE_DIGEST = value.evidenceDigest
    chmodSync(path, 0o640)
    expect(() => configuredVoteRevisionEvidence()).toThrow(/read-only file/)
  })

  it("seals the evidence it validated: deeply frozen, and only that object", () => {
    const root = mkdtempSync(join(tmpdir(), "systema-judgment-evidence-"))
    roots.push(root)
    const value = evidence()
    const path = join(root, "evidence.json")
    writeFileSync(path, JSON.stringify(value), { mode: 0o440 })
    chmodSync(path, 0o440)
    process.env.SYSTEMA_VOTE_REVISION_EVIDENCE_FILE = path
    process.env.SYSTEMA_VOTE_REVISION_EVIDENCE_DIGEST = value.evidenceDigest

    const loaded = configuredVoteRevisionEvidence()!
    expect(isSealedVoteRevisionEvidence(loaded)).toBe(true)
    expect(configuredVoteRevisionEvidence()).toBe(loaded)
    expect(Object.isFrozen(loaded)).toBe(true)
    expect(Object.isFrozen(loaded.binding.record)).toBe(true)
    expect(Object.isFrozen(loaded.binding.allowedBaselineRows)).toBe(true)
    expect(Object.isFrozen(loaded.binding.forensic.rows)).toBe(true)
    expect(() => { (loaded.binding.record as { headSeq: number }).headSeq = 9 }).toThrow(TypeError)
    expect(isSealedVoteRevisionEvidence(value)).toBe(false)
    expect(isSealedVoteRevisionEvidence(JSON.parse(JSON.stringify(loaded)))).toBe(false)
    expect(isSealedVoteRevisionEvidence(null)).toBe(false)
  })

  it("rejects a symlink even when its target is valid evidence", () => {
    const root = mkdtempSync(join(tmpdir(), "systema-judgment-evidence-"))
    roots.push(root)
    const value = evidence()
    const target = join(root, "target.json")
    const linked = join(root, "linked.json")
    writeFileSync(target, JSON.stringify(value), { mode: 0o440 })
    chmodSync(target, 0o440)
    symlinkSync(target, linked)
    process.env.SYSTEMA_VOTE_REVISION_EVIDENCE_FILE = linked
    process.env.SYSTEMA_VOTE_REVISION_EVIDENCE_DIGEST = value.evidenceDigest

    expect(() => configuredVoteRevisionEvidence()).toThrow(/absolute canonical path/)
  })
})
