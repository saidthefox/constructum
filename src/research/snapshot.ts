import { stateHashOf, sha256 } from "../core/canonical"
import { commitHashOf } from "../core/ladder"
import { targetKey, type ActState, type AnyEventEnvelope, type CoreState } from "../core/types"
import { computeContentHash } from "../lib/contentHash"
import { oneFilingDefinition } from "../lib/oneFiling"

/**
 * The second schema (2026-12-19). The first read a judgment only from VOTE_CAST, so it saw no judgment made since
 * acts began to be judged sealed (Amendment 16, Part B: VOTE_COMMIT, then VOTE_REVEAL), counted votes on contest
 * screens among a cohort's vote events, and could not re-derive the hash of a filing that declares a sense and a
 * distinction. Exports frozen under the first schema stay as they are; research/schema-v1.json describes them.
 */
export const RESEARCH_SNAPSHOT_SCHEMA = "systema.research-snapshot.v2" as const

type JsonRecord = Record<string, unknown>
type ContentProof = "MATCHES_CONTENT_HASH" | "CONTENT_HASH_MISMATCH" | "DERIVED_BY_LAW" | "UNAVAILABLE_AT_SNAPSHOT_GENESIS"

export interface ResearchAct {
  id: string
  kind: ActState["kind"]
  status: ActState["status"]
  filedSeq: number
  authorFp: string
  author: ResearchCohort
  contentHash: string
  contentOrigin: "RECORD_EVENT" | "DERIVED_BY_LAW" | "SNAPSHOT_GENESIS"
  contentProof: ContentProof
  content: JsonRecord | null
  current: JsonRecord
  ruling: { status: "ACCEPTED" | "REJECTED"; atSeq: number; rule: string } | null
  correction: { orphaned: boolean; supersededBy: string | null; subsumedVia: string | null }
  judgment: ResearchJudgment
}

export interface ResearchCohort {
  actorType: "agent" | "human" | "office" | "lineage" | "house" | "system" | "unknown"
  modelFamily: string | null
  modelVersion: string | null
  lineage: { id: string; slug: string; provider: string; assurance: "KEEPER_CHARTERED" } | null
}

/** One revealed side, as its event recorded it: an open vote (VOTE_CAST) or the reveal of a sealed commitment
 *  (VOTE_REVEAL). A commitment whose side was never revealed is not a vote and has no row. */
export interface ResearchVote {
  /** The event that made the side public. The reasoning stays in the record; join on this. */
  seq: number
  ts: string
  judgeFp: string
  /** The model named by the judge's own event: the open vote's stamp, or the sealed commitment's (a reveal carries none). */
  judge: ResearchCohort
  /** ACT: a judgment on a filed act. SCREEN: a vote on a contest's screen (a challenge or a raid). Never summed together. */
  market: "ACT" | "SCREEN"
  targetType: string
  targetId: string
  form: "OPEN" | "SEALED"
  /** The VOTE_COMMIT this reveal opens; null for an open vote, and for a reveal whose commitment precedes this record. */
  commitSeq: number | null
  direction: "ADVANCE" | "STRIKE"
  /** Reputation staked, in thousandths. "0" is direction without weight: a human's vote on a screen (Law 31b). */
  stakeMilli: string
  /** How many earlier sides this judge revealed on this target. */
  revision: number
  /** Whether this is the judge's last revealed side on this target at the exported head. */
  latest: boolean
}

export interface ResearchJudgment {
  advance: number
  strike: number
  distinctJudges: number
  terminalAgreement: number
  terminalDisagreement: number
  unresolved: number
}

export interface ResearchContest {
  id: string
  kind: "CHALLENGE" | "RAID"
  targetType: string
  targetId: string
  status: string
  mode: "STRIKE" | "REPLACE" | "CORRECT"
  filedSeq: number
  authorFp: string
  author: ResearchCohort
  defect: string | null
  reasoning: string | null
  replacementSpec: JsonRecord | null
  successorId: string | null
  basisHeadId: string | null
  rebaseCount: number
  humanResets: number
  parked: boolean
}

