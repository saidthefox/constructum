import type { AnyEventEnvelope } from "../core/types"
import {
  exactProjectionNumber,
  projectionStakeFromMilli,
  type ProjectionEventContext,
} from "./vote-revisions"

export interface VoteOwner {
  ownerType: "agent" | "user"
  ownerId: string
}

export interface ExpectedVoteRevision extends VoteOwner {
  eventSeq: number
  createdAt: Date
  targetType: string
  targetId: string
  fromVote: string
  fromStake: number
  /** Undefined is the single genesis-snapshot prose seam. */
  fromReason?: string | null
  toVote: string
  toStake: number
  toReason: string | null
  flipped: boolean
  certainty: "definite" | "snapshot-reason-ambiguous"
}

export interface StoredVoteRevision extends VoteOwner {
  id: string
  eventSeq: number | null
  createdAt: Date
  targetType: string
  targetId: string
  fromVote: string
  fromStake: number
  fromReason: string | null
  toVote: string
  toStake: number
  toReason: string | null
  flipped: boolean
}

export type LegacyRevisionKind =
  /** An extra copy of a revision that already has an exact survivor, differing only in fromReason. */
  | "stale-reason-copy"
  /** An extra copy of a surviving revision, stamped under a second away by the pre-flip app. */
  | "retimed-copy"
  /** A change recorded beside a cast from which the record derives no revision (a fresh position). */
  | "unrevised-cast-copy"

/** A recorded cast that produced no revision: the fresh position a legacy row may have narrated. */
export interface UnrevisedCast extends VoteOwner {
  eventSeq: number
  createdAt: Date
  targetType: string
  targetId: string
  vote: string
  stake: number
  reasoning: string | null
}

export interface VoteRevisionRepairOptions {
  /** Keeper decision 2026-09-15; without it every such row stays an ambiguity or orphan. */
  deleteUnbackedLegacyRevisions?: boolean
  unrevisedCasts?: readonly UnrevisedCast[]
}

export interface VoteRevisionRepairPlan {
  bind: { id: string; eventSeq: number }[]
  /** A legacy row identical to its fact except for a sub-second projector timestamp. */
  bindRetimed: { id: string; eventSeq: number; createdAt: string }[]
  insert: ExpectedVoteRevision[]
  deleteExactDuplicates: { id: string; duplicateOf: string; eventSeq: number }[]
  /** Keeper-approved (2026-09-15) removal of event-era legacy rows the record never backs. */
  deleteLegacy: { id: string; eventSeq: number; kind: LegacyRevisionKind }[]
  baselineUnbound: string[]
  orphanedEventEra: string[]
  ambiguous: { eventSeq: number; rowIds: string[]; reason: string }[]
  conflicts: { eventSeq: number; rowId: string; reason: string }[]
}

export interface VoteRevisionAuditStatus {
  clean: boolean
  exitCode: 0 | 1
  allowedBaselineUnbound: string[]
  unexpectedBaselineUnbound: string[]
  unknownAllowedBaselineRows: string[]
  blockers: {
    bind: number
    bindRetimed: number
    insert: number
    deleteExactDuplicates: number
    deleteLegacy: number
    unexpectedBaselineUnbound: number
    unknownAllowedBaselineRows: number
    orphanedEventEra: number
    ambiguous: number
    conflicts: number
    missingActors: number
    unmappableRows: number
  }
}

// Both sides originate from the same canonical integer-milli -> JavaScript number projection.
// A repair must not round a merely-near value into canonical evidence or call it an exact duplicate.
const sameNullable = (a: string | null | undefined, b: string | null) => a === undefined || (a ?? null) === b

/** Derive an audit expectation without deciding or reimplementing the vote rule. */
export function expectedVoteRevision(
  event: AnyEventEnvelope,
  context: ProjectionEventContext | undefined,
  owner: VoteOwner | undefined,
): ExpectedVoteRevision | null {
  if ((event.kind !== "VOTE_CAST" && event.kind !== "VOTE_REVEAL") || !context?.voteBefore || !owner) return null
  const before = context.voteBefore
  const targetType = String(event.payload.targetType ?? "")
  const targetId = String(event.payload.targetId ?? "")
  const toVote = String(event.payload.vote ?? "")
  if (!Number.isFinite(before.stake)) {
    throw new Error(`vote predecessor at seq ${event.seq} has a non-finite projection stake`)
  }
  const toStake = projectionStakeFromMilli(String(event.payload.stakeMilli), `vote at seq ${event.seq}`)
  const toReason = typeof event.payload.reasoning === "string" ? event.payload.reasoning : null
  const samePosition = before.vote === toVote && exactProjectionNumber(before.stake, toStake)
  if (samePosition && before.reasoning !== undefined && (before.reasoning ?? null) === toReason) return null
  return {
    ...owner,
    eventSeq: event.seq,
    createdAt: new Date(event.ts),
    targetType,
    targetId,
    fromVote: before.vote,
    fromStake: before.stake,
    ...(before.reasoning === undefined ? {} : { fromReason: before.reasoning }),
    toVote,
    toStake,
    toReason,
    flipped: before.vote !== toVote,
  certainty: before.reasoning === undefined
      ? "snapshot-reason-ambiguous"
      : "definite",
  }
}

