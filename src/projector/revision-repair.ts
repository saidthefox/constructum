import { createHash } from "node:crypto"
import { canonical } from "../core/canonical"
import type { AnyEventEnvelope, CoreState } from "../core/types"
import type { TransitionCompatibility } from "../verifier/transition-compatibility"
import { exactProjectionNumber, projectionStakeFromMilli, votePositionKey } from "./vote-revisions"
import type { CanonicalJudgmentPosition } from "./judgment-projection"
import {
  assessVoteRevisionAudit,
  storedVoteRevisionRowsEqual,
  type ExpectedVoteRevision,
  type StoredVoteRevision,
  type VoteOwner,
  type VoteRevisionRepairPlan,
} from "./revision-audit"

export const VOTE_REVISION_EVIDENCE_SCHEMA = "systema.vote-revision-repair-evidence.v1" as const
/** The keeper's 2026-09-15 decision, bound verbatim into every evidence file that relies on it. */
export const KEEPER_ATTESTED_DUMP_ATTESTATION = "keeper-attested 2026-09-15: the retained production PostgreSQL dump systema_2026-08-17.sql.gz is the baseline for judgment rows that already existed at genesis; no second reconstruction reviewer" as const
export const VOTE_REVISION_RESTORE_RECEIPT_SCHEMA = "systema.vote-revision-restore-verification.v1" as const

export interface StoredCurrentVote extends VoteOwner {
  id: string
  targetType: string
  targetId: string
  vote: string
  stake: number
  reasoning: string | null
  status: string
  payout: number | null
  createdAt: Date
  settledAt: Date | null
}

export interface CanonicalStandingVoteProof {
  clean: boolean
  canonicalPositions: number
  exactRecordBackedRows: number
  retainedBaselineRows: number
  issues: Array<{
    kind: "invalid-event" | "missing-owner" | "missing-row" | "duplicate-row" | "content-mismatch" |
      "unproved-baseline-row" | "unexpected-row" | "unknown-baseline-allowlist" | "canonical-owner-collision"
    eventSeq?: number
    rowIds?: string[]
    detail: string
  }>
  digest: string
}

export interface RawVoteRevisionRow {
  id: string
  eventSeq: number | null
  targetType: string
  targetId: string
  agentId: string | null
  userId: string | null
  fromVote: string
  fromStake: number
  fromReason: string | null
  toVote: string
  toStake: number
  toReason: string | null
  flipped: boolean
  createdAt: Date
}

export interface PostgresBackupReceiptV1 {
  schema: "systema.postgres-backup.v1"
  takenAt: string
  database: string
  databaseInstance: string
  dumpSha256: string
  projectionWindow: {
    before: { seq: number; eventHash: string }
    after: { seq: number; eventHash: string }
  }
}

export interface VoteRevisionRestoreVerificationReceipt {
  schema: typeof VOTE_REVISION_RESTORE_RECEIPT_SCHEMA
  verifiedAt: string
  backup: { dumpSha256: string; backupReceiptSha256: string }
  record: { headSeq: number; headHash: string }
  target: { database: string; databaseInstance: string; authoritativeScopeSha256: string }
  restored: { database: string; databaseInstance: string; authoritativeScopeSha256: string }
  receiptDigest: string
}

export interface VoteRevisionRepairBinding {
  release: { id: string }
  database: string
  databaseInstance: string
  record: {
    headSeq: number
    headHash: string
    eventsSha256: string
    genesisStateSha256: string
    verification: {
      mode: "constitutional-mixed"
      commandAuthProfile: string
      rulesets: string[]
      transitionCompatibilities: TransitionCompatibility[]
    }
  }
  backup: {
    receiptSha256: string
    dumpSha256: string
  }
  restoreVerification: {
    receiptSha256: string
    receiptDigest: string
    authoritativeScopeSha256: string
    restoredDatabase: string
    restoredDatabaseInstance: string
  }
  snapshotHydration: {
    source: "absent"
  } | {
    /** Single-keeper custody, disclosed as such. The dump postdates genesis, so it proves only
     * pre-genesis rows and the snapshot prose of positions the record did not touch before its cut. */
    source: "keeper-attested-retained-dump"
    attestation: typeof KEEPER_ATTESTED_DUMP_ATTESTATION
    dumpSha256: string
    recordCut: { seq: number; hash: string }
    databaseInstance: string
    currentVotes: ReturnType<typeof serializeStoredCurrentVote>[]
    baselineRevisions: ReturnType<typeof serializeStoredVoteRevision>[]
  } | {
    source: "independently-attested-exact-genesis"
    databaseInstance: string
    manifestSha256: string
    dumpSha256: string
    statementSha256: string
    retainedStateSha256: string
    reviewerKeyIds: string[]
    /** Complete relational rows read from the signed exact-genesis restore. These are the only
     * source for row identity, original creation time, and prose absent from folded genesis. */
    currentVotes: ReturnType<typeof serializeStoredCurrentVote>[]
  }
  schemaFingerprint: string
  projectionCursor: { seq: number; eventHash: string }
  allowedBaselineRows: string[]
  allowedBaselineCurrentVoteRows: string[]
  expectedRevisions: { count: number; digest: string }
  /** Complete record-derived facts. Count/digest alone cannot prove to a public reader whether the
   * first post-genesis cast repeated or abandoned prose retained only in an attested snapshot. */
  expectedRevisionFacts: ReturnType<typeof serializeExpectedVoteRevision>[]
  storedRevisionRows: { count: number; digest: string }
  standingPositions: CanonicalStandingVoteProof
  findings: {
    missingActors: Array<{ eventSeq: number; actor: string }>
    unmappableRows: Array<{ id: string; reason: string }>
  }
  plan: ReturnType<typeof serializeVoteRevisionRepairPlan>
  audit: ReturnType<typeof assessVoteRevisionAudit>
  forensic: {
    /** Complete pre-repair table snapshots. The evidence file is private (0600). */
    rows: ReturnType<typeof serializeRawVoteRevisionRow>[]
    currentVotes: ReturnType<typeof serializeStoredCurrentVote>[]
    classifications: Array<{ id: string; classes: string[] }>
  }
}

export interface VoteRevisionRepairEvidence {
  schema: typeof VOTE_REVISION_EVIDENCE_SCHEMA
  capturedAt: string
  binding: VoteRevisionRepairBinding
  evidenceDigest: string
}

