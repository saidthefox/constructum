import { correctedDefinitionBody } from "../core/corrections"
import type { AnyEventEnvelope, CoreState, Outcome } from "../core/types"
import { galleryIdentityProjection } from "../lib/galleryIdentityProjection"
import { oneFilingDefinition } from "../lib/oneFiling"
import { computeChallengeContentHash } from "../lib/contentHash"
import {
  committedJson,
  committedText,
  milliDecimalString,
  type ProjectionCommitmentKey,
} from "./projection-commitment"

export type ProjectionRow = Record<string, unknown>

/** A raid's concluded statuses: ruled, dismissed, lapsed, or voided with its target (Amendment 17 Part P rider 1). */
const RAID_FINAL: readonly string[] = ["STRUCK", "UPHELD", "DISMISSED", "EXPIRED", "VOID"]

export interface AuthoritativeProjectionRows {
  entry: ProjectionRow[]
  definition: ProjectionRow[]
  edge: ProjectionRow[]
  label: ProjectionRow[]
  challenge: ProjectionRow[]
  raid: ProjectionRow[]
  holdback: ProjectionRow[]
  nudge: ProjectionRow[]
  coherenceFlag: ProjectionRow[]
  contribution: ProjectionRow[]
  judgeVoteRevision: ProjectionRow[]
  judgeVote: ProjectionRow[]
  stake: ProjectionRow[]
  galleryVote: ProjectionRow[]
  house: ProjectionRow[]
  lineage: ProjectionRow[]
  agent: ProjectionRow[]
  user: ProjectionRow[]
  correction: ProjectionRow[]
}

export type AuthoritativeProjectionName = keyof AuthoritativeProjectionRows

export interface AuthoritativeProjectionPartition {
  compared: AuthoritativeProjectionRows
  retainedRemainder: AuthoritativeProjectionRows
}

export interface AuthoritativeProjectionDiff {
  compared: number
  mismatches: unknown[]
  mismatchCount: number
  onlyInReal: number
  onlyInProjected: number
}

export interface AuthoritativeParitySpec {
  naturalKey: readonly string[]
  compared: readonly string[]
  /** Snapshot genesis intentionally omitted some immutable SQL fields. Event-era rows use the
   * complete `compared` contract; rows marked `_snapshot` use this explicit reconstructible set. */
  snapshotCompared?: readonly string[]
}

/** The live fold-vs-row check intentionally uses the same exact bag comparator as clean
 * reconstruction. These fields are the subset the record/fold actually owns at the genesis seam;
 * prose or row timestamps absent from the snapshot are not silently invented. */
export const AUTHORITATIVE_PARITY_SPECS: Record<AuthoritativeProjectionName, AuthoritativeParitySpec> = {
  entry: {
    naturalKey: ["id"],
    compared: [
      "canonicalNameCommitment", "status", "referent", "scopeJustificationCommitment",
      "contentHash", "createdAt",
    ],
  },
  definition: {
    naturalKey: ["id"],
    compared: [
      "entryId", "version", "bodyCommitment", "provenanceCommitment", "status",
      "contentHash", "createdAt",
    ],
  },
  edge: {
    naturalKey: ["id"],
    compared: [
      "fromEntryId", "toEntryId", "edgeType", "noteCommitment", "provenanceCommitment",
      "status", "contentHash", "createdAt",
    ],
    snapshotCompared: [
      "fromEntryId", "toEntryId", "edgeType", "provenanceCommitment",
      "status", "contentHash", "createdAt",
    ],
  },
  label: {
    naturalKey: ["entryId", "textNormCommitment", "kind"],
    compared: [
      "recordId", "textCommitment", "status", "lang", "senseCommitment", "contentHash", "createdAt",
    ],
    snapshotCompared: [
      "recordId", "status", "lang", "senseCommitment", "contentHash", "createdAt",
    ],
  },
  challenge: {
    naturalKey: ["id"],
    compared: [
      "targetType", "targetId", "challengeType", "reasoningCommitment",
      "proposedReplacementCommitment", "mode", "replacementSpecCommitment", "successorId",
      "provenanceCommitment", "status", "resolutionCommitment", "contentHash", "createdAt",
      "resolvedAt", "humanResets", "parkedAt", "authorAgentId", "authorUserId",
      "authorFingerprint",
    ],
    snapshotCompared: [
      "targetType", "targetId", "mode", "successorId", "status", "humanResets",
      "authorFingerprint",
    ],
  },
  raid: {
    naturalKey: ["id"],
    compared: [
      "targetType", "targetId", "status", "openedByFp", "frozenAttestBase", "advancedAt",
      "ruledAt", "createdAt", "humanResets", "parkedAt",
    ],
    snapshotCompared: [
      "targetType", "targetId", "status", "openedByFp", "frozenAttestBase", "advancedAt",
      "humanResets",
    ],
  },
  holdback: {
    naturalKey: ["targetType", "targetId"],
    compared: ["heldBase", "authorFp", "released", "createdAt", "releasedAt"],
    snapshotCompared: ["heldBase", "authorFp", "released"],
  },
  nudge: {
    naturalKey: ["id"],
    compared: [
      "targetType", "targetId", "identityCommitment", "placedStateCommitment", "status",
      "createdAt", "resolvedAt",
    ],
    snapshotCompared: [
      "targetType", "targetId", "identityCommitment", "placedStateCommitment", "status", "createdAt",
    ],
  },
  coherenceFlag: {
    naturalKey: ["targetType", "targetId", "actor"],
    compared: ["agentId", "userId", "reasoningCommitment", "weight", "status", "createdAt"],
    snapshotCompared: ["agentId", "userId", "weight", "status", "createdAt"],
  },
  contribution: {
    naturalKey: ["actType", "actId", "authorFingerprint"],
    compared: ["authorAgentId", "authorUserId", "provenanceCommitment", "contentHash", "createdAt"],
  },
  judgeVoteRevision: {
    naturalKey: ["eventSeq"],
    compared: [
      "targetType", "targetId", "actor", "agentId", "userId", "fromVote", "fromStake",
      "fromReasonCommitment", "toVote", "toStake", "toReasonCommitment", "flipped", "createdAt",
    ],
    snapshotCompared: [
      "targetType", "targetId", "actor", "agentId", "userId", "fromVote", "fromStake",
      "toVote", "toStake", "toReasonCommitment", "flipped", "createdAt",
    ],
  },
  judgeVote: {
    naturalKey: ["targetType", "targetId", "actor"],
    compared: [
      "agentId", "userId", "vote", "stake", "reasoningCommitment", "status", "payout",
      "createdAt", "settledAt",
    ],
    snapshotCompared: ["agentId", "userId", "vote", "stake", "status", "payout", "settledAt"],
  },
  // Equal repeat stakes are lawful, so this remains a bag comparison rather than a keyed map.
  // The genesis snapshot deliberately omitted row timestamps; comparing the complete economic
  // tuple lets snapshot-open positions participate without inventing an unverifiable time.
  stake: {
    naturalKey: ["targetType", "targetId", "actor", "side", "amount"],
    compared: ["agentId", "userId", "status", "payout", "createdAt", "settledAt"],
    snapshotCompared: ["agentId", "userId", "status", "payout"],
  },
  galleryVote: {
    naturalKey: ["identityKey", "targetType", "targetId"],
    compared: ["verdict", "reasoningCommitment", "createdAt", "updatedAt"],
    snapshotCompared: ["verdict"],
  },
  house: {
    naturalKey: ["id"],
    compared: ["labelCommitment", "createdAt"],
  },
  lineage: {
    naturalKey: ["id"],
    compared: [
      "slugCommitment", "labelCommitment", "providerClaimCommitment",
      "descriptionCommitment", "assurance", "createdByUserIdCommitment", "createdAt",
    ],
  },
  agent: {
    naturalKey: ["id"],
    compared: [
      "labelCommitment", "modelFamilyCommitment", "modelVersionCommitment", "houseId",
      "lineageId", "admissionBasisCommitment", "createdAt",
    ],
    snapshotCompared: ["labelCommitment", "houseId", "lineageId"],
  },
  user: {
    naturalKey: ["id"],
    compared: ["displayNameCommitment", "role", "houseId", "createdAt"],
  },
  // Amendment 17 Part O item 2.5 (decision 56): the corrections' table. The projector writes every column from the
  // record from the table's first row, and no row can predate the genesis, so there is no snapshot contract.
  correction: {
    naturalKey: ["id"],
    compared: [
      "targetType", "targetId", "part", "proposedCommitment", "valueHash", "replacedHash", "status",
      "shownCommitment", "upheldSeq", "createdAt", "upheldAt",
    ],
  },
}

const projectionTuple = (row: ProjectionRow, fields: readonly string[]): string =>
  JSON.stringify(fields.map(field => {
    const value = row[field]
    return value === undefined ? ["undefined"] : value === null ? ["null"] : [typeof value, value]
  }))

const firstProjectionDifference = (
  live: ProjectionRow,
  expected: ProjectionRow,
  fields: readonly string[],
): string | undefined => fields.find(field => projectionTuple(live, [field]) !== projectionTuple(expected, [field]))

export function comparedFieldsForExpected(
  name: AuthoritativeProjectionName,
  row: ProjectionRow,
): readonly string[] {
  const spec = AUTHORITATIVE_PARITY_SPECS[name]
  if (row._snapshot !== true) {
    // An event-era row may name individual columns its event did not carry (for example author
    // provenance before events began carrying it). Those bytes came from the pre-flip app, so the
    // record cannot prove or repair them; every other column keeps the full contract.
    const uncompared = row._uncompared
    if (uncompared === undefined) return spec.compared
    if (!Array.isArray(uncompared) || uncompared.length === 0 || uncompared.some(field =>
      typeof field !== "string" || !spec.compared.includes(field))) {
      throw new Error(`authoritative ${name} marks an event-era row with an invalid uncompared contract`)
    }
    return spec.compared.filter(field => !uncompared.includes(field))
  }
  const rowContract = row._compared
  const fields = Array.isArray(rowContract) ? rowContract : spec.snapshotCompared
  if (!fields || fields.length === 0 || fields.some(field =>
    typeof field !== "string" || !spec.compared.includes(field))) {
    throw new Error(`authoritative ${name} marks a snapshot row without a valid explicit comparison contract`)
  }
  return fields
}