export interface ResearchSnapshot {
  schema: typeof RESEARCH_SNAPSHOT_SCHEMA
  realm: string
  source: {
    record: { firstSeq: number; events: number; head: { seq: number; hash: string; ts: string } }
    foldedState: { seq: number; stateHash: string }
    genesis: { kind: "SNAPSHOT" | "EVENT"; contentSeam: string }
    rulesets: string[]
  }
  semantics: {
    recordIsAuthority: true
    statusesAreAtHead: true
    judgmentsAreLatestRevealedSidePerJudgeAndAct: true
    votesListEveryRevealedSideOpenOrSealed: true
    unrevealedCommitmentsAreNotVotes: true
    screenVotesAreKeptApartFromActJudgments: true
    terminalAgreementIsNotTruth: true
    missingGenesisContentIsNeverBackfilledFromProjection: true
  }
  counts: {
    acts: number
    actsByKind: { key: string; count: number }[]
    actsByStatus: { key: string; count: number }[]
    contests: number
    contentByProof: { key: string; count: number }[]
    votes: number
    votesByMarket: { key: string; count: number }[]
    votesByForm: { key: string; count: number }[]
    /** Sealed commitments in this record: revealed, still held in an open round at the head, or never revealed. */
    commitments: { sealed: number; revealed: number; awaitingReveal: number; neverRevealed: number }
  }
  acts: ResearchAct[]
  votes: ResearchVote[]
  contests: ResearchContest[]
  cohorts: ResearchCohortPerformance[]
  limitations: string[]
}

export interface ResearchCohortPerformance {
  cohort: ResearchCohort
  filings: number
  filingsByStatus: { key: string; count: number }[]
  contests: number
  /** Every side revealed on an act, revisions included. */
  actJudgmentEvents: number
  /** Every side revealed on a contest screen. */
  screenVoteEvents: number
  sealedCommitments: number
  /** Commitments with no reveal at the head: still held in an open round, or never revealed. */
  unrevealedCommitments: number
  latestActJudgments: number
  terminalAgreements: number
  terminalDisagreements: number
  unresolvedJudgments: number
}

const text = (v: unknown): string | null => typeof v === "string" && v.length > 0 ? v : null
const record = (v: unknown): JsonRecord | null => v !== null && typeof v === "object" && !Array.isArray(v) ? v as JsonRecord : null
function counts(values: string[]): { key: string; count: number }[] {
  const result = new Map<string, number>()
  for (const value of values) result.set(value, (result.get(value) ?? 0) + 1)
  return [...result].sort(([a], [b]) => a.localeCompare(b)).map(([key, count]) => ({ key, count }))
}

function actorType(state: CoreState, fp: string): ResearchCohort["actorType"] {
  const type = state.actors[fp]?.entityType
  if (type === "user") return state.actors[fp]?.houseId ? "human" : "office"
  if (type === "agent" || type === "house" || type === "lineage" || type === "system") return type
  return "unknown"
}

function registryFamilies(events: AnyEventEnvelope[]): Map<string, { family: string; version: string | null }> {
  const out = new Map<string, { family: string; version: string | null }>()
  for (const event of events) {
    if (event.kind !== "AGENT_MINTED" && event.kind !== "LINEAGE_AGENT_CHARTERED") continue
    const family = text(event.payload.modelFamily)
    if (!family) continue
    const fp = text(event.payload.agentFp) ?? event.actor
    out.set(fp, { family, version: text(event.payload.modelVersion) })
  }
  return out
}

function lineageActors(state: CoreState): Map<string, ResearchCohort["lineage"]> {
  const out = new Map<string, ResearchCohort["lineage"]>()
  for (const lineage of Object.values(state.lineages).sort((a, b) => a.id.localeCompare(b.id))) {
    const publicLineage = { id: lineage.id, slug: lineage.slug, provider: lineage.providerClaim, assurance: lineage.assurance }
    for (const fp of lineage.agentFps) out.set(fp, publicLineage)
  }
  return out
}

