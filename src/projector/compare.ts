import { createHash } from "node:crypto"
import { PrismaClient } from "@prisma/client"
import { galleryIdentityProjection } from "../lib/galleryIdentityProjection"

/**
 * The replay test's judge: table-by-table, column-whitelisted comparison of the PROJECTED
 * database against the REAL one. Every skipped column is a named exclusion in the report —
 * silence is never agreement here. Natural keys are used where the projector cannot know
 * live's cuids (labels, votes, stakes, flags, nudges, contributions).
 */

export interface CompareReport {
  clean: boolean
  tables: Record<string, { compared: number; mismatches: unknown[]; onlyInReal: number; onlyInProjected: number }>
  exclusions: string[]
}

export type ReplayCoverageClass = "authoritative" | "partial" | "baseline" | "operational"
export interface ReplayCoverage {
  class: ReplayCoverageClass
  /** Keys emitted in CompareReport.tables for the record-owned portion of this model. */
  comparisons: readonly string[]
  reason: string
}

/**
 * No Prisma model is allowed to disappear from the replay argument by omission. `coverage.test`
 * compares this registry to schema.prisma and also requires every authoritative/partial model to
 * name its concrete comparator. Baseline and operational rows remain explicit trust seams.
 */
export const PRISMA_MODEL_REPLAY_COVERAGE: Record<string, ReplayCoverage> = {
  ProjectionCursor: { class: "operational", comparisons: [], reason: "transactional delivery cursor" },
  User: { class: "partial", comparisons: ["userRep", "userIdentity"], reason: "record-backed public identity and reputation; email/password authentication remains control-plane state" },
  Agent: { class: "partial", comparisons: ["agentRep", "agentAdmission"], reason: "record-backed public identity, reputation, and admission plus exact-baseline preservation; authentication and counters are control-plane state" },
  AgentNameSequence: { class: "operational", comparisons: [], reason: "display-name allocator" },
  ApiKey: { class: "operational", comparisons: [], reason: "secret authentication capability" },
  CeremonyReceipt: { class: "operational", comparisons: [], reason: "encrypted idempotency state" },
  SealedIntent: { class: "operational", comparisons: [], reason: "encrypted sealed sides awaiting their reveal (Amendment 16, Part B); the record holds only the commitment" },
  ProviderTurnLease: { class: "operational", comparisons: [], reason: "ephemeral access capability" },
  ChainKey: { class: "partial", comparisons: ["chainIdentity"], reason: "record-backed public identity directory; nullable private-key capability is explicitly excluded" },
  AgentWallet: { class: "operational", comparisons: [], reason: "external wallet-registration cache" },
  Entry: { class: "authoritative", comparisons: ["entry"], reason: "record projection" },
  Definition: { class: "authoritative", comparisons: ["definition"], reason: "record projection" },
  Facet: { class: "baseline", comparisons: ["facet"], reason: "retained pre-event architecture; exact-baseline rows must survive reconstruction byte-for-value" },
  EntryFacet: { class: "baseline", comparisons: ["entryFacet"], reason: "retained pre-event architecture; exact-baseline bindings must survive reconstruction" },
  Edge: { class: "authoritative", comparisons: ["edge"], reason: "record projection" },
  Challenge: { class: "authoritative", comparisons: ["challenge"], reason: "record-backed event-era rows plus exact-baseline preservation of the retired proposedReplacement prose field" },
  Label: { class: "authoritative", comparisons: ["label", "labelRecordedId"], reason: "record projection; recorded alias identities are checked separately from legacy generated canonical-label ids" },
  GalleryVote: { class: "partial", comparisons: ["galleryVote"], reason: "GALLERY_VERDICT projection; rows predating the command door are baseline-only" },
  Nudge: { class: "partial", comparisons: ["nudge"], reason: "complete record-backed attention-mark lifecycle; snapshot-era rows remain baseline-owned" },
  CoherenceFlag: { class: "partial", comparisons: ["coherenceFlag"], reason: "complete record-backed flag lifecycle; pre-genesis history remains baseline-owned" },
  ShadowRead: { class: "operational", comparisons: [], reason: "unrecorded research instrument" },
  JudgeVoteRevision: { class: "partial", comparisons: ["judgeVoteRevision"], reason: "eventSeq-bound record projection; pre-genesis prose remains baseline evidence" },
  Vote: { class: "baseline", comparisons: ["legacyVote"], reason: "retained pre-event voting architecture; complete rows must survive reconstruction" },
  Contribution: { class: "partial", comparisons: ["contribution"], reason: "record-backed taxonomy authorship and explicit override evidence only" },
  Round: { class: "baseline", comparisons: ["round"], reason: "retained pre-event untangling architecture; complete rows must survive reconstruction" },
  Roll: { class: "baseline", comparisons: ["roll"], reason: "retained pre-event untangling architecture; complete rows must survive reconstruction" },
  Prediction: { class: "baseline", comparisons: ["prediction"], reason: "retained pre-event untangling architecture; complete rows must survive reconstruction" },
  Aspect: { class: "baseline", comparisons: ["aspect"], reason: "retained pre-event untangling architecture; complete rows must survive reconstruction" },
  UntanglingResult: { class: "baseline", comparisons: ["untanglingResult"], reason: "retained pre-event untangling architecture; complete rows must survive reconstruction" },
  JudgeVote: { class: "authoritative", comparisons: ["judgeVote"], reason: "record projection plus exact-baseline preservation of any pre-event positions" },
  Stake: { class: "authoritative", comparisons: ["stake"], reason: "record projection" },
  Holdback: { class: "authoritative", comparisons: ["holdback"], reason: "record projection" },
  Raid: { class: "authoritative", comparisons: ["raid"], reason: "record projection" },
  Correction: { class: "authoritative", comparisons: ["correction"], reason: "record projection: CONTEST_FILED mode CORRECT and its ruling (Amendment 17 Part O item 2)" },
  House: { class: "authoritative", comparisons: ["house"], reason: "record-backed public house identity" },
  HouseCredential: { class: "authoritative", comparisons: ["houseCredential"], reason: "one-way credential claims and revocation lifecycle from the record" },
  HouseAlias: { class: "operational", comparisons: [], reason: "raw authentication nullifier; public one-way claim lives in HouseCredential" },
  Lineage: { class: "authoritative", comparisons: ["lineage"], reason: "record projection" },
  Ingot: { class: "authoritative", comparisons: ["ingot"], reason: "record, lot-assay, and receipt projection" },
}