const sameIdentity = (expected: ExpectedVoteRevision, row: StoredVoteRevision): boolean =>
  expected.targetType === row.targetType && expected.targetId === row.targetId &&
  expected.ownerType === row.ownerType && expected.ownerId === row.ownerId &&
  expected.createdAt.getTime() === row.createdAt.getTime()

/** Exact content check shared by repair planning and fail-closed public history reads. */
export const storedVoteRevisionMatchesExpected = (
  expected: ExpectedVoteRevision,
  row: StoredVoteRevision,
): boolean =>
  sameIdentity(expected, row) &&
  expected.fromVote === row.fromVote && exactProjectionNumber(expected.fromStake, row.fromStake) &&
  sameNullable(expected.fromReason, row.fromReason) &&
  expected.toVote === row.toVote && exactProjectionNumber(expected.toStake, row.toStake) &&
  expected.toReason === row.toReason && expected.flipped === row.flipped

const stableRows = (rows: StoredVoteRevision[]) => [...rows].sort((a, b) => a.id.localeCompare(b.id))

const sameStoredContent = (a: StoredVoteRevision, b: StoredVoteRevision): boolean =>
  a.targetType === b.targetType && a.targetId === b.targetId &&
  a.ownerType === b.ownerType && a.ownerId === b.ownerId &&
  a.createdAt.getTime() === b.createdAt.getTime() &&
  a.fromVote === b.fromVote && exactProjectionNumber(a.fromStake, b.fromStake) &&
  a.fromReason === b.fromReason &&
  a.toVote === b.toVote && exactProjectionNumber(a.toStake, b.toStake) &&
  a.toReason === b.toReason && a.flipped === b.flipped

/** Whole-row equality of two stored revision rows, including their stable id and binding. */
export const storedVoteRevisionRowsEqual = (a: StoredVoteRevision, b: StoredVoteRevision): boolean =>
  a.id === b.id && a.eventSeq === b.eventSeq && sameStoredContent(a, b)

const identityKey = (item: ExpectedVoteRevision | StoredVoteRevision): string => JSON.stringify([
  item.ownerType,
  item.ownerId,
  item.targetType,
  item.targetId,
  item.createdAt.getTime(),
])

/**
 * Decide whether a dry-run plan is an actual clean audit. A repair plan is evidence of drift,
 * even when every operation is deterministic, so bind/insert/delete all fail the gate. The only
 * tolerated unbound rows are pre-genesis baseline rows named explicitly by stable row id.
 */
export function assessVoteRevisionAudit(
  plan: VoteRevisionRepairPlan,
  options: {
    allowedBaselineRows?: readonly string[]
    missingActors?: number
    unmappableRows?: number
  } = {},
): VoteRevisionAuditStatus {
  const actualBaseline = new Set(plan.baselineUnbound)
  const allowedRequested = [...new Set(options.allowedBaselineRows ?? [])].sort()
  const allowedBaselineUnbound = plan.baselineUnbound.filter(id => allowedRequested.includes(id)).sort()
  const unexpectedBaselineUnbound = plan.baselineUnbound.filter(id => !allowedRequested.includes(id)).sort()
  const unknownAllowedBaselineRows = allowedRequested.filter(id => !actualBaseline.has(id))
  const blockers = {
    bind: plan.bind.length,
    bindRetimed: plan.bindRetimed.length,
    insert: plan.insert.length,
    deleteExactDuplicates: plan.deleteExactDuplicates.length,
    deleteLegacy: plan.deleteLegacy.length,
    unexpectedBaselineUnbound: unexpectedBaselineUnbound.length,
    unknownAllowedBaselineRows: unknownAllowedBaselineRows.length,
    orphanedEventEra: plan.orphanedEventEra.length,
    ambiguous: plan.ambiguous.length,
    conflicts: plan.conflicts.length,
    missingActors: options.missingActors ?? 0,
    unmappableRows: options.unmappableRows ?? 0,
  }
  const clean = Object.values(blockers).every(count => count === 0)
  return {
    clean,
    exitCode: clean ? 0 : 1,
    allowedBaselineUnbound,
    unexpectedBaselineUnbound,
    unknownAllowedBaselineRows,
    blockers,
  }
}

