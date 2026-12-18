import { handleMap } from "./handle"
import { prisma } from "./prisma"
import { targetKey } from "../core/types"
import type { AnyEventEnvelope, CoreState } from "../core/types"
import { canonical } from "../core/canonical"
import {
  expectedVoteRevision,
  storedVoteRevisionMatchesExpected,
  type ExpectedVoteRevision,
  type StoredVoteRevision,
  type VoteOwner,
} from "../projector/revision-audit"
import {
  assertVoteRevisionRepairApplicable,
  assertVoteRevisionRepairEvidence,
  expectedVoteRevisionsDigest,
  serializeExpectedVoteRevision,
  serializeRawVoteRevisionRow,
  serializeStoredCurrentVote,
  type RawVoteRevisionRow,
  type StoredCurrentVote,
  type VoteRevisionRepairEvidence,
} from "../projector/revision-repair"
import { exactProjectionNumber, projectionStakeFromMilli } from "../projector/vote-revisions"
import {
  CanonicalJudgmentProjection,
  replayCanonicalJudgments,
  type CanonicalJudgmentPosition,
} from "../projector/judgment-projection"
import { configuredVoteRevisionEvidence, isSealedVoteRevisionEvidence } from "./judgmentEvidence"

export type JudgmentTargetKind = "ENTRY" | "DEFINITION" | "FACET" | "EDGE" | "LABEL"
type FilingKind = "NEW_ENTRY" | "DEFINITION" | "FACET_ASSIGN" | "EDGE" | "LABEL"

const filingKind = (kind: JudgmentTargetKind): FilingKind =>
  kind === "ENTRY" ? "NEW_ENTRY" : kind === "FACET" ? "FACET_ASSIGN" : kind

type JudgmentEventIndex = {
  genesisHash: string
  sourceLength: number
  headSeq: number
  headHash: string
  bySeq: Map<number, AnyEventEnvelope>
  byTarget: Map<string, readonly AnyEventEnvelope[]>
}

/**
 * Next compiles route handlers into separate module graphs, so these lookups are held once per
 * process, beside the sealed evidence they index (judgmentEvidence.ts), and not once per route
 * bundle: /api/act and /api/history each built their own, and lookups built at boot would have
 * reached neither (2026-10-14). Every entry is keyed by the identity of the object it was built
 * from — the writer's record array, or one sealed evidence object — so a different record or
 * evidence file never reaches another's entry.
 */
type PublicJudgmentRegistry = {
  eventIndexes: WeakMap<object, JudgmentEventIndex>
  sealedIndexes: WeakMap<VoteRevisionRepairEvidence, SealedEvidenceIndex>
  sealedExpectedRevisions: WeakMap<VoteRevisionRepairEvidence, Map<number, ExpectedVoteRevision>>
}
type SystemaPublicJudgmentGlobal = typeof globalThis & {
  __systemaPublicJudgmentsV1?: PublicJudgmentRegistry
}
const registry: PublicJudgmentRegistry = (globalThis as SystemaPublicJudgmentGlobal).__systemaPublicJudgmentsV1 ??= {
  eventIndexes: new WeakMap<object, JudgmentEventIndex>(),
  sealedIndexes: new WeakMap<VoteRevisionRepairEvidence, SealedEvidenceIndex>(),
  sealedExpectedRevisions: new WeakMap<VoteRevisionRepairEvidence, Map<number, ExpectedVoteRevision>>(),
}
const judgmentEventIndexes = registry.eventIndexes
const judgmentTargetKey = (targetType: string, targetId: string): string =>
  JSON.stringify([targetType, targetId])

/** Index the append-only command source once, then touch only its newly appended suffix. Arrays
 * already handed to a validator are never mutated, so one synchronous proof sees one target cut. */
function judgmentEventIndex(events: readonly AnyEventEnvelope[]): JudgmentEventIndex {
  const genesis = events[0]
  const head = events.at(-1)
  if (!genesis || !head || genesis.seq !== 0 || genesis.kind !== "GENESIS" ||
      !Number.isSafeInteger(head.seq) || head.seq < 0) {
    throw new Error("canonical judgment history requires an ordered genesis-rooted record")
  }

  const cached = judgmentEventIndexes.get(events)
  if (cached && cached.genesisHash === genesis.hash && cached.sourceLength === events.length &&
      cached.headSeq === head.seq && cached.headHash === head.hash) {
    return cached
  }

  const extendsCached = !!cached && cached.genesisHash === genesis.hash && cached.sourceLength < events.length &&
    events[cached.sourceLength - 1]?.seq === cached.headSeq &&
    events[cached.sourceLength - 1]?.hash === cached.headHash
  const byTarget = extendsCached ? cached.byTarget : new Map<string, readonly AnyEventEnvelope[]>()
  const bySeq = extendsCached ? cached.bySeq : new Map<number, AnyEventEnvelope>()
  const start = extendsCached ? cached.sourceLength : 0
  let lastSeq = extendsCached ? cached.headSeq : -1
  const additions = new Map<string, AnyEventEnvelope[]>()
  const appendedEvents: AnyEventEnvelope[] = []
  for (let index = start; index < events.length; index += 1) {
    const event = events[index]
    if (!event || !Number.isSafeInteger(event.seq) || event.seq <= lastSeq || bySeq.has(event.seq)) {
      throw new Error(`canonical judgment record is unordered or repeats a sequence at index ${index}`)
    }
    lastSeq = event.seq
    appendedEvents.push(event)
    if (event.kind !== "VOTE_CAST" && event.kind !== "VOTE_REVEAL") continue
    const eventTargetType = event.payload.targetType
    const eventTargetId = event.payload.targetId
    if (typeof eventTargetType !== "string" || !eventTargetType ||
        typeof eventTargetId !== "string" || !eventTargetId) {
      throw new Error(`judgment event ${event.seq} has no canonical target identity`)
    }
    const key = judgmentTargetKey(eventTargetType, eventTargetId)
    additions.set(key, [...(additions.get(key) ?? []), event])
  }
  for (const [key, appended] of additions) {
    byTarget.set(key, Object.freeze([...(byTarget.get(key) ?? []), ...appended]))
  }
  for (const event of appendedEvents) bySeq.set(event.seq, event)
  const next = {
    genesisHash: genesis.hash,
    sourceLength: events.length,
    headSeq: head.seq,
    headHash: head.hash,
    bySeq,
    byTarget,
  }
  judgmentEventIndexes.set(events, next)
  return next
}

