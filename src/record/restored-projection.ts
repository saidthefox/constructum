import type { CoreState } from "../core/types"
import type { CanonicalHouseCredentialProjection } from "../projector/house-credentials"
import {
  AUTHORITATIVE_PARITY_SPECS,
  partitionAuthoritativeProjectionRows,
  type AuthoritativeProjectionName,
  type AuthoritativeProjectionRows,
} from "./authoritative-projection"
import {
  diffIsClean,
  diffStates,
  type DiffReport,
  type ExpectedIngotProjection,
  type LiveView,
} from "./diff"
import { canonicalDecimalString, canonicalIntegerString } from "./projection-commitment"
import type { ProjectionSnapshotRows, RetainedProjectionRows } from "./projection-snapshot"
import {
  authoritativeRemainderDigest,
  isRetainedAuthoritativeRemainderBaseline,
  isRetainedGalleryBaseline,
  isRetainedIngotSetBaseline,
  retainedAuthoritativeRemainderProfile,
  retainedIngotBaselineProfile,
  retainedIngotSetDigest,
} from "./retained-projection-baselines"
import { buildIdentityProjection, buildOpenVoteProjection } from "./projection-view"

const HEX_64 = /^[0-9a-f]{64}$/
type JsonObject = Record<string, unknown>
type Parser = (value: unknown, label: string) => unknown

export interface RestoredProjectionSnapshot extends ProjectionSnapshotRows {
  schema: "systema.restored-projection-snapshot.v4"
  cursor: { seq: number; eventHash: string }
}

export interface RestoredAuthoritativeRemainderEvidence {
  category: AuthoritativeProjectionName
  rows: number
  digest: string
  retained: boolean
  baseline: { rows: number; digest: string } | null
}

export interface RestoredProjectionComparison {
  clean: boolean
  report: DiffReport
  authoritativeRemainders: RestoredAuthoritativeRemainderEvidence[]
  retainedIngots: {
    rows: number
    digest: string
    retained: boolean
    baseline: { rows: number; digest: string } | null
  }
  rowCounts: Record<keyof RestoredProjectionSnapshot, number | string>
}