/**
 * Reconcile record-derived expectations with legacy unbound rows. This is deliberately a plan,
 * not a mutator: deletion/binding belongs to a separately approved stopped-door operation.
 */
export function planVoteRevisionRepair(
  expected: readonly ExpectedVoteRevision[],
  rows: readonly StoredVoteRevision[],
  baselineCutTs: string,
  options: VoteRevisionRepairOptions = {},
): VoteRevisionRepairPlan {
  const plan: VoteRevisionRepairPlan = {
    bind: [], bindRetimed: [], insert: [], deleteExactDuplicates: [], deleteLegacy: [], baselineUnbound: [],
    orphanedEventEra: [], ambiguous: [], conflicts: [],
  }
  const expectedBySeq = new Map(expected.map(item => [item.eventSeq, item]))
  const claimed = new Set<string>()
  const occupiedSeqs = new Set<number>()
  const survivors: { expected: ExpectedVoteRevision; row: StoredVoteRevision }[] = []

  // Already-bound rows are evidence: validate, never repaint.
  for (const row of stableRows(rows.filter(item => item.eventSeq !== null))) {
    const wanted = expectedBySeq.get(row.eventSeq!)
    occupiedSeqs.add(row.eventSeq!)
    if (!wanted) {
      plan.conflicts.push({ eventSeq: row.eventSeq!, rowId: row.id, reason: "bound row has no record-derived revision" })
    } else if (wanted.certainty === "snapshot-reason-ambiguous") {
      plan.ambiguous.push({
        eventSeq: wanted.eventSeq,
        rowIds: [row.id],
        reason: "snapshot predecessor prose is absent; a bound row cannot be verified without exact-baseline hydration",
      })
    } else if (!storedVoteRevisionMatchesExpected(wanted, row)) {
      plan.conflicts.push({ eventSeq: row.eventSeq!, rowId: row.id, reason: "bound row disagrees with its VOTE_CAST" })
    } else {
      survivors.push({ expected: wanted, row })
    }
    claimed.add(row.id)
  }

  // Reconcile all same-identity/same-timestamp expectations as one bag. The legacy projector did
  // not carry eventSeq, and timestamps are not unique: consuming every matching row as a duplicate
  // for the first event can steal a legitimate row from a later same-shaped event.
  const groups = new Map<string, ExpectedVoteRevision[]>()
  for (const wanted of [...expected].sort((a, b) => a.eventSeq - b.eventSeq)) {
    const key = identityKey(wanted)
    const group = groups.get(key) ?? []
    group.push(wanted)
    groups.set(key, group)
  }

  for (const wants of groups.values()) {
    const pending = wants.filter(wanted => !occupiedSeqs.has(wanted.eventSeq))
    const identityRows = stableRows(rows.filter(row =>
      row.eventSeq === null && !claimed.has(row.id) && identityKey(row) === identityKey(wants[0]),
    ))
    const remaining = new Map(identityRows.map(row => [row.id, row]))
    const missingDefinite: ExpectedVoteRevision[] = []

    // Exact expectations are the constrained side of the match and therefore get first claim.
    for (const wanted of pending.filter(item => item.certainty === "definite")) {
      const survivor = [...remaining.values()].find(row => storedVoteRevisionMatchesExpected(wanted, row))
      if (!survivor) {
        missingDefinite.push(wanted)
        continue
      }
      remaining.delete(survivor.id)
      claimed.add(survivor.id)
      survivors.push({ expected: wanted, row: survivor })
      plan.bind.push({ id: survivor.id, eventSeq: wanted.eventSeq })
    }

    // An unknown predecessor argument is not a wildcard. Even one apparently matching row may
    // assert invented prose, and no row proves that there was no revision. Exact-genesis vote
    // hydration is the only route from this state to a definite expectation.
    for (const wanted of pending.filter(item => item.certainty === "snapshot-reason-ambiguous")) {
      const candidates = [...remaining.values()].filter(row => storedVoteRevisionMatchesExpected(wanted, row))
      plan.ambiguous.push({
        eventSeq: wanted.eventSeq,
        rowIds: candidates.map(row => row.id),
        reason: "snapshot predecessor prose is absent; hydrate from an independently attested exact-genesis vote row",
      })
      for (const row of candidates) {
        remaining.delete(row.id)
        claimed.add(row.id)
      }
    }

    // Only rows left after satisfying the full multiplicity may be called duplicates.
    for (const row of [...remaining.values()]) {
      const survivor = survivors.find(item =>
        identityKey(item.expected) === identityKey(wants[0]) && sameStoredContent(item.row, row),
      )
      if (!survivor) continue
      plan.deleteExactDuplicates.push({
        id: row.id,
        duplicateOf: survivor.row.id,
        eventSeq: survivor.expected.eventSeq,
      })
      remaining.delete(row.id)
      claimed.add(row.id)
    }

    if (options.deleteUnbackedLegacyRevisions) {
      for (const row of [...remaining.values()]) {
        const survivor = survivors.find(item =>
          identityKey(item.expected) === identityKey(wants[0]) && item.expected.certainty === "definite" &&
          storedVoteRevisionMatchesExpected(item.expected, { ...row, fromReason: item.expected.fromReason ?? null }))
        if (!survivor) continue
        plan.deleteLegacy.push({ id: row.id, eventSeq: survivor.expected.eventSeq, kind: "stale-reason-copy" })
        remaining.delete(row.id)
        claimed.add(row.id)
      }
    }

    const unexplained = [...remaining.values()]
    if (unexplained.length) {
      plan.ambiguous.push({
        eventSeq: missingDefinite[0]?.eventSeq ?? pending[0]?.eventSeq ?? wants[0].eventSeq,
        rowIds: unexplained.map(row => row.id),
        reason: "rows share event identity but disagree with every record-derived revision",
      })
      unexplained.forEach(row => claimed.add(row.id))
    }
    plan.insert.push(...missingDefinite)
  }

  // The pre-flip app stamped some revision rows with its own clock a few milliseconds before the
  // sequencer stamped the fact. Such a row is that fact when it is the only unclaimed event-era
  // row within one second whose every other column matches, and no other missing fact claims it.
  const genesisMs = Date.parse(baselineCutTs)
  const retimeCandidates = (wanted: ExpectedVoteRevision): StoredVoteRevision[] =>
    rows.filter(row => row.eventSeq === null && !claimed.has(row.id) && row.createdAt.getTime() >= genesisMs &&
      Math.abs(row.createdAt.getTime() - wanted.createdAt.getTime()) < 1_000 &&
      storedVoteRevisionMatchesExpected(wanted, { ...row, createdAt: wanted.createdAt }))
  const missing = [...plan.insert].sort((a, b) => a.eventSeq - b.eventSeq)
  for (const wanted of missing) {
    const candidates = retimeCandidates(wanted)
    if (candidates.length !== 1) continue
    const rivals = missing.filter(other => other !== wanted && retimeCandidates(other).some(row => row.id === candidates[0].id))
    if (rivals.length) continue
    plan.bindRetimed.push({ id: candidates[0].id, eventSeq: wanted.eventSeq, createdAt: wanted.createdAt.toISOString() })
    survivors.push({ expected: wanted, row: { ...candidates[0], createdAt: wanted.createdAt } })
    claimed.add(candidates[0].id)
    plan.insert.splice(plan.insert.indexOf(wanted), 1)
  }
  if (options.deleteUnbackedLegacyRevisions) {
    const nearby = (row: StoredVoteRevision, at: Date) => Math.abs(row.createdAt.getTime() - at.getTime()) < 1_000
    for (const row of stableRows(rows.filter(item =>
      item.eventSeq === null && !claimed.has(item.id) && item.createdAt.getTime() >= genesisMs))) {
      const copies = survivors.filter(item => nearby(row, item.expected.createdAt) &&
        storedVoteRevisionMatchesExpected(item.expected, { ...row, createdAt: item.expected.createdAt }))
      const casts = (options.unrevisedCasts ?? []).filter(cast =>
        cast.ownerType === row.ownerType && cast.ownerId === row.ownerId &&
        cast.targetType === row.targetType && cast.targetId === row.targetId && nearby(row, cast.createdAt) &&
        cast.vote === row.toVote && exactProjectionNumber(cast.stake, row.toStake) && cast.reasoning === row.toReason)
      if (copies.length === 1 && casts.length === 0) {
        plan.deleteLegacy.push({ id: row.id, eventSeq: copies[0].expected.eventSeq, kind: "retimed-copy" })
        claimed.add(row.id)
      } else if (casts.length === 1 && copies.length === 0) {
        plan.deleteLegacy.push({ id: row.id, eventSeq: casts[0].eventSeq, kind: "unrevised-cast-copy" })
        claimed.add(row.id)
      }
    }
  }
  for (const row of stableRows(rows.filter(item => item.eventSeq === null && !claimed.has(item.id)))) {
    if (row.createdAt.getTime() < genesisMs) plan.baselineUnbound.push(row.id)
    else plan.orphanedEventEra.push(row.id)
  }
  return plan
}