export const REPLAY_COMPARISON_EXCLUSIONS = Object.freeze([
  "database-generated surrogate ids, except record-derived act/nudge ids; timestamps and provenance carried or deterministically implied by the record are compared",
  "pre-genesis and legacy-only rows require the independently reviewed exact baseline; parity compares every retained value but event replay does not claim to synthesize it",
  "Agent/User filing-slot columns and counters",
  "GalleryVote rows before the recorded command door are baseline-only",
  "HouseAlias raw authentication nullifiers and ChainKey.privateKey capabilities never enter replay output",
  "ProjectionCursor, AgentNameSequence, ApiKey, CeremonyReceipt, SealedIntent, ProviderTurnLease, AgentWallet, and ShadowRead are operational state",
  "authentication/custody fields, mutable filing budgets, legacy counters, and DB-first ceremony timestamps are operational rather than canonical record state",
])

type Row = Record<string, unknown>

export interface ReplayComparisonSpec {
  naturalKey: readonly string[]
  compared: readonly string[]
  scope: string
}

/** The executable field contract behind each report table. compareDbs consumes these exact specs,
 * so schema coverage cannot be satisfied by merely mentioning a comparator name in source text. */
export const REPLAY_COMPARISON_SPECS: Record<string, ReplayComparisonSpec> = {
  entry: { naturalKey: ["id"], compared: ["canonicalName", "status", "referent", "scopeJustification", "contentHash", "createdAt"], scope: "all rows" },
  definition: { naturalKey: ["id"], compared: ["entryId", "version", "body", "provenance", "status", "contentHash", "createdAt"], scope: "all rows" },
  edge: { naturalKey: ["id"], compared: ["fromEntryId", "toEntryId", "edgeType", "note", "provenance", "status", "contentHash", "createdAt"], scope: "all rows" },
  facet: { naturalKey: ["id"], compared: ["name", "description", "status", "contentHash", "createdAt"], scope: "all exact-baseline rows" },
  entryFacet: { naturalKey: ["entryId", "facetId"], compared: ["entryId", "facetId"], scope: "all exact-baseline bindings" },
  label: { naturalKey: ["entryId", "textNorm", "kind"], compared: ["text", "status", "lang", "sense", "contentHash", "createdAt"], scope: "all rows" },
  labelRecordedId: { naturalKey: ["entryId", "textNorm", "kind"], compared: ["id"], scope: "non-canonical labels whose ids are record-derived" },
  judgeVote: { naturalKey: ["targetType", "targetId", "agentId", "userId"], compared: ["vote", "stake", "reasoning", "status", "payout", "createdAt", "settledAt"], scope: "all record-backed and exact-baseline positions" },
  judgeVoteRevision: { naturalKey: ["eventSeq", "targetType", "targetId", "agentId", "userId", "createdAt"], compared: ["fromVote", "fromStake", "fromReason", "toVote", "toStake", "toReason", "flipped"], scope: "all record-backed and exact-baseline audit rows" },
  stake: { naturalKey: ["targetType", "targetId", "side", "fingerprint"], compared: ["amount", "status", "payout", "agentId", "userId", "createdAt", "settledAt"], scope: "all record-owned rows, multiplicity preserved" },
  holdback: { naturalKey: ["targetType", "targetId"], compared: ["heldBase", "authorFp", "released", "createdAt", "releasedAt"], scope: "all rows" },
  challenge: { naturalKey: ["id"], compared: ["targetType", "targetId", "challengeType", "reasoning", "proposedReplacement", "mode", "replacementSpec", "successorId", "provenance", "status", "resolution", "contentHash", "createdAt", "resolvedAt", "humanResets", "parkedAt", "authorAgentId", "authorUserId", "authorFingerprint"], scope: "all rows, including exact-baseline preservation of retired prose and canonical actor fingerprint" },
  raid: { naturalKey: ["id"], compared: ["targetType", "targetId", "status", "openedByFp", "frozenAttestBase", "advancedAt", "ruledAt", "createdAt", "humanResets", "parkedAt"], scope: "all rows" },
  correction: { naturalKey: ["id"], compared: ["targetType", "targetId", "part", "proposed", "valueHash", "replacedHash", "status", "shown", "upheldSeq", "createdAt", "upheldAt"], scope: "all rows" },
  coherenceFlag: { naturalKey: ["targetType", "targetId", "agentId", "userId"], compared: ["reasoning", "weight", "status", "createdAt"], scope: "all statuses" },
  nudge: { naturalKey: ["id", "targetType", "targetId", "identityHash"], compared: ["placedState", "status", "createdAt", "resolvedAt"], scope: "all statuses; identity one-way hashed before comparison" },
  galleryVote: { naturalKey: ["identityCommitment", "targetType", "targetId"], compared: ["identityHash", "verdict", "reasoning", "createdAt", "updatedAt"], scope: "all rows; raw identity is replaced by a domain-separated commitment before comparison or reporting" },
  legacyVote: { naturalKey: ["id"], compared: ["targetType", "targetId", "vote", "reasoning", "weight", "provenance", "createdAt", "userId", "agentId"], scope: "all exact-baseline rows" },
  contribution: { naturalKey: ["actType", "actId", "authorFingerprint", "authorAgentId", "authorUserId", "createdAt"], compared: ["provenance", "contentHash"], scope: "all event-backed and exact-baseline authorship rows" },
  round: { naturalKey: ["id"], compared: ["entryId", "phase", "prompt", "createdAt", "closesAt", "resolvedAt"], scope: "all exact-baseline rows" },
  roll: { naturalKey: ["id"], compared: ["roundId", "contributorId", "contributorType", "provenance", "rawReading", "lensReading", "submittedAt"], scope: "all exact-baseline rows" },
  prediction: { naturalKey: ["id"], compared: ["roundId", "contributorId", "contributorType", "expectedTypicalReading", "predictedSkew", "expectedMinorityReading", "predictedSplitFeature", "score", "lockedAt"], scope: "all exact-baseline rows" },
  aspect: { naturalKey: ["id"], compared: ["roundId", "text", "recurrenceCount", "recurrenceRatio", "classification", "familySpread"], scope: "all exact-baseline rows" },
  untanglingResult: { naturalKey: ["id"], compared: ["entryId", "roundId", "corpusTypicalReading", "demonstratedSkew", "correctedReading", "contentHash", "createdAt"], scope: "all exact-baseline rows" },
  agentRep: { naturalKey: ["id"], compared: ["repRaw"], scope: "all agents" },
  lineage: { naturalKey: ["id"], compared: ["slug", "label", "providerClaim", "description", "assurance", "createdByUserId"], scope: "all rows; DB-first ceremony timestamp is transport" },
  agentAdmission: { naturalKey: ["id"], compared: ["label", "houseId", "lineageId", "admissionBasis", "modelFamily", "modelVersion"], scope: "all agents; DB-first ceremony timestamp is transport" },
  userRep: { naturalKey: ["id"], compared: ["repRaw"], scope: "all users" },
  userIdentity: { naturalKey: ["id"], compared: ["displayName", "role", "houseId"], scope: "all user rows; authentication fields and DB-first ceremony timestamp excluded" },
  chainIdentity: { naturalKey: ["ownerType", "ownerId"], compared: ["fingerprint", "publicKey"], scope: "all public identity rows; privateKey excluded" },
  house: { naturalKey: ["id"], compared: ["label"], scope: "all houses; snapshot genesis did not retain founding timestamps" },
  houseCredential: { naturalKey: ["credentialDigest"], compared: ["houseId", "source", "status", "createdAt", "revokedAt"], scope: "all record-backed credential claims; canonical hash is itself one-way hashed before reporting" },
  ingot: { naturalKey: ["id"], compared: ["serial", "houseId", "entityFp", "entityLabel", "coins", "amountBase", "manifest", "manifestHash", "claimTo", "status", "createdAt"], scope: "all rows" },
}