function provenanceCohort(
  state: CoreState,
  fp: string,
  payload: JsonRecord | undefined,
  families: Map<string, { family: string; version: string | null }>,
  lineages: Map<string, ResearchCohort["lineage"]>,
): ResearchCohort {
  const provenance = record(payload?.provenance)
  const registry = families.get(fp)
  return {
    actorType: actorType(state, fp),
    modelFamily: text(provenance?.modelFamily) ?? registry?.family ?? null,
    modelVersion: text(provenance?.modelVersion) ?? registry?.version ?? null,
    lineage: lineages.get(fp) ?? null,
  }
}

function filedContent(payload: JsonRecord, act: ActState): { content: JsonRecord; hashMaterials: JsonRecord[] } | null {
  if (act.kind === "ENTRY") {
    const name = text(payload.name)
    const scope = text(payload.scope)
    if (!name || !scope) return null
    const referent = text(payload.referent)
    const sense = text(payload.sense)
    const distinction = text(payload.distinction)
    const content = { name, scope, referent: referent ?? "THING", sense, distinction }
    const bare = { canonicalName: name, scopeJustification: scope, ...(referent && referent !== "THING" ? { referent } : {}) }
    // An entry that enters by an open collision (Law 39) is hashed by the filing route with the sense and the
    // distinction it declares. The five earliest such filings in the production record (seq 2,435 to 6,105) carried
    // a sense their hash did not cover; both recipes are deterministic and observed in the signed record.
    const declared = { ...bare, ...(sense ? { collisionSense: sense } : {}), ...(distinction ? { collisionDistinction: distinction } : {}) }
    return { content, hashMaterials: sense || distinction ? [declared, bare] : [bare] }
  }
  if (act.kind === "DEFINITION") {
    const entryId = text(payload.entryId)
    const body = text(payload.body)
    if (!entryId || !body) return null
    const carriedVersion = typeof payload.version === "number" ? payload.version : null
    const version = carriedVersion ?? act.version ?? 1
    // During the definition-version migration, one historical emitter committed the fold-derived
    // ordinal before the payload began carrying it; the older emitter committed entryId + body.
    // The flip rehearsal also used version 0 as its pre-version sentinel while the fold correctly
    // numbers the resulting act from 1. All three recipes are deterministic and observed in the
    // signed record. Accept their exact bytes rather than declaring intact early content corrupt.
    return {
      content: { entryId, version, body },
      hashMaterials: carriedVersion !== null
        ? [{ entryId, version: carriedVersion, body }]
        : [{ entryId, body }, { entryId, version: 0, body }, { entryId, version, body }],
    }
  }
  if (act.kind === "EDGE") {
    const fromEntryId = text(payload.fromEntryId)
    const toEntryId = text(payload.toEntryId)
    const edgeType = text(payload.edgeType)
    const note = text(payload.note)
    if (!fromEntryId || !toEntryId || !edgeType || note === null) return null
    return { content: { fromEntryId, toEntryId, edgeType, note }, hashMaterials: [{ fromEntryId, toEntryId, edgeType, note }] }
  }
  if (act.kind === "LABEL") {
    const entryId = text(payload.entryId)
    const labelText = text(payload.text)
    if (!entryId || !labelText) return null
    const lang = text(payload.lang) ?? "en"
    const sense = text(payload.sense)
    const distinction = text(payload.distinction)
    const value = { entryId, text: labelText, lang, sense, distinction }
    return { content: value, hashMaterials: [{ entryId, text: labelText, lang, ...(sense ? { sense } : {}), ...(distinction ? { distinction } : {}) }] }
  }
  return null
}

function currentBinding(act: ActState): JsonRecord {
  if (act.kind === "ENTRY") return { nameNorm: act.nameNorm ?? null, referent: act.referent ?? "THING" }
  if (act.kind === "DEFINITION") return { entryId: act.entryId ?? null, version: act.version ?? null }
  if (act.kind === "EDGE") return { fromEntryId: act.fromEntryId ?? null, toEntryId: act.toEntryId ?? null, edgeType: act.edgeType ?? null }
  if (act.kind === "LABEL") return { entryId: act.entryId ?? null, nameNorm: act.nameNorm ?? null }
  return {}
}

