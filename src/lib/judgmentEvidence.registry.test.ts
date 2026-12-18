import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { AnyEventEnvelope, CoreState } from "../core/types"
import * as repair from "../projector/revision-repair"
import type { RawVoteRevisionRow } from "../projector/revision-repair"
import type { StoredVoteRevision, VoteRevisionRepairPlan } from "../projector/revision-audit"
import {
  clearConfiguredVoteRevisionEvidenceForTest,
  configuredVoteRevisionEvidence,
  isSealedVoteRevisionEvidence,
} from "./judgmentEvidence"
import { validateJudgmentRevisionEvidence, type JudgmentRevisionRow } from "./publicJudgments"
import { warmJudgmentEvidence } from "./warmJudgmentEvidence"

// Count every full validation of repair evidence in every module graph this file loads: a route
// bundle re-imported after vi.resetModules gets its own copy of this mock, but the same counter.
const validations = vi.hoisted(() => ({ count: 0 }))
vi.mock("../projector/revision-repair", async importOriginal => {
  const original = await importOriginal<typeof import("../projector/revision-repair")>()
  return {
    ...original,
    assertVoteRevisionRepairEvidence: (...args: Parameters<typeof original.assertVoteRevisionRepairEvidence>) => {
      validations.count += 1
      return original.assertVoteRevisionRepairEvidence(...args)
    },
  }
})

const digest = (character: string) => character.repeat(64)
const genesisTs = "2026-08-16T00:00:00.000Z"
const genesis = { seq: 0, ts: genesisTs, kind: "GENESIS", hash: digest("0"), actor: "sequencer", payload: {} } as unknown as AnyEventEnvelope
const cast = {
  seq: 1, ts: "2026-08-17T00:00:00.000Z", kind: "VOTE_CAST", hash: digest("1"), actor: "fp-a",
  payload: { targetType: "EDGE", targetId: "edge-1", vote: "STRIKE", stakeMilli: "2000", reasoning: "changed" },
} as unknown as AnyEventEnvelope
const events = [genesis, cast]
const state = { actors: { "fp-a": { entityType: "agent", entityId: "agent-a" } } } as unknown as CoreState
const snapshot = { ts: genesisTs, votes: {} } as unknown as CoreState

// One retained pre-genesis revision: it is published only on the reviewed repair evidence.
const row: JudgmentRevisionRow = {
  id: "legacy-a", eventSeq: null, targetType: "EDGE", targetId: "edge-1", agentId: "agent-a", userId: null,
  fromVote: "ADVANCE", fromStake: 1, fromReason: "old", toVote: "STRIKE", toStake: 1, toReason: "new", flipped: true,
  createdAt: new Date("2026-08-15T00:00:00.000Z"),
}

function evidence(capturedAt = "2026-09-13T00:00:00.000Z") {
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
  }), capturedAt)
}

const roots: string[] = []
const originalFile = process.env.SYSTEMA_VOTE_REVISION_EVIDENCE_FILE
const originalDigest = process.env.SYSTEMA_VOTE_REVISION_EVIDENCE_DIGEST

function writeEvidence(value: ReturnType<typeof evidence>, name = "evidence.json"): string {
  const root = mkdtempSync(join(tmpdir(), "systema-evidence-registry-"))
  roots.push(root)
  const path = join(root, name)
  writeFileSync(path, JSON.stringify(value), { mode: 0o440 })
  chmodSync(path, 0o440)
  return path
}

function configure(path: string, expectedDigest: string): void {
  process.env.SYSTEMA_VOTE_REVISION_EVIDENCE_FILE = path
  process.env.SYSTEMA_VOTE_REVISION_EVIDENCE_DIGEST = expectedDigest
}

/** The process-wide stores, by the names every route bundle reaches them under. */
const evidenceStore = () => (globalThis as typeof globalThis & {
  __systemaJudgmentEvidenceV1?: { loaded: Map<string, unknown> }
}).__systemaJudgmentEvidenceV1
const lookupStore = () => (globalThis as typeof globalThis & {
  __systemaPublicJudgmentsV1?: { sealedIndexes: WeakMap<object, unknown>; sealedExpectedRevisions: WeakMap<object, unknown> }
}).__systemaPublicJudgmentsV1

afterEach(() => {
  clearConfiguredVoteRevisionEvidenceForTest()
  validations.count = 0
  vi.unstubAllEnvs()
  if (originalFile === undefined) delete process.env.SYSTEMA_VOTE_REVISION_EVIDENCE_FILE
  else process.env.SYSTEMA_VOTE_REVISION_EVIDENCE_FILE = originalFile
  if (originalDigest === undefined) delete process.env.SYSTEMA_VOTE_REVISION_EVIDENCE_DIGEST
  else process.env.SYSTEMA_VOTE_REVISION_EVIDENCE_DIGEST = originalDigest
  for (const root of roots.splice(0)) rmSync(root, { recursive: true })
})