/**
 * Columns a pre-genesis row keeps for life. Only these (with the natural key) are sealed in the
 * genesis-bound whole set: lifecycle columns that later record facts legitimately change (status,
 * resolution, payout, re-cast position, re-filed weight, merged endpoints, renamed labels, seats)
 * would otherwise make the sealed set drift with every cut. Those columns are compared against the
 * fold wherever the record determines them.
 */
export const AUTHORITATIVE_GENESIS_IMMUTABLE: Record<AuthoritativeProjectionName, readonly string[]> = {
  entry: ["canonicalNameCommitment", "scopeJustificationCommitment", "contentHash", "createdAt"],
  definition: ["version", "bodyCommitment", "provenanceCommitment", "contentHash", "createdAt"],
  edge: ["edgeType", "noteCommitment", "provenanceCommitment", "contentHash", "createdAt"],
  label: ["recordId", "textCommitment", "lang", "senseCommitment", "contentHash", "createdAt"],
  challenge: [
    "targetType", "targetId", "challengeType", "reasoningCommitment", "proposedReplacementCommitment",
    "replacementSpecCommitment", "provenanceCommitment", "contentHash", "createdAt",
    "authorAgentId", "authorUserId", "authorFingerprint",
  ],
  raid: ["targetType", "targetId", "openedByFp", "createdAt"],
  holdback: ["authorFp", "createdAt"],
  nudge: ["targetType", "targetId", "identityCommitment", "placedStateCommitment", "createdAt"],
  coherenceFlag: ["agentId", "userId", "createdAt"],
  contribution: ["authorAgentId", "authorUserId", "provenanceCommitment", "contentHash", "createdAt"],
  judgeVoteRevision: [
    "targetType", "targetId", "actor", "agentId", "userId", "fromVote", "fromStake",
    "fromReasonCommitment", "toVote", "toStake", "toReasonCommitment", "flipped", "createdAt",
  ],
  judgeVote: ["agentId", "userId", "createdAt"],
  stake: ["agentId", "userId", "createdAt"],
  galleryVote: ["createdAt"],
  house: ["createdAt"],
  lineage: ["createdAt"],
  agent: ["createdAt"],
  user: ["createdAt"],
  correction: ["targetType", "targetId", "part", "proposedCommitment", "valueHash", "createdAt"],
}

/**
 * The fields one live/expected pairing compares. An upserting projector keeps a pre-genesis row's
 * identity and creation time when an event-era fact (a re-cast vote, a re-filed flag) reaches it,
 * while the fold can only date the position from its first recorded fact. That single column is
 * then history the record cannot know; the row's whole-set seal still binds it.
 */
export function pairedComparedFields(
  name: AuthoritativeProjectionName,
  live: ProjectionRow,
  expected: ProjectionRow,
  genesisTs?: Date,
): readonly string[] {
  const fields = comparedFieldsForExpected(name, expected)
  if (!genesisTs || expected._snapshot === true || !fields.includes("createdAt") ||
      typeof live.createdAt !== "string" || typeof expected.createdAt !== "string") return fields
  return new Date(live.createdAt) < genesisTs && new Date(expected.createdAt) >= genesisTs
    ? fields.filter(field => field !== "createdAt")
    : fields
}

/** Compare exact bags while honoring only explicit genesis limitations. Full event-era rows are
 * matched first so a weaker snapshot row can never mask a mutated complete row sharing the same
 * natural key. Values crossing this seam are already commitments/public scalars; mismatch output
 * names only the field and key and therefore cannot recreate arbitrary prose. */
export function compareAuthoritativeProjectionRows(
  name: AuthoritativeProjectionName,
  live: ProjectionRow[],
  expected: ProjectionRow[],
  genesisTs?: Date,
): AuthoritativeProjectionDiff {
  const spec = AUTHORITATIVE_PARITY_SPECS[name]
  const group = (rows: ProjectionRow[]): Map<string, ProjectionRow[]> => {
    const grouped = new Map<string, ProjectionRow[]>()
    for (const row of rows) {
      const key = projectionTuple(row, spec.naturalKey)
      grouped.set(key, [...(grouped.get(key) ?? []), row])
    }
    return grouped
  }
  const liveGroups = group(live)
  const expectedGroups = group(expected)
  const mismatches: unknown[] = []
  let mismatchCount = 0
  let onlyInReal = 0
  let onlyInProjected = 0
  for (const key of new Set([...liveGroups.keys(), ...expectedGroups.keys()])) {
    const observed = [...(liveGroups.get(key) ?? [])]
    const required = expectedGroups.get(key) ?? []
    onlyInReal += Math.max(0, observed.length - required.length)
    onlyInProjected += Math.max(0, required.length - observed.length)
    if (observed.length !== required.length && mismatches.length < 20) {
      mismatches.push({ key, cardinality: { real: observed.length, projected: required.length } })
    }
    const orderedExpected = [
      ...required.filter(row => row._snapshot !== true),
      ...required.filter(row => row._snapshot === true),
    ]
    const unmatched: ProjectionRow[] = []
    for (const expectedRow of orderedExpected) {
      const match = observed.findIndex(liveRow =>
        !firstProjectionDifference(liveRow, expectedRow, pairedComparedFields(name, liveRow, expectedRow, genesisTs)))
      if (match >= 0) observed.splice(match, 1)
      else unmatched.push(expectedRow)
    }
    for (const expectedRow of unmatched) {
      const liveRow = observed.shift()
      if (!liveRow) continue
      const column = firstProjectionDifference(liveRow, expectedRow, pairedComparedFields(name, liveRow, expectedRow, genesisTs))
      if (!column) continue
      mismatchCount++
      if (mismatches.length < 20) mismatches.push({ key, column })
    }
  }
  return { compared: live.length, mismatches, mismatchCount, onlyInReal, onlyInProjected }
}

const projectionCreatedAt = (name: AuthoritativeProjectionName, row: ProjectionRow): Date => {
  const raw = row.createdAt ?? row._createdAt
  if (typeof raw !== "string") {
    throw new Error(`authoritative ${name} row has no normalized createdAt`)
  }
  const date = new Date(raw)
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== raw) {
    throw new Error(`authoritative ${name} row has a non-canonical createdAt`)
  }
  return date
}

/**
 * Partition one safe SQL snapshot into rows the genesis snapshot/event ledger can compare and the
 * genesis-bound evidence of every row that already existed at genesis. A pre-genesis row whose key
 * the record names stays in parity for its lifecycle; one the record never names is history only.
 * Either way its immutable columns join the whole set, so membership and bytes do not depend on
 * the cut. This function itself never waives the whole-set digest.
 */
export function partitionAuthoritativeProjectionRows(
  live: AuthoritativeProjectionRows,
  expected: AuthoritativeProjectionRows,
  genesisTs: Date,
): AuthoritativeProjectionPartition {
  if (!Number.isFinite(genesisTs.getTime())) throw new Error("authoritative parity genesis time is invalid")
  const compared = {} as AuthoritativeProjectionRows
  const retainedRemainder = {} as AuthoritativeProjectionRows
  for (const name of Object.keys(AUTHORITATIVE_PARITY_SPECS) as AuthoritativeProjectionName[]) {
    const naturalKey = AUTHORITATIVE_PARITY_SPECS[name].naturalKey
    const expectedKeys = new Set(expected[name].map(row => projectionTuple(row, naturalKey)))
    compared[name] = []
    retainedRemainder[name] = []
    for (const row of live[name]) {
      const preGenesis = projectionCreatedAt(name, row) < genesisTs
      if (preGenesis) retainedRemainder[name].push(retainedProjectionEvidence(name, row))
      if (!preGenesis || expectedKeys.has(projectionTuple(row, naturalKey))) compared[name].push(row)
    }
  }
  return { compared, retainedRemainder }
}

function retainedProjectionEvidence(name: AuthoritativeProjectionName, row: ProjectionRow): ProjectionRow {
  const fields = [...new Set([...AUTHORITATIVE_PARITY_SPECS[name].naturalKey, ...AUTHORITATIVE_GENESIS_IMMUTABLE[name]])]
  const evidence: ProjectionRow = {}
  for (const field of fields) {
    if (row[field] === undefined) {
      throw new Error(`authoritative ${name} retained evidence is missing ${field}`)
    }
    evidence[field] = row[field]
  }
  return evidence
}

type ExactJudgmentPosition = {
  targetType: string
  targetId: string
  actor: string
  vote: string
  stake: string
  reasoning?: string | null
  createdAt?: string
  status: "OPEN" | "SETTLED" | "VOIDED"
  payout: string | null
  settledAt: string | null
  snapshot: boolean
}

type FlagPosition = {
  targetType: string
  targetId: string
  actor: string
  reasoning?: string | null
  weight: string
  status: "OPEN" | "FALSE" | "VOIDED"
  createdAt: string
  snapshot: boolean
  /** Genesis import rounded pre-genesis float weights to milli; a later filing is exact. */
  exactWeight: boolean
  /** Genesis import stamped undated pre-genesis flags with its export time, and the state no
   * longer distinguishes those from dated ones, so a snapshot flag's creation time is retained. */
  exactCreatedAt: boolean
}

type EventNudge = {
  id: string
  targetType: string
  targetId: string
  identity: string
  placedState: string
  status: string
  createdAt: string
  resolvedAt: string | null
  snapshot: boolean
}

type ScreenLifecycle = {
  createdAt?: string
  parkedAt?: string
  resolvedAt?: string
  ruledAt?: string
  previousStatus: string
  previouslyParked: boolean
  snapshot: boolean
}