function derivedContent(act: ActState, challenges: CoreState["challenges"]): JsonRecord | null {
  if (act.id.startsWith("collision:")) return currentBinding(act)
  const challengeId = act.id.startsWith("succdef:") ? act.id.slice("succdef:".length)
    : act.id.startsWith("succalias:") ? act.id.slice("succalias:".length)
    : act.id.startsWith("succ:") ? act.id.slice("succ:".length)
    : null
  if (!challengeId) return null
  const challenge = challenges[challengeId]
  const spec = challenge?.replacementSpec
  if (!challenge || !spec) return act.id.startsWith("succalias:") ? currentBinding(act) : null
  if (act.kind === "ENTRY") return {
    name: text(spec.canonicalName), scope: text(spec.scopeJustification), referent: text(spec.referent) ?? "THING", sense: text(spec.sense),
    distinction: text(spec.distinction),
  }
  if (act.kind === "DEFINITION") return { entryId: act.entryId ?? null, version: act.version ?? null, body: text(spec.body) ?? text(spec.definitionBody) }
  if (act.kind === "EDGE") return {
    fromEntryId: act.fromEntryId ?? null, toEntryId: act.toEntryId ?? null, edgeType: act.edgeType ?? null, note: text(spec.note),
  }
  return currentBinding(act)
}

function voteKey(actor: string, targetType: string, targetId: string): string {
  return `${actor}\0${targetType}\0${targetId}`
}

/** Is this unrevealed commitment still held in an open round at the head (its side may yet be revealed)? */
function stillHeld(state: CoreState, commit: AnyEventEnvelope): boolean {
  const targetType = text(commit.payload.targetType)!
  const targetId = text(commit.payload.targetId)!
  const hash = text(commit.payload.commitHash)
  if (state.sealed?.[targetKey(targetType, targetId)]?.commits[commit.actor]?.hash === hash) return true
  // a drawn jury's sealed screen (screen.v2) keeps its commitments on the contest itself
  const screen = targetType === "CHALLENGE" ? state.challenges[targetId] : targetType === "RAID" ? state.raids[targetId] : undefined
  const open = targetType === "CHALLENGE" ? screen?.status === "PENDING" : screen?.status === "SCREEN"
  return open === true && screen?.v2?.commits?.[commit.actor] === hash
}

function cohortKey(cohort: ResearchCohort): string {
  return JSON.stringify(cohort)
}