function exactObject(value: unknown, label: string, keys: readonly string[]): JsonObject {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be an object`)
  }
  const object = value as JsonObject
  const actual = Object.keys(object).sort()
  const expected = [...keys].sort()
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw new Error(`${label} has unexpected or missing fields (expected ${expected.join(",")})`)
  }
  return object
}

const text: Parser = (value, label) => {
  if (typeof value !== "string") throw new Error(`${label} must be a string`)
  return value
}
const nullableText: Parser = (value, label) => value === null ? null : text(value, label)
const hash: Parser = (value, label) => {
  const result = text(value, label) as string
  if (!HEX_64.test(result)) throw new Error(`${label} must be a lowercase SHA-256 value`)
  return result
}
const nullableHash: Parser = (value, label) => value === null ? null : hash(value, label)
const bool: Parser = (value, label) => {
  if (typeof value !== "boolean") throw new Error(`${label} must be boolean`)
  return value
}
const safeInteger: Parser = (value, label) => {
  if (!Number.isSafeInteger(value) || (value as number) < 0 || Object.is(value, -0)) {
    throw new Error(`${label} must be a non-negative safe integer`)
  }
  return value
}
const nullableSafeInteger: Parser = (value, label) => value === null ? null : safeInteger(value, label)
const decimal: Parser = (value, label) => {
  const raw = text(value, label) as string
  const canonical = canonicalDecimalString(raw, label)
  if (canonical !== raw) throw new Error(`${label} must use the exact canonical decimal spelling`)
  return raw
}
const integer: Parser = (value, label) => {
  const raw = text(value, label) as string
  const canonical = canonicalIntegerString(raw, label)
  if (canonical !== raw) throw new Error(`${label} must use the exact canonical integer spelling`)
  return raw
}
const nullableDecimal: Parser = (value, label) => value === null ? null : decimal(value, label)
const nullableInteger: Parser = (value, label) => value === null ? null : integer(value, label)
const instant: Parser = (value, label) => {
  const result = text(value, label) as string
  const parsed = new Date(result)
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== result) {
    throw new Error(`${label} must be a canonical UTC millisecond instant`)
  }
  return result
}
const nullableInstant: Parser = (value, label) => value === null ? null : instant(value, label)

const ROW_SCHEMAS: Record<keyof ProjectionSnapshotRows, Readonly<Record<string, Parser>>> = {
  entries: { id: text, canonicalNameCommitment: hash, status: text, referent: text,
    scopeJustificationCommitment: hash, contentHash: nullableText, createdAt: instant },
  definitions: { id: text, entryId: text, version: safeInteger, bodyCommitment: hash,
    provenanceCommitment: hash, status: text, contentHash: nullableText, createdAt: instant },
  edges: { id: text, fromEntryId: text, toEntryId: text, edgeType: text, noteCommitment: hash,
    provenanceCommitment: hash, status: text, contentHash: nullableText, createdAt: instant },
  labels: { id: text, entryId: text, textNormCommitment: hash, kind: text, textCommitment: hash,
    status: text, lang: text, senseCommitment: hash, contentHash: nullableText, createdAt: instant },
  chainKeys: { ownerType: text, ownerId: text, fingerprint: hash, publicKey: text },
  agents: { id: text, labelCommitment: hash, modelFamilyCommitment: hash,
    modelVersionCommitment: hash, admissionBasisCommitment: hash, houseId: nullableText,
    lineageId: nullableText, repRaw: decimal, createdAt: instant },
  users: { id: text, displayNameCommitment: hash, houseId: nullableText, role: text,
    repRaw: decimal, createdAt: instant },
  houses: { id: text, labelCommitment: hash, createdAt: instant },
  lineages: { id: text, slugCommitment: hash, labelCommitment: hash,
    providerClaimCommitment: hash, descriptionCommitment: hash, assurance: text,
    createdByUserIdCommitment: hash, createdAt: instant },
  judgeVotes: { targetType: text, targetId: text, agentId: nullableText, userId: nullableText,
    vote: text, stake: decimal, reasoningCommitment: hash, status: text,
    payout: nullableDecimal, createdAt: instant, settledAt: nullableInstant },
  stakes: { targetType: text, targetId: text, side: text, amount: integer, fingerprint: text,
    status: text, payout: nullableInteger, agentId: nullableText, userId: nullableText,
    createdAt: instant, settledAt: nullableInstant },
  galleryVotes: { id: text, targetType: text, targetId: text, identityKey: hash, verdict: text,
    reasoningCommitment: hash, createdAt: instant, updatedAt: instant },
  challenges: { id: text, targetType: text, targetId: text, challengeType: text,
    reasoningCommitment: hash, proposedReplacementCommitment: hash, mode: text,
    replacementSpecCommitment: hash, successorId: nullableText, provenanceCommitment: hash,
    status: text, resolutionCommitment: hash, contentHash: nullableText, createdAt: instant,
    resolvedAt: nullableInstant, humanResets: safeInteger, parkedAt: nullableInstant,
    authorAgentId: nullableText, authorUserId: nullableText, authorFingerprint: nullableText },
  raids: { id: text, targetType: text, targetId: text, status: text, openedByFp: text,
    frozenAttestBase: nullableInteger, advancedAt: nullableInstant, ruledAt: nullableInstant,
    createdAt: instant, humanResets: safeInteger, parkedAt: nullableInstant },
  holdbacks: { targetType: text, targetId: text, heldBase: integer, authorFp: text,
    released: bool, createdAt: instant, releasedAt: nullableInstant },
  nudges: { id: text, targetType: text, targetId: text, identityCommitment: hash,
    placedStateCommitment: hash, status: text, createdAt: instant, resolvedAt: nullableInstant },
  coherenceFlags: { targetType: text, targetId: text, reasoningCommitment: hash,
    weight: decimal, status: text, agentId: nullableText, userId: nullableText, createdAt: instant },
  judgeVoteRevisions: { eventSeq: nullableSafeInteger, targetType: text, targetId: text,
    agentId: nullableText, userId: nullableText, fromVote: text, fromStake: decimal,
    fromReasonCommitment: hash, toVote: text, toStake: decimal, toReasonCommitment: hash,
    flipped: bool, createdAt: instant },
  contributions: { actType: text, actId: text, provenanceCommitment: hash,
    contentHash: nullableText, createdAt: instant, authorAgentId: nullableText,
    authorUserId: nullableText, authorFingerprint: nullableText },
  ingots: { id: text, houseId: text, entityFp: text, entityLabelCommitment: hash,
    coins: integer, amountBase: integer, manifestCommitment: hash, manifestHash: hash,
    claimToCommitment: hash, status: text, createdAt: instant },
  houseCredentials: { credentialKey: hash, houseId: text, sourceCommitment: hash,
    status: text, createdAt: instant, revokedAt: nullableInstant },
  corrections: { id: text, targetType: text, targetId: text, part: text,
    proposedCommitment: hash, valueHash: hash, replacedHash: nullableHash, status: text,
    shownCommitment: hash, upheldSeq: nullableSafeInteger, createdAt: instant,
    upheldAt: nullableInstant },
  facet: { id: text, nameCommitment: hash, descriptionCommitment: hash, status: text,
    contentHash: nullableText, createdAt: instant },
  entryFacet: { entryId: text, facetId: text },
  legacyVote: { id: text, targetType: text, targetId: text, vote: text,
    reasoningCommitment: hash, weight: decimal, provenanceCommitment: hash,
    createdAt: instant, userId: nullableText, agentId: nullableText },
  round: { id: text, entryId: text, phase: text, promptCommitment: hash, createdAt: instant,
    closesAt: nullableInstant, resolvedAt: nullableInstant },
  roll: { id: text, roundId: text, contributorId: text, contributorType: text,
    provenanceCommitment: hash, rawReadingCommitment: hash, lensReadingCommitment: hash,
    submittedAt: instant },
  prediction: { id: text, roundId: text, contributorId: text, contributorType: text,
    expectedTypicalReadingCommitment: hash, predictedSkewCommitment: hash,
    expectedMinorityReadingCommitment: hash, predictedSplitFeatureCommitment: hash,
    score: nullableSafeInteger, lockedAt: instant },
  aspect: { id: text, roundId: text, textCommitment: hash, recurrenceCount: safeInteger,
    recurrenceRatio: decimal, classification: text, familySpread: safeInteger },
  untanglingResult: { id: text, entryId: text, roundId: text,
    corpusTypicalReadingCommitment: hash, demonstratedSkewCommitment: hash,
    correctedReadingCommitment: hash, contentHash: nullableText, createdAt: instant },
}

function parseRows(value: unknown, name: keyof ProjectionSnapshotRows): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${name} must be an array`)
  const schema = ROW_SCHEMAS[name]
  return value.map((candidate, index) => {
    const label = `${name}[${index}]`
    const row = exactObject(candidate, label, Object.keys(schema))
    return Object.fromEntries(Object.entries(schema).map(([field, parse]) => [
      field, parse(row[field], `${label}.${field}`),
    ]))
  })
}