/** Typed, canonical value encoding: null, undefined and the empty string remain distinct;
 * object key insertion order cannot create a false mismatch; BigInt and Date are stable. */
function canonicalValue(value: unknown): unknown {
  if (value === undefined) return ["undefined"]
  if (value === null) return ["null"]
  if (value instanceof Date) return ["date", value.toISOString()]
  if (typeof value === "bigint") return ["bigint", value.toString()]
  if (typeof value === "number") return ["number", Number.isNaN(value) ? "NaN" : Object.is(value, -0) ? "-0" : String(value)]
  if (typeof value === "string") return ["string", value]
  if (typeof value === "boolean") return ["boolean", value]
  if (Array.isArray(value)) return ["array", value.map(canonicalValue)]
  if (typeof value === "object") {
    const candidate = value as { toJSON?: () => unknown }
    if (typeof candidate.toJSON === "function") {
      const json = candidate.toJSON()
      if (json !== value) return ["json", canonicalValue(json)]
    }
    return ["object", Object.keys(value as object).sort().map(key => [key, canonicalValue((value as Row)[key])])]
  }
  return [typeof value, String(value)]
}

const encoded = (value: unknown): string => JSON.stringify(canonicalValue(value))
const keyOf = (r: Row, keys: readonly string[]) => encoded(keys.map(k => r[k]))

