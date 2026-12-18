import { readFileSync } from "node:fs"
import { join } from "node:path"
import { spawnSync } from "node:child_process"
import { describe, expect, it } from "vitest"
import type { CoreState } from "../../core/types"
import type { CanonicalHouseCredentialProjection } from "../../projector/house-credentials"
import {
  AUTHORITATIVE_PARITY_SPECS,
  type AuthoritativeProjectionRows,
} from "../authoritative-projection"
import { committedText } from "../projection-commitment"
import type {
  AgentProjectionRow,
  ChainKeyProjectionRow,
  CorrectionProjectionRow,
  HouseCredentialProjectionRow,
  HouseProjectionRow,
  JudgeVoteRevisionProjectionRow,
  LineageProjectionRow,
  UserProjectionRow,
} from "../projection-snapshot"
import {
  compareRestoredProjectionSnapshot,
  parseRestoredProjectionSnapshot,
  type RestoredProjectionSnapshot,
} from "../restored-projection"

const at = "2026-02-01T00:00:00.000Z"
const genesisTs = new Date("2026-01-01T00:00:00.000Z")
const genesisHash = "b".repeat(64)
const headHash = "a".repeat(64)
const digest = "c".repeat(64)

function emptySnapshot(): RestoredProjectionSnapshot {
  return {
    schema: "systema.restored-projection-snapshot.v4",
    cursor: { seq: 0, eventHash: headHash },
    entries: [], definitions: [], edges: [], labels: [], chainKeys: [], agents: [], users: [],
    houses: [], lineages: [], judgeVotes: [], stakes: [], galleryVotes: [], challenges: [], raids: [],
    holdbacks: [], nudges: [], coherenceFlags: [], judgeVoteRevisions: [], contributions: [], ingots: [],
    houseCredentials: [], corrections: [], facet: [], entryFacet: [], legacyVote: [], round: [], roll: [],
    prediction: [], aspect: [], untanglingResult: [],
  }
}

function emptyAuthoritative(): AuthoritativeProjectionRows {
  return Object.fromEntries(Object.keys(AUTHORITATIVE_PARITY_SPECS).map(name => [name, []])) as unknown as AuthoritativeProjectionRows
}

function state(): CoreState {
  return {
    seq: 0,
    ts: genesisTs.toISOString(),
    dials: {},
    keys: { court: "court", governance: "governance", sequencer: "sequencer" },
    actors: {}, attestations: {}, houses: {}, lineages: {}, credentialToHouse: {}, revokedCredentials: {},
    acts: {}, challenges: {}, raids: {}, amendments: {}, pendingActivations: [], laws: {}, burns: {},
    flags: {}, nudges: {}, gallery: {}, ingots: {}, names: {}, votes: {}, stakes: {},
    supply: {
      coinMintedBase: 0n, coinBurnedBase: 0n, escrowPoolBase: 0n,
      repMintedMilli: 0n, repBurnedMilli: 0n,
    },
  }
}

const house = (id = "house"): HouseProjectionRow => ({ id, labelCommitment: digest, createdAt: at })
const lineage = (id = "lineage"): LineageProjectionRow => ({
  id, slugCommitment: digest, labelCommitment: digest, providerClaimCommitment: digest,
  descriptionCommitment: digest, assurance: "KEEPER_CHARTERED",
  createdByUserIdCommitment: digest, createdAt: at,
})
const agent = (id = "agent"): AgentProjectionRow => ({
  id, labelCommitment: digest, modelFamilyCommitment: digest, modelVersionCommitment: digest,
  admissionBasisCommitment: digest, houseId: null, lineageId: null, repRaw: "0", createdAt: at,
})
const user = (id = "user"): UserProjectionRow => ({
  id, displayNameCommitment: digest, houseId: null, role: "USER", repRaw: "0", createdAt: at,
})
const chainKey = (ownerId = "agent"): ChainKeyProjectionRow => ({
  ownerType: "agent", ownerId, fingerprint: digest, publicKey: "public-key",
})
const revision = (eventSeq: number | null = 1): JudgeVoteRevisionProjectionRow => ({
  eventSeq, targetType: "ENTRY", targetId: "entry", agentId: null, userId: null,
  fromVote: "ADVANCE", fromStake: "1", fromReasonCommitment: digest,
  toVote: "STRIKE", toStake: "2", toReasonCommitment: digest, flipped: true, createdAt: at,
})
const credential = (raw = "record-credential"): HouseCredentialProjectionRow => ({
  credentialKey: committedText(
    "HouseCredential", [["credentialHash", raw]], "credentialHash", raw,
  ),
  houseId: "house", sourceCommitment: committedText(
    "HouseCredential", [["credentialHash", raw]], "source", "found:world-id",
  ),
  status: "ACTIVE", createdAt: at, revokedAt: null,
})

