import { stateHashOf, sha256 } from "../core/canonical"
import type { ActState, AnyEventEnvelope, CoreState } from "../core/types"
import { computeContentHash } from "../lib/contentHash"
import { oneFilingDefinition } from "../lib/oneFiling"

export const RESEARCH_SNAPSHOT_SCHEMA = "systema.research-snapshot.v1" as const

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
    votesAreLatestPerActorAndTarget: true
    terminalAgreementIsNotTruth: true
    missingGenesisContentIsNeverBackfilledFromProjection: true
  }
  counts: {
    acts: number
    actsByKind: { key: string; count: number }[]
    actsByStatus: { key: string; count: number }[]
    contests: number
    contentByProof: { key: string; count: number }[]
  }
  acts: ResearchAct[]
  contests: ResearchContest[]
  cohorts: ResearchCohortPerformance[]
  limitations: string[]
}

export interface ResearchCohortPerformance {
  cohort: ResearchCohort
  filings: number
  filingsByStatus: { key: string; count: number }[]
  contests: number
  voteEvents: number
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
    const content = { name, scope, referent: referent ?? "THING", sense: text(payload.sense) }
    const hashMaterial = { canonicalName: name, scopeJustification: scope, ...(referent && referent !== "THING" ? { referent } : {}) }
    return { content, hashMaterials: [hashMaterial] }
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
    const value = { entryId, text: labelText, lang, sense }
    return { content: value, hashMaterials: [{ entryId, text: labelText, lang, ...(sense ? { sense } : {}) }] }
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
  const latestVotes = new Map<string, AnyEventEnvelope>()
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
    if (event.kind === "VOTE_CAST") {
      const targetType = text(event.payload.targetType)
      const targetId = text(event.payload.targetId)
      if (targetType && targetId) latestVotes.set(voteKey(event.actor, targetType, targetId), event)
    }
  }

  const families = registryFamilies(events)
  const lineages = lineageActors(state)
  const cohortOf = (fp: string, payload?: JsonRecord) => provenanceCohort(state, fp, payload, families, lineages)
  const votesByAct = new Map<string, AnyEventEnvelope[]>()
  for (const event of latestVotes.values()) {
    const targetId = text(event.payload.targetId)!
    if (!state.acts[targetId]) continue
    ;(votesByAct.get(targetId) ?? (() => { const list: AnyEventEnvelope[] = []; votesByAct.set(targetId, list); return list })()).push(event)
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
      const direction = text(vote.payload.vote)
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
      row = { cohort, filings: 0, filingsByStatus: [], contests: 0, voteEvents: 0, latestActJudgments: 0, terminalAgreements: 0, terminalDisagreements: 0, unresolvedJudgments: 0 }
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
  for (const event of events) if (event.kind === "VOTE_CAST") getPerformance(cohortOf(event.actor, event.payload)).voteEvents++
  for (const event of latestVotes.values()) {
    const targetId = text(event.payload.targetId)!
    const act = state.acts[targetId]
    if (!act) continue
    const row = getPerformance(cohortOf(event.actor, event.payload))
    row.latestActJudgments++
    const dir = text(event.payload.vote)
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
      recordIsAuthority: true, statusesAreAtHead: true, votesAreLatestPerActorAndTarget: true,
      terminalAgreementIsNotTruth: true, missingGenesisContentIsNeverBackfilledFromProjection: true,
    },
    counts: {
      acts: acts.length, actsByKind: counts(acts.map(act => act.kind)), actsByStatus: counts(acts.map(act => act.status)),
      contests: contests.length, contentByProof: counts(acts.map(act => act.contentProof)),
    },
    acts,
    contests,
    cohorts,
    limitations: [
      "Terminal agreement means a latest recorded judgment matched the eventual recorded ruling; it is not a claim that either side is true.",
      "The export excludes signatures, public keys, credentials, houses' credential hashes, raw authentication provenance, private reasoning traces, coin balances, and reputation balances.",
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
  return errors
}