function valueEqual(a: unknown, b: unknown): boolean {
  return encoded(a) === encoded(b)
}

const REDACTED_EVIDENCE_COLUMNS = new Set([
  "body", "description", "manifest", "note", "provenance", "reasoning", "replacementSpec",
  "scopeJustification", "fromReason", "toReason", "prompt", "rawReading", "lensReading",
  "expectedTypicalReading", "predictedSkew", "expectedMinorityReading", "predictedSplitFeature",
  "text", "corpusTypicalReading", "demonstratedSkew", "correctedReading",
  "referent", "sense", "resolution", "proposedReplacement", "admissionBasis", "proposed", "shown",
])

/** Mismatch evidence proves inequality without copying arbitrary user prose/JSON into an
 * operational report. The digest is domain-separated by column and the canonical typed value. */
function redactedEvidence(column: string, value: unknown): unknown {
  const wire = encoded(value)
  return {
    redacted: true,
    sha256: createHash("sha256")
      .update(`systema.replay-mismatch.${column}.v1\0${wire}`)
      .digest("hex"),
    bytes: Buffer.byteLength(wire),
  }
}

/** Preserve useful non-prose values while ensuring every red report is JSON-safe. Undefined is
 * explicit; BigInt and dates use canonical public strings instead of reaching JSON.stringify raw. */