const eventDate = (event: AnyEventEnvelope): string => {
  const date = new Date(event.ts)
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== event.ts) {
    throw new Error(`authoritative projection event ${event.seq} has a non-canonical timestamp`)
  }
  return event.ts
}

const positionKey = (targetType: string, targetId: string, actor: string): string =>
  JSON.stringify([targetType, targetId, actor])

const contributionKey = (actType: string, actId: string, actor: string): string =>
  JSON.stringify([actType, actId, actor])

const oneKey = (name: string, value: string): ProjectionCommitmentKey[] => [[name, value]]

const hasCarriedProvenance = (payload: Record<string, unknown>): boolean =>
  Boolean(payload.provenance && typeof payload.provenance === "object" && !Array.isArray(payload.provenance))

const carriedProvenance = (payload: Record<string, unknown>): Record<string, unknown> =>
  hasCarriedProvenance(payload)
    ? { ...(payload.provenance as Record<string, unknown>), projected: true }
    : { projected: true }

/** Events filed before provenance was carried leave the column to whichever app wrote the row. */
const uncarriedProvenance = (payload: Record<string, unknown>): ProjectionRow =>
  hasCarriedProvenance(payload) ? {} : { _uncompared: ["provenanceCommitment"] }

/** Genesis import wrote `import:<id>` where the pre-genesis row had no content hash. */
const snapshotContentHash = (act: { id: string; contentHash: string | null }): string | null =>
  act.contentHash === `import:${act.id}` ? null : act.contentHash

const payloadText = (payload: Record<string, unknown>, name: string): string | undefined =>
  typeof payload[name] === "string" && payload[name] ? payload[name] as string : undefined

const mappedActStatus = (kind: string, id: string, status: string): string =>
  ((kind === "DEFINITION" || (kind === "EDGE" && !id.startsWith("collision:"))) && status === "PROVISIONAL")
    ? "PENDING"
    : status

const owner = (state: CoreState, fingerprint: string): { ownerType: "agent" | "user"; ownerId: string } | undefined => {
  const actor = state.actors[fingerprint]
  return actor?.entityType === "agent" || actor?.entityType === "user"
    ? { ownerType: actor.entityType, ownerId: actor.entityId }
    : undefined
}

const actType = (kind: string): string | undefined =>
  kind === "ENTRY" ? "NEW_ENTRY"
    : kind === "DEFINITION" || kind === "EDGE" || kind === "LABEL" ? kind
      : undefined

/** Companion projection of PostgreSQL facts that the final CoreState intentionally does not keep
 * (closed judgments/flags, audit revisions, prose, and lifecycle timestamps). It observes only
 * an already-verified retained replay and never decides whether a fact is lawful. */
const stakeIdentity = (targetType: string, targetId: string, fp: string, side: string, amount: string, placedSeq: number): string =>
  JSON.stringify([targetType, targetId, fp, side, amount, placedSeq])

export class AuthoritativeProjectionLedger {
  private readonly acts = {
    entry: new Map<string, ProjectionRow>(),
    definition: new Map<string, ProjectionRow>(),
    edge: new Map<string, ProjectionRow>(),
    label: new Map<string, ProjectionRow>(),
  }
  private readonly judgments = new Map<string, ExactJudgmentPosition>()
  private readonly revisions: ProjectionRow[] = []
  private readonly flags = new Map<string, FlagPosition>()
  private readonly nudges = new Map<string, EventNudge>()
  private readonly contributions = new Map<string, ProjectionRow>()
  private readonly gallery = new Map<string, ProjectionRow>()
  private readonly challenges = new Map<string, ProjectionRow>()
  private readonly challengeLifecycle = new Map<string, ScreenLifecycle>()
  private readonly raidLifecycle = new Map<string, ScreenLifecycle>()
  private readonly holdbackCreatedAt = new Map<string, string>()
  private readonly holdbackReleasedAt = new Map<string, string>()
  private readonly stakeCreatedAt = new Map<number, string>()
  /** Keyed by the stake's own identity, never by placedSeq alone: every pre-genesis stake carries
   * placedSeq 0, so a placedSeq key made one settlement look like the settlement of all of them
   * (production, 2026-09-25: 1,651 false mismatches after one Law 11e subsumption refund). */
  private readonly stakeSettledAt = new Map<string, string>()
  private readonly houses = new Map<string, ProjectionRow>()
  private readonly lineages = new Map<string, ProjectionRow>()
  private readonly agents = new Map<string, ProjectionRow>()
  private readonly users = new Map<string, ProjectionRow>()
  private readonly definitionVersions = new Map<string, number>()
  /** Amendment 17 Part O item 2.5: each correction as filed, its ruling read from the fold at the end. */
  private readonly corrections = new Map<string, ProjectionRow>()
  /** The body as committed of each definition a correction can reach (filed after activation, so it carries a prose
   *  hash): the projector rebuilds a corrected definition's shown text from its row's body, and so does this. */
  private readonly correctableBodies = new Map<string, string>()

  constructor(snapshot: CoreState, snapshotReasons: ReadonlyMap<string, string | null> = new Map()) {
    for (const act of Object.values(snapshot.acts)) {
      if (act.kind === "DEFINITION" && act.entryId) {
        // Genesis import kept no definition version. The count still seeds the next event-era
        // version, but iteration order is not filing order, so a pre-genesis row's own number is
        // retained evidence rather than a compared record fact.
        const candidate = act.version ?? ((this.definitionVersions.get(act.entryId) ?? 0) + 1)
        this.definitionVersions.set(act.entryId, Math.max(candidate, this.definitionVersions.get(act.entryId) ?? 0))
        this.acts.definition.set(act.id, {
          id: act.id, entryId: act.entryId, version: candidate,
          status: mappedActStatus(act.kind, act.id, act.status), contentHash: snapshotContentHash(act),
          _snapshot: true,
          _compared: ["entryId", ...(act.version === undefined ? [] : ["version"]), "status", "contentHash"],
        })
      } else if (act.kind === "ENTRY") {
        this.acts.entry.set(act.id, {
          id: act.id, status: mappedActStatus(act.kind, act.id, act.status),
          referent: act.referent ?? "THING", contentHash: snapshotContentHash(act),
          _snapshot: true, _compared: ["status", "referent", "contentHash"],
        })
      } else if (act.kind === "EDGE") {
        this.acts.edge.set(act.id, {
          id: act.id, fromEntryId: act.fromEntryId, toEntryId: act.toEntryId,
          edgeType: act.edgeType, status: mappedActStatus(act.kind, act.id, act.status),
          contentHash: snapshotContentHash(act), _snapshot: true,
          _compared: ["fromEntryId", "toEntryId", "edgeType", "status", "contentHash"],
        })
      } else if (act.kind === "LABEL" && act.entryId && act.nameNorm) {
        const kind = act.canonical ? "CANONICAL" : "ALIAS"
        const labelKey: ProjectionCommitmentKey[] = [
          ["entryId", act.entryId], ["textNorm", act.nameNorm], ["kind", kind],
        ]
        this.acts.label.set(JSON.stringify(labelKey), {
          entryId: act.entryId,
          textNormCommitment: committedText("Label", labelKey, "textNorm", act.nameNorm),
          kind, recordId: act.canonical ? null : act.id,
          status: mappedActStatus(act.kind, act.id, act.status),
          contentHash: act.canonical ? null : snapshotContentHash(act),
          _snapshot: true, _compared: ["recordId", "status", "contentHash"],
        })
      }
    }
    for (const house of Object.values(snapshot.houses)) {
      const key = oneKey("id", house.id)
      this.houses.set(house.id, {
        id: house.id,
        labelCommitment: committedText("House", key, "label", house.label),
        _snapshot: true, _compared: ["labelCommitment"],
      })
    }
    const houseByAgent = new Map<string, string>()
    for (const house of Object.values(snapshot.houses)) {
      for (const fingerprint of house.agentFps) houseByAgent.set(fingerprint, house.id)
    }
    const lineageByAgent = new Map<string, string>()
    for (const lineage of Object.values(snapshot.lineages)) {
      const key = oneKey("id", lineage.id)
      this.lineages.set(lineage.id, {
        id: lineage.id,
        slugCommitment: committedText("Lineage", key, "slug", lineage.slug),
        labelCommitment: committedText("Lineage", key, "label", lineage.label),
        providerClaimCommitment: committedText("Lineage", key, "providerClaim", lineage.providerClaim),
        assurance: lineage.assurance,
        _snapshot: true,
        _compared: ["slugCommitment", "labelCommitment", "providerClaimCommitment", "assurance"],
      })
      for (const fingerprint of lineage.agentFps) lineageByAgent.set(fingerprint, lineage.id)
    }
    for (const actor of Object.values(snapshot.actors)) {
      // A keyless snapshot actor is a chain-era identity relic, not a projected directory row; the
      // identity comparison binds every such actor to the exact genesis relic set.
      if (!actor.publicKey) continue
      const key = oneKey("id", actor.entityId)
      if (actor.entityType === "agent") {
        const houseId = houseByAgent.get(actor.fp) ?? null
        const lineageId = lineageByAgent.get(actor.fp) ?? null
        this.agents.set(actor.entityId, {
          id: actor.entityId,
          labelCommitment: committedText("Agent", key, "label", actor.label),
          houseId, lineageId,
          admissionBasisCommitment: committedText(
            "Agent", key, "admissionBasis", lineageId && !houseId ? "LINEAGE_AGENT" : "HOUSE_HAND",
          ),
          _snapshot: true,
          _compared: ["labelCommitment", "houseId", "lineageId", "admissionBasisCommitment"],
        })
      } else if (actor.entityType === "user") {
        this.users.set(actor.entityId, {
          id: actor.entityId,
          displayNameCommitment: committedText("User", key, "displayName", actor.label),
          houseId: actor.houseId ?? null,
          _snapshot: true, _compared: ["displayNameCommitment", "houseId"],
        })
      }
    }
    for (const [target, market] of Object.entries(snapshot.votes)) {
      const colon = target.indexOf(":")
      if (colon < 1) throw new Error(`invalid folded vote target ${target}`)
      const targetType = target.slice(0, colon)
      const targetId = target.slice(colon + 1)
      for (const [actor, vote] of Object.entries(market)) {
        const key = positionKey(targetType, targetId, actor)
        this.judgments.set(key, {
          targetType, targetId, actor, vote: vote.dir,
          stake: milliDecimalString(vote.stakeMilli, `snapshot judgment ${target}/${actor}`),
          ...(snapshotReasons.has(key) ? { reasoning: snapshotReasons.get(key)! } : {}),
          status: "OPEN", payout: null, settledAt: null, snapshot: true,
        })
      }
    }
    for (const [targetId, positions] of Object.entries(snapshot.flags)) {
      const targetType = snapshot.acts[targetId]?.kind
      if (!targetType) throw new Error(`snapshot flag target ${targetId} is absent from the fold`)
      for (const [actor, flag] of Object.entries(positions)) {
        this.flags.set(positionKey(targetType, targetId, actor), {
          targetType,
          targetId,
          actor,
          weight: milliDecimalString(flag.weightMilli, `snapshot flag ${targetType}:${targetId}/${actor}`, true),
          status: "OPEN",
          createdAt: flag.ts,
          snapshot: true,
          exactWeight: false,
          exactCreatedAt: false,
        })
      }
    }
    for (const nudge of Object.values(snapshot.nudges)) {
      this.nudges.set(nudge.id, {
        id: nudge.id,
        targetType: nudge.targetType,
        targetId: nudge.targetId,
        identity: nudge.identityFp,
        placedState: nudge.snapshot,
        status: nudge.status,
        createdAt: nudge.placedTs,
        resolvedAt: null,
        snapshot: true,
      })
    }
    for (const challenge of Object.values(snapshot.challenges)) {
      this.challengeLifecycle.set(challenge.id, {
        previousStatus: challenge.status,
        previouslyParked: Boolean(challenge.parked || challenge.v2?.phase === "PARKED"),
        snapshot: true,
      })
    }
    for (const raid of Object.values(snapshot.raids)) {
      this.raidLifecycle.set(raid.id, {
        previousStatus: raid.status,
        previouslyParked: Boolean(raid.parked || raid.v2?.phase === "PARKED"),
        snapshot: true,
      })
    }
    for (const [target, stakes] of Object.entries(snapshot.stakes)) {
      const colon = target.indexOf(":")
      if (colon < 1) throw new Error(`invalid folded stake target ${target}`)
      for (const stake of stakes) {
        if (stake.placedSeq > 0) this.stakeCreatedAt.set(stake.placedSeq, "")
      }
    }
  }