const sha256 = (value: string | Buffer): string => createHash("sha256").update(value).digest("hex")
const isHex64 = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{64}$/.test(value)
const ownerKey = (owner: VoteOwner): string => JSON.stringify([owner.ownerType, owner.ownerId])
const positionKey = (owner: VoteOwner, targetType: string, targetId: string): string =>
  JSON.stringify([owner.ownerType, owner.ownerId, targetType, targetId])
const snapshotPositionKey = (fingerprint: string, targetType: string, targetId: string): string =>
  JSON.stringify([fingerprint, targetType, targetId])

const canonicalTimestamp = (value: unknown): value is string => {
  if (typeof value !== "string") return false
  const millis = Date.parse(value)
  return Number.isFinite(millis) && new Date(millis).toISOString() === value
}

const backupTimestamp = (value: unknown): value is string =>
  typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value) &&
  Number.isFinite(Date.parse(value))

export const serializeExpectedVoteRevision = (item: ExpectedVoteRevision) => ({
  eventSeq: item.eventSeq,
  createdAt: item.createdAt.toISOString(),
  targetType: item.targetType,
  targetId: item.targetId,
  ownerType: item.ownerType,
  ownerId: item.ownerId,
  fromVote: item.fromVote,
  fromStake: item.fromStake,
  ...(item.fromReason === undefined ? {} : { fromReason: item.fromReason }),
  toVote: item.toVote,
  toStake: item.toStake,
  toReason: item.toReason,
  flipped: item.flipped,
  certainty: item.certainty,
})

export const serializeRawVoteRevisionRow = (row: RawVoteRevisionRow) => ({
  id: row.id,
  eventSeq: row.eventSeq,
  targetType: row.targetType,
  targetId: row.targetId,
  agentId: row.agentId,
  userId: row.userId,
  fromVote: row.fromVote,
  fromStake: row.fromStake,
  fromReason: row.fromReason,
  toVote: row.toVote,
  toStake: row.toStake,
  toReason: row.toReason,
  flipped: row.flipped,
  createdAt: row.createdAt.toISOString(),
})

export const serializeStoredCurrentVote = (row: StoredCurrentVote) => ({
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
})

export const serializeStoredVoteRevision = (row: StoredVoteRevision) => ({
  id: row.id,
  eventSeq: row.eventSeq,
  ownerType: row.ownerType,
  ownerId: row.ownerId,
  targetType: row.targetType,
  targetId: row.targetId,
  fromVote: row.fromVote,
  fromStake: row.fromStake,
  fromReason: row.fromReason,
  toVote: row.toVote,
  toStake: row.toStake,
  toReason: row.toReason,
  flipped: row.flipped,
  createdAt: row.createdAt.toISOString(),
})

export function serializeVoteRevisionRepairPlan(plan: VoteRevisionRepairPlan) {
  return {
    bind: [...plan.bind].sort((a, b) => a.eventSeq - b.eventSeq || a.id.localeCompare(b.id)),
    bindRetimed: [...plan.bindRetimed].sort((a, b) => a.eventSeq - b.eventSeq || a.id.localeCompare(b.id)),
    insert: [...plan.insert].sort((a, b) => a.eventSeq - b.eventSeq).map(serializeExpectedVoteRevision),
    deleteExactDuplicates: [...plan.deleteExactDuplicates]
      .sort((a, b) => a.eventSeq - b.eventSeq || a.id.localeCompare(b.id)),
    deleteLegacy: [...plan.deleteLegacy].sort((a, b) => a.eventSeq - b.eventSeq || a.id.localeCompare(b.id)),
    baselineUnbound: [...plan.baselineUnbound].sort(),
    orphanedEventEra: [...plan.orphanedEventEra].sort(),
    ambiguous: [...plan.ambiguous]
      .map(item => ({ ...item, rowIds: [...item.rowIds].sort() }))
      .sort((a, b) => a.eventSeq - b.eventSeq || canonical(a).localeCompare(canonical(b))),
    conflicts: [...plan.conflicts]
      .sort((a, b) => a.eventSeq - b.eventSeq || a.rowId.localeCompare(b.rowId)),
  }
}

export const expectedVoteRevisionsDigest = (expected: readonly ExpectedVoteRevision[]): string =>
  sha256(canonical([...expected].sort((a, b) => a.eventSeq - b.eventSeq).map(serializeExpectedVoteRevision)))

export const storedVoteRevisionRowsDigest = (rows: readonly StoredVoteRevision[]): string =>
  sha256(canonical([...rows].sort((a, b) => a.id.localeCompare(b.id)).map(serializeStoredVoteRevision)))

/** Exact scope that can affect either the revision plan or the public current-position proof.
 * Database/cluster names are deliberately outside the digest so an independently restored dump
 * can be compared byte-for-byte at the semantic boundary that the repair will consume. */
export function voteRevisionAuthoritativeScopeDigest(input: {
  projectionCursor: { seq: number; eventHash: string }
  schemaFingerprint: string
  ownerByFingerprint: ReadonlyMap<string, VoteOwner>
  rawRevisionRows: readonly RawVoteRevisionRow[]
  currentVotes: readonly StoredCurrentVote[]
}): string {
  const owners = [...input.ownerByFingerprint]
    .map(([fingerprint, owner]) => ({ fingerprint, ownerType: owner.ownerType, ownerId: owner.ownerId }))
    .sort((left, right) => left.fingerprint.localeCompare(right.fingerprint) ||
      left.ownerType.localeCompare(right.ownerType) || left.ownerId.localeCompare(right.ownerId))
  const revisions = [...input.rawRevisionRows]
    .sort((left, right) => left.id.localeCompare(right.id))
    .map(serializeRawVoteRevisionRow)
  const currentVotes = [...input.currentVotes]
    .sort((left, right) => left.id.localeCompare(right.id))
    .map(serializeStoredCurrentVote)
  return sha256(canonical({
    schema: "systema.vote-revision-authoritative-scope.v1",
    projectionCursor: input.projectionCursor,
    schemaFingerprint: input.schemaFingerprint,
    owners,
    revisions,
    currentVotes,
  }))
}

const restoreReceiptDigest = (receipt: Omit<VoteRevisionRestoreVerificationReceipt, "receiptDigest">): string =>
  sha256(canonical(receipt))