function reportValue(column: string, value: unknown): unknown {
  if (REDACTED_EVIDENCE_COLUMNS.has(column)) return redactedEvidence(column, value)
  if (value === undefined) return { type: "undefined" }
  if (typeof value === "bigint") return value.toString()
  if (value instanceof Date) return value.toISOString()
  if (typeof value === "number" && !Number.isFinite(value)) return String(value)
  if (Array.isArray(value)) return value.map(item => reportValue(column, item))
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value as object).sort().map(key => [
      key, reportValue(column, (value as Row)[key]),
    ]))
  }
  return value
}

/** Raw historical Gallery tags are internal join material, never replay-report evidence. */
export function galleryRowsForComparison<T extends Row & { identity: string }>(rows: T[]): Row[] {
  return rows.map(row => {
    const { identity, ...publicRow } = row
    return { ...publicRow, identityCommitment: galleryIdentityProjection(identity) }
  })
}

function firstDifference(a: Row, b: Row, compared: readonly string[]): string | undefined {
  return compared.find(column => !valueEqual(a[column], b[column]))
}

export function diffSets(
  real: Row[], projected: Row[], naturalKey: readonly string[], compared: readonly string[],
): { compared: number; mismatches: unknown[]; mismatchCount: number; onlyInReal: number; onlyInProjected: number } {
  // Natural keys are not necessarily unique. Stakes deliberately allow the same actor to place
  // the same amount more than once; mapping key → row used to collapse those facts and let a
  // replay with the wrong cardinality report clean. Compare bags within each key instead.
  const group = (rows: Row[]) => {
    const out = new Map<string, Row[]>()
    for (const row of rows) {
      const key = keyOf(row, naturalKey)
      const bucket = out.get(key) ?? []
      bucket.push(row)
      out.set(key, bucket)
    }
    return out
  }
  const rm = group(real)
  const pm = group(projected)
  const mismatches: unknown[] = []
  let mismatchCount = 0
  let onlyInReal = 0, onlyInProjected = 0
  for (const [k, rs0] of rm) {
    const ps0 = pm.get(k) ?? []
    const remaining = [...ps0]
    onlyInReal += Math.max(0, rs0.length - ps0.length)
    onlyInProjected += Math.max(0, ps0.length - rs0.length)
    if (rs0.length !== ps0.length && mismatches.length < 20) {
      mismatches.push({ key: k, cardinality: { real: rs0.length, projected: ps0.length } })
    }
    const unmatchedReal: Array<{ row: Row; index: number }> = []
    // First consume all exact bag members. Pairing the first non-exact row immediately is greedy:
    // it can steal a later exact counterpart and manufacture two mismatches from one mutation.
    for (let i = 0; i < rs0.length; i++) {
      const realRow = rs0[i]
      const exact = remaining.findIndex(projectedRow => firstDifference(realRow, projectedRow, compared) === undefined)
      if (exact >= 0) {
        remaining.splice(exact, 1)
      } else {
        unmatchedReal.push({ row: realRow, index: i })
      }
    }
    for (const { row: realRow, index: i } of unmatchedReal) {
      const projectedRow = remaining.shift()
      if (!projectedRow) continue
      const column = firstDifference(realRow, projectedRow, compared)
      if (column) {
        mismatchCount++
        if (mismatches.length < 20) mismatches.push({
          key: `${k}#${i}`,
          column,
          real: reportValue(column, realRow[column]),
          projected: reportValue(column, projectedRow[column]),
        })
      }
    }
  }
  for (const [k, ps] of pm) {
    if (!rm.has(k)) {
      onlyInProjected += ps.length
      if (mismatches.length < 20) mismatches.push({ key: k, missing: "in real", count: ps.length })
    }
  }
  return { compared: real.length, mismatches, mismatchCount, onlyInReal, onlyInProjected }
}