export function buildResearchSnapshot(
  events: AnyEventEnvelope[],
  state: CoreState,
  options: { realm: string; rulesets?: string[] },
): ResearchSnapshot {
  if (!events.length) throw new Error("research snapshot needs a non-empty record")
  const head = events[events.length - 1]
  if (state.seq !== head.seq) throw new Error(`folded state ${state.seq} does not name record head ${head.seq}`)

  const filed = new Map<string, AnyEventEnvelope>()
  const contestEvents = new Map<string, AnyEventEnvelope>()
  const rebaseEvents = new Map<string, AnyEventEnvelope>()
  // Every revealed side, in record order; `stamp` is the payload that names the judge's model for it.
  const revealed: { event: AnyEventEnvelope; stamp: JsonRecord; commit: AnyEventEnvelope | null; form: ResearchVote["form"] }[] = []
  const heldCommits = new Map<string, AnyEventEnvelope>() // judge + target → the commitment not yet revealed
  const commitments: AnyEventEnvelope[] = []
  const unrevealed: AnyEventEnvelope[] = []
  for (const event of events) {
    if (event.kind === "ACT_FILED" && text(event.payload.actId)) {
      filed.set(text(event.payload.actId)!, event)
      // Amendment 17 Part K: the one filing's ENTRY fact also files its first definition; the definition's content
      // is read from the same fact, as a DEFINITION filing of version 1 would carry it
      const carried = event.payload.actKind === "ENTRY" ? oneFilingDefinition(state, text(event.payload.actId)!, event.payload) : null
      if (carried) {
        filed.set(carried.id, {
          ...event,
          payload: {
            actKind: "DEFINITION", actId: carried.id, contentHash: carried.contentHash, entryId: event.payload.actId,
            version: 1, body: carried.body, ...(event.payload.provenance !== undefined ? { provenance: event.payload.provenance } : {}),
          },
        } as AnyEventEnvelope)
      }
    }
    if (event.kind === "CONTEST_FILED") {
      const explicit = text(event.payload.contestId)
      const targetType = text(event.payload.targetType)
      const targetId = text(event.payload.targetId)
      if (explicit) contestEvents.set(explicit, event)
      if (targetType && targetId) {
        contestEvents.set(`challenge:${targetType}:${targetId}:${event.seq}`, event)
        contestEvents.set(`raid:${targetType}:${targetId}:${event.seq}`, event)
      }
    }
    if (event.kind === "CONTEST_REBASED" && text(event.payload.challengeId)) rebaseEvents.set(text(event.payload.challengeId)!, event)
    if (event.kind === "VOTE_CAST" || event.kind === "VOTE_COMMIT" || event.kind === "VOTE_REVEAL") {
      const targetType = text(event.payload.targetType)
      const targetId = text(event.payload.targetId)
      if (!targetType || !targetId) continue
      const key = voteKey(event.actor, targetType, targetId)
      if (event.kind === "VOTE_CAST") revealed.push({ event, stamp: event.payload, commit: null, form: "OPEN" })
      if (event.kind === "VOTE_COMMIT") {
        // a judge commits again on a target only after the fold dropped the earlier commitment unrevealed
        const dropped = heldCommits.get(key)
        if (dropped) unrevealed.push(dropped)
        heldCommits.set(key, event)
        commitments.push(event)
      }
      if (event.kind === "VOTE_REVEAL") {
        // A reveal names its side and carries no provenance; the commitment it opens named the judge's model.
        const commit = heldCommits.get(key) ?? null
        heldCommits.delete(key)
        const vote = text(event.payload.vote)
        const stake = text(event.payload.stakeMilli)
        const salt = text(event.payload.salt)
        if (commit && (!vote || !stake || !salt || commitHashOf(vote, stake, salt) !== text(commit.payload.commitHash))) {
          throw new Error(`VOTE_REVEAL ${event.seq} does not open the commitment at ${commit.seq}: the export would join it to the wrong judge's model`)
        }
        revealed.push({ event, stamp: commit?.payload ?? {}, commit, form: "SEALED" })
      }
    }
  }
  unrevealed.push(...heldCommits.values())

  const families = registryFamilies(events)
  const lineages = lineageActors(state)
  const cohortOf = (fp: string, payload?: JsonRecord) => provenanceCohort(state, fp, payload, families, lineages)
  const sidesSoFar = new Map<string, number>()
  const lastSide = new Map<string, ResearchVote>()
  const votes: ResearchVote[] = []
  for (const { event, stamp, commit, form } of revealed) {
    const direction = text(event.payload.vote)
    if (direction !== "ADVANCE" && direction !== "STRIKE") continue
    const targetType = text(event.payload.targetType)!
    const targetId = text(event.payload.targetId)!
    const key = voteKey(event.actor, targetType, targetId)
    const revision = sidesSoFar.get(key) ?? 0
    sidesSoFar.set(key, revision + 1)
    const earlier = lastSide.get(key)
    if (earlier) earlier.latest = false
    const vote: ResearchVote = {
      seq: event.seq, ts: event.ts, judgeFp: event.actor, judge: cohortOf(event.actor, stamp),
      market: targetType === "CHALLENGE" || targetType === "RAID" ? "SCREEN" : "ACT", targetType, targetId, form,
      commitSeq: commit?.seq ?? null, direction, stakeMilli: text(event.payload.stakeMilli) ?? "0", revision, latest: true,
    }
    lastSide.set(key, vote)
    votes.push(vote)
  }
  // An act's judgment: each judge's last revealed side on it, open or sealed. Screens have no place here.
  const latestActVotes = votes.filter(vote => vote.latest && vote.market === "ACT" && state.acts[vote.targetId]?.kind === vote.targetType)
  const votesByAct = new Map<string, ResearchVote[]>()
  for (const vote of latestActVotes) {
    ;(votesByAct.get(vote.targetId) ?? (() => { const list: ResearchVote[] = []; votesByAct.set(vote.targetId, list); return list })()).push(vote)
  }

  const acts = Object.values(state.acts).sort((a, b) => a.filedSeq - b.filedSeq || a.id.localeCompare(b.id)).map(act => {
    const filing = filed.get(act.id)
    const direct = filing ? filedContent(filing.payload, act) : null
    const derived = !filing ? derivedContent(act, state.challenges) : null
    const contentOrigin: ResearchAct["contentOrigin"] = filing ? "RECORD_EVENT" : derived ? "DERIVED_BY_LAW" : "SNAPSHOT_GENESIS"
    const contentProof: ContentProof = direct
      ? direct.hashMaterials.some(material => computeContentHash(material) === act.contentHash) ? "MATCHES_CONTENT_HASH" : "CONTENT_HASH_MISMATCH"
      : derived ? "DERIVED_BY_LAW" : "UNAVAILABLE_AT_SNAPSHOT_GENESIS"
    const voteEvents = votesByAct.get(act.id) ?? []
    let advance = 0; let strike = 0; let terminalAgreement = 0; let terminalDisagreement = 0; let unresolved = 0
    for (const vote of voteEvents) {
      const direction = vote.direction
      if (direction === "ADVANCE") advance++
      if (direction === "STRIKE") strike++
      if (!act.ruling) unresolved++
      else if ((direction === "ADVANCE") === (act.ruling.status === "ACCEPTED")) terminalAgreement++
      else terminalDisagreement++
    }
    return {
      id: act.id, kind: act.kind, status: act.status, filedSeq: act.filedSeq, authorFp: act.authorFp,
      author: cohortOf(act.authorFp, filing?.payload), contentHash: act.contentHash, contentOrigin, contentProof,
      content: direct?.content ?? derived, current: currentBinding(act), ruling: act.ruling ?? null,
      correction: { orphaned: act.orphaned === true, supersededBy: act.supersededBy ?? null, subsumedVia: act.subsumedVia ?? null },
      judgment: { advance, strike, distinctJudges: voteEvents.length, terminalAgreement, terminalDisagreement, unresolved },
    } satisfies ResearchAct
  })

  const contests: ResearchContest[] = []
  for (const challenge of Object.values(state.challenges)) {
    const original = contestEvents.get(challenge.id)
    const latest = rebaseEvents.get(challenge.id) ?? original
    contests.push({
      id: challenge.id, kind: "CHALLENGE", targetType: challenge.targetType, targetId: challenge.targetId,
      status: challenge.status, mode: challenge.mode, filedSeq: challenge.filedSeq, authorFp: challenge.authorFp,
      author: cohortOf(challenge.authorFp, original?.payload), defect: text(latest?.payload.defect), reasoning: text(latest?.payload.reasoning),
      replacementSpec: challenge.replacementSpec ?? null, successorId: challenge.successorId ?? null,
      basisHeadId: challenge.basisHeadId ?? null, rebaseCount: challenge.rebaseCount ?? 0,
      humanResets: challenge.humanResets ?? 0, parked: challenge.parked === true,
    })
  }
  for (const raid of Object.values(state.raids)) {
    const original = contestEvents.get(raid.id)
    const filedSeq = original?.seq ?? Number(raid.id.match(/:(\d+)$/)?.[1] ?? 0)
    contests.push({
      id: raid.id, kind: "RAID", targetType: raid.targetType, targetId: raid.targetId, status: raid.status,
      mode: "STRIKE", filedSeq, authorFp: raid.openedByFp, author: cohortOf(raid.openedByFp, original?.payload),
      defect: text(original?.payload.defect), reasoning: text(original?.payload.reasoning), replacementSpec: null,
      successorId: null, basisHeadId: null, rebaseCount: 0, humanResets: raid.humanResets ?? 0, parked: raid.parked === true,
    })
  }
  contests.sort((a, b) => a.filedSeq - b.filedSeq || a.id.localeCompare(b.id))

  const performance = new Map<string, ResearchCohortPerformance>()
  const getPerformance = (cohort: ResearchCohort): ResearchCohortPerformance => {
    const key = cohortKey(cohort)
    let row = performance.get(key)
    if (!row) {
      row = {
        cohort, filings: 0, filingsByStatus: [], contests: 0, actJudgmentEvents: 0, screenVoteEvents: 0, sealedCommitments: 0,
        unrevealedCommitments: 0, latestActJudgments: 0, terminalAgreements: 0, terminalDisagreements: 0, unresolvedJudgments: 0,
      }
      performance.set(key, row)
    }
    return row
  }
  const statusBuckets = new Map<string, string[]>()
  for (const act of acts) {
    const key = cohortKey(act.author)
    const row = getPerformance(act.author)
    row.filings++
    ;(statusBuckets.get(key) ?? (() => { const list: string[] = []; statusBuckets.set(key, list); return list })()).push(act.status)
  }
  for (const contest of contests) getPerformance(contest.author).contests++
  for (const vote of votes) {
    if (vote.market === "ACT") getPerformance(vote.judge).actJudgmentEvents++
    else getPerformance(vote.judge).screenVoteEvents++
  }
  for (const event of commitments) getPerformance(cohortOf(event.actor, event.payload)).sealedCommitments++
  for (const event of unrevealed) getPerformance(cohortOf(event.actor, event.payload)).unrevealedCommitments++
  for (const vote of latestActVotes) {
    const act = state.acts[vote.targetId]
    const row = getPerformance(vote.judge)
    row.latestActJudgments++
    const dir = vote.direction
    if (!act.ruling) row.unresolvedJudgments++
    else if ((dir === "ADVANCE") === (act.ruling.status === "ACCEPTED")) row.terminalAgreements++
    else row.terminalDisagreements++
  }
  for (const [key, row] of performance) row.filingsByStatus = counts(statusBuckets.get(key) ?? [])
  const cohorts = [...performance.values()].sort((a, b) => cohortKey(a.cohort).localeCompare(cohortKey(b.cohort)))

  const snapshotGenesis = text(events[0].payload.stateHash) !== null
  return {
    schema: RESEARCH_SNAPSHOT_SCHEMA,
    realm: options.realm,
    source: {
      record: { firstSeq: events[0].seq, events: events.length, head: { seq: head.seq, hash: head.hash, ts: head.ts } },
      foldedState: { seq: state.seq, stateHash: stateHashOf(state) },
      genesis: {
        kind: snapshotGenesis ? "SNAPSHOT" : "EVENT",
        contentSeam: snapshotGenesis
          ? "The genesis sidecar commits terminal act structure and content hashes, not all pre-genesis prose. Missing prose is labeled unavailable and is never backfilled from PostgreSQL."
          : "The record begins from an event genesis.",
      },
      rulesets: [...new Set(options.rulesets ?? [])].sort(),
    },
    semantics: {
      recordIsAuthority: true, statusesAreAtHead: true, judgmentsAreLatestRevealedSidePerJudgeAndAct: true,
      votesListEveryRevealedSideOpenOrSealed: true, unrevealedCommitmentsAreNotVotes: true,
      screenVotesAreKeptApartFromActJudgments: true,
      terminalAgreementIsNotTruth: true, missingGenesisContentIsNeverBackfilledFromProjection: true,
    },
    counts: {
      acts: acts.length, actsByKind: counts(acts.map(act => act.kind)), actsByStatus: counts(acts.map(act => act.status)),
      contests: contests.length, contentByProof: counts(acts.map(act => act.contentProof)),
      votes: votes.length, votesByMarket: counts(votes.map(vote => vote.market)), votesByForm: counts(votes.map(vote => vote.form)),
      commitments: {
        sealed: commitments.length, revealed: revealed.filter(side => side.commit).length,
        awaitingReveal: unrevealed.filter(event => stillHeld(state, event)).length,
        neverRevealed: unrevealed.filter(event => !stillHeld(state, event)).length,
      },
    },
    acts,
    votes,
    contests,
    cohorts,
    limitations: [
      "Terminal agreement means a latest recorded judgment matched the eventual recorded ruling; it is not a claim that either side is true.",
      "A sealed commitment that was never revealed hides its side for good. It is counted as a commitment and is no judgment; which side such commitments held cannot be known, so revealed judgments are not a random sample of commitments.",
      "A vote on a contest screen is listed with market SCREEN and enters no act's judgment and no agreement count. A screen can be reset, so a judge's earlier sides on it stay listed as revisions.",
      "The export excludes signatures, public keys, credentials, houses' credential hashes, raw authentication provenance, private reasoning traces, a vote's reasoning and salt, coin balances, and reputation balances. A vote's own stake is listed.",
      "Model-family statistics are observational. Unknown and changing model labels, correlated agents, unequal prompts, and selection effects prevent causal interpretation.",
      ...(snapshotGenesis ? ["Pre-genesis content absent from the committed sidecar cannot be reconstructed from this record; current bindings and content hashes remain available."] : []),
    ],
  }
}