export function assertVoteRevisionRestoreVerificationReceipt(
  value: unknown,
  expected?: {
    dumpSha256: string
    backupReceiptSha256: string
    headSeq: number
    headHash: string
    targetDatabase: string
    targetDatabaseInstance: string
    targetScopeSha256: string
    restoredDatabase?: string
    restoredDatabaseInstance?: string
  },
): asserts value is VoteRevisionRestoreVerificationReceipt {
  const receipt = value as VoteRevisionRestoreVerificationReceipt | null
  if (!receipt || receipt.schema !== VOTE_REVISION_RESTORE_RECEIPT_SCHEMA ||
      !canonicalTimestamp(receipt.verifiedAt) || !isHex64(receipt.backup?.dumpSha256) ||
      !isHex64(receipt.backup?.backupReceiptSha256) || !Number.isSafeInteger(receipt.record?.headSeq) ||
      receipt.record.headSeq < 0 || !isHex64(receipt.record?.headHash) ||
      typeof receipt.target?.database !== "string" || !receipt.target.database ||
      !isHex64(receipt.target?.databaseInstance) || !isHex64(receipt.target?.authoritativeScopeSha256) ||
      typeof receipt.restored?.database !== "string" || !receipt.restored.database ||
      !isHex64(receipt.restored?.databaseInstance) || !isHex64(receipt.restored?.authoritativeScopeSha256) ||
      receipt.target.databaseInstance === receipt.restored.databaseInstance ||
      receipt.target.authoritativeScopeSha256 !== receipt.restored.authoritativeScopeSha256 ||
      !isHex64(receipt.receiptDigest)) {
    throw new Error("vote-revision restore verification receipt is malformed or does not prove an exact disposable restore")
  }
  const { receiptDigest, ...body } = receipt
  if (restoreReceiptDigest(body) !== receiptDigest) {
    throw new Error("vote-revision restore verification receipt digest mismatch")
  }
  if (expected && (receipt.backup.dumpSha256 !== expected.dumpSha256 ||
      receipt.backup.backupReceiptSha256 !== expected.backupReceiptSha256 ||
      receipt.record.headSeq !== expected.headSeq || receipt.record.headHash !== expected.headHash ||
      receipt.target.database !== expected.targetDatabase ||
      receipt.target.databaseInstance !== expected.targetDatabaseInstance ||
      receipt.target.authoritativeScopeSha256 !== expected.targetScopeSha256 ||
      (expected.restoredDatabase !== undefined && receipt.restored.database !== expected.restoredDatabase) ||
      (expected.restoredDatabaseInstance !== undefined &&
        receipt.restored.databaseInstance !== expected.restoredDatabaseInstance))) {
    throw new Error("vote-revision restore verification receipt does not match the stopped repair cut")
  }
}

export function createVoteRevisionRestoreVerificationReceipt(input: {
  verifiedAt?: string
  dumpSha256: string
  backupReceiptSha256: string
  headSeq: number
  headHash: string
  targetDatabase: string
  targetDatabaseInstance: string
  targetScopeSha256: string
  restoredDatabase: string
  restoredDatabaseInstance: string
  restoredScopeSha256: string
}): VoteRevisionRestoreVerificationReceipt {
  const body: Omit<VoteRevisionRestoreVerificationReceipt, "receiptDigest"> = {
    schema: VOTE_REVISION_RESTORE_RECEIPT_SCHEMA,
    verifiedAt: input.verifiedAt ?? new Date().toISOString(),
    backup: { dumpSha256: input.dumpSha256, backupReceiptSha256: input.backupReceiptSha256 },
    record: { headSeq: input.headSeq, headHash: input.headHash },
    target: {
      database: input.targetDatabase,
      databaseInstance: input.targetDatabaseInstance,
      authoritativeScopeSha256: input.targetScopeSha256,
    },
    restored: {
      database: input.restoredDatabase,
      databaseInstance: input.restoredDatabaseInstance,
      authoritativeScopeSha256: input.restoredScopeSha256,
    },
  }
  const receipt = { ...body, receiptDigest: restoreReceiptDigest(body) }
  assertVoteRevisionRestoreVerificationReceipt(receipt)
  return receipt
}

/**
 * Independently prove the prose-bearing current JudgeVote rows before and after a revision repair.
 * This does not decide voting law: it compares each row with the last already-verified vote fact.
 */