describe("judgment evidence is one load per process (2026-10-14: the first act read took 2.0 s)", () => {
  it("is loaded, validated and sealed once for every route bundle", async () => {
    // Next gives /api/act and /api/history their own copy of these modules. Held in a module
    // variable, each bundle loaded and validated the evidence again, and boot could warm neither.
    const value = evidence()
    configure(writeEvidence(value), value.evidenceDigest)
    const loaded = configuredVoteRevisionEvidence()!
    expect(validations.count).toBe(1)
    expect(validateJudgmentRevisionEvidence(state, events, genesisTs, "EDGE", "edge-1", [row], {
      snapshot, repairEvidence: loaded,
    }).get(row.id)).toBe("retained-pre-record-audit")
    const index = lookupStore()?.sealedIndexes.get(loaded)
    expect(index).toBeDefined()

    vi.resetModules()
    const evidenceBundle = await import("./judgmentEvidence")
    const readBundle = await import("./publicJudgments")
    expect(evidenceBundle.configuredVoteRevisionEvidence(), "another bundle must reuse the load").toBe(loaded)
    // The seal is shared too: a bundle that did not recognise it would validate the whole
    // snapshot again for every retained row it reads (the six-second stall of 2026-10-13).
    expect(evidenceBundle.isSealedVoteRevisionEvidence(loaded)).toBe(true)
    for (let i = 0; i < 3; i++) {
      expect(readBundle.validateJudgmentRevisionEvidence(state, events, genesisTs, "EDGE", "edge-1", [row], {
        snapshot, repairEvidence: evidenceBundle.configuredVoteRevisionEvidence(),
      }).get(row.id)).toBe("retained-pre-record-audit")
    }
    expect(validations.count).toBe(1)
    expect(lookupStore()?.sealedIndexes.get(loaded), "the other bundle must reuse the lookups").toBe(index)
  })

  it("never lends a load to another evidence file or digest", async () => {
    const first = evidence()
    const second = evidence("2026-09-14T00:00:00.000Z")
    expect(second.evidenceDigest).not.toBe(first.evidenceDigest)
    const firstPath = writeEvidence(first)
    configure(firstPath, first.evidenceDigest)
    const loaded = configuredVoteRevisionEvidence()!
    expect(validations.count).toBe(1)

    // The same file under another approved digest is refused, not served from the cache.
    configure(firstPath, second.evidenceDigest)
    expect(() => configuredVoteRevisionEvidence()).toThrow(/deployment-approved digest/)

    vi.resetModules()
    const evidenceBundle = await import("./judgmentEvidence")
    // The same bytes at another path are a separate load, validated in full.
    configure(writeEvidence(first, "copy.json"), first.evidenceDigest)
    const copy = evidenceBundle.configuredVoteRevisionEvidence()!
    expect(copy).not.toBe(loaded)
    expect(evidenceBundle.isSealedVoteRevisionEvidence(copy)).toBe(true)
    // Other evidence under its own digest is its own load.
    configure(writeEvidence(second), second.evidenceDigest)
    const other = evidenceBundle.configuredVoteRevisionEvidence()!
    expect(other).not.toBe(loaded)
    expect(other.evidenceDigest).toBe(second.evidenceDigest)
    const validated = validations.count

    // A file replaced under the cached path and digest is read and validated again. (Indented, so
    // its size differs too and a reused inode number cannot pass for the cached file.)
    rmSync(firstPath)
    writeFileSync(firstPath, JSON.stringify(second, null, 2), { mode: 0o440 })
    chmodSync(firstPath, 0o440)
    configure(firstPath, first.evidenceDigest)
    expect(() => evidenceBundle.configuredVoteRevisionEvidence()).toThrow(/deployment-approved digest/)
    configure(firstPath, second.evidenceDigest)
    const replaced = evidenceBundle.configuredVoteRevisionEvidence()!
    expect(replaced).not.toBe(loaded)
    expect(replaced.evidenceDigest).toBe(second.evidenceDigest)
    expect(validations.count).toBeGreaterThan(validated)
  })

  it("is loaded and indexed at boot, for whichever bundle reads first", async () => {
    const value = evidence()
    configure(writeEvidence(value), value.evidenceDigest)
    const warm = await warmJudgmentEvidence()
    expect(warm).toMatchObject({ warmed: true })
    expect(validations.count).toBe(1)
    expect(evidenceStore()?.loaded.size).toBe(1)

    vi.resetModules()
    const evidenceBundle = await import("./judgmentEvidence")
    const loaded = evidenceBundle.configuredVoteRevisionEvidence()!
    expect(validations.count, "the first reader must not load or validate it again").toBe(1)
    expect(isSealedVoteRevisionEvidence(loaded)).toBe(true)
    expect(lookupStore()?.sealedIndexes.has(loaded)).toBe(true)
    expect(lookupStore()?.sealedExpectedRevisions.has(loaded)).toBe(true)
  })
})