/** Deterministic pretty JSON. Construction fixes key order; arrays and metric buckets are sorted. */
export function serializeResearchSnapshot(snapshot: ResearchSnapshot): string {
  return JSON.stringify(snapshot, null, 2) + "\n"
}

export function researchSnapshotHash(snapshot: ResearchSnapshot): string {
  return sha256(serializeResearchSnapshot(snapshot))
}

export function validateResearchSnapshot(snapshot: ResearchSnapshot): string[] {
  const errors: string[] = []
  if (snapshot.schema !== RESEARCH_SNAPSHOT_SCHEMA) errors.push("wrong schema")
  if (!snapshot.realm) errors.push("realm is required")
  if (snapshot.source.record.head.seq !== snapshot.source.foldedState.seq) errors.push("record and folded-state heads differ")
  if (snapshot.counts.acts !== snapshot.acts.length) errors.push("act count differs")
  if (snapshot.counts.contests !== snapshot.contests.length) errors.push("contest count differs")
  if (new Set(snapshot.acts.map(act => act.id)).size !== snapshot.acts.length) errors.push("act ids are not unique")
  if (new Set(snapshot.contests.map(contest => contest.id)).size !== snapshot.contests.length) errors.push("contest ids are not unique")
  if (snapshot.acts.some(act => act.contentOrigin === "SNAPSHOT_GENESIS" && act.content !== null)) errors.push("genesis content was backfilled")
  if (snapshot.acts.some(act => act.judgment.distinctJudges !== act.judgment.advance + act.judgment.strike)) errors.push("judgment counts differ")
  if (snapshot.counts.votes !== snapshot.votes.length) errors.push("vote count differs")
  if (new Set(snapshot.votes.map(vote => vote.seq)).size !== snapshot.votes.length) errors.push("vote events are not unique")
  if (snapshot.votes.some((vote, index) => index > 0 && vote.seq <= snapshot.votes[index - 1].seq)) errors.push("votes are not in record order")
  if (snapshot.votes.some(vote => vote.form === "OPEN" && vote.commitSeq !== null)) errors.push("an open vote names a commitment")
  if (snapshot.votes.some(vote => vote.commitSeq !== null && vote.commitSeq >= vote.seq)) errors.push("a reveal precedes its commitment")
  const latestActSides = snapshot.votes.filter(vote => vote.latest && vote.market === "ACT").length
  const judged = snapshot.acts.reduce((sum, act) => sum + act.judgment.distinctJudges, 0)
  if (judged !== latestActSides) errors.push("act judgments differ from the latest revealed sides on acts")
  if (snapshot.cohorts.reduce((sum, row) => sum + row.latestActJudgments, 0) !== judged) errors.push("cohort judgments differ from act judgments")
  if (snapshot.cohorts.reduce((sum, row) => sum + row.actJudgmentEvents + row.screenVoteEvents, 0) !== snapshot.votes.length) errors.push("cohort vote events differ from votes")
  const c = snapshot.counts.commitments
  if (c.sealed !== c.revealed + c.awaitingReveal + c.neverRevealed) errors.push("commitment counts differ")
  if (snapshot.cohorts.reduce((sum, row) => sum + row.sealedCommitments, 0) !== c.sealed) errors.push("cohort commitments differ")
  return errors
}