describe("commitment-only restored projection snapshot", () => {
  it("requires every versioned projection family and rejects any extra field", () => {
    expect(parseRestoredProjectionSnapshot(emptySnapshot())).toEqual(emptySnapshot())
    for (const name of Object.keys(emptySnapshot())) {
      if (name === "schema" || name === "cursor") continue
      const missing = structuredClone(emptySnapshot()) as unknown as Record<string, unknown>
      delete missing[name]
      expect(() => parseRestoredProjectionSnapshot(missing), name).toThrow(/unexpected or missing fields/)
    }
    expect(() => parseRestoredProjectionSnapshot({ ...emptySnapshot(), secret: "raw" }))
      .toThrow(/unexpected or missing fields/)
    const rawProse = emptySnapshot() as unknown as Record<string, unknown>
    rawProse.nudges = [{
      id: "nudge", targetType: "ENTRY", targetId: "entry", identityCommitment: digest,
      placedStateCommitment: digest, status: "ACTIVE", createdAt: at, resolvedAt: null,
      identity: "reusable-human-identity",
    }]
    expect(() => parseRestoredProjectionSnapshot(rawProse)).toThrow(/unexpected or missing fields/)
  })

  it("rejects malformed hashes, unsafe JSON numbers, non-canonical decimals, and timestamps", () => {
    const cases: Array<[string, (snapshot: Record<string, unknown>) => void, RegExp]> = [
      ["hash", snapshot => { snapshot.houses = [{ ...house(), labelCommitment: "bad" }] }, /SHA-256/],
      ["unsafe", snapshot => { snapshot.prediction = [{
        id: "p", roundId: "r", contributorId: "a", contributorType: "agent",
        expectedTypicalReadingCommitment: digest, predictedSkewCommitment: digest,
        expectedMinorityReadingCommitment: digest, predictedSplitFeatureCommitment: digest,
        score: Number.MAX_SAFE_INTEGER + 1, lockedAt: at,
      }] }, /safe integer/],
      ["decimal", snapshot => { snapshot.agents = [{ ...agent(), repRaw: "01" }] }, /canonical decimal/],
      ["negative-zero", snapshot => { snapshot.agents = [{ ...agent(), repRaw: "-0" }] }, /negative zero/],
      ["timestamp", snapshot => { snapshot.houses = [{ ...house(), createdAt: "2026-02-01 00:00:00" }] }, /canonical UTC/],
    ]
    for (const [label, mutate, message] of cases) {
      const candidate = emptySnapshot() as unknown as Record<string, unknown>
      mutate(candidate)
      expect(() => parseRestoredProjectionSnapshot(candidate), label).toThrow(message)
    }
  })

  it("refuses duplicate directory, key, revision, credential, and baseline-only natural keys", () => {
    const cases: Array<[string, keyof RestoredProjectionSnapshot, unknown[]]> = [
      ["houses", "houses", [house(), house()]],
      ["lineages", "lineages", [lineage(), lineage()]],
      ["agents", "agents", [agent(), agent()]],
      ["users", "users", [user(), user()]],
      ["chainKeys", "chainKeys", [chainKey(), chainKey()]],
      ["judgeVoteRevisions", "judgeVoteRevisions", [revision(7), revision(7)]],
      ["houseCredentials", "houseCredentials", [credential(), credential()]],
      ["entryFacet", "entryFacet", [
        { entryId: "entry", facetId: "facet" }, { entryId: "entry", facetId: "facet" },
      ]],
    ]
    for (const [label, family, rows] of cases) {
      const candidate = emptySnapshot() as unknown as Record<string, unknown>
      candidate[family] = rows
      expect(() => parseRestoredProjectionSnapshot(candidate), label).toThrow(/duplicate/)
    }
    const nullLegacyRevisions = emptySnapshot()
    nullLegacyRevisions.judgeVoteRevisions = [revision(null), revision(null)]
    expect(parseRestoredProjectionSnapshot(nullLegacyRevisions).judgeVoteRevisions).toHaveLength(2)
  })

  it("carries the corrections' table in v4 (Amendment 17 Part O item 2.5), and refuses v3 and every malformed row", () => {
    const upheld: CorrectionProjectionRow = {
      id: "correction-1", targetType: "DEFINITION", targetId: "definition", part: "horizon",
      proposedCommitment: digest, valueHash: "d".repeat(64), replacedHash: "e".repeat(64), status: "ACCEPTED",
      shownCommitment: digest, upheldSeq: 42, createdAt: at, upheldAt: at,
    }
    const pending: CorrectionProjectionRow = {
      ...upheld, id: "correction-2", targetType: "ENTRY", targetId: "entry", part: "scope", replacedHash: null,
      status: "PENDING", upheldSeq: null, upheldAt: null,
    }
    const snapshot = emptySnapshot()
    snapshot.corrections = [upheld, pending]
    expect(parseRestoredProjectionSnapshot(snapshot).corrections).toEqual([upheld, pending])

    const v3 = { ...snapshot, schema: "systema.restored-projection-snapshot.v3" }
    expect(() => parseRestoredProjectionSnapshot(v3)).toThrow(/unsupported schema/)
    const { corrections: _omitted, ...v3Shape } = v3
    expect(() => parseRestoredProjectionSnapshot(v3Shape)).toThrow(/unexpected or missing fields/)
    const { corrections: _missing, ...missing } = snapshot
    expect(() => parseRestoredProjectionSnapshot(missing)).toThrow(/unexpected or missing fields/)
    const cases: Array<[string, unknown[], RegExp]> = [
      ["extra field", [{ ...upheld, proposed: "the value as filed" }], /unexpected or missing fields/],
      ["duplicate id", [upheld, { ...pending, id: upheld.id }], /duplicate corrections natural keys/],
      ["proposed text", [{ ...upheld, proposedCommitment: "the value as filed" }], /SHA-256/],
      ["shown text", [{ ...upheld, shownCommitment: "the body as shown" }], /SHA-256/],
      ["value hash", [{ ...upheld, valueHash: "D".repeat(64) }], /SHA-256/],
      ["replaced hash", [{ ...upheld, replacedHash: "" }], /SHA-256/],
      ["seq", [{ ...upheld, upheldSeq: -1 }], /safe integer/],
      ["instant", [{ ...upheld, upheldAt: "2026-02-01 00:00:00" }], /canonical UTC/],
    ]
    for (const [label, rows, message] of cases) {
      const candidate = emptySnapshot() as unknown as Record<string, unknown>
      candidate.corrections = rows
      expect(() => parseRestoredProjectionSnapshot(candidate), label).toThrow(message)
    }
  })

  it("validates the complete credential lifecycle without exposing its record commitment", () => {
    const active = credential()
    const revoked = { ...credential("revoked"), status: "REVOKED" as const, revokedAt: at }
    const snapshot = emptySnapshot()
    snapshot.houseCredentials = [active, revoked]
    expect(parseRestoredProjectionSnapshot(snapshot).houseCredentials).toEqual([active, revoked])
    for (const changed of [
      { ...active, status: "REVOKED" as const },
      { ...active, revokedAt: at },
      { ...revoked, status: "ACTIVE" as const },
      { ...revoked, revokedAt: null },
    ]) {
      const malformed = emptySnapshot()
      malformed.houseCredentials = [changed]
      expect(() => parseRestoredProjectionSnapshot(malformed)).toThrow(/inconsistent status\/revokedAt lifecycle/)
    }
    expect(JSON.stringify(snapshot)).not.toContain("record-credential")
    expect(JSON.stringify(snapshot)).not.toContain("found:world-id")
  })

  it("makes each credential lifecycle field mutation, deletion, and addition visible", () => {
    const raw: CanonicalHouseCredentialProjection = {
      credentialHash: "record-credential", houseId: "house", source: "found:world-id",
      status: "ACTIVE", createdAt: at, revokedAt: null,
    }
    const snapshot = emptySnapshot()
    snapshot.houseCredentials = [credential()]
    const expected = emptyAuthoritative()
    const fields: Array<keyof HouseCredentialProjectionRow> = [
      "houseId", "sourceCommitment", "status", "createdAt", "revokedAt",
    ]
    for (const field of fields) {
      const changed = structuredClone(snapshot)
      const row = changed.houseCredentials[0]
      if (field === "revokedAt") {
        row.status = "REVOKED"
        row.revokedAt = at
      } else if (field === "status") {
        row.status = "REVOKED"
        row.revokedAt = at
      } else row[field] = (field === "createdAt" ? "2026-02-01T00:00:00.001Z" : digest.replace(/^c/, "d")) as never
      const result = compareRestoredProjectionSnapshot(
        changed, state(), [], expected, [raw], genesisTs, genesisHash,
      )
      expect(result.report.summary, field).toHaveProperty(`credentials.${field}Mismatch`)
      expect(result.clean, field).toBe(false)
    }
    const deleted = compareRestoredProjectionSnapshot(
      emptySnapshot(), state(), [], expected, [raw], genesisTs, genesisHash,
    )
    expect(deleted.report.summary).toHaveProperty("credentials.missingInLive")
    const extra = emptySnapshot()
    extra.houseCredentials = [credential("extra")]
    const added = compareRestoredProjectionSnapshot(extra, state(), [], expected, [], genesisTs, genesisHash)
    expect(added.report.summary).toHaveProperty("credentials.missingInShadow")
  })

  it("requires mandatory whole-set remainder evidence through the restored path", () => {
    const result = compareRestoredProjectionSnapshot(
      emptySnapshot(), state(), [], emptyAuthoritative(), [], genesisTs, genesisHash,
    )
    expect(result.authoritativeRemainders).toHaveLength(Object.keys(AUTHORITATIVE_PARITY_SPECS).length)
    expect(result.authoritativeRemainders.every(row => row.retained === false)).toBe(true)
    expect(result.report.summary["projectionIntegrity.retainedAuthoritativeRemainderSetMismatch"])
      .toBe(Object.keys(AUTHORITATIVE_PARITY_SPECS).length)
    expect(result.clean).toBe(false)
  })

  it("keeps the restored SQL export on fixed safe views and exact field allowlists", () => {
    const sql = readFileSync(join(process.cwd(), "tools/ops/restored-projection-snapshot.sql"), "utf8")
    expect(sql).toContain("systema.restored-projection-snapshot.v4")
    expect(sql).toContain("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
    expect(sql).toContain("pg_temp.systema_projection_pick")
    expect(sql).not.toMatch(/SELECT\s+\*/i)
    expect(sql).not.toMatch(/FROM public\."?(?:Entry|Definition|Edge|Challenge|Contribution|User|house_credential|gallery_vote)"?/)
    expect(sql).not.toContain("credential_hash")
    expect(sql).not.toContain("identity_hash")
    for (const view of [
      "entry", "definition", "edge", "label", "chain_key", "agent", "user", "house", "lineage",
      "judge_vote", "stake", "gallery_vote", "challenge", "raid", "holdback", "nudge",
      "coherence_flag", "judge_vote_revision", "contribution", "ingot", "house_credential",
      "facet", "entry_facet", "vote", "round", "roll", "prediction", "aspect",
      "untangling_result", "projection_cursor", "correction",
    ]) expect(sql, view).toContain(`public.systema_diagnostics_${view}`)
  })

  it("loads the real restored CLI far enough to catch a missing imported export", () => {
    const result = spawnSync(
      join(process.cwd(), "node_modules/.bin/tsx"),
      [join(process.cwd(), "tools/verify-restored-projection-parity.ts")],
      { cwd: process.cwd(), encoding: "utf8" },
    )
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("usage: verify-restored-projection-parity.ts")
    expect(result.stderr).not.toMatch(/does not provide an export|is not a function/)
  })
})