export function proveCanonicalStandingVotes(
  events: readonly AnyEventEnvelope[],
  ownerByFingerprint: ReadonlyMap<string, VoteOwner>,
  rows: readonly StoredCurrentVote[],
  baselineCutTs: string,
  options: {
    snapshot?: CoreState
    snapshotReasons?: ReadonlyMap<string, string | null>
    attestedBaselineRows?: readonly StoredCurrentVote[]
    allowedBaselineRowIds?: readonly string[]
    /** Must come from the same retained replay used to derive revisions. */
    canonicalPositions?: readonly CanonicalJudgmentPosition[]
  } = {},
): CanonicalStandingVoteProof {
  const baselineMs = Date.parse(baselineCutTs)
  if (!Number.isFinite(baselineMs)) throw new Error("canonical snapshot cut is invalid")
  const issues: CanonicalStandingVoteProof["issues"] = []
  const expected = new Map<string, {
    owner: VoteOwner
    source: "snapshot" | "record"
    eventSeq?: number
    targetType: string
    targetId: string
    vote: string
    stake: number
    reasoning?: string | null
    createdAt?: Date
    retainedAtGenesis?: boolean
    status?: CanonicalJudgmentPosition["status"]
    payout?: number | null
    settledAt?: Date | null
    lastLifecycleSeq?: number
  }>()
  const expectedActor = new Map<string, string>()
  const claimCanonicalOwnerPosition = (
    key: string,
    actor: string,
    eventSeq?: number,
  ): boolean => {
    const priorActor = expectedActor.get(key)
    if (priorActor !== undefined && priorActor !== actor) {
      issues.push({
        kind: "canonical-owner-collision",
        ...(eventSeq === undefined ? {} : { eventSeq }),
        detail: `canonical judgment signers ${priorActor} and ${actor} map to one public owner/target position`,
      })
      return false
    }
    expectedActor.set(key, actor)
    return true
  }

  if (options.canonicalPositions) {
    for (const position of options.canonicalPositions) {
      const owner = ownerByFingerprint.get(position.actor)
      if (!owner) {
        issues.push({
          kind: "missing-owner",
          ...(position.lastVoteSeq === undefined ? {} : { eventSeq: position.lastVoteSeq }),
          detail: `vote signer ${position.actor} has no canonical public owner`,
        })
        continue
      }
      const key = positionKey(owner, position.targetType, position.targetId)
      if (!claimCanonicalOwnerPosition(key, position.actor, position.lastVoteSeq)) continue
      expected.set(key, {
        owner,
        source: position.retainedAtGenesis ? "snapshot" : "record",
        ...(position.lastVoteSeq === undefined ? {} : { eventSeq: position.lastVoteSeq }),
        targetType: position.targetType,
        targetId: position.targetId,
        vote: position.vote,
        stake: position.stake,
        ...(position.reasoning === undefined ? {} : { reasoning: position.reasoning }),
        ...(position.createdAt ? { createdAt: position.createdAt } : {}),
        retainedAtGenesis: position.retainedAtGenesis,
        status: position.status,
        payout: position.payout,
        settledAt: position.settledAt,
        ...(position.lastLifecycleSeq === undefined ? {} : { lastLifecycleSeq: position.lastLifecycleSeq }),
      })
    }
  } else if (options.snapshot) {
    for (const [target, market] of Object.entries(options.snapshot.votes)) {
      const colon = target.indexOf(":")
      if (colon < 1) {
        issues.push({ kind: "invalid-event", detail: `snapshot vote target ${target} is malformed` })
        continue
      }
      const targetType = target.slice(0, colon)
      const targetId = target.slice(colon + 1)
      for (const [fingerprint, vote] of Object.entries(market)) {
        const owner = ownerByFingerprint.get(fingerprint)
        if (!owner) {
          issues.push({ kind: "missing-owner", detail: `snapshot vote signer ${fingerprint} has no canonical public owner` })
          continue
        }
        let stake: number
        try {
          stake = projectionStakeFromMilli(vote.stakeMilli, `snapshot vote for ${fingerprint}`)
        } catch (error) {
          issues.push({ kind: "invalid-event", detail: error instanceof Error ? error.message : String(error) })
          continue
        }
        const reasonKey = snapshotPositionKey(fingerprint, targetType, targetId)
        const key = positionKey(owner, targetType, targetId)
        if (!claimCanonicalOwnerPosition(key, fingerprint)) continue
        expected.set(key, {
          owner,
          source: "snapshot",
          targetType,
          targetId,
          vote: vote.dir,
          stake,
          ...(options.snapshotReasons?.has(reasonKey)
            ? { reasoning: options.snapshotReasons.get(reasonKey)! }
            : {}),
        })
      }
    }
  }

  for (const event of options.canonicalPositions ? [] : events) {
    if (event.kind !== "VOTE_CAST" && event.kind !== "VOTE_REVEAL") continue
    const targetType = event.payload.targetType
    const targetId = event.payload.targetId
    const vote = event.payload.vote
    const stakeText = event.payload.stakeMilli
    if (typeof targetType !== "string" || !targetType || typeof targetId !== "string" || !targetId ||
        typeof vote !== "string" || !vote || typeof stakeText !== "string" || !/^[0-9]+$/.test(stakeText)) {
      issues.push({ kind: "invalid-event", eventSeq: event.seq, detail: "vote fact lacks a canonical projection payload" })
      continue
    }
    const owner = ownerByFingerprint.get(event.actor)
    if (!owner) {
      issues.push({ kind: "missing-owner", eventSeq: event.seq, detail: `vote signer ${event.actor} has no projected public owner` })
      continue
    }
    let stake: number
    try {
      stake = projectionStakeFromMilli(stakeText, `vote at seq ${event.seq}`)
    } catch (error) {
      issues.push({ kind: "invalid-event", eventSeq: event.seq, detail: error instanceof Error ? error.message : String(error) })
      continue
    }
    const key = positionKey(owner, targetType, targetId)
    if (!claimCanonicalOwnerPosition(key, event.actor, event.seq)) continue
    expected.set(key, {
      owner,
      source: "record",
      eventSeq: event.seq,
      targetType,
      targetId,
      vote,
      stake,
      reasoning: typeof event.payload.reasoning === "string" ? event.payload.reasoning : null,
      createdAt: new Date(event.ts),
    })
  }

  const rowsByPosition = new Map<string, StoredCurrentVote[]>()
  for (const row of rows) {
    if (!Number.isFinite(row.stake) || row.stake < 0 ||
        (row.payout !== null && !Number.isFinite(row.payout)) ||
        !Number.isFinite(row.createdAt.getTime()) ||
        (row.settledAt !== null && !Number.isFinite(row.settledAt.getTime()))) {
      issues.push({
        kind: "content-mismatch",
        rowIds: [row.id],
        detail: "current judgment contains a non-finite number, invalid timestamp, or negative stake",
      })
    }
    const key = positionKey(row, row.targetType, row.targetId)
    rowsByPosition.set(key, [...(rowsByPosition.get(key) ?? []), row])
  }

  const allowedBaseline = new Set(options.allowedBaselineRowIds ?? [])
  const admittedAllowed = new Set<string>()
  const attestedById = new Map((options.attestedBaselineRows ?? []).map(row => [row.id, row]))
  const sameCurrentRow = (left: StoredCurrentVote, right: StoredCurrentVote): boolean =>
    left.id === right.id && left.ownerType === right.ownerType && left.ownerId === right.ownerId &&
    left.targetType === right.targetType && left.targetId === right.targetId && left.vote === right.vote &&
    exactProjectionNumber(left.stake, right.stake) && left.reasoning === right.reasoning && left.status === right.status &&
    ((left.payout === null && right.payout === null) ||
      (left.payout !== null && right.payout !== null && exactProjectionNumber(left.payout, right.payout))) &&
    left.createdAt.getTime() === right.createdAt.getTime() &&
    left.settledAt?.getTime() === right.settledAt?.getTime()
  const hasAttestedBaseline = (row: StoredCurrentVote): boolean => {
    const attested = attestedById.get(row.id)
    return !!attested && sameCurrentRow(row, attested)
  }
  const hasAttestedBaselineIdentity = (row: StoredCurrentVote): boolean => {
    const attested = attestedById.get(row.id)
    return !!attested && attested.ownerType === row.ownerType && attested.ownerId === row.ownerId &&
      attested.targetType === row.targetType && attested.targetId === row.targetId &&
      attested.createdAt.getTime() === row.createdAt.getTime()
  }
  const explicitlyAllowed = (row: StoredCurrentVote): boolean => {
    if (!allowedBaseline.has(row.id) || row.createdAt.getTime() >= baselineMs) return false
    admittedAllowed.add(row.id)
    return true
  }

  let exactRecordBackedRows = 0
  let retainedBaselineRows = 0
  for (const [key, wanted] of expected) {
    const matches = (rowsByPosition.get(key) ?? []).sort((a, b) => a.id.localeCompare(b.id))
    if (!matches.length) {
      issues.push({ kind: "missing-row", ...(wanted.eventSeq === undefined ? {} : { eventSeq: wanted.eventSeq }), detail: "canonical current judgment has no projection row" })
      continue
    }
    if (matches.length !== 1) {
      issues.push({
        kind: "duplicate-row", ...(wanted.eventSeq === undefined ? {} : { eventSeq: wanted.eventSeq }), rowIds: matches.map(row => row.id),
        detail: "multiple current judgment rows claim one canonical owner/target position",
      })
      continue
    }
    const row = matches[0]
    const positionMismatch = row.vote !== wanted.vote || !exactProjectionNumber(row.stake, wanted.stake)
    const reasoningMismatch = wanted.reasoning !== undefined && row.reasoning !== wanted.reasoning
    const payoutMismatch = wanted.payout !== undefined && (wanted.payout === null
      ? row.payout !== null
      : row.payout === null || !exactProjectionNumber(row.payout, wanted.payout))
    const lifecycleMismatch = wanted.status !== undefined && (row.status !== wanted.status || payoutMismatch ||
      row.settledAt?.getTime() !== wanted.settledAt?.getTime())
    if (positionMismatch || reasoningMismatch || lifecycleMismatch) {
      issues.push({
        kind: "content-mismatch",
        ...(wanted.lastLifecycleSeq === undefined
          ? wanted.eventSeq === undefined ? {} : { eventSeq: wanted.eventSeq }
          : { eventSeq: wanted.lastLifecycleSeq }),
        rowIds: [row.id],
        detail: "current judgment content or lifecycle disagrees with retained replay outcomes",
      })
      continue
    }
    const allowed = explicitlyAllowed(row)
    const baselineIdentity = wanted.retainedAtGenesis === true && row.createdAt.getTime() < baselineMs &&
      (hasAttestedBaselineIdentity(row) || allowed)
    // An upserting projector kept an attested pre-genesis row's identity and creation time when the
    // position's first recorded cast reached it; the fold can only date the position from that cast.
    // A bare allowlisted id is not enough: the baseline itself must attest that exact old row.
    const reusedBaselineRow = wanted.retainedAtGenesis !== true && wanted.createdAt !== undefined &&
      row.createdAt.getTime() < baselineMs && wanted.createdAt.getTime() >= baselineMs &&
      hasAttestedBaselineIdentity(row)
    if (wanted.createdAt && row.createdAt.getTime() !== wanted.createdAt.getTime() && !baselineIdentity && !reusedBaselineRow) {
      issues.push({
        kind: "content-mismatch", ...(wanted.eventSeq === undefined ? {} : { eventSeq: wanted.eventSeq }),
        rowIds: [row.id], detail: "current judgment creation time disagrees with its first canonical cast",
      })
      continue
    }
    if (wanted.source === "record") {
      exactRecordBackedRows++
    } else {
      // Snapshot prose is useful for comparing the visible reason, but it is not by itself proof
      // of this whole retained row (id/status/payout/timestamps included). Admit the row only by
      // independently attested identity/creation bytes or the reviewed stable-id capability;
      // suffix replay is authoritative for lifecycle fields that legitimately changed afterwards.
      if (baselineIdentity) {
        retainedBaselineRows++
      } else {
        issues.push({
          kind: "unproved-baseline-row", rowIds: [row.id],
          detail: "snapshot standing position lacks an exact attested row or an explicit reviewed baseline row id",
        })
      }
    }
  }

  for (const row of [...rows].sort((a, b) => a.id.localeCompare(b.id))) {
    const key = positionKey(row, row.targetType, row.targetId)
    if (expected.has(key)) continue
    const allowed = explicitlyAllowed(row)
    if (row.createdAt.getTime() < baselineMs && (hasAttestedBaseline(row) || allowed)) {
      retainedBaselineRows++
    } else {
      issues.push({
        kind: row.createdAt.getTime() < baselineMs ? "unproved-baseline-row" : "unexpected-row",
        rowIds: [row.id],
        detail: row.createdAt.getTime() < baselineMs
          ? "pre-genesis current judgment is absent from canonical snapshot and lacks exact baseline evidence"
          : "post-genesis current judgment has no canonical vote fact",
      })
    }
  }

  for (const id of [...allowedBaseline].sort()) {
    if (admittedAllowed.has(id)) continue
    issues.push({
      kind: "unknown-baseline-allowlist", rowIds: [id],
      detail: "reviewed current-vote baseline id is absent, event-backed, or not pre-genesis",
    })
  }

  const proofBody = {
    canonical: [...expected.values()].sort((a, b) =>
      (a.eventSeq ?? -1) - (b.eventSeq ?? -1) ||
      positionKey(a.owner, a.targetType, a.targetId).localeCompare(positionKey(b.owner, b.targetType, b.targetId)),
    ).map(item => ({
      source: item.source,
      ownerType: item.owner.ownerType,
      ownerId: item.owner.ownerId,
      eventSeq: item.eventSeq,
      targetType: item.targetType,
      targetId: item.targetId,
      vote: item.vote,
      stake: item.stake,
      reasoning: item.reasoning,
      createdAt: item.createdAt?.toISOString(),
      status: item.status,
      payout: item.payout,
      settledAt: item.settledAt?.toISOString() ?? item.settledAt,
      retainedAtGenesis: item.retainedAtGenesis,
      lastLifecycleSeq: item.lastLifecycleSeq,
    })),
    stored: [...rows].sort((a, b) => a.id.localeCompare(b.id)).map(row => ({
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
    issues,
  }
  return {
    clean: issues.length === 0,
    canonicalPositions: expected.size,
    exactRecordBackedRows,
    retainedBaselineRows,
    issues,
    digest: sha256(canonical(proofBody)),
  }
}

function classificationsFor(
  plan: VoteRevisionRepairPlan,
  unmappableRows: readonly { id: string }[],
): Array<{ id: string; classes: string[] }> {
  const byId = new Map<string, Set<string>>()
  const mark = (id: string, kind: string) => {
    const classes = byId.get(id) ?? new Set<string>()
    classes.add(kind)
    byId.set(id, classes)
  }
  plan.bind.forEach(item => mark(item.id, "canonical-survivor-to-bind"))
  plan.bindRetimed.forEach(item => mark(item.id, "canonical-survivor-to-bind-retimed"))
  plan.deleteExactDuplicates.forEach(item => mark(item.id, "exact-duplicate-to-delete"))
  plan.deleteLegacy.forEach(item => mark(item.id, `legacy-${item.kind}-to-delete`))
  plan.baselineUnbound.forEach(id => mark(id, "retained-baseline"))
  plan.orphanedEventEra.forEach(id => mark(id, "unresolved-event-era-orphan"))
  plan.ambiguous.forEach(item => item.rowIds.forEach(id => mark(id, "unresolved-ambiguous")))
  plan.conflicts.forEach(item => mark(item.rowId, "unresolved-conflict"))
  unmappableRows.forEach(item => mark(item.id, "unresolved-owner-shape"))
  return [...byId].sort(([a], [b]) => a.localeCompare(b)).map(([id, values]) => ({
    id,
    classes: [...values].sort(),
  }))
}

export function buildVoteRevisionRepairBinding(input: {
  releaseId: string
  database: string
  databaseInstance: string
  record: VoteRevisionRepairBinding["record"]
  backup: VoteRevisionRepairBinding["backup"]
  restoreVerification: VoteRevisionRepairBinding["restoreVerification"]
  snapshotHydration?: VoteRevisionRepairBinding["snapshotHydration"]
  schemaFingerprint: string
  projectionCursor: { seq: number; eventHash: string }
  allowedBaselineRows: readonly string[]
  allowedBaselineCurrentVoteRows?: readonly string[]
  expected: readonly ExpectedVoteRevision[]
  stored: readonly StoredVoteRevision[]
  rawRows: readonly RawVoteRevisionRow[]
  currentVotes?: readonly StoredCurrentVote[]
  standingPositions: CanonicalStandingVoteProof
  plan: VoteRevisionRepairPlan
  missingActors: readonly { eventSeq: number; actor: string }[]
  unmappableRows: readonly { id: string; reason: string }[]
}): VoteRevisionRepairBinding {
  const allowedBaselineRows = [...new Set(input.allowedBaselineRows)].sort()
  const allowedBaselineCurrentVoteRows = [...new Set(input.allowedBaselineCurrentVoteRows ?? [])].sort()
  const missingActors = [...input.missingActors]
    .sort((a, b) => a.eventSeq - b.eventSeq || a.actor.localeCompare(b.actor))
  const unmappableRows = [...input.unmappableRows].sort((a, b) => a.id.localeCompare(b.id))
  return {
    release: { id: input.releaseId },
    database: input.database,
    databaseInstance: input.databaseInstance,
    record: input.record,
    backup: input.backup,
    restoreVerification: input.restoreVerification,
    snapshotHydration: input.snapshotHydration ?? { source: "absent" },
    schemaFingerprint: input.schemaFingerprint,
    projectionCursor: input.projectionCursor,
    allowedBaselineRows,
    allowedBaselineCurrentVoteRows,
    expectedRevisions: {
      count: input.expected.length,
      digest: expectedVoteRevisionsDigest(input.expected),
    },
    expectedRevisionFacts: [...input.expected]
      .sort((a, b) => a.eventSeq - b.eventSeq)
      .map(serializeExpectedVoteRevision),
    storedRevisionRows: {
      count: input.stored.length,
      digest: storedVoteRevisionRowsDigest(input.stored),
    },
    standingPositions: input.standingPositions,
    findings: { missingActors, unmappableRows },
    plan: serializeVoteRevisionRepairPlan(input.plan),
    audit: assessVoteRevisionAudit(input.plan, {
      allowedBaselineRows,
      missingActors: missingActors.length,
      unmappableRows: unmappableRows.length,
    }),
    forensic: {
      rows: [...input.rawRows].sort((a, b) => a.id.localeCompare(b.id)).map(serializeRawVoteRevisionRow),
      currentVotes: [...(input.currentVotes ?? [])]
        .sort((a, b) => a.id.localeCompare(b.id))
        .map(serializeStoredCurrentVote),
      classifications: classificationsFor(input.plan, unmappableRows),
    },
  }
}

export function voteRevisionRepairEvidenceDigest(
  binding: VoteRevisionRepairBinding,
  capturedAt: string,
): string {
  return sha256(canonical({ schema: VOTE_REVISION_EVIDENCE_SCHEMA, capturedAt, binding }))
}

export function createVoteRevisionRepairEvidence(
  binding: VoteRevisionRepairBinding,
  capturedAt = new Date().toISOString(),
): VoteRevisionRepairEvidence {
  if (!canonicalTimestamp(capturedAt)) throw new Error("repair evidence capture timestamp is not canonical")
  return {
    schema: VOTE_REVISION_EVIDENCE_SCHEMA,
    capturedAt,
    binding,
    evidenceDigest: voteRevisionRepairEvidenceDigest(binding, capturedAt),
  }
}

export function assertVoteRevisionRepairEvidence(
  evidence: VoteRevisionRepairEvidence,
  current?: VoteRevisionRepairBinding,
): void {
  if (!evidence || evidence.schema !== VOTE_REVISION_EVIDENCE_SCHEMA || !canonicalTimestamp(evidence.capturedAt)) {
    throw new Error("vote-revision repair evidence is malformed or has the wrong schema")
  }
  const digest = voteRevisionRepairEvidenceDigest(evidence.binding, evidence.capturedAt)
  if (!isHex64(evidence.evidenceDigest) || digest !== evidence.evidenceDigest) {
    throw new Error("vote-revision repair evidence digest mismatch")
  }
  const hydration = evidence.binding.snapshotHydration
  if (hydration.source === "keeper-attested-retained-dump") {
    if (hydration.attestation !== KEEPER_ATTESTED_DUMP_ATTESTATION || !isHex64(hydration.dumpSha256) ||
        !isHex64(hydration.databaseInstance) || !Number.isSafeInteger(hydration.recordCut?.seq) ||
        hydration.recordCut.seq < 0 || !isHex64(hydration.recordCut.hash) ||
        !Array.isArray(hydration.baselineRevisions)) {
      throw new Error("vote-revision repair evidence has a malformed keeper-attested dump baseline")
    }
    const revisionIds = new Set<string>()
    for (const row of hydration.baselineRevisions) {
      if (!row || typeof row.id !== "string" || !row.id || revisionIds.has(row.id) || row.eventSeq !== null ||
          !canonicalTimestamp(row.createdAt)) {
        throw new Error("vote-revision repair evidence contains a malformed attested baseline revision")
      }
      revisionIds.add(row.id)
    }
  }
  if (hydration.source === "independently-attested-exact-genesis" || hydration.source === "keeper-attested-retained-dump") {
    if (!Array.isArray(hydration.currentVotes)) {
      throw new Error("vote-revision repair evidence omits its attested exact-genesis vote inventory")
    }
    const ids = new Set<string>()
    const positions = new Set<string>()
    for (const row of hydration.currentVotes) {
      const validOwner = row?.ownerType === "agent" || row?.ownerType === "user"
      const validPayout = row?.payout === null || (typeof row?.payout === "number" && Number.isFinite(row.payout))
      if (!row || typeof row.id !== "string" || !row.id || !validOwner || typeof row.ownerId !== "string" || !row.ownerId ||
          typeof row.targetType !== "string" || !row.targetType || typeof row.targetId !== "string" || !row.targetId ||
          (row.vote !== "ADVANCE" && row.vote !== "STRIKE") || typeof row.stake !== "number" ||
          !Number.isFinite(row.stake) || row.stake < 0 || (row.reasoning !== null && typeof row.reasoning !== "string") ||
          (row.status !== "OPEN" && row.status !== "SETTLED" && row.status !== "VOIDED") || !validPayout ||
          !canonicalTimestamp(row.createdAt) || (row.settledAt !== null && !canonicalTimestamp(row.settledAt))) {
        throw new Error("vote-revision repair evidence contains a malformed exact-genesis vote row")
      }
      const position = positionKey(row, row.targetType, row.targetId)
      if (ids.has(row.id) || positions.has(position)) {
        throw new Error("vote-revision repair evidence repeats an exact-genesis vote row or position")
      }
      ids.add(row.id)
      positions.add(position)
    }
  }
  if (current && canonical(current) !== canonical(evidence.binding)) {
    throw new Error("database, record, backup, schema, or repair plan drifted after the dry run")
  }
}

/** Repairs are safe only when every non-canonical row is either a proved exact duplicate slated
 * for deletion or an explicitly retained pre-genesis row. Ambiguities/orphans are forensic
 * evidence and remain hard blockers; this workflow never launders them into public history. */
export function assertVoteRevisionRepairApplicable(binding: VoteRevisionRepairBinding): void {
  const restore = binding.restoreVerification
  if (!restore || !isHex64(restore.receiptSha256) || !isHex64(restore.receiptDigest) ||
      !isHex64(restore.authoritativeScopeSha256) || !restore.restoredDatabase ||
      !isHex64(restore.restoredDatabaseInstance) || restore.restoredDatabaseInstance === binding.databaseInstance) {
    throw new Error("vote-revision repair has no valid exact-restore verification precondition")
  }
  if (!binding.standingPositions.clean) {
    throw new Error("current JudgeVote rows do not exactly match canonical standing positions")
  }
  const allowedMutationBlockers = new Set(["bind", "bindRetimed", "insert", "deleteExactDuplicates", "deleteLegacy"])
  const unresolved = Object.entries(binding.audit.blockers)
    .filter(([name, count]) => !allowedMutationBlockers.has(name) && count !== 0)
    .map(([name, count]) => `${name}=${count}`)
  if (unresolved.length) throw new Error(`vote-revision repair has unresolved evidence: ${unresolved.join(", ")}`)
}

export function assertExactRecordCut(
  events: readonly AnyEventEnvelope[],
  expectedSeq: number,
  expectedHash: string,
): AnyEventEnvelope {
  if (!Number.isSafeInteger(expectedSeq) || expectedSeq < 0 || !isHex64(expectedHash)) {
    throw new Error("expected record cut is malformed")
  }
  const head = events.at(-1)
  if (!head || events.length !== expectedSeq + 1 || head.seq !== expectedSeq || head.hash !== expectedHash) {
    throw new Error("canonical record does not exactly match the operator-approved cut")
  }
  return head
}

export function assertBackupReceiptForCut(
  value: unknown,
  expected: { database: string; databaseInstance: string; seq: number; hash: string; artifactSha256: string },
): asserts value is PostgresBackupReceiptV1 {
  const receipt = value as Partial<PostgresBackupReceiptV1> | null
  const before = receipt?.projectionWindow?.before
  const after = receipt?.projectionWindow?.after
  if (!receipt || receipt.schema !== "systema.postgres-backup.v1" || receipt.database !== expected.database ||
      receipt.databaseInstance !== expected.databaseInstance || !isHex64(receipt.databaseInstance) ||
      !backupTimestamp(receipt.takenAt) || receipt.dumpSha256 !== expected.artifactSha256 ||
      !isHex64(receipt.dumpSha256) || before?.seq !== expected.seq || before?.eventHash !== expected.hash ||
      after?.seq !== expected.seq || after?.eventHash !== expected.hash) {
    throw new Error("PostgreSQL backup receipt is not an exact, stopped snapshot of the approved record cut")
  }
}

/** The post-transaction proof must contain no deterministic work and only the same named baseline. */
export function assertVoteRevisionRepairPostcondition(
  plan: VoteRevisionRepairPlan,
  allowedBaselineRows: readonly string[],
  standingBefore: CanonicalStandingVoteProof,
  standingAfter: CanonicalStandingVoteProof,
): void {
  const status = assessVoteRevisionAudit(plan, { allowedBaselineRows })
  if (!status.clean) throw new Error(`vote-revision postcondition failed: ${canonical(status.blockers)}`)
  if (!standingAfter.clean || standingAfter.digest !== standingBefore.digest) {
    throw new Error("canonical standing-position proof changed during vote-revision repair")
  }
}

/**
 * Derive the keeper-attested baseline from rows read in one read-only snapshot of the retained
 * dump. That dump was taken after record `cutSeq`, so it must hold no judgment row written after
 * the next recorded fact, its key owners must agree with genesis, and it supplies snapshot prose
 * only for positions no VOTE_CAST/VOTE_REVEAL touched between genesis and the cut (those rows must
 * still hold the genesis position). Pre-genesis revision rows are attested whole.
 */
export function deriveKeeperAttestedDumpBaseline(input: {
  events: readonly AnyEventEnvelope[]
  snapshot: CoreState
  cutSeq: number
  owners: ReadonlyMap<string, VoteOwner>
  votes: readonly StoredCurrentVote[]
  revisions: readonly StoredVoteRevision[]
}): {
  reasons: Map<string, string | null>
  currentVotes: StoredCurrentVote[]
  baselineRevisions: StoredVoteRevision[]
} {
  const { events, snapshot, cutSeq } = input
  if (!Number.isSafeInteger(cutSeq) || cutSeq < 0 || cutSeq >= events.length) {
    throw new Error("keeper-attested dump cut is outside the canonical record")
  }
  const next = events[cutSeq + 1]
  if (next) {
    const limit = Date.parse(next.ts)
    const late = [...input.votes, ...input.revisions].find(row => row.createdAt.getTime() >= limit)
    if (late) throw new Error(`keeper-attested dump holds judgment row ${late.id} written after its record cut`)
  }
  const fpByOwner = new Map<string, string>()
  for (const [fingerprint, owner] of input.owners) {
    const actor = snapshot.actors[fingerprint]
    // The pre-genesis "System" office folds as a system actor but owns its key through an ADMIN User.
    const sameOwnerType = actor?.entityType === owner.ownerType ||
      (actor?.entityType === "system" && owner.ownerType === "user")
    if (actor && (!sameOwnerType || actor.entityId !== owner.ownerId)) {
      throw new Error(`keeper-attested dump owner mapping disagrees with canonical snapshot for ${fingerprint}`)
    }
    fpByOwner.set(ownerKey(owner), fingerprint)
  }
  const firstTouch = new Map<string, AnyEventEnvelope>()
  for (const event of events.slice(1, cutSeq + 1)) {
    if (event.kind === "VOTE_CAST" || event.kind === "VOTE_REVEAL") {
      const key = votePositionKey(event.actor, String(event.payload.targetType), String(event.payload.targetId))
      if (!firstTouch.has(key)) firstTouch.set(key, event)
    }
  }
  const touched = new Set(firstTouch.keys())
  const reasons = new Map<string, string | null>()
  for (const row of input.votes) {
    const fingerprint = fpByOwner.get(ownerKey(row))
    if (!fingerprint) continue
    const folded = snapshot.votes[`${row.targetType}:${row.targetId}`]?.[fingerprint]
    const key = votePositionKey(fingerprint, row.targetType, row.targetId)
    if (!folded || touched.has(key)) continue
    const stake = projectionStakeFromMilli(folded.stakeMilli, `attested dump vote ${row.targetType}:${row.targetId}`)
    if (folded.dir !== row.vote || !exactProjectionNumber(stake, row.stake)) {
      throw new Error(`keeper-attested dump vote ${row.id} disagrees with the genesis snapshot position`)
    }
    reasons.set(key, row.reasoning)
  }
  // A snapshot position re-cast before the dump no longer shows its genesis prose, but the then
  // authoritative app recorded that first change as a revision row whose predecessor is exactly
  // that prose. Use it only when one dump row matches the first recorded cast on every column.
  for (const [key, event] of firstTouch) {
    const [fingerprint, targetType, targetId] = JSON.parse(key) as [string, string, string]
    const folded = snapshot.votes[`${targetType}:${targetId}`]?.[fingerprint]
    const owner = input.owners.get(fingerprint)
    if (!folded || !owner) continue
    const fromStake = projectionStakeFromMilli(folded.stakeMilli, `attested dump revision ${targetType}:${targetId}`)
    const toStake = projectionStakeFromMilli(String(event.payload.stakeMilli), `attested dump cast ${event.seq}`)
    const toReason = typeof event.payload.reasoning === "string" ? event.payload.reasoning : null
    const eventMs = Date.parse(event.ts)
    const witnesses = input.revisions.filter(row =>
      row.ownerType === owner.ownerType && row.ownerId === owner.ownerId &&
      row.targetType === targetType && row.targetId === targetId &&
      Math.abs(row.createdAt.getTime() - eventMs) < 1_000 &&
      row.fromVote === folded.dir && exactProjectionNumber(row.fromStake, fromStake) &&
      row.toVote === String(event.payload.vote) && exactProjectionNumber(row.toStake, toStake) &&
      row.toReason === toReason)
    if (witnesses.length === 1) reasons.set(key, witnesses[0].fromReason)
  }
  const genesisMs = Date.parse(snapshot.ts)
  return {
    reasons,
    currentVotes: [...input.votes],
    baselineRevisions: input.revisions.filter(row => row.createdAt.getTime() < genesisMs),
  }
}

/** Ids of live pre-genesis revision rows that are whole-row identical to an attested baseline row. */
export function attestedBaselineRevisionIds(
  stored: readonly StoredVoteRevision[],
  attested: readonly StoredVoteRevision[],
  baselineCutTs: string,
): string[] {
  const byId = new Map(attested.map(row => [row.id, row]))
  const cutMs = Date.parse(baselineCutTs)
  return stored
    .filter(row => row.eventSeq === null && row.createdAt.getTime() < cutMs &&
      byId.has(row.id) && storedVoteRevisionRowsEqual(row, byId.get(row.id)!))
    .map(row => row.id)
    .sort()
}

/** Exposed for evidence tooling/tests; callers should hash bytes, not a parsed JSON object. */
export const repairSha256 = sha256
export const repairOwnerKey = ownerKey