function assertUnique(rows: readonly JsonObject[], fields: readonly string[], label: string): void {
  const seen = new Set<string>()
  for (const row of rows) {
    const key = JSON.stringify(fields.map(field => row[field]))
    if (seen.has(key)) throw new Error(`restored projection snapshot has duplicate ${label} natural keys`)
    seen.add(key)
  }
}

const UNIQUE_KEYS: Partial<Record<keyof ProjectionSnapshotRows, readonly string[]>> = {
  entries: ["id"], definitions: ["id"], edges: ["id"], labels: ["id"],
  chainKeys: ["ownerType", "ownerId"],
  agents: ["id"], users: ["id"], houses: ["id"], lineages: ["id"],
  judgeVotes: ["targetType", "targetId", "agentId", "userId"],
  galleryVotes: ["identityKey", "targetType", "targetId"], challenges: ["id"], raids: ["id"],
  holdbacks: ["targetType", "targetId"], nudges: ["id"],
  coherenceFlags: ["targetType", "targetId", "agentId", "userId"],
  ingots: ["id"],
  houseCredentials: ["credentialKey"], facet: ["id"], entryFacet: ["entryId", "facetId"],
  legacyVote: ["id"], round: ["id"], roll: ["id"], prediction: ["id"], aspect: ["id"],
  untanglingResult: ["id"], corrections: ["id"],
}

/** Parse the psql export as an exact capability schema. Missing families, added fields, unsafe
 * numbers, and duplicate natural keys all fail before comparison. */
export function parseRestoredProjectionSnapshot(value: unknown): RestoredProjectionSnapshot {
  const rowNames = Object.keys(ROW_SCHEMAS) as Array<keyof ProjectionSnapshotRows>
  const root = exactObject(value, "restored projection snapshot", ["schema", "cursor", ...rowNames])
  if (root.schema !== "systema.restored-projection-snapshot.v4") {
    throw new Error("restored projection snapshot has an unsupported schema")
  }
  const cursor = exactObject(root.cursor, "restored projection snapshot.cursor", ["seq", "eventHash"])
  const rows = Object.fromEntries(rowNames.map(name => [name, parseRows(root[name], name)])) as unknown as ProjectionSnapshotRows
  for (const [name, fields] of Object.entries(UNIQUE_KEYS) as Array<[keyof ProjectionSnapshotRows, readonly string[]]>) {
    assertUnique(rows[name] as unknown as JsonObject[], fields, name)
  }
  assertUnique(
    rows.judgeVoteRevisions.filter(row => row.eventSeq !== null) as unknown as JsonObject[],
    ["eventSeq"],
    "judgeVoteRevisions with an event sequence",
  )
  for (const [index, row] of rows.houseCredentials.entries()) {
    if (row.status !== "ACTIVE" && row.status !== "REVOKED") {
      throw new Error(`houseCredentials[${index}].status must be ACTIVE or REVOKED`)
    }
    if ((row.status === "ACTIVE") !== (row.revokedAt === null)) {
      throw new Error(`houseCredentials[${index}] has an inconsistent status/revokedAt lifecycle`)
    }
  }
  return {
    schema: "systema.restored-projection-snapshot.v4",
    cursor: {
      seq: safeInteger(cursor.seq, "restored projection snapshot.cursor.seq") as number,
      eventHash: hash(cursor.eventHash, "restored projection snapshot.cursor.eventHash") as string,
    },
    ...rows,
  }
}