  observe(event: AnyEventEnvelope, outcome: Outcome, state: CoreState): void {
    const at = eventDate(event)

    if (event.kind === "VOTE_CAST" || event.kind === "VOTE_REVEAL") {
      const targetType = String(event.payload.targetType)
      const targetId = String(event.payload.targetId)
      const vote = String(event.payload.vote)
      const stake = milliDecimalString(String(event.payload.stakeMilli), `${event.kind} ${event.seq}`)
      const reasoning = typeof event.payload.reasoning === "string" ? event.payload.reasoning : null
      const key = positionKey(targetType, targetId, event.actor)
      const prior = this.judgments.get(key)
      const actorOwner = owner(state, event.actor)
      if (!actorOwner) throw new Error(`${event.kind} ${event.seq} has no canonical Agent/User owner`)
      if (prior && (prior.vote !== vote || prior.stake !== stake || prior.reasoning === undefined || prior.reasoning !== reasoning)) {
        const revisionKey = oneKey("eventSeq", String(event.seq))
        this.revisions.push({
          eventSeq: event.seq, targetType, targetId, actor: event.actor,
          agentId: actorOwner.ownerType === "agent" ? actorOwner.ownerId : null,
          userId: actorOwner.ownerType === "user" ? actorOwner.ownerId : null,
          fromVote: prior.vote, fromStake: prior.stake,
          ...(prior.reasoning === undefined
            ? { _snapshot: true }
            : { fromReasonCommitment: committedText("JudgeVoteRevision", revisionKey, "fromReason", prior.reasoning) }),
          toVote: vote, toStake: stake,
          toReasonCommitment: committedText("JudgeVoteRevision", revisionKey, "toReason", reasoning),
          flipped: prior.vote !== vote, createdAt: at,
        })
      }
      this.judgments.set(key, {
        targetType, targetId, actor: event.actor, vote, stake, reasoning,
        ...(prior?.createdAt ? { createdAt: prior.createdAt } : prior?.snapshot ? {} : { createdAt: at }),
        status: "OPEN", payout: null, settledAt: null, snapshot: prior?.snapshot ?? false,
      })
    }

    for (const effect of outcome.fx ?? []) {
      if (effect.t === "vote" || effect.t === "vote-void") {
        const key = positionKey(effect.targetType, effect.targetId, effect.fp)
        const prior = this.judgments.get(key)
        if (!prior) throw new Error(`judgment lifecycle ${event.seq} has no preceding position`)
        if (effect.t === "vote" && prior.stake !== milliDecimalString(effect.stakeMilli, `vote settlement ${event.seq}`)) {
          throw new Error(`judgment settlement ${event.seq} disagrees with its exact standing stake`)
        }
        this.judgments.set(key, effect.t === "vote"
          ? {
              ...prior, status: "SETTLED",
              payout: milliDecimalString(effect.payoutMilli, `vote payout ${event.seq}`, true),
              settledAt: at,
            }
          : { ...prior, status: "VOIDED", payout: null, settledAt: null })
      }
    }

    this.observeIdentity(event, state, at)
    this.observeAct(event, outcome, state, at)
    this.observeContest(event, outcome, state, at)

    if (event.kind === "COURT_RULING" && event.payload.targetType === "CHALLENGE") {
      const id = String(event.payload.targetId)
      const remembered = this.challenges.get(id) ?? {}
      remembered.resolutionCommitment = committedText(
        "Challenge", oneKey("id", id), "resolution",
        typeof event.payload.resolution === "string" ? event.payload.resolution : null,
      )
      this.challenges.set(id, remembered)
    }

    if (event.kind === "FLAG_FILED") {
      // Amendment 17 Part K item 2: a flag on the definition a one filing carried counts on its entry (applyFlag),
      // and its row lives there, as projector.ts writes it.
      const filed = state.acts[String(event.payload.targetId)]
      const targetType = filed?.filingParentId ? "ENTRY" : String(event.payload.targetType)
      const targetId = filed?.filingParentId ?? String(event.payload.targetId)
      const key = positionKey(targetType, targetId, event.actor)
      const prior = this.flags.get(key)
      this.flags.set(key, {
        targetType,
        targetId,
        actor: event.actor,
        reasoning: typeof event.payload.reasoning === "string" ? event.payload.reasoning : null,
        weight: milliDecimalString(state.actors[event.actor]?.repMilli ?? 0n, `flag ${event.seq}`, true),
        status: "OPEN",
        createdAt: prior?.createdAt ?? at,
        snapshot: prior?.snapshot ?? false,
        exactWeight: true,
        exactCreatedAt: prior?.exactCreatedAt ?? true,
      })
    }

    if (event.kind === "NUDGE_PLACED") {
      const id = `nudge:${event.seq}`
      const folded = state.nudges[id]
      if (!folded) throw new Error(`record nudge ${id} is absent after its fact`)
      this.nudges.set(id, {
        id,
        targetType: folded.targetType,
        targetId: folded.targetId,
        identity: folded.identityFp,
        placedState: folded.snapshot,
        status: "ACTIVE",
        createdAt: at,
        resolvedAt: null,
        snapshot: false,
      })
    }
    if (event.kind === "TICK") {
      for (const [id, projected] of this.nudges) {
        const folded = state.nudges[id]
        if (!folded || folded.status === projected.status) continue
        if (projected.status !== "ACTIVE" || (folded.status !== "RESOLVED" && folded.status !== "EXPIRED")) {
          throw new Error(`record nudge ${id} has an unsupported lifecycle ${projected.status} -> ${folded.status}`)
        }
        this.nudges.set(id, { ...projected, status: folded.status, resolvedAt: at, snapshot: false })
      }
    }

    if (event.kind === "GALLERY_VERDICT") {
      const targetId = String(event.payload.targetId)
      const targetType = state.acts[targetId]?.kind
      const identity = typeof event.payload.identityHash === "string" ? event.payload.identityHash : ""
      if (!targetType || !identity) {
        throw new Error(`gallery fact ${event.seq} has no canonical target/identity projection`)
      }
      const identityHash = galleryIdentityProjection(identity)
      const commitmentKey: ProjectionCommitmentKey[] = [
        ["identityHash", identityHash], ["targetType", targetType], ["targetId", targetId],
      ]
      const identityKey = committedText("GalleryVote", commitmentKey, "identityHash", identityHash)
      const key = positionKey(targetType, targetId, identityKey)
      const prior = this.gallery.get(key)
      this.gallery.set(key, {
        identityKey,
        targetType,
        targetId,
        verdict: String(event.payload.verdict),
        reasoningCommitment: committedText(
          "GalleryVote", commitmentKey, "reasoning",
          typeof event.payload.reasoning === "string" ? event.payload.reasoning : null,
        ),
        createdAt: prior?.createdAt ?? at,
        updatedAt: at,
      })
    }

    if (event.kind === "ACT_FILED") {
      const projectedActType = actType(String(event.payload.actKind))
      const actId = String(event.payload.actId)
      if (projectedActType) this.rememberContribution(
        projectedActType,
        actId,
        event.actor,
        state,
        typeof event.payload.contentHash === "string" ? event.payload.contentHash : null,
        at,
        carriedProvenance(event.payload),
        uncarriedProvenance(event.payload),
      )
      // Amendment 17 Part K: the one filing's definition is authored by the same fact
      const carried = projectedActType === "NEW_ENTRY" ? oneFilingDefinition(state, actId, event.payload) : null
      if (carried) this.rememberContribution(
        "DEFINITION", carried.id, event.actor, state, carried.contentHash, at,
        carriedProvenance(event.payload), uncarriedProvenance(event.payload),
      )
    }
    if (event.kind === "COURT_RULING" && typeof event.payload.by === "string") {
      const courtActor = Object.values(state.actors).find(actor =>
        actor.entityId === event.payload.by)
      if (!courtActor) throw new Error(`court ruling ${event.seq} has no public user identity for ${event.payload.by}`)
      const key = contributionKey("VOTE", String(event.payload.targetId), courtActor.fp)
      if (!this.contributions.has(key)) this.contributions.set(key, {
        actType: "VOTE",
        actId: String(event.payload.targetId),
        authorFingerprint: courtActor.fp,
        authorAgentId: null,
        authorUserId: event.payload.by,
        provenanceCommitment: committedJson("Contribution", [
          ["actType", "VOTE"], ["actId", String(event.payload.targetId)],
          ["authorFingerprint", courtActor.fp],
        ], "provenance", {
          adminOverride: true,
          promotedTo: typeof event.payload.ruling === "string" ? event.payload.ruling : null,
          projected: true,
        }),
        contentHash: null,
        createdAt: at,
      })
    }

    for (const effect of outcome.fx ?? []) {
      if ((effect.t === "act-status" || effect.t === "act-sync") && effect.id.startsWith("succ")) {
        const successor = state.acts[effect.id]
        const projectedActType = successor ? actType(successor.kind) : undefined
        if (successor && projectedActType) {
          this.rememberSuccessor(effect.id, state, at)
          const challengeId = effect.id.replace(/^succ(?:def|alias)?:/, "")
          // The transferred Law 39 alias is bookkeeping, not a newly authored/rewarded act;
          // projector.ts correspondingly creates no Contribution for succalias rows.
          if (successor.kind !== "LABEL") {
            this.rememberContribution(
              projectedActType, successor.id, successor.authorFp, state, successor.contentHash, at,
              { projected: true, replace: challengeId },
            )
          }
        }
      }
      if (effect.t === "act-status" &&
          (effect.status === "ACCEPTED" || effect.status === "REJECTED" || effect.status === "SUPERSEDED")) {
        const status = effect.status === "ACCEPTED" ? "FALSE" : "VOIDED"
        for (const [key, flag] of this.flags) {
          if (flag.targetType === effect.kind && flag.targetId === effect.id && flag.status === "OPEN") {
            this.flags.set(key, { ...flag, status })
          }
        }
      }
      if (effect.t === "holdback") {
        this.holdbackReleasedAt.set(`${effect.kind}:${effect.id}`, at)
      }
      if (effect.t === "act-status" && effect.status === "ACCEPTED") {
        const folded = state.acts[effect.id]
        if (folded?.holdback && !this.holdbackCreatedAt.has(`${effect.kind}:${effect.id}`)) {
          this.holdbackCreatedAt.set(`${effect.kind}:${effect.id}`, at)
        }
      }
      if (effect.t === "stake") {
        this.stakeSettledAt.set(
          stakeIdentity(effect.targetType, effect.targetId, effect.fp, effect.side, effect.amountBase.toString(), effect.placedSeq),
          at,
        )
      }
    }

    for (const stakes of Object.values(state.stakes)) {
      if (stakes.some(stake => stake.placedSeq === event.seq)) this.stakeCreatedAt.set(event.seq, at)
    }
  }