function judgmentEventsForTarget(
  events: readonly AnyEventEnvelope[],
  targetType: JudgmentTargetKind,
  targetId: string,
): readonly AnyEventEnvelope[] {
  return judgmentEventIndex(events).byTarget.get(judgmentTargetKey(targetType, targetId)) ?? []
}

export type JudgmentRevisionEvidence =
  | "canonical-record"
  | "canonical-record+attested-genesis"
  | "retained-pre-record-audit"

export type JudgmentRevisionRow = {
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

export interface JudgmentHistoryEvidenceOptions {
  /** Exact genesis sidecar, not the final fold. Required to distinguish a first post-genesis cast
   * from a recast of a position already standing at the snapshot seam. */
  snapshot?: CoreState
  /** Deployment-digest-pinned stopped-cut evidence. Timestamp alone never admits retained prose. */
  repairEvidence?: VoteRevisionRepairEvidence | null
  /** Exact companion projection produced by retained replay. Public routes build this themselves;
   * the injection seam keeps evidence tests independent of a filesystem ruleset registry. */
  canonicalJudgments?: CanonicalJudgmentProjection
  /** Defaults to the immutable release's content-addressed ruleset directory. */
  rulesetRoot?: string
}

const ownerFor = (state: CoreState, fingerprint: string): VoteOwner => {
  const actor = state.actors[fingerprint]
  if (!actor || (actor.entityType !== "agent" && actor.entityType !== "user")) {
    throw new Error(`recorded judgment signer ${fingerprint} has no canonical public identity`)
  }
  return { ownerType: actor.entityType, ownerId: actor.entityId }
}

const storedRevision = (row: JudgmentRevisionRow): StoredVoteRevision => {
  const owner = row.agentId && !row.userId
    ? { ownerType: "agent" as const, ownerId: row.agentId }
    : row.userId && !row.agentId
      ? { ownerType: "user" as const, ownerId: row.userId }
      : null
  if (!owner) throw new Error(`judgment revision ${row.id} must name exactly one canonical owner`)
  return { ...row, ...owner }
}

const currentVote = (row: {
  id?: string
  targetType?: string
  targetId?: string
  vote: string
  stake: number
  reasoning: string | null
  status?: string
  payout?: number | null
  agentId: string | null
  userId: string | null
  createdAt: Date
  settledAt?: Date | null
}, targetType: string, targetId: string): StoredCurrentVote => {
  const owner = row.agentId && !row.userId
    ? { ownerType: "agent" as const, ownerId: row.agentId }
    : row.userId && !row.agentId
      ? { ownerType: "user" as const, ownerId: row.userId }
      : null
  if (!owner) throw new Error("current judgment row must name exactly one canonical owner")
  if (!Number.isFinite(row.stake) || (row.payout !== null && row.payout !== undefined && !Number.isFinite(row.payout))) {
    throw new Error(`current judgment ${owner.ownerType}:${owner.ownerId} contains a non-finite numeric value`)
  }
  if (row.vote !== "ADVANCE" && row.vote !== "STRIKE") {
    throw new Error(`current judgment ${owner.ownerType}:${owner.ownerId} has an invalid direction`)
  }
  if (row.status !== undefined && row.status !== "OPEN" && row.status !== "SETTLED" && row.status !== "VOIDED") {
    throw new Error(`current judgment ${owner.ownerType}:${owner.ownerId} has an invalid lifecycle status`)
  }
  if (!Number.isFinite(row.createdAt.getTime()) ||
      (row.settledAt !== null && row.settledAt !== undefined && !Number.isFinite(row.settledAt.getTime()))) {
    throw new Error(`current judgment ${owner.ownerType}:${owner.ownerId} has an invalid timestamp`)
  }
  return {
    ...owner,
    id: row.id ?? "",
    targetType: row.targetType ?? targetType,
    targetId: row.targetId ?? targetId,
    vote: row.vote,
    stake: row.stake,
    reasoning: row.reasoning,
    status: row.status ?? "",
    payout: row.payout ?? null,
    createdAt: row.createdAt,
    settledAt: row.settledAt ?? null,
  }
}

function checkedRepairEvidence(
  evidence: VoteRevisionRepairEvidence | null | undefined,
  events: readonly AnyEventEnvelope[],
): VoteRevisionRepairEvidence {
  if (!evidence) throw new Error("retained judgment prose has no deployment-approved repair evidence")
  // The loader already validated sealed evidence in full and froze it (judgmentEvidence.ts).
  // Validating it again here cost a whole-snapshot digest per call, several calls per act.
  if (!isSealedVoteRevisionEvidence(evidence)) {
    assertVoteRevisionRepairEvidence(evidence)
    assertVoteRevisionRepairApplicable(evidence.binding)
  }
  const approvedHead = judgmentEventIndex(events).bySeq.get(evidence.binding.record.headSeq)
  if (!approvedHead || approvedHead.hash !== evidence.binding.record.headHash) {
    throw new Error("judgment repair evidence does not belong to this canonical record prefix")
  }
  return evidence
}

type HydratedVote = ReturnType<typeof serializeStoredCurrentVote>

/**
 * Lookups into sealed evidence, built once. Its tables run to tens of thousands of rows, and a
 * linear .find/.includes per retained row and position still cost 70-110 ms per read at production
 * size, more on frozen arrays, which take Array.prototype.find off V8's fast path (2026-10-13 review).
 * The first row with an id wins, as .find did; evidence that is not sealed keeps the linear scans.
 */
type SealedEvidenceIndex = {
  forensicRows: Map<string, VoteRevisionRepairEvidence["binding"]["forensic"]["rows"][number]>
  forensicCurrentVotes: Map<string, HydratedVote>
  hydratedById: Map<string, HydratedVote>
  hydratedByPosition: Map<string, HydratedVote>
  allowedBaselineRows: Set<string>
  allowedBaselineCurrentVoteRows: Set<string>
}
const sealedIndexes = registry.sealedIndexes
const hydratedPosition = (ownerType: string, ownerId: string, targetType: string, targetId: string): string =>
  JSON.stringify([ownerType, ownerId, targetType, targetId])

function firstById<T extends { id: string }>(rows: readonly T[]): Map<string, T> {
  const byId = new Map<string, T>()
  for (const row of rows) if (!byId.has(row.id)) byId.set(row.id, row)
  return byId
}

function sealedIndex(evidence: VoteRevisionRepairEvidence): SealedEvidenceIndex | null {
  if (!isSealedVoteRevisionEvidence(evidence)) return null
  const known = sealedIndexes.get(evidence)
  if (known) return known
  const hydration = evidence.binding.snapshotHydration
  const hydrated: readonly HydratedVote[] = "currentVotes" in hydration ? hydration.currentVotes : []
  const hydratedByPosition = new Map<string, HydratedVote>()
  for (const row of hydrated) {
    const key = hydratedPosition(row.ownerType, row.ownerId, row.targetType, row.targetId)
    if (!hydratedByPosition.has(key)) hydratedByPosition.set(key, row)
  }
  const index: SealedEvidenceIndex = {
    forensicRows: firstById(evidence.binding.forensic.rows),
    forensicCurrentVotes: firstById(evidence.binding.forensic.currentVotes),
    hydratedById: firstById(hydrated),
    hydratedByPosition,
    allowedBaselineRows: new Set(evidence.binding.allowedBaselineRows),
    allowedBaselineCurrentVoteRows: new Set(evidence.binding.allowedBaselineCurrentVoteRows),
  }
  sealedIndexes.set(evidence, index)
  return index
}

const isAllowedBaselineRow = (evidence: VoteRevisionRepairEvidence, id: string): boolean =>
  sealedIndex(evidence)?.allowedBaselineRows.has(id) ?? evidence.binding.allowedBaselineRows.includes(id)

const isAllowedBaselineCurrentVoteRow = (evidence: VoteRevisionRepairEvidence, id: string): boolean =>
  sealedIndex(evidence)?.allowedBaselineCurrentVoteRows.has(id) ??
    evidence.binding.allowedBaselineCurrentVoteRows.includes(id)

/** Sealed evidence cannot change, so its checked expected-revision inventory is built once. */
const sealedExpectedRevisions = registry.sealedExpectedRevisions

function evidenceExpectedRevisions(evidence: VoteRevisionRepairEvidence): Map<number, ExpectedVoteRevision> {
  const known = sealedExpectedRevisions.get(evidence)
  if (known) return known
  const bySeq = buildEvidenceExpectedRevisions(evidence)
  if (isSealedVoteRevisionEvidence(evidence)) sealedExpectedRevisions.set(evidence, bySeq)
  return bySeq
}

function buildEvidenceExpectedRevisions(evidence: VoteRevisionRepairEvidence): Map<number, ExpectedVoteRevision> {
  const facts = evidence.binding.expectedRevisionFacts
  if (!Array.isArray(facts)) throw new Error("judgment repair evidence has no complete expected-revision inventory")
  const expected: ExpectedVoteRevision[] = facts.map((fact, index) => {
    if (!fact || !Number.isSafeInteger(fact.eventSeq) || fact.eventSeq < 1 ||
        fact.eventSeq > evidence.binding.record.headSeq ||
        (fact.ownerType !== "agent" && fact.ownerType !== "user") || typeof fact.ownerId !== "string" || !fact.ownerId ||
        typeof fact.targetType !== "string" || !fact.targetType || typeof fact.targetId !== "string" || !fact.targetId ||
        (fact.fromVote !== "ADVANCE" && fact.fromVote !== "STRIKE") ||
        (fact.toVote !== "ADVANCE" && fact.toVote !== "STRIKE") ||
        !Number.isFinite(fact.fromStake) || fact.fromStake < 0 ||
        !Number.isFinite(fact.toStake) || fact.toStake < 0 ||
        (fact.fromReason !== undefined && fact.fromReason !== null && typeof fact.fromReason !== "string") ||
        (fact.toReason !== null && typeof fact.toReason !== "string") || typeof fact.flipped !== "boolean" ||
        fact.flipped !== (fact.fromVote !== fact.toVote) ||
        (fact.certainty !== "definite" && fact.certainty !== "snapshot-reason-ambiguous") ||
        (fact.certainty === "definite" && fact.fromReason === undefined)) {
      throw new Error(`judgment repair evidence expected revision ${index} is malformed`)
    }
    const createdAt = new Date(fact.createdAt)
    if (!Number.isFinite(createdAt.getTime()) || createdAt.toISOString() !== fact.createdAt) {
      throw new Error(`judgment repair evidence expected revision ${index} has an invalid timestamp`)
    }
    return { ...fact, createdAt }
  })
  if (expected.length !== evidence.binding.expectedRevisions.count ||
      expectedVoteRevisionsDigest(expected) !== evidence.binding.expectedRevisions.digest) {
    throw new Error("judgment repair evidence expected-revision inventory disagrees with its bound count/digest")
  }
  const bySeq = new Map<number, ExpectedVoteRevision>()
  for (const fact of expected) {
    if (bySeq.has(fact.eventSeq)) throw new Error(`judgment repair evidence repeats event ${fact.eventSeq}`)
    bySeq.set(fact.eventSeq, fact)
  }
  return bySeq
}

/**
 * Build both lookups into sealed evidence before any read needs them (warmJudgmentEvidence.ts).
 * The same builders and checks the reads use; false for evidence the loader did not seal, which
 * no read would keep lookups for either.
 */
export function indexSealedJudgmentEvidence(evidence: VoteRevisionRepairEvidence): boolean {
  if (!sealedIndex(evidence)) return false
  evidenceExpectedRevisions(evidence)
  return true
}

/**
 * Which custody the attested pre-genesis baseline rests on, or null when there is none.
 *
 * Keeper decision 7 (2026-09-15) accepted the retained 2026-08-17 dump as that baseline, disclosed
 * as single-keeper custody, and the repair ceremony applied on it. This reader accepted only an
 * independently attested baseline, so from that day every entry carrying a pre-genesis judgment —
 * 2,767 of 3,302 — refused to render its own history, five seconds at a time, while the evidence
 * for it sat mounted and complete (2026-09-24). Both custodies are now read, and which one backed
 * an answer travels with it as `baselineCustody`; anything else still refuses.
 */
/** A fold fingerprint as a public identity: the same shape the judgment and filing lines use. */
function actorOfFingerprint(state: CoreState, fingerprint: string) {
  const actor = state.actors[fingerprint]
  return {
    fingerprint,
    kind: actor?.entityType ?? "record-signer",
    who: actor?.label ? `${actor.label}#${fingerprint.slice(0, 4)}` : `signer ${fingerprint.slice(0, 12)}`,
  }
}

export type JudgmentBaselineCustody = "independently-attested" | "keeper-attested"

function baselineCustodyOf(evidence: VoteRevisionRepairEvidence): JudgmentBaselineCustody | null {
  switch (evidence.binding.snapshotHydration.source) {
    case "independently-attested-exact-genesis": return "independently-attested"
    case "keeper-attested-retained-dump": return "keeper-attested"
    default: return null
  }
}

function attestedSnapshotPredecessor(
  evidence: VoteRevisionRepairEvidence,
  owner: VoteOwner,
  targetType: JudgmentTargetKind,
  targetId: string,
  before: { vote: string; stake: number },
): { vote: string; stake: number; reasoning: string | null } {
  if (!baselineCustodyOf(evidence)) {
    throw new Error("judgment revision has no attested snapshot predecessor prose")
  }
  const hydration = evidence.binding.snapshotHydration
  if (!("currentVotes" in hydration)) {
    throw new Error("judgment revision has no attested snapshot predecessor prose")
  }
  const index = sealedIndex(evidence)
  const row = index
    ? index.hydratedByPosition.get(hydratedPosition(owner.ownerType, owner.ownerId, targetType, targetId))
    : hydration.currentVotes.find(candidate =>
      candidate.ownerType === owner.ownerType && candidate.ownerId === owner.ownerId &&
      candidate.targetType === targetType && candidate.targetId === targetId)
  if (!row || row.vote !== before.vote || !exactProjectionNumber(row.stake, before.stake)) {
    throw new Error("attested snapshot judgment predecessor disagrees with canonical genesis")
  }
  // This row supplies only the field omitted by CoreState. Its owner, target, direction, and stake
  // must first match a position already present in canonical genesis, so the sidecar can never add
  // a pre-genesis position of its own.
  return { ...before, reasoning: row.reasoning }
}

function exactForensicRevision(
  row: JudgmentRevisionRow,
  evidence: VoteRevisionRepairEvidence,
): boolean {
  if (!Number.isFinite(row.fromStake) || !Number.isFinite(row.toStake)) return false
  const actual = serializeRawVoteRevisionRow(row as RawVoteRevisionRow)
  const index = sealedIndex(evidence)
  const retained = index ? index.forensicRows.get(row.id) : evidence.binding.forensic.rows.find(candidate => candidate.id === row.id)
  return !!retained && canonical(actual) === canonical(retained)
}

function exactForensicCurrentVote(
  row: StoredCurrentVote,
  evidence: VoteRevisionRepairEvidence,
): boolean {
  const index = sealedIndex(evidence)
  const retained = index
    ? index.forensicCurrentVotes.get(row.id)
    : evidence.binding.forensic.currentVotes.find(candidate => candidate.id === row.id)
  return !!retained && canonical(serializeStoredCurrentVote(row)) === canonical(retained)
}

/**
 * Prove both sides and the completeness of every post-genesis revision whose predecessor is in
 * the canonical record. The first recorded cast by one signer on one target has no record-carried
 * predecessor, so it may not acquire an event-bound revision merely because a PostgreSQL row says
 * that a position existed. Such a binding belongs to the independently reviewed snapshot audit.
 *
 * Unbound rows are publishable only when their timestamp predates snapshot genesis, their stable ID
 * was explicitly reviewed, and every stored field exactly matches the digest-pinned forensic cut.
 */
export function validateJudgmentRevisionEvidence(
  state: CoreState,
  events: readonly AnyEventEnvelope[],
  baselineCutTs: string,
  targetType: JudgmentTargetKind,
  targetId: string,
  revisions: JudgmentRevisionRow[],
  options: JudgmentHistoryEvidenceOptions = {},
): Map<string, JudgmentRevisionEvidence> {
  if (events[0]?.seq !== 0 || events[0]?.kind !== "GENESIS") {
    throw new Error("canonical record has no genesis event for judgment history")
  }
  const baselineCutMs = Date.parse(baselineCutTs)
  if (!Number.isFinite(baselineCutMs)) throw new Error("canonical snapshot cut is invalid")

  const bound = new Map<number, { stored: StoredVoteRevision; row: JudgmentRevisionRow }>()
  const proof = new Map<string, JudgmentRevisionEvidence>()
  for (const revision of revisions) {
    const stored = storedRevision(revision)
    if (!Number.isFinite(stored.fromStake) || !Number.isFinite(stored.toStake)) {
      throw new Error(`judgment revision ${stored.id} contains a non-finite stake`)
    }
    if (stored.targetType !== targetType || stored.targetId !== targetId) {
      throw new Error(`judgment revision ${stored.id} names the wrong target`)
    }
    if (stored.eventSeq === null) {
      if (stored.createdAt.getTime() >= baselineCutMs) {
        throw new Error(`unbound post-genesis judgment revision ${stored.id} is not canonical evidence`)
      }
      const evidence = checkedRepairEvidence(options.repairEvidence, events)
      if (!isAllowedBaselineRow(evidence, stored.id) ||
          !exactForensicRevision(revision, evidence)) {
        throw new Error(`pre-genesis judgment revision ${stored.id} lacks exact reviewed repair evidence`)
      }
      proof.set(stored.id, "retained-pre-record-audit")
      continue
    }
    if (bound.has(stored.eventSeq)) {
      throw new Error(`multiple judgment revisions claim canonical event ${stored.eventSeq}`)
    }
    bound.set(stored.eventSeq, { stored, row: revision })
  }

  const previous = new Map<string, { vote: string; stake: number; reasoning?: string | null }>()
  const snapshotMarket = options.snapshot?.votes[`${targetType}:${targetId}`]
  if (snapshotMarket) {
    for (const [fingerprint, vote] of Object.entries(snapshotMarket)) {
      previous.set(fingerprint, {
        vote: vote.dir,
        stake: projectionStakeFromMilli(vote.stakeMilli, `snapshot judgment ${targetType}:${targetId}/${fingerprint}`),
      })
    }
  }
  let expectedFromEvidence: Map<number, ExpectedVoteRevision> | null = null
  for (const event of judgmentEventsForTarget(events, targetType, targetId)) {
    const owner = ownerFor(state, event.actor)
    const before = previous.get(event.actor) ?? null
    let expected = expectedVoteRevision(event, { voteBefore: before }, owner)
    const claimed = bound.get(event.seq)
    const stored = claimed?.stored
    let usedAttestedGenesis = false

    if (before && expected?.certainty === "snapshot-reason-ambiguous") {
      const evidence = checkedRepairEvidence(options.repairEvidence, events)
      const hydratedBefore = attestedSnapshotPredecessor(evidence, owner, targetType, targetId, before)
      expected = expectedVoteRevision(event, { voteBefore: hydratedBefore }, owner)
      usedAttestedGenesis = true

      // The stopped-cut inventory is a cross-check only inside the prefix it actually attests.
      // Exact genesis prose plus the canonical record derives this event and every later event;
      // absence from an older inventory says nothing about an appended suffix.
      if (event.seq <= evidence.binding.record.headSeq) {
        expectedFromEvidence ??= evidenceExpectedRevisions(evidence)
        const attested = expectedFromEvidence.get(event.seq)
        const attestedMatches = expected !== null && attested?.certainty === "definite" &&
          canonical(serializeExpectedVoteRevision(attested)) ===
            canonical(serializeExpectedVoteRevision(expected))
        if ((expected === null && attested !== undefined) || (expected !== null && !attestedMatches)) {
          throw new Error(`judgment revision at event ${event.seq} disagrees with attested genesis evidence`)
        }
      }
    }

    if (before && expected) {
      if (!stored) {
        const source = usedAttestedGenesis ? "attested-genesis" : "canonical"
        throw new Error(`${source} judgment revision at event ${event.seq} is missing`)
      }
      if (!storedVoteRevisionMatchesExpected(expected, stored)) {
        const source = usedAttestedGenesis ? "attested genesis evidence" : "the canonical record"
        throw new Error(`judgment revision at event ${event.seq} disagrees with ${source}`)
      }
      proof.set(stored.id, usedAttestedGenesis ? "canonical-record+attested-genesis" : "canonical-record")
      bound.delete(event.seq)
    } else if (stored) {
      const reason = before
        ? "the canonical position did not change"
        : "its predecessor is absent from the post-genesis record"
      throw new Error(`judgment revision at event ${event.seq} cannot be proved: ${reason}`)
    }

    previous.set(event.actor, {
      vote: String(event.payload.vote ?? ""),
      stake: projectionStakeFromMilli(String(event.payload.stakeMilli), `judgment event ${event.seq}`),
      reasoning: typeof event.payload.reasoning === "string" ? event.payload.reasoning : null,
    })
  }
  const unproved = [...bound.keys()].sort((a, b) => a - b)[0]
  if (unproved !== undefined) {
    throw new Error(`judgment revision at event ${unproved} has no matching canonical vote fact`)
  }
  return proof
}

export function assertEventEraPositions(
  state: CoreState,
  events: readonly AnyEventEnvelope[],
  baselineCutTs: string,
  targetType: JudgmentTargetKind,
  targetId: string,
  votes: Array<{
    id: string
    targetType: string
    targetId: string
    vote: string
    stake: number
    reasoning: string | null
    status: string
    payout: number | null
    agentId: string | null
    userId: string | null
    createdAt: Date
    settledAt: Date | null
  }>,
  options: JudgmentHistoryEvidenceOptions = {},
): Map<string, CanonicalJudgmentPosition> {
  const canonicalJudgments = options.canonicalJudgments
  if (!canonicalJudgments) {
    throw new Error("current judgment publication has no retained-replay outcome projection")
  }
  const canonicalPositions = canonicalJudgments.forTarget(targetType, targetId)
  const ownerKey = (owner: VoteOwner): string => `${owner.ownerType}:${owner.ownerId}`
  const rowsByOwner = new Map<string, typeof votes>()
  const storedById = new Map<string, StoredCurrentVote>()
  for (const vote of votes) {
    if (vote.targetType !== targetType || vote.targetId !== targetId) {
      throw new Error(`current judgment ${vote.id} names the wrong target`)
    }
    const stored = currentVote(vote, targetType, targetId)
    const owner = { ownerType: stored.ownerType, ownerId: stored.ownerId }
    storedById.set(vote.id, stored)
    const key = ownerKey(owner)
    const rows = rowsByOwner.get(key) ?? []
    rows.push(vote)
    rowsByOwner.set(key, rows)
  }
  const baselineCutMs = Date.parse(baselineCutTs)
  if (!Number.isFinite(baselineCutMs)) throw new Error("canonical snapshot cut is invalid")
  let checkedEvidence: VoteRevisionRepairEvidence | null = null
  const repairEvidence = () => checkedEvidence ??= checkedRepairEvidence(options.repairEvidence, events)
  const baselineFactFor = (row: StoredCurrentVote): ReturnType<typeof serializeStoredCurrentVote> | undefined => {
    const evidence = repairEvidence()
    if (!baselineCustodyOf(evidence)) return undefined
    const hydration = evidence.binding.snapshotHydration
    if (!("currentVotes" in hydration)) return undefined
    const matches = (candidate: HydratedVote) =>
      candidate.id === row.id && candidate.ownerType === row.ownerType && candidate.ownerId === row.ownerId &&
      candidate.targetType === row.targetType && candidate.targetId === row.targetId &&
      candidate.createdAt === row.createdAt.toISOString()
    const index = sealedIndex(evidence)
    if (!index) return hydration.currentVotes.find(matches)
    // Sealed evidence passed the loader's check that hydrated ids are unique, so the row with this
    // id is the only candidate .find could have returned.
    const candidate = index.hydratedById.get(row.id)
    return candidate && matches(candidate) ? candidate : undefined
  }
  const exactReviewedBaseline = (row: StoredCurrentVote): boolean => {
    if (row.createdAt.getTime() >= baselineCutMs) return false
    const evidence = repairEvidence()
    const manuallyAllowed = isAllowedBaselineCurrentVoteRow(evidence, row.id) &&
      exactForensicCurrentVote(row, evidence)
    return manuallyAllowed || !!baselineFactFor(row)
  }

  const provedOwners = new Set<string>()
  const publicFacts = new Map<string, CanonicalJudgmentPosition>()
  for (const wanted of canonicalPositions) {
    const owner = ownerFor(state, wanted.actor)
    const key = ownerKey(owner)
    if (provedOwners.has(key)) {
      throw new Error(`multiple canonical judgment signers map to public owner ${key}`)
    }
    const candidates = rowsByOwner.get(key) ?? []
    if (candidates.length !== 1) {
      throw new Error(`canonical current judgment for ${wanted.actor} has ${candidates.length} projection rows`)
    }
    const row = candidates[0]
    const stored = storedById.get(row.id)!
    if (row.vote !== wanted.vote || !exactProjectionNumber(row.stake, wanted.stake) ||
        (wanted.reasoning !== undefined && row.reasoning !== wanted.reasoning)) {
      throw new Error(
        `current judgment projection disagrees with retained replay` +
        `${wanted.lastVoteSeq === undefined ? "" : ` at event ${wanted.lastVoteSeq}`}`,
      )
    }
    const payoutMatches = wanted.payout === null
      ? row.payout === null
      : row.payout !== null && exactProjectionNumber(row.payout, wanted.payout)
    const settledAtMatches = row.settledAt?.getTime() === wanted.settledAt?.getTime()
    if (row.status !== wanted.status || !payoutMatches || !settledAtMatches) {
      throw new Error(
        `current judgment lifecycle disagrees with retained replay` +
        `${wanted.lastLifecycleSeq === undefined ? "" : ` at event ${wanted.lastLifecycleSeq}`}`,
      )
    }

    let createdAt = wanted.createdAt
    if (!createdAt || row.createdAt.getTime() !== createdAt.getTime()) {
      // A pre-genesis row identity can explain why a recast retained an older creation time only
      // when replay proves that this position was actually standing at genesis. It must never
      // backdate the first canonical event-era cast merely because its stable row id was reviewed.
      if (!wanted.retainedAtGenesis || !exactReviewedBaseline(stored)) {
        throw new Error(`current judgment ${row.id} has no exact evidence for its retained creation time`)
      }
      createdAt = row.createdAt
    }
    if (wanted.reasoning === undefined) {
      const baseline = baselineFactFor(stored)
      const manuallyAllowed = isAllowedBaselineCurrentVoteRow(repairEvidence(), row.id) &&
        exactForensicCurrentVote(stored, repairEvidence())
      if ((!baseline || baseline.reasoning !== row.reasoning) && !manuallyAllowed) {
        throw new Error(`current judgment ${row.id} has no exact evidence for its retained prose`)
      }
    }
    publicFacts.set(row.id, { ...wanted, createdAt, reasoning: row.reasoning })
    provedOwners.add(key)
  }
  for (const [key, rows] of rowsByOwner) {
    if (provedOwners.has(key)) continue
    if (rows.length !== 1 || rows[0].createdAt.getTime() >= baselineCutMs) {
      throw new Error(`post-genesis current judgment ${key} has no canonical vote fact`)
    }
    const row = rows[0]
    const evidence = checkedRepairEvidence(options.repairEvidence, events)
    const stored = storedById.get(row.id)!
    if (!exactReviewedBaseline(stored) || !exactForensicCurrentVote(stored, evidence)) {
      throw new Error(`pre-genesis current judgment ${row.id} lacks exact approved baseline evidence`)
    }
    publicFacts.set(row.id, {
      actor: "retained-pre-record",
      targetType,
      targetId,
      vote: row.vote as "ADVANCE" | "STRIKE",
      stake: row.stake,
      reasoning: row.reasoning,
      createdAt: row.createdAt,
      status: row.status as CanonicalJudgmentPosition["status"],
      payout: row.payout,
      settledAt: row.settledAt,
      retainedAtGenesis: true,
    })
  }
  return publicFacts
}

/** Read the prose-bearing judgment projection while proving every event-era direction, stake,
 * reason, voter identity, lifecycle field, and revision against retained replay/evidence. */
export async function publicJudgmentHistory(
  id: string,
  targetType: JudgmentTargetKind,
  createdAt: Date,
  state: CoreState,
  events: readonly AnyEventEnvelope[],
  baselineCutTs: string,
  options: JudgmentHistoryEvidenceOptions = {},
) {
  if (!options.snapshot) throw new Error("public judgment history requires the exact genesis snapshot")
  const recordHead = events.at(-1)
  const stateSeq = state.seq
  const recordHeadHash = recordHead?.hash
  if (!recordHead || recordHead.seq !== stateSeq) {
    throw new Error("canonical fold and event record are not at one stable public cut")
  }
  const assertStablePublicCut = () => {
    if (state.seq !== stateSeq || events.at(-1)?.seq !== stateSeq || events.at(-1)?.hash !== recordHeadHash) {
      throw new Error("canonical fold or event record advanced during public judgment proof")
    }
  }
  const [filing, votes, revisions, canonicalJudgments] = await Promise.all([
    prisma.contribution.findFirst({
      where: { actId: id, actType: filingKind(targetType) },
      orderBy: { createdAt: "asc" },
      select: { authorAgentId: true, authorUserId: true, authorFingerprint: true, createdAt: true },
    }),
    prisma.judgeVote.findMany({
      where: { targetId: id, targetType },
      orderBy: { createdAt: "asc" },
      select: {
        id: true, targetType: true, targetId: true,
        vote: true, stake: true, reasoning: true, status: true, payout: true,
        agentId: true, userId: true, createdAt: true, settledAt: true,
      },
    }),
    prisma.judgeVoteRevision.findMany({
      where: { targetId: id, targetType },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: {
        id: true, eventSeq: true, targetType: true, targetId: true,
        fromVote: true, fromStake: true, fromReason: true,
        toVote: true, toStake: true, toReason: true, flipped: true,
        agentId: true, userId: true, createdAt: true,
      },
    }),
    options.canonicalJudgments
      ? Promise.resolve(options.canonicalJudgments)
      : replayCanonicalJudgments(events, options.snapshot, options.rulesetRoot),
  ])
  const evidenceOptions = {
    ...options,
    canonicalJudgments,
    repairEvidence: options.repairEvidence === undefined
      ? configuredVoteRevisionEvidence()
      : options.repairEvidence,
  }
  const revisionEvidence = validateJudgmentRevisionEvidence(
    state, events, baselineCutTs, targetType, id, revisions, evidenceOptions,
  )
  const canonicalPositions = assertEventEraPositions(
    state, events, baselineCutTs, targetType, id, votes, evidenceOptions,
  )
  assertStablePublicCut()

  const canonicalAuthorFp = state.acts[id]?.authorFp
  if (!canonicalAuthorFp) throw new Error(`${targetType} ${id} has no canonical author`)
  if (filing?.authorFingerprint && filing.authorFingerprint !== canonicalAuthorFp) {
    throw new Error(`${targetType} ${id} contribution author disagrees with the canonical fold`)
  }
  const canonicalAuthor = state.actors[canonicalAuthorFp]
  if (filing?.authorAgentId && (canonicalAuthor?.entityType !== "agent" || canonicalAuthor.entityId !== filing.authorAgentId)) {
    throw new Error(`${targetType} ${id} agent author projection disagrees with the canonical fold`)
  }
  if (filing?.authorUserId && (canonicalAuthor?.entityType !== "user" || canonicalAuthor.entityId !== filing.authorUserId)) {
    throw new Error(`${targetType} ${id} human author projection disagrees with the canonical fold`)
  }

  const agentIds = [filing?.authorAgentId, ...votes.map(v => v.agentId), ...revisions.map(v => v.agentId)].filter((x): x is string => !!x)
  const userIds = [filing?.authorUserId, ...votes.map(v => v.userId), ...revisions.map(v => v.userId)].filter((x): x is string => !!x)
  const [handles, agents, authorKey] = await Promise.all([
    handleMap(agentIds, userIds),
    agentIds.length ? prisma.agent.findMany({
      where: { id: { in: [...new Set(agentIds)] } },
      select: { id: true, modelFamily: true, modelVersion: true, admissionBasis: true, lineageId: true },
    }) : [],
    prisma.chainKey.findFirst({
      where: { fingerprint: canonicalAuthorFp },
      select: { ownerType: true, ownerId: true, fingerprint: true },
    }),
  ])
  const provenance = new Map(agents.map(agent => [agent.id, {
    modelFamily: agent.modelFamily,
    modelVersion: agent.modelVersion,
    admissionBasis: agent.admissionBasis,
    lineageId: agent.lineageId,
  }]))
  const actor = (agentId: string | null, userId: string | null, fingerprint?: string) => {
    const actorId = agentId ?? userId
    return actorId ? {
      id: actorId,
      kind: agentId ? "agent" : "human",
      who: handles.get(actorId) ?? (agentId ? "unknown agent" : "unknown human"),
      ...(fingerprint ? { fingerprint } : {}),
      // Signing identities can share a cognitive system.  Provenance lets a reader interpret
      // clustered judgments without disclosing credentials or private provider data.
      ...(agentId ? { model: provenance.get(agentId) ?? null } : {}),
    } : null
  }
  const officeRole = canonicalAuthorFp === state.keys.court ? "court"
    : canonicalAuthorFp === state.keys.governance ? "governance"
      : canonicalAuthorFp === state.keys.sequencer ? "sequencer" : null
  const filedBy = filing?.authorAgentId || filing?.authorUserId
    ? actor(filing.authorAgentId, filing.authorUserId, canonicalAuthorFp)
    : {
        id: canonicalAuthor?.entityId ?? authorKey?.ownerId ?? canonicalAuthorFp,
        kind: canonicalAuthor?.entityType ?? (officeRole ? "office" : authorKey?.ownerType ?? "record-signer"),
        who: canonicalAuthor?.label ?? authorKey?.ownerId ?? (officeRole ? `the ${officeRole}` : `signer ${canonicalAuthorFp.slice(0, 12)}…`),
        fingerprint: canonicalAuthorFp,
        ...(officeRole ? { office: officeRole } : {}),
      }
  const ruledAt = votes.reduce<Date | null>((latest, vote) => {
    const settledAt = canonicalPositions.get(vote.id)?.settledAt ?? null
    if (!settledAt || (latest && settledAt <= latest)) return latest
    return settledAt
  }, null)
  // Handles, provenance, and author-key lookup are asynchronous enrichment too. Refuse a response
  // assembled across a writer advance even when the authoritative lifecycle proof itself completed
  // just before that final database round trip.
  assertStablePublicCut()
  return {
    filedAt: (filing?.createdAt ?? createdAt).toISOString(),
    filedBy,
    // What backs the pre-genesis half of this history. A reader must be able to see that a
    // keeper-attested baseline is one custodian's word, not an independent one's.
    baselineCustody: evidenceOptions.repairEvidence ? baselineCustodyOf(evidenceOptions.repairEvidence) : null,
    // Who put coins behind this act, from the fold that holds them. An author may attest their own
    // act (keeper, 2026-09-24), so the identities matter: a reader comparing these fingerprints with
    // filedBy's sees for themselves whether the coins are the author's own or someone else's,
    // rather than being told what to conclude.
    attestations: (state.stakes[targetKey(targetType, id)] ?? [])
      .filter(stake => stake.side === "ATTEST")
      .sort((left, right) => left.placedSeq - right.placedSeq)
      .map(stake => ({
        ...actorOfFingerprint(state, stake.fp),
        amountBase: stake.amountBase.toString(),
        atSeq: stake.placedSeq,
        status: stake.status,
        byAuthor: stake.fp === canonicalAuthorFp,
      })),
    ruledAt: ruledAt?.toISOString() ?? null,
    judgments: votes.map(vote => {
      const fact = canonicalPositions.get(vote.id)!
      return {
        ...actor(vote.agentId, vote.userId),
        vote: fact.vote, stake: fact.stake, reasoning: fact.reasoning ?? null,
        status: fact.status, payout: fact.payout,
        createdAt: fact.createdAt!.toISOString(), settledAt: fact.settledAt?.toISOString() ?? null,
      }
    }),
    judgmentRevisions: revisions.map(revision => ({
      ...actor(revision.agentId, revision.userId),
      eventSeq: revision.eventSeq,
      evidence: revisionEvidence.get(revision.id),
      flipped: revision.flipped,
      from: { vote: revision.fromVote, stake: revision.fromStake, reasoning: revision.fromReason },
      to: { vote: revision.toVote, stake: revision.toStake, reasoning: revision.toReason },
      createdAt: revision.createdAt.toISOString(),
    })),
  }
}