function rowCounts(snapshot: RestoredProjectionSnapshot): Record<keyof RestoredProjectionSnapshot, number | string> {
  return Object.fromEntries(Object.entries(snapshot).map(([key, value]) => [
    key, Array.isArray(value) ? value.length : key === "cursor" ? 1 : String(value),
  ])) as Record<keyof RestoredProjectionSnapshot, number | string>
}

function buildRestoredLiveView(
  snapshot: RestoredProjectionSnapshot,
  expectedAuthoritative: AuthoritativeProjectionRows,
  genesisTs: Date,
  genesisHash: string,
): {
  view: LiveView
  remainders: RestoredAuthoritativeRemainderEvidence[]
  remainderRows: AuthoritativeProjectionRows
} {
  const identity = buildIdentityProjection({
    chainKeys: snapshot.chainKeys, agents: snapshot.agents, users: snapshot.users,
    houses: snapshot.houses, lineages: snapshot.lineages, genesisTs, genesisHash,
  })
  const openVotes = buildOpenVoteProjection(
    snapshot.judgeVotes.filter(row => row.status === "OPEN"), identity.fpOf, genesisTs, genesisHash,
  )
  identity.issues.push(...openVotes.issues)
  const actorOf = (agentId: string | null, userId: string | null): string | null =>
    agentId && !userId ? identity.fpOf.get(`agent:${agentId}`) ?? null
      : userId && !agentId ? identity.fpOf.get(`user:${userId}`) ?? null : null
  const allAuthoritative: AuthoritativeProjectionRows = {
    entry: snapshot.entries.map(row => ({ ...row })),
    definition: snapshot.definitions.map(row => ({ ...row })),
    edge: snapshot.edges.map(row => ({ ...row })),
    label: snapshot.labels.map(row => ({ ...row, recordId: row.kind === "CANONICAL" ? null : row.id })),
    challenge: snapshot.challenges.map(row => ({ ...row })),
    raid: snapshot.raids.map(row => ({ ...row })),
    holdback: snapshot.holdbacks.map(row => ({ ...row })),
    nudge: snapshot.nudges.map(row => ({ ...row })),
    coherenceFlag: snapshot.coherenceFlags.map(row => ({ ...row, actor: actorOf(row.agentId, row.userId) })),
    contribution: snapshot.contributions.map(row => ({ ...row })),
    judgeVoteRevision: snapshot.judgeVoteRevisions.map(row => ({ ...row, actor: actorOf(row.agentId, row.userId) })),
    judgeVote: snapshot.judgeVotes.map(row => ({ ...row, actor: actorOf(row.agentId, row.userId) })),
    stake: snapshot.stakes.map(row => ({ ...row, actor: row.fingerprint })),
    galleryVote: snapshot.galleryVotes.map(row => ({ ...row })),
    house: snapshot.houses.map(row => ({ ...row })),
    lineage: snapshot.lineages.map(row => ({ ...row })),
    agent: snapshot.agents.map(row => ({ ...row })),
    user: snapshot.users.map(row => ({ ...row })),
    correction: snapshot.corrections.map(row => ({ ...row })),
  }
  const partition = partitionAuthoritativeProjectionRows(allAuthoritative, expectedAuthoritative, genesisTs)
  const remainders = (Object.keys(AUTHORITATIVE_PARITY_SPECS) as AuthoritativeProjectionName[]).map(category => {
    const rows = partition.retainedRemainder[category]
    const retained = isRetainedAuthoritativeRemainderBaseline(genesisHash, category, rows)
    return {
      category, rows: rows.length, digest: authoritativeRemainderDigest(category, rows), retained,
      baseline: retainedAuthoritativeRemainderProfile(genesisHash, category) ?? null,
    }
  })
  const retained: RetainedProjectionRows = {
    facet: snapshot.facet, entryFacet: snapshot.entryFacet, legacyVote: snapshot.legacyVote,
    round: snapshot.round, roll: snapshot.roll, prediction: snapshot.prediction,
    aspect: snapshot.aspect, untanglingResult: snapshot.untanglingResult,
  }
  const view: LiveView = {
    acts: [
      ...snapshot.entries.map(row => ({ id: row.id, kind: "ENTRY", status: row.status })),
      ...snapshot.definitions.map(row => ({ id: row.id, kind: "DEFINITION", status: row.status, entryId: row.entryId })),
      ...snapshot.edges.map(row => ({ id: row.id, kind: "EDGE", status: row.status,
        fromEntryId: row.fromEntryId, toEntryId: row.toEntryId, edgeType: row.edgeType })),
      ...snapshot.labels.filter(row => row.kind !== "CANONICAL").map(row => ({
        id: row.id, kind: "LABEL", status: row.status, entryId: row.entryId,
      })),
    ],
    canonicalLabels: snapshot.labels.filter(row => row.kind === "CANONICAL").map(row => ({
      id: row.id, entryId: row.entryId, textNormCommitment: row.textNormCommitment,
      lang: row.lang, status: row.status,
    })),
    houses: identity.houses, lineages: identity.lineages, identities: identity.identities,
    projectionIntegrity: identity.issues, balances: [], reps: identity.reps,
    openVotes: openVotes.votes,
    openStakes: snapshot.stakes.filter(row => row.status === "OPEN").map(row => ({
      targetType: row.targetType, targetId: row.targetId, fingerprint: row.fingerprint,
      side: row.side, amountBase: row.amount,
    })),
    gallery: snapshot.galleryVotes.map(row => ({
      targetType: row.targetType, targetId: row.targetId, identityKey: row.identityKey,
      verdict: row.verdict,
      retainedBaseline: isRetainedGalleryBaseline(genesisHash, {
        id: row.id, targetType: row.targetType, targetId: row.targetId,
        verdict: row.verdict, createdAt: row.createdAt,
      }),
    })),
    ingots: snapshot.ingots, credentials: snapshot.houseCredentials,
    authoritative: partition.compared, retained,
  }
  return { view, remainders, remainderRows: partition.retainedRemainder }
}