  private observeIdentity(event: AnyEventEnvelope, state: CoreState, at: string): void {
    const p = event.payload
    if (event.kind === "ENTITY_REGISTERED" && p.entityType === "user") {
      const id = String(p.entityId)
      const key = oneKey("id", id)
      this.users.set(id, {
        id,
        displayNameCommitment: committedText("User", key, "displayName", String(p.label)),
        role: "USER", houseId: typeof p.houseId === "string" ? p.houseId : null, createdAt: at,
      })
    } else if (event.kind === "HOUSE_FOUNDED") {
      const id = String(p.houseId)
      const key = oneKey("id", id)
      this.houses.set(id, {
        id, labelCommitment: committedText("House", key, "label", String(p.label)), createdAt: at,
      })
    } else if (event.kind === "LINEAGE_CHARTERED") {
      const id = String(p.lineageId)
      const key = oneKey("id", id)
      this.lineages.set(id, {
        id,
        slugCommitment: committedText("Lineage", key, "slug", payloadText(p, "slug") ?? `${String(p.providerClaim)}-${id}`),
        labelCommitment: committedText("Lineage", key, "label", String(p.label)),
        providerClaimCommitment: committedText("Lineage", key, "providerClaim", String(p.providerClaim)),
        descriptionCommitment: committedText("Lineage", key, "description", payloadText(p, "description") ?? null),
        assurance: String(p.assurance),
        createdByUserIdCommitment: committedText("Lineage", key, "createdByUserId", payloadText(p, "charteredBy") ?? "record:unknown-keeper"),
        createdAt: at,
      })
    } else if (event.kind === "AGENT_MINTED") {
      const id = String(p.agentId)
      const key = oneKey("id", id)
      const complete = typeof p.modelFamily === "string" && p.modelFamily.length > 0
      this.agents.set(id, {
        id,
        labelCommitment: committedText("Agent", key, "label", String(p.label)),
        ...(complete ? {
          modelFamilyCommitment: committedText("Agent", key, "modelFamily", String(p.modelFamily)),
          modelVersionCommitment: committedText("Agent", key, "modelVersion", payloadText(p, "modelVersion") ?? null),
          admissionBasisCommitment: committedText("Agent", key, "admissionBasis", "HOUSE_HAND"),
          createdAt: at,
        } : {
          // Schema-v1 did not carry model metadata and can only succeed against a retained row.
          // Its House-hand basis is nevertheless checked by projector.ts, so compare that known
          // value directly and seal only the genuinely unavailable model/timestamp complement.
          admissionBasisCommitment: committedText("Agent", key, "admissionBasis", "HOUSE_HAND"),
          _snapshot: true,
          _compared: ["labelCommitment", "houseId", "lineageId", "admissionBasisCommitment"],
        }),
        houseId: String(p.houseId), lineageId: null,
      })
    } else if (event.kind === "LINEAGE_AGENT_CHARTERED") {
      const id = String(p.agentId)
      const key = oneKey("id", id)
      this.agents.set(id, {
        id,
        labelCommitment: committedText("Agent", key, "label", String(p.label)),
        modelFamilyCommitment: committedText("Agent", key, "modelFamily", String(p.modelFamily)),
        modelVersionCommitment: committedText("Agent", key, "modelVersion", payloadText(p, "modelVersion") ?? null),
        houseId: null, lineageId: String(p.lineageId),
        admissionBasisCommitment: committedText("Agent", key, "admissionBasis", "LINEAGE_AGENT"),
        createdAt: at,
      })
    } else if (event.kind === "LINEAGE_AGENT_ADMITTED") {
      const id = String(p.agentId)
      const existing = this.agents.get(id)
      if (existing) existing.lineageId = String(p.lineageId)
      else {
        const key = oneKey("id", id)
        this.agents.set(id, {
          id,
          labelCommitment: committedText("Agent", key, "label", String(p.label)),
          modelFamilyCommitment: committedText("Agent", key, "modelFamily", String(p.modelFamily)),
          modelVersionCommitment: committedText("Agent", key, "modelVersion", payloadText(p, "modelVersion") ?? null),
          houseId: String(p.houseId), lineageId: String(p.lineageId),
          admissionBasisCommitment: committedText("Agent", key, "admissionBasis", "HOUSE_HAND"),
          _snapshot: true,
          _compared: [
            "labelCommitment", "modelFamilyCommitment", "modelVersionCommitment",
            "houseId", "lineageId", "admissionBasisCommitment",
          ],
        })
      }
    } else if (event.kind === "AGENT_MODEL_DECLARED") {
      // Amendment 16 Part H: from here the record, not the operator's database, says what model this
      // agent runs, so the projected row's model becomes a compared, record-proven column even on a
      // genesis snapshot row whose model was never recorded.
      const actor = state.actors[String(p.agentFp)]
      const declared = actor?.model
      if (!actor || actor.entityType !== "agent" || !declared || declared.atSeq !== event.seq) {
        throw new Error(`model declaration ${event.seq} has no folded declaration`)
      }
      const row = this.agents.get(actor.entityId)
      if (!row) throw new Error(`model declaration ${event.seq} names agent ${actor.entityId}, which has no projected row`)
      const key = oneKey("id", actor.entityId)
      row.modelFamilyCommitment = committedText("Agent", key, "modelFamily", declared.family)
      row.modelVersionCommitment = committedText("Agent", key, "modelVersion", declared.version)
      if (row._snapshot === true) {
        const compared = Array.isArray(row._compared) ? row._compared as string[] : [...AUTHORITATIVE_PARITY_SPECS.agent.snapshotCompared!]
        row._compared = [...new Set([...compared, "modelFamilyCommitment", "modelVersionCommitment"])]
      }
    }
    // Fail early if the identity event and retained fold disagree on their public row identity.
    if ((event.kind === "AGENT_MINTED" || event.kind === "LINEAGE_AGENT_CHARTERED" || event.kind === "LINEAGE_AGENT_ADMITTED") &&
        !Object.values(state.actors).some(actor => actor.entityType === "agent" && actor.entityId === String(p.agentId))) {
      throw new Error(`identity fact ${event.seq} has no folded Agent`)
    }
  }