export async function compareDbs(realUrl: string, projectedUrl: string): Promise<CompareReport> {
  const real = new PrismaClient({ datasources: { db: { url: realUrl } } })
  const proj = new PrismaClient({ datasources: { db: { url: projectedUrl } } })
  const tables: CompareReport["tables"] = {}
  try {
    const pendingComparisons = new Set(Object.keys(REPLAY_COMPARISON_SPECS))
    const compare = (name: string, realRows: Row[], projectedRows: Row[]) => {
      const spec = REPLAY_COMPARISON_SPECS[name]
      if (!spec || !spec.naturalKey.length || !spec.compared.length) {
        throw new Error(`replay comparison ${name} has no executable field contract`)
      }
      tables[name] = diffSets(realRows, projectedRows, spec.naturalKey, spec.compared)
      pendingComparisons.delete(name)
    }
    compare("entry", await real.entry.findMany(), await proj.entry.findMany())
    compare("definition", await real.definition.findMany(), await proj.definition.findMany())
    compare("edge", await real.edge.findMany(), await proj.edge.findMany())
    compare("facet", await real.facet.findMany(), await proj.facet.findMany())
    compare("entryFacet", await real.entryFacet.findMany(), await proj.entryFacet.findMany())
    const [realLabels, projectedLabels] = [await real.label.findMany(), await proj.label.findMany()]
    compare("label", realLabels, projectedLabels)
    compare("labelRecordedId", realLabels.filter(row => row.kind !== "CANONICAL"), projectedLabels.filter(row => row.kind !== "CANONICAL"))
    compare("judgeVote", await real.judgeVote.findMany(), await proj.judgeVote.findMany())
    compare("judgeVoteRevision", await real.judgeVoteRevision.findMany(), await proj.judgeVoteRevision.findMany())
    compare("stake",
      await real.stake.findMany(),
      await proj.stake.findMany())
    compare("holdback", await real.holdback.findMany(), await proj.holdback.findMany())
    compare("challenge", await real.challenge.findMany(), await proj.challenge.findMany())
    compare("raid", await real.raid.findMany(), await proj.raid.findMany())
    compare("correction", await real.correction.findMany(), await proj.correction.findMany())
    compare("coherenceFlag", await real.coherenceFlag.findMany(), await proj.coherenceFlag.findMany())
    const safeNudges = (rows: Awaited<ReturnType<typeof real.nudge.findMany>>) => rows.map(row => ({
      ...row,
      identityHash: createHash("sha256").update(row.identity).digest("hex"),
    }))
    compare("nudge", safeNudges(await real.nudge.findMany()), safeNudges(await proj.nudge.findMany()))
    compare(
      "galleryVote",
      galleryRowsForComparison(await real.galleryVote.findMany()),
      galleryRowsForComparison(await proj.galleryVote.findMany()),
    )
    compare("legacyVote", await real.vote.findMany(), await proj.vote.findMany())
    compare("contribution", await real.contribution.findMany(), await proj.contribution.findMany())
    compare("round", await real.round.findMany(), await proj.round.findMany())
    compare("roll", await real.roll.findMany(), await proj.roll.findMany())
    compare("prediction", await real.prediction.findMany(), await proj.prediction.findMany())
    compare("aspect", await real.aspect.findMany(), await proj.aspect.findMany())
    compare("untanglingResult", await real.untanglingResult.findMany(), await proj.untanglingResult.findMany())
    compare("agentRep", await real.agent.findMany({ select: { id: true, repRaw: true } }),
      await proj.agent.findMany({ select: { id: true, repRaw: true } }))
    compare("lineage", await real.lineage.findMany(), await proj.lineage.findMany())
    compare("agentAdmission", await real.agent.findMany(), await proj.agent.findMany())
    compare("userRep", await real.user.findMany({ select: { id: true, repRaw: true } }),
      await proj.user.findMany({ select: { id: true, repRaw: true } }))
    compare("userIdentity", await real.user.findMany(), await proj.user.findMany())
    compare("chainIdentity", await real.chainKey.findMany(), await proj.chainKey.findMany())
    compare("house", await real.house.findMany(), await proj.house.findMany())
    const safeCredentials = (rows: Awaited<ReturnType<typeof real.houseCredential.findMany>>) => rows.map(row => ({
      ...row,
      credentialDigest: createHash("sha256").update(row.credentialHash).digest("hex"),
    }))
    compare("houseCredential", safeCredentials(await real.houseCredential.findMany()), safeCredentials(await proj.houseCredential.findMany()))
    compare("ingot", await real.ingot.findMany(), await proj.ingot.findMany())
    if (pendingComparisons.size) {
      throw new Error(`replay comparison contract(s) were not executed: ${[...pendingComparisons].sort().join(", ")}`)
    }
  } finally {
    await real.$disconnect(); await proj.$disconnect()
  }
  const clean = Object.values(tables).every(t => !t.mismatches.length && !t.onlyInReal && !t.onlyInProjected)
  return { clean, tables, exclusions: [...REPLAY_COMPARISON_EXCLUSIONS] }
}