/** Pure, side-effect-free restored projection comparison. */
export function compareRestoredProjectionSnapshot(
  snapshot: RestoredProjectionSnapshot,
  state: CoreState,
  expectedIngots: readonly ExpectedIngotProjection[],
  expectedAuthoritative: AuthoritativeProjectionRows,
  expectedCredentials: readonly CanonicalHouseCredentialProjection[],
  genesisTs: Date,
  genesisHash: string,
): RestoredProjectionComparison {
  if (state.seq !== snapshot.cursor.seq) {
    throw new Error(`restored fold reached ${state.seq}, not projection cursor ${snapshot.cursor.seq}`)
  }
  if (!Number.isFinite(genesisTs.getTime()) || !HEX_64.test(genesisHash)) {
    throw new Error("restored projection comparison has an invalid genesis binding")
  }
  const { view, remainders, remainderRows } = buildRestoredLiveView(
    snapshot, expectedAuthoritative, genesisTs, genesisHash,
  )
  const report = diffStates(state, view, {
    chainFrozen: true, genesisHash, genesisTs, expectedIngots, expectedCredentials,
    expectedAuthoritative, authoritativeRemainderRows: remainderRows,
  })
  const compared = Object.keys(report.authoritative).sort()
  const required = Object.keys(AUTHORITATIVE_PARITY_SPECS).sort()
  if (compared.length !== required.length || compared.some((name, index) => name !== required[index])) {
    throw new Error("restored parity did not execute every authoritative projection comparator")
  }
  const expectedIngotIds = new Set(expectedIngots.map(ingot => ingot.id))
  const retainedIngotRows = snapshot.ingots.filter(ingot => !expectedIngotIds.has(ingot.id))
  const retainedIngots = {
    rows: retainedIngotRows.length,
    digest: retainedIngotSetDigest(retainedIngotRows),
    retained: isRetainedIngotSetBaseline(genesisHash, retainedIngotRows),
    baseline: retainedIngotBaselineProfile(genesisHash) ?? null,
  }
  return {
    clean: diffIsClean(report), report, authoritativeRemainders: remainders,
    retainedIngots, rowCounts: rowCounts(snapshot),
  }
}