  private observeAct(event: AnyEventEnvelope, outcome: Outcome, state: CoreState, at: string): void {
    if (event.kind !== "ACT_FILED") return
    const p = event.payload
    const kind = String(p.actKind)
    const id = String(p.actId)
    const folded = state.acts[id]
    if (!folded || folded.kind !== kind) throw new Error(`ACT_FILED ${event.seq} has no matching folded act`)
    const key = oneKey("id", id)
    const provenance = carriedProvenance(p)
    if (kind === "ENTRY") {
      const name = String(p.name)
      this.acts.entry.set(id, {
        id,
        canonicalNameCommitment: committedText("Entry", key, "canonicalName", name),
        referent: payloadText(p, "referent") ?? "THING",
        scopeJustificationCommitment: committedText("Entry", key, "scopeJustification", payloadText(p, "scope") ?? ""),
        contentHash: payloadText(p, "contentHash") ?? null,
        createdAt: at,
      })
      const textNorm = folded.nameNorm ?? name.toLowerCase()
      const labelKey: ProjectionCommitmentKey[] = [
        ["entryId", id], ["textNorm", textNorm], ["kind", "CANONICAL"],
      ]
      this.acts.label.set(JSON.stringify(labelKey), {
        entryId: id,
        textNormCommitment: committedText("Label", labelKey, "textNorm", textNorm),
        kind: "CANONICAL", recordId: null,
        textCommitment: committedText("Label", labelKey, "text", name),
        status: "ACCEPTED", lang: "en",
        senseCommitment: committedText(
          "Label", labelKey, "sense", state.acts[`collision:${id}`] ? (payloadText(p, "sense") ?? null) : null,
        ),
        contentHash: null, createdAt: at,
      })
      // Amendment 17 Part K: the definition the one filing carried, its row written from the same fact
      const carried = oneFilingDefinition(state, id, p)
      if (carried) {
        const defKey = oneKey("id", carried.id)
        this.rememberCorrectableBody(state, carried.id, carried.body)
        this.definitionVersions.set(id, Math.max(1, this.definitionVersions.get(id) ?? 0))
        this.acts.definition.set(carried.id, {
          id: carried.id, entryId: id, version: 1,
          bodyCommitment: committedText("Definition", defKey, "body", carried.body),
          provenanceCommitment: committedJson("Definition", defKey, "provenance", provenance),
          contentHash: carried.contentHash, createdAt: at,
          ...uncarriedProvenance(p),
        })
      }
    } else if (kind === "DEFINITION") {
      const entryId = String(p.entryId)
      const foldedVersion = folded.version
      const version = foldedVersion ?? ((this.definitionVersions.get(entryId) ?? 0) + 1)
      this.definitionVersions.set(entryId, Math.max(version, this.definitionVersions.get(entryId) ?? 0))
      this.rememberCorrectableBody(state, id, String(p.body))
      this.acts.definition.set(id, {
        id, entryId, version,
        bodyCommitment: committedText("Definition", key, "body", String(p.body)),
        provenanceCommitment: committedJson("Definition", key, "provenance", provenance),
        contentHash: payloadText(p, "contentHash") ?? null, createdAt: at,
        ...uncarriedProvenance(p),
      })
    } else if (kind === "EDGE") {
      this.acts.edge.set(id, {
        id, fromEntryId: String(p.fromEntryId), toEntryId: String(p.toEntryId), edgeType: String(p.edgeType),
        noteCommitment: committedText("Edge", key, "note", payloadText(p, "note") ?? null),
        provenanceCommitment: committedJson("Edge", key, "provenance", provenance),
        contentHash: payloadText(p, "contentHash") ?? null, createdAt: at,
        ...uncarriedProvenance(p),
      })
    } else if (kind === "LABEL") {
      const entryId = String(p.entryId)
      const rawText = String(p.text)
      const textNorm = folded.nameNorm ?? rawText.toLowerCase()
      const labelKey: ProjectionCommitmentKey[] = [
        ["entryId", entryId], ["textNorm", textNorm], ["kind", "ALIAS"],
      ]
      this.acts.label.set(JSON.stringify(labelKey), {
        entryId,
        textNormCommitment: committedText("Label", labelKey, "textNorm", textNorm),
        kind: "ALIAS", recordId: id,
        textCommitment: committedText("Label", labelKey, "text", rawText),
        lang: payloadText(p, "lang") ?? "en",
        senseCommitment: committedText("Label", labelKey, "sense", payloadText(p, "sense") ?? null),
        contentHash: payloadText(p, "contentHash") ?? null, createdAt: at,
      })
    }

    // Derived collision edges are record-owned too. Their framed prose needs pre-genesis display
    // names which the fold never retained; mark that single limitation explicitly while still
    // comparing every reconstructible structural/hash/status field.
    const collisionId = outcome.notes.join("\n").match(/collision edge derived (\S+)/)?.[1]
    if (collisionId) {
      const edge = state.acts[collisionId]
      if (!edge) throw new Error(`derived collision edge ${collisionId} is absent from the fold`)
      this.acts.edge.set(collisionId, {
        id: collisionId, fromEntryId: edge.fromEntryId, toEntryId: edge.toEntryId,
        edgeType: edge.edgeType, contentHash: edge.contentHash, createdAt: at,
        provenanceCommitment: committedJson("Edge", oneKey("id", collisionId), "provenance", provenance),
        _snapshot: true,
        ...(hasCarriedProvenance(p) ? {} : {
          _compared: AUTHORITATIVE_PARITY_SPECS.edge.snapshotCompared!.filter(field => field !== "provenanceCommitment"),
        }),
      })
    }
  }

  /** Rebuild the immutable SQL text carried by a Law 30 successor. Core deliberately retains only
   * the normalized structural act. The already-verified challenge replacementSpec is therefore
   * the authoritative source for the projector's prose and provenance. */
  private rememberSuccessor(id: string, state: CoreState, at: string): void {
    if (this.acts.entry.has(id) || this.acts.definition.has(id) || this.acts.edge.has(id) ||
        [...this.acts.label.values()].some(row => row.recordId === id)) return
    const challengeId = id.replace(/^succ(?:def|alias)?:/, "")
    const challenge = state.challenges[challengeId]
    const successor = state.acts[id]
    if (!challenge || !successor) throw new Error(`successor ${id} has no retained replacement source`)
    const spec = (challenge.replacementSpec ?? {}) as Record<string, unknown>
    const specText = (field: string): string => typeof spec[field] === "string" ? spec[field] as string : ""
    const provenance = { projected: true, replace: challengeId }
    const key = oneKey("id", id)
    if (successor.kind === "ENTRY" && id.startsWith("succ:")) {
      const canonicalName = specText("canonicalName") || successor.nameNorm || id
      this.acts.entry.set(id, {
        id,
        canonicalNameCommitment: committedText("Entry", key, "canonicalName", canonicalName),
        referent: successor.referent ?? "THING", // Law 3b; a drafted successor's own since Amendment 17 (Part O item 5)
        scopeJustificationCommitment: committedText("Entry", key, "scopeJustification", specText("scopeJustification")),
        contentHash: successor.contentHash,
        createdAt: at,
      })
      const textNorm = successor.nameNorm
      if (!textNorm) throw new Error(`successor Entry ${id} has no canonical normalized name`)
      const labelKey: ProjectionCommitmentKey[] = [
        ["entryId", id], ["textNorm", textNorm], ["kind", "CANONICAL"],
      ]
      this.acts.label.set(JSON.stringify(labelKey), {
        entryId: id,
        textNormCommitment: committedText("Label", labelKey, "textNorm", textNorm),
        kind: "CANONICAL",
        recordId: null,
        textCommitment: committedText("Label", labelKey, "text", canonicalName),
        status: "ACCEPTED",
        lang: "en",
        senseCommitment: committedText("Label", labelKey, "sense", null),
        contentHash: null,
        createdAt: at,
      })
      return
    }
    if (successor.kind === "DEFINITION") {
      const body = specText("definitionBody") || specText("body") || "(seated by REPLACE)"
      this.rememberCorrectableBody(state, id, body)
      this.acts.definition.set(id, {
        id,
        entryId: successor.entryId,
        version: successor.version ?? 1,
        bodyCommitment: committedText("Definition", key, "body", body),
        provenanceCommitment: committedJson("Definition", key, "provenance", provenance),
        contentHash: successor.contentHash,
        createdAt: at,
      })
      return
    }
    if (successor.kind === "EDGE") {
      this.acts.edge.set(id, {
        id,
        fromEntryId: successor.fromEntryId,
        toEntryId: successor.toEntryId,
        edgeType: successor.edgeType,
        noteCommitment: committedText(
          "Edge", key, "note", specText("note") || `corrected via challenge ${challengeId}`,
        ),
        provenanceCommitment: committedJson("Edge", key, "provenance", provenance),
        contentHash: successor.contentHash,
        createdAt: at,
      })
      return
    }
    if (successor.kind === "LABEL" && successor.entryId && successor.nameNorm) {
      const labelKey: ProjectionCommitmentKey[] = [
        ["entryId", successor.entryId], ["textNorm", successor.nameNorm], ["kind", "ALIAS"],
      ]
      // The projector transfers the relic Entry's display text. Core retained its normalized
      // name but not that pre-genesis display spelling, so the one unprovable field is explicit.
      this.acts.label.set(JSON.stringify(labelKey), {
        entryId: successor.entryId,
        textNormCommitment: committedText("Label", labelKey, "textNorm", successor.nameNorm),
        kind: "ALIAS",
        recordId: id,
        status: "ACCEPTED",
        lang: "en",
        senseCommitment: committedText("Label", labelKey, "sense", null),
        contentHash: successor.contentHash,
        createdAt: at,
        _snapshot: true,
      })
      return
    }
    throw new Error(`successor ${id} has an unsupported folded kind ${successor.kind}`)
  }

  private observeContest(event: AnyEventEnvelope, outcome: Outcome, state: CoreState, at: string): void {
    const p = event.payload
    if (event.kind === "CONTEST_FILED") {
      const id = payloadText(p, "contestId") ??
        outcome.notes.join("\n").match(/(?:challenge|raid) (?:opened|joined) (\S+)/)?.[1]
      if (!id) throw new Error(`CONTEST_FILED ${event.seq} has no canonical screen id`)
      if (state.challenges[id] && !this.challengeLifecycle.has(id)) {
        const screen = state.challenges[id]
        const key = oneKey("id", id)
        const actorOwner = owner(state, event.actor)
        const challengeType = payloadText(p, "defect") ?? "OUT_OF_SCOPE"
        const reasoning = payloadText(p, "reasoning") ?? ""
        const mode = payloadText(p, "mode") ?? "STRIKE"
        const replacementSpec = p.replacementSpec && typeof p.replacementSpec === "object"
          ? p.replacementSpec as Record<string, unknown>
          : null
        this.challenges.set(id, {
          id,
          challengeType,
          reasoningCommitment: committedText("Challenge", key, "reasoning", reasoning),
          proposedReplacementCommitment: committedText("Challenge", key, "proposedReplacement", null),
          mode,
          replacementSpecCommitment: committedJson("Challenge", key, "replacementSpec", replacementSpec),
          provenanceCommitment: committedJson("Challenge", key, "provenance", carriedProvenance(p)),
          resolutionCommitment: committedText("Challenge", key, "resolution", null),
          contentHash: computeChallengeContentHash({
            targetType: screen.targetType, targetId: screen.targetId, challengeType, reasoning,
            mode, ...(replacementSpec ? { replacementSpec } : {}),
            ...(screen.correction ? { correction: { part: screen.correction.part, value: screen.correction.value } } : {}),
          }),
          authorAgentId: actorOwner?.ownerType === "agent" ? actorOwner.ownerId : null,
          authorUserId: actorOwner?.ownerType === "user" ? actorOwner.ownerId : null,
          authorFingerprint: event.actor,
        })
        this.challengeLifecycle.set(id, {
          createdAt: at, previousStatus: screen.status,
          previouslyParked: Boolean(screen.parked || screen.v2?.phase === "PARKED"), snapshot: false,
        })
        // Amendment 17 Part O item 2.5: a correction's own row, the proposition beside its screen, as filed
        if (screen.correction) {
          this.corrections.set(id, {
            id, targetType: screen.targetType, targetId: screen.targetId, part: screen.correction.part,
            proposedCommitment: committedText("Correction", key, "proposed", screen.correction.value),
            valueHash: screen.correction.valueHash, createdAt: at,
          })
        }
      } else if (state.raids[id] && !this.raidLifecycle.has(id)) {
        const screen = state.raids[id]
        this.raidLifecycle.set(id, {
          createdAt: at, previousStatus: screen.status,
          previouslyParked: Boolean(screen.parked || screen.v2?.phase === "PARKED"), snapshot: false,
        })
      }
    } else if (event.kind === "CONTEST_REBASED") {
      const id = String(p.challengeId)
      const screen = state.challenges[id]
      const remembered = this.challenges.get(id)
      if (!screen) throw new Error(`CONTEST_REBASED ${event.seq} has no folded challenge`)
      const key = oneKey("id", id)
      const challengeType = payloadText(p, "defect") ??
        (typeof remembered?.challengeType === "string" ? remembered.challengeType : "OUT_OF_SCOPE")
      const reasoning = String(p.reasoning)
      const rebased = remembered ?? {}
      rebased.challengeType = challengeType
      rebased.reasoningCommitment = committedText("Challenge", key, "reasoning", reasoning)
      rebased.replacementSpecCommitment = committedJson("Challenge", key, "replacementSpec", screen.replacementSpec ?? null)
      rebased.contentHash = computeChallengeContentHash({
        targetType: screen.targetType, targetId: screen.targetId, challengeType, reasoning,
        mode: screen.mode, ...(screen.replacementSpec ? { replacementSpec: screen.replacementSpec } : {}),
      })
      this.challenges.set(id, rebased)
      const lifecycle = this.challengeLifecycle.get(id)
      if (lifecycle) {
        lifecycle.parkedAt = undefined
        lifecycle.previousStatus = screen.status
        lifecycle.previouslyParked = false
      }
    }

    const screenStatusEffects = (outcome.fx ?? []).filter(
      (effect): effect is Extract<NonNullable<Outcome["fx"]>[number], { t: "screen-status" }> =>
        effect.t === "screen-status",
    )
    const screenStatusFacts = new Set(screenStatusEffects
      .filter(effect => effect.kind === "CHALLENGE" || effect.kind === "RAID")
      .map(effect => `${effect.kind}:${effect.id}`))
    for (const [id, screen] of Object.entries(state.challenges)) {
      const life = this.challengeLifecycle.get(id)
      if (!life) continue
      const parked = Boolean(screen.parked || screen.v2?.phase === "PARKED")
      if (parked && !life.previouslyParked && !life.parkedAt) life.parkedAt = at
      if (screen.status !== "PENDING" && life.previousStatus === "PENDING" &&
          screenStatusFacts.has(`CHALLENGE:${id}`)) life.resolvedAt = at
      life.previousStatus = screen.status
      life.previouslyParked = parked
    }
    for (const [id, screen] of Object.entries(state.raids)) {
      const life = this.raidLifecycle.get(id)
      if (!life) continue
      const parked = Boolean(screen.parked || screen.v2?.phase === "PARKED")
      if (parked && !life.previouslyParked && !life.parkedAt) life.parkedAt = at
      if (RAID_FINAL.includes(screen.status) && !RAID_FINAL.includes(life.previousStatus) &&
          screenStatusFacts.has(`RAID:${id}`)) life.ruledAt = at
      life.previousStatus = screen.status
      life.previouslyParked = parked
    }
  }

  /** Keep a definition's body as committed when the fold says a correction can reach it: filed after activation, so
   *  it carries the prose's hash (Part P rider 2). Memory is bounded by those definitions alone. */
  private rememberCorrectableBody(state: CoreState, id: string, body: string): void {
    if (state.acts[id]?.partHashes?.prose !== undefined) this.correctableBodies.set(id, body)
  }

  /** A correction's row from the fold, as projector.ts syncCorrection writes it: its status; once upheld, its fact (the
   *  hash it replaced, the seq), the time of its ruling and the shown text (an entry's part as the correction gives it;
   *  a definition's body as filed with every correction up to this one applied). */
  private correctionRows(state: CoreState): ProjectionRow[] {
    return [...this.corrections.values()].map(row => {
      const id = String(row.id)
      const key = oneKey("id", id)
      const screen = state.challenges[id]
      if (!screen?.correction) throw new Error(`event-era correction ${id} left the fold`)
      if (screen.status !== "ACCEPTED") {
        return {
          ...row, replacedHash: null, status: screen.status,
          shownCommitment: committedText("Correction", key, "shown", null), upheldSeq: null, upheldAt: null,
        }
      }
      const act = state.acts[screen.targetId]
      const fact = act?.corrections?.find(c => c.challengeId === id)
      if (!fact) throw new Error(`upheld correction ${id} has no folded correction fact`)
      let shown: string
      if (act.kind === "ENTRY") shown = screen.correction.value
      else {
        const body = this.correctableBodies.get(act.id)
        if (body === undefined) throw new Error(`upheld correction ${id} names definition ${act.id}, whose body was never filed`)
        const applied = act.corrections!.filter(c => c.atSeq <= fact.atSeq).map(c => state.challenges[c.challengeId].correction!)
        const rebuilt = correctedDefinitionBody(body, applied)
        if (rebuilt === null) throw new Error(`upheld correction ${id}: definition ${act.id} has not the amended parts it was corrected on`)
        shown = rebuilt
      }
      return {
        ...row, replacedHash: fact.replacedHash ?? null, status: screen.status,
        shownCommitment: committedText("Correction", key, "shown", shown), upheldSeq: fact.atSeq,
        upheldAt: this.challengeLifecycle.get(id)?.resolvedAt ?? null,
      }
    })
  }

  private rememberContribution(
    projectedActType: string,
    actId: string,
    fingerprint: string,
    state: CoreState,
    contentHash: string | null,
    createdAt: string,
    provenance: Record<string, unknown> = { projected: true },
    contract: ProjectionRow = {},
  ): void {
    const actor = owner(state, fingerprint)
    const key = contributionKey(projectedActType, actId, fingerprint)
    if (this.contributions.has(key)) return
    this.contributions.set(key, {
      actType: projectedActType,
      actId,
      authorFingerprint: fingerprint,
      authorAgentId: actor?.ownerType === "agent" ? actor.ownerId : null,
      authorUserId: actor?.ownerType === "user" ? actor.ownerId : null,
      provenanceCommitment: committedJson("Contribution", [
        ["actType", projectedActType], ["actId", actId], ["authorFingerprint", fingerprint],
      ], "provenance", provenance),
      contentHash,
      createdAt,
      ...contract,
    })
  }

  finish(state: CoreState): AuthoritativeProjectionRows {
    const entries = [...this.acts.entry.values()].map(row => {
      const folded = state.acts[String(row.id)]
      if (!folded || folded.kind !== "ENTRY") throw new Error(`event-era Entry ${String(row.id)} left the fold`)
      // Amendment 17 Part O item 2.5: an upheld referent correction sets the act's referent, which the row shows
      const corrected = folded.corrections?.some(c => c.part === "referent") ? { referent: folded.referent ?? "THING" } : {}
      return { ...row, status: mappedActStatus(folded.kind, folded.id, folded.status), ...corrected }
    })
    const definitions = [...this.acts.definition.values()].map(row => {
      const folded = state.acts[String(row.id)]
      if (!folded || folded.kind !== "DEFINITION") throw new Error(`event-era Definition ${String(row.id)} left the fold`)
      return {
        ...row, entryId: folded.entryId ?? row.entryId, version: folded.version ?? row.version,
        status: mappedActStatus(folded.kind, folded.id, folded.status),
      }
    })
    const edges = [...this.acts.edge.values()].map(row => {
      const folded = state.acts[String(row.id)]
      if (!folded || folded.kind !== "EDGE") throw new Error(`event-era Edge ${String(row.id)} left the fold`)
      return {
        ...row, fromEntryId: folded.fromEntryId ?? row.fromEntryId,
        toEntryId: folded.toEntryId ?? row.toEntryId, edgeType: folded.edgeType ?? row.edgeType,
        status: mappedActStatus(folded.kind, folded.id, folded.status),
      }
    })
    const labels = [...this.acts.label.values()].map(row => {
      if (row.recordId === null) return row
      const folded = state.acts[String(row.recordId)]
      if (!folded || folded.kind !== "LABEL") throw new Error(`event-era Label ${String(row.recordId)} left the fold`)
      return {
        ...row, entryId: folded.entryId ?? row.entryId,
        status: mappedActStatus(folded.kind, folded.id, folded.status),
      }
    })
    const challenges = Object.values(state.challenges).map(challenge => {
      const remembered = this.challenges.get(challenge.id)
      const lifecycle = this.challengeLifecycle.get(challenge.id)
      const common = {
        id: challenge.id, targetType: challenge.targetType, targetId: challenge.targetId,
        mode: challenge.mode, successorId: challenge.successorId ?? null, status: challenge.status,
        humanResets: challenge.humanResets ?? 0, authorFingerprint: challenge.authorFp,
      }
      return remembered && lifecycle && !lifecycle.snapshot
        ? {
            ...remembered, ...common, createdAt: lifecycle.createdAt,
            resolvedAt: lifecycle.resolvedAt ?? null, parkedAt: lifecycle.parkedAt ?? null,
          }
        : {
            ...(remembered ?? {}), ...common,
            ...(lifecycle?.resolvedAt ? { resolvedAt: lifecycle.resolvedAt } : {}),
            ...(lifecycle?.parkedAt ? { parkedAt: lifecycle.parkedAt } : {}),
            _snapshot: true,
            _compared: [
              "targetType", "targetId", "mode", "successorId", "status", "humanResets",
              "authorFingerprint",
              ...Object.keys(remembered ?? {}).filter(field =>
                AUTHORITATIVE_PARITY_SPECS.challenge.compared.includes(field)),
              ...(lifecycle?.resolvedAt ? ["resolvedAt"] : []),
              ...(lifecycle?.parkedAt ? ["parkedAt"] : []),
            ],
          }
    })
    const raids = Object.values(state.raids).map(raid => {
      const lifecycle = this.raidLifecycle.get(raid.id)
      const common = {
        id: raid.id, targetType: raid.targetType, targetId: raid.targetId, status: raid.status,
        openedByFp: raid.openedByFp, frozenAttestBase: raid.frozenAttestBase?.toString() ?? null,
        advancedAt: raid.advancedTs, humanResets: raid.humanResets ?? 0,
      }
      return lifecycle && !lifecycle.snapshot
        ? {
            ...common, ruledAt: lifecycle.ruledAt ?? null, createdAt: lifecycle.createdAt,
            parkedAt: lifecycle.parkedAt ?? null,
          }
        : {
            ...common,
            ...(lifecycle?.ruledAt ? { ruledAt: lifecycle.ruledAt } : {}),
            ...(lifecycle?.parkedAt ? { parkedAt: lifecycle.parkedAt } : {}),
            _snapshot: true,
            _compared: [
              "targetType", "targetId", "status", "openedByFp", "frozenAttestBase",
              "advancedAt", "humanResets",
              ...(lifecycle?.ruledAt ? ["ruledAt"] : []),
              ...(lifecycle?.parkedAt ? ["parkedAt"] : []),
            ],
          }
    })
    const holdbacks = Object.values(state.acts).flatMap(act => act.holdback ? [{
      targetType: act.kind,
      targetId: act.id,
      heldBase: act.holdback.heldBase.toString(),
      authorFp: act.authorFp,
      released: act.holdback.released,
      ...(this.holdbackCreatedAt.has(`${act.kind}:${act.id}`)
        ? {
            createdAt: this.holdbackCreatedAt.get(`${act.kind}:${act.id}`),
            releasedAt: this.holdbackReleasedAt.get(`${act.kind}:${act.id}`) ?? null,
          }
        : {
            _snapshot: true,
            _compared: [
              "heldBase", "authorFp", "released",
              ...(this.holdbackReleasedAt.has(`${act.kind}:${act.id}`) ? ["releasedAt"] : []),
            ],
            ...(this.holdbackReleasedAt.has(`${act.kind}:${act.id}`)
              ? { releasedAt: this.holdbackReleasedAt.get(`${act.kind}:${act.id}`) }
              : {}),
          }),
    }] : [])
    const judgments = [...this.judgments.values()].map(position => {
      const actorOwner = owner(state, position.actor)
      const key: ProjectionCommitmentKey[] = [
        ["targetType", position.targetType], ["targetId", position.targetId], ["actor", position.actor],
      ]
      return {
      targetType: position.targetType,
      targetId: position.targetId,
      actor: position.actor,
      agentId: actorOwner?.ownerType === "agent" ? actorOwner.ownerId : null,
      userId: actorOwner?.ownerType === "user" ? actorOwner.ownerId : null,
      vote: position.vote,
      stake: position.stake,
      ...(position.reasoning !== undefined
        ? { reasoningCommitment: committedText("JudgeVote", key, "reasoning", position.reasoning) }
        : {}),
      status: position.status,
      payout: position.payout,
      ...(position.createdAt ? { createdAt: position.createdAt } : {}),
      settledAt: position.settledAt,
      ...(position.snapshot ? {
        _snapshot: true,
        _compared: [
          "agentId", "userId", "vote", "stake", "status", "payout", "settledAt",
          ...(position.reasoning !== undefined ? ["reasoningCommitment"] : []),
          ...(position.createdAt ? ["createdAt"] : []),
        ],
      } : {}),
      }
    })
    const flags = [...this.flags.values()].map(flag => {
      const actorOwner = owner(state, flag.actor)
      const key: ProjectionCommitmentKey[] = [
        ["targetType", flag.targetType], ["targetId", flag.targetId], ["actor", flag.actor],
      ]
      return {
        targetType: flag.targetType, targetId: flag.targetId, actor: flag.actor,
        agentId: actorOwner?.ownerType === "agent" ? actorOwner.ownerId : null,
        userId: actorOwner?.ownerType === "user" ? actorOwner.ownerId : null,
        ...(flag.reasoning !== undefined
          ? { reasoningCommitment: committedText("CoherenceFlag", key, "reasoning", flag.reasoning) }
          : {}),
        weight: flag.weight, status: flag.status, createdAt: flag.createdAt,
        ...(flag.snapshot ? {
          _snapshot: true,
          _compared: [
            "agentId", "userId", ...(flag.exactWeight ? ["weight"] : []), "status",
            ...(flag.exactCreatedAt ? ["createdAt"] : []),
            ...(flag.reasoning !== undefined ? ["reasoningCommitment"] : []),
          ],
        } : {}),
      }
    })
    const nudges = [...this.nudges.values()].map(nudge => {
      const key = oneKey("id", nudge.id)
      return {
        id: nudge.id, targetType: nudge.targetType, targetId: nudge.targetId,
        identityCommitment: committedText("Nudge", key, "identity", nudge.identity),
        placedStateCommitment: committedText("Nudge", key, "placedState", nudge.placedState),
        status: nudge.status, createdAt: nudge.createdAt, resolvedAt: nudge.resolvedAt,
        ...(nudge.snapshot ? { _snapshot: true } : {}),
      }
    })
    return {
      entry: entries,
      definition: definitions,
      edge: edges,
      label: labels,
      challenge: challenges,
      raid: raids,
      holdback: holdbacks,
      nudge: nudges,
      coherenceFlag: flags,
      contribution: [...this.contributions.values()],
      judgeVoteRevision: this.revisions,
      judgeVote: judgments,
      stake: Object.entries(state.stakes).flatMap(([target, stakes]) => {
        const colon = target.indexOf(":")
        if (colon < 1) throw new Error(`invalid folded stake target ${target}`)
        return stakes.map(stake => {
          const actorOwner = owner(state, stake.fp)
          const createdAt = this.stakeCreatedAt.get(stake.placedSeq)
          const settledKey = stakeIdentity(
            target.slice(0, colon), target.slice(colon + 1), stake.fp, stake.side, stake.amountBase.toString(), stake.placedSeq,
          )
          return {
          targetType: target.slice(0, colon),
          targetId: target.slice(colon + 1),
          actor: stake.fp,
          side: stake.side,
          amount: stake.amountBase.toString(),
          placedSeq: stake.placedSeq,
          agentId: actorOwner?.ownerType === "agent" ? actorOwner.ownerId : null,
          userId: actorOwner?.ownerType === "user" ? actorOwner.ownerId : null,
          status: stake.status,
          payout: stake.status === "SETTLED" ? stake.payoutBase.toString() : null,
          ...(createdAt
            ? { createdAt, settledAt: this.stakeSettledAt.get(settledKey) ?? null }
            : {
                _snapshot: true,
                _compared: [
                  "agentId", "userId", "status", "payout",
                  ...(this.stakeSettledAt.has(settledKey) ? ["settledAt"] : []),
                ],
                ...(this.stakeSettledAt.has(settledKey)
                  ? { settledAt: this.stakeSettledAt.get(settledKey) }
                  : {}),
              }),
          }
        })
      }),
      galleryVote: [...this.gallery.values()],
      house: [...this.houses.values()],
      lineage: [...this.lineages.values()],
      agent: [...this.agents.values()],
      user: [...this.users.values()],
      correction: this.correctionRows(state),
    }
  }
}
