import { createHash } from "node:crypto"
import type { Prisma } from "@prisma/client"
import type { AnyEventEnvelope, CoreState, Outcome } from "../core/types"
import type { ProtocolV2RulesetAuthorizationEvidence } from "../core/ruleset-policy"
import type { CoinAssayState } from "../core/coin-lots"
import {
  rebuildCoinAssayWithProof,
  type CoinEffectCompatibilityProfile,
  type GovernanceBedrockCommitment,
} from "./coin-assay"
import { ingotStatus } from "../core/forge-receipts"
import { amendment16Version } from "../core/dials"
import {
  buildProjectedIngotManifest,
  type IngotManifestProjectionContext,
  ingotManifestProfilesForRecord,
  type IngotManifestProfile,
} from "./ingot-manifest-profiles"
import { computeChallengeContentHash, computeContentHash } from "../lib/contentHash"
import { galleryIdentityProjection } from "../lib/galleryIdentityProjection"
import { oneFilingDefinition } from "../lib/oneFiling"
import { storableDb } from "../lib/storableText"
import { correctedDefinitionBody } from "../core/corrections"
import {
  mixedRecordCut,
  replayMixedRecord,
  type MixedRecordReplayOptions,
} from "../verifier/mixed-record"
import type { TransitionCompatibility } from "../verifier/transition-compatibility"
import {
  VoteRevisionHistory,
  exactProjectionNumber,
  projectionSignedAmountFromMilli,
  projectionStakeFromMilli,
  votePositionKey,
  type ProjectionEventContext,
} from "./vote-revisions"

/**
 * The projector (DECOSTUME Phase 3): fold the log with the REAL reducer as the source of
 * truth for statuses and economics, walk the EVENTS for the payload-carried texts (core
 * state stores content hashes, never bodies), and materialize Postgres rows.
 *
 * Contract:
 *  - IDEMPOTENT — every write is an upsert on the row's natural identity, so projecting a
 *    log over a baseline that already contains some of its effects is harmless. This is
 *    what makes the replay test honest (the baseline dump races the fleet) and what makes
 *    the post-flip projector resumable.
 *  - The reducer decides; the projector transcribes. No rule lives here. If a row needs a
 *    value the fold does not carry and the event does not say, the projector must NOT
 *    invent it — it records the gap in `exclusions` and the compare step skips that
 *    column, loudly.
 *
 * NAMED EXCLUSIONS (settled vote/stake bookkeeping and REPLACE succession project from the
 * reducer's effects trace; exact-baseline rows are compared even when events cannot synthesize
 * them): authentication secrets/custodial keys, mutable filing budgets, legacy counters, and
 * DB-first ceremony timestamps that are not canonical record state.
 */

export interface ProjectorReport {
  events: number
  rows: Record<string, number>
  exclusions: string[]
  skipped: { seq: number; kind: string; reason: string }[]
  verification?: {
    events: number
    rulesets: string[]
    mode: "constitutional-mixed"
    commandAuthProfile: string
    rulesetAuthorization: ProtocolV2RulesetAuthorizationEvidence
    transitionCompatibilities: TransitionCompatibility[]
    coinEffectCompatibilities: CoinEffectCompatibilityProfile[]
    ingotManifestProfiles: IngotManifestProfile[]
    bedrockCommitment: GovernanceBedrockCommitment | null
  }
}

/** Explicit retained-execution seams for tests and new realms. Production normally uses the
 * closed repository profiles selected by `rulesetRoot`; callers cannot replace replay hooks. */
export type ProjectorReplayOptions = Pick<
  MixedRecordReplayOptions,
  "rulesetRoot" | "resolveRuleset" | "resolveV1Execution"
>

/** Take one private record cut before either proof pass. A caller can append to or replace its
 * source array while retained artifacts load asynchronously; both the assay and projector must
 * nevertheless prove and consume the same bytes. `structuredClone` also prevents an injected
 * test/new-realm resolver from retaining a reference to the caller's mutable event objects. */
function freezeRecordValue<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value as Record<string, unknown>)) freezeRecordValue(nested)
    Object.freeze(value)
  }
  return value
}

function stableRecordCut(events: readonly AnyEventEnvelope[], maxSeq: number): AnyEventEnvelope[] {
  return freezeRecordValue(structuredClone(mixedRecordCut(events, maxSeq)))
}

/** A caught write may add context to the report, but it can never become a green replay. */
export function assertNoProjectionSkips(report: ProjectorReport, atSeq?: number): void {
  if (!report.skipped.length) return
  const first = report.skipped[0]
  throw new Error(
    `projection skipped ${report.skipped.length} write(s) at seq ${atSeq ?? first.seq}: ${first.reason}`,
  )
}

// PrismaClient is structurally compatible with TransactionClient, while the latter excludes
// transaction-control methods. Keeping projection helpers on this narrower surface lets the
// live door run an event and its cursor advance in one PostgreSQL transaction.
export type ProjectorDb = Prisma.TransactionClient

type Fp = string
export interface FpOwner { type: "agent" | "user"; id: string }

function requireOne(result: { count: number }, operation: string): void {
  if (result.count !== 1) throw new Error(`${operation} matched ${result.count} rows; expected exactly one`)
}

const str = (p: Record<string, unknown>, k: string): string | undefined =>
  typeof p[k] === "string" && (p[k] as string).length ? (p[k] as string) : undefined

/** The author's own provenance, carried on the event since 2026-08-17. Before that the
 *  projector stamped `{projected:true}` over it, which is how `GET /api/edges` lost `maker`
 *  and the cross-judge mesh lost its ability to skip edges its own model family had made.
 *  Events cut before the change carry none, and keep the honest placeholder. */
const carriedProv = (p: Record<string, unknown>) =>
  (p.provenance && typeof p.provenance === "object" ? { ...(p.provenance as object), projected: true } : { projected: true }) as object

export async function loadFpMap(prisma: ProjectorDb): Promise<Map<Fp, FpOwner>> {
  const keys = await prisma.chainKey.findMany({ select: { ownerType: true, ownerId: true, fingerprint: true } })
  const m = new Map<Fp, FpOwner>()
  for (const k of keys) {
    if (k.ownerType === "agent" || k.ownerType === "user") m.set(k.fingerprint, { type: k.ownerType, id: k.ownerId })
  }
  return m
}

type PublicIdentityOwner = "house" | "lineage" | "agent" | "user" | "system"

const publicKeyFingerprint = (publicKey: string): string =>
  createHash("sha256").update(Buffer.from(publicKey, "base64")).digest("hex")

/** Install or validate only the public half of a recorded identity. A reconstruction never
 * generates a signing key; an existing custodial secret is preserved byte-for-byte. */
async function ensurePublicIdentity(
  prisma: ProjectorDb,
  identity: { ownerType: PublicIdentityOwner; ownerId: string; publicKey: string; fingerprint: string; createdAt: Date },
): Promise<void> {
  if (publicKeyFingerprint(identity.publicKey) !== identity.fingerprint) {
    throw new Error(`public identity ${identity.ownerType}:${identity.ownerId} fingerprint does not match its recorded key`)
  }
  const existing = await prisma.chainKey.findUnique({
    where: { ownerType_ownerId: { ownerType: identity.ownerType, ownerId: identity.ownerId } },
  })
  if (existing) {
    if (existing.fingerprint !== identity.fingerprint || existing.publicKey !== identity.publicKey) {
      throw new Error(`public identity ${identity.ownerType}:${identity.ownerId} disagrees with the canonical record`)
    }
    return
  }
  const collision = await prisma.chainKey.findFirst({ where: { fingerprint: identity.fingerprint } })
  if (collision) {
    throw new Error(`public identity fingerprint ${identity.fingerprint.slice(0, 12)} is already owned by ${collision.ownerType}:${collision.ownerId}`)
  }
  await prisma.chainKey.create({ data: { ...identity, privateKey: null } })
}

async function ensureHouseRow(prisma: ProjectorDb, id: string, label: string, createdAt: Date): Promise<void> {
  const existing = await prisma.house.findUnique({ where: { id } })
  if (existing) {
    if (existing.label !== label) throw new Error(`house ${id} label disagrees with the canonical record`)
    return
  }
  await prisma.house.create({ data: { id, label, createdAt } })
}

async function createCredentialClaim(
  prisma: ProjectorDb,
  claim: { credentialHash: string; houseId: string; source: string | null; status: "ACTIVE" | "REVOKED"; createdAt: Date; revokedAt: Date | null },
): Promise<void> {
  const existing = await prisma.houseCredential.findUnique({ where: { credentialHash: claim.credentialHash } })
  if (existing) {
    if (existing.houseId !== claim.houseId) throw new Error(`credential claim ${claim.credentialHash.slice(0, 12)} names two houses`)
    if (existing.status !== claim.status) throw new Error(`credential claim ${claim.credentialHash.slice(0, 12)} has unproved status ${existing.status}`)
    return
  }
  await prisma.houseCredential.create({ data: claim })
}

/** Seed only public facts that the snapshot itself carries. Prose/content and authentication
 * control-plane rows still require the explicit reconstruction baseline. */
async function projectGenesisPublicDirectory(prisma: ProjectorDb, snapshot: CoreState): Promise<void> {
  const at = new Date(snapshot.ts)
  for (const house of Object.values(snapshot.houses).sort((a, b) => a.id.localeCompare(b.id))) {
    await ensureHouseRow(prisma, house.id, house.label, at)
  }
  for (const actor of Object.values(snapshot.actors).sort((a, b) => a.fp.localeCompare(b.fp))) {
    if (!actor.publicKey) continue
    await ensurePublicIdentity(prisma, {
      ownerType: actor.entityType, ownerId: actor.entityId, publicKey: actor.publicKey,
      fingerprint: actor.fp, createdAt: at,
    })
  }
  for (const [credentialHash, houseId] of Object.entries(snapshot.credentialToHouse).sort(([a], [b]) => a.localeCompare(b))) {
    const revoked = snapshot.revokedCredentials[credentialHash]
    await createCredentialClaim(prisma, {
      credentialHash, houseId, source: null, status: revoked ? "REVOKED" : "ACTIVE",
      createdAt: at, revokedAt: revoked ? at : null,
    })
  }
}

/** Recover only the prose omitted from snapshot genesis, and only from a baseline row whose
 * direction/stake agrees with that exact snapshot. A copied final projection is therefore refused
 * instead of being mistaken for genesis evidence. */
export async function loadSnapshotVoteReasons(
  prisma: ProjectorDb,
  snapshot: CoreState,
  fpMap: ReadonlyMap<Fp, FpOwner>,
): Promise<Map<string, string | null>> {
  const fpByOwner = new Map<string, string>()
  for (const [fp, owner] of fpMap) fpByOwner.set(`${owner.type}:${owner.id}`, fp)
  const rows = await prisma.judgeVote.findMany({
    select: { targetType: true, targetId: true, agentId: true, userId: true, vote: true, stake: true, reasoning: true },
  })
  const reasons = new Map<string, string | null>()
  for (const row of rows) {
    const ownerKey = row.agentId && !row.userId
      ? `agent:${row.agentId}`
      : row.userId && !row.agentId ? `user:${row.userId}` : null
    const fp = ownerKey ? fpByOwner.get(ownerKey) : undefined
    if (!fp) continue
    const folded = snapshot.votes[`${row.targetType}:${row.targetId}`]?.[fp]
    if (!folded) continue
    const foldedStake = projectionStakeFromMilli(folded.stakeMilli, `baseline vote ${row.targetType}:${row.targetId}`)
    if (folded.dir !== row.vote || !exactProjectionNumber(foldedStake, row.stake)) {
      throw new Error(
        `baseline vote ${row.targetType}:${row.targetId}/${fp.slice(0, 12)} does not match snapshot genesis`,
      )
    }
    reasons.set(votePositionKey(fp, row.targetType, row.targetId), row.reasoning)
  }
  return reasons
}

/** Materialize every folded field that can change after an act is filed. This is shared by
 * live effects and batch reconciliation so REPLACE cannot have a fast-path truth and a replay
 * truth. Textual filing payloads are immutable and remain the event handler's responsibility. */
async function syncAct(
  prisma: ProjectorDb,
  state: CoreState,
  id: string,
  bump: (t: string) => void,
) {
  const a = state.acts[id]
  if (!a) return
  const mapped = ((a.kind === "DEFINITION" || (a.kind === "EDGE" && !id.startsWith("collision:"))) && a.status === "PROVISIONAL")
    ? "PENDING"
    : a.status
  const status = mapped as never
  if (a.kind === "ENTRY") {
    // Amendment 17 Part O item 2.5: an upheld referent correction sets the act's referent, and the row shows it; an entry
    // never corrected keeps the referent its filing (or the genesis) wrote, so no earlier row is rewritten.
    const corrected = a.corrections?.some(c => c.part === "referent") ? { referent: (a.referent ?? "THING") as never } : {}
    requireOne(await prisma.entry.updateMany({ where: { id }, data: { status, ...corrected } }), `act sync ENTRY ${id}`)
  } else if (a.kind === "DEFINITION") {
    requireOne(
      await prisma.definition.updateMany({ where: { id }, data: { status, ...(a.entryId ? { entryId: a.entryId } : {}) } }),
      `act sync DEFINITION ${id}`,
    )
  } else if (a.kind === "EDGE") {
    requireOne(await prisma.edge.updateMany({
      where: { id },
      data: { status, ...(a.fromEntryId ? { fromEntryId: a.fromEntryId } : {}), ...(a.toEntryId ? { toEntryId: a.toEntryId } : {}) },
    }), `act sync EDGE ${id}`)
  } else if (a.kind === "LABEL" && !a.canonical) {
    // Post-flip labels use the act id. Updating by id is essential when REPLACE transfers a
    // label: querying by its NEW entryId cannot find the row that still names the old entry.
    requireOne(
      await prisma.label.updateMany({ where: { id }, data: { status, ...(a.entryId ? { entryId: a.entryId } : {}) } }),
      `act sync LABEL ${id}`,
    )
  }
  bump("act-synced")
}

type ScreenKind = "CHALLENGE" | "RAID"

/** Keep the durable screen row at the exact folded state reached by one fact. Screen dissent and
 * RAID parity mutate core fields without always emitting a dedicated effect, so relying only on
 * `screen-status` effects lets the live cursor advance over stale humanResets/frozenAttestBase.
 * `causedAt` is deliberately optional: batch reconciliation may validate an existing historical
 * parking timestamp, but may not invent one at the final replay head. */
async function syncScreen(
  prisma: ProjectorDb,
  state: CoreState,
  kind: ScreenKind,
  id: string,
  causedAt?: Date,
  statusFact = false,
): Promise<void> {
  if (kind === "CHALLENGE") {
    const screen = state.challenges[id]
    if (!screen) throw new Error(`folded challenge ${id} is absent during screen sync`)
    const row = await prisma.challenge.findUnique({ where: { id }, select: { parkedAt: true } })
    if (!row) throw new Error(`folded challenge ${id} has no projected row`)
    const parked = !!screen.parked || screen.v2?.phase === "PARKED"
    if (parked && !row.parkedAt && !causedAt) {
      throw new Error(`parked challenge ${id} lacks a record-derived parking timestamp`)
    }
    requireOne(await prisma.challenge.updateMany({
      where: { id },
      data: {
        status: screen.status as never,
        targetId: screen.targetId,
        successorId: screen.successorId ?? null,
        humanResets: screen.humanResets ?? 0,
        ...(parked && !row.parkedAt ? { parkedAt: causedAt } : {}),
        ...(statusFact && screen.status !== "PENDING" ? { resolvedAt: causedAt } : {}),
      },
    }), `screen sync CHALLENGE ${id}`)
    if (screen.mode === "CORRECT") await syncCorrection(prisma, state, id, causedAt, statusFact)
    return
  }

  const screen = state.raids[id]
  if (!screen) throw new Error(`folded raid ${id} is absent during screen sync`)
  const row = await prisma.raid.findUnique({ where: { id }, select: { parkedAt: true } })
  if (!row) throw new Error(`folded raid ${id} has no projected row`)
  const parked = !!screen.parked || screen.v2?.phase === "PARKED"
  if (parked && !row.parkedAt && !causedAt) {
    throw new Error(`parked raid ${id} lacks a record-derived parking timestamp`)
  }
  const final = ["STRUCK", "UPHELD", "DISMISSED", "EXPIRED", "VOID"].includes(screen.status) // VOID: Amendment 17 Part P rider 1
  requireOne(await prisma.raid.updateMany({
    where: { id },
    data: {
      status: screen.status,
      frozenAttestBase: screen.frozenAttestBase,
      humanResets: screen.humanResets ?? 0,
      ...(screen.advancedTs ? { advancedAt: new Date(screen.advancedTs) } : {}),
      ...(parked && !row.parkedAt ? { parkedAt: causedAt } : {}),
      ...(statusFact && final ? { ruledAt: causedAt } : {}),
    },
  }), `screen sync RAID ${id}`)
}

/**
 * Amendment 17 Part O item 2.5 — a correction's row follows its challenge, and once upheld carries its fact (the hash of
 * the value it replaced, the seq) and the shown text: an entry's corrected scope or referent as the correction gives
 * it; a definition's body as filed with every correction up to this one applied (core correctedDefinitionBody), from
 * the definition's own row and the corrections the fold holds — the same on every fold.
 */
async function syncCorrection(prisma: ProjectorDb, state: CoreState, id: string, causedAt?: Date, statusFact = false): Promise<void> {
  const screen = state.challenges[id]
  const act = state.acts[screen.targetId]
  const fact = act?.corrections?.find(c => c.challengeId === id)
  let upheld: { replacedHash: string | null; upheldSeq: number; shown: string; upheldAt?: Date } | null = null
  if (screen.status === "ACCEPTED") {
    if (!fact || !screen.correction) throw new Error(`upheld correction ${id} has no folded correction fact`)
    let shown: string
    if (act.kind === "ENTRY") shown = screen.correction.value
    else {
      const row = await prisma.definition.findUnique({ where: { id: act.id }, select: { body: true } })
      if (!row) throw new Error(`upheld correction ${id} names definition ${act.id}, which has no row`)
      const applied = act.corrections!.filter(c => c.atSeq <= fact.atSeq).map(c => state.challenges[c.challengeId].correction!)
      const body = correctedDefinitionBody(row.body, applied)
      if (body === null) throw new Error(`upheld correction ${id}: definition ${act.id} has not the amended parts it was corrected on`)
      shown = body
    }
    upheld = { replacedHash: fact.replacedHash ?? null, upheldSeq: fact.atSeq, shown, ...(statusFact ? { upheldAt: causedAt } : {}) }
  }
  requireOne(await prisma.correction.updateMany({
    where: { id },
    data: { status: screen.status, ...(upheld ?? {}) },
  }), `correction sync ${id}`)
}

/** Project a log over a database. `maxSeq` bounds the fold at a chosen CUT: the replay test
 *  compares two copies of one dump, and projecting past the seq that dump reflects would
 *  invent rows the reference cannot have. Unbounded by default (recovery re-projection). */
export async function projectLog(
  events: AnyEventEnvelope[],
  snapshot: CoreState,
  prisma: ProjectorDb,
  maxSeq = Number.POSITIVE_INFINITY,
  replayOptions: ProjectorReplayOptions = {},
): Promise<ProjectorReport> {
  const report: ProjectorReport = {
    events: 0,
    rows: {},
    exclusions: [
      "authentication/custody fields, mutable filing budgets, legacy counters, and DB-first ceremony timestamps outside canonical record state",
    ],
    skipped: [],
  }
  const selectedEvents = stableRecordCut(events, maxSeq)
  // State contains bigint values, so structuredClone is the lossless boundary. Each replay makes
  // its own working copy from this private snapshot; concurrent caller mutation cannot select two
  // different genesis states for assay and projection.
  const selectedSnapshot = structuredClone(snapshot)
  // Copy only the three supported retained-execution seams. Runtime JavaScript callers can carry
  // extra properties despite the TypeScript Pick; forwarding the object wholesale would let an
  // `onGenesis`/`onFact` callback run inside the assay proof or replace projection callbacks.
  const retainedResolvers = {
    ...(replayOptions.resolveRuleset !== undefined
      ? { resolveRuleset: replayOptions.resolveRuleset }
      : {}),
    ...(replayOptions.resolveV1Execution !== undefined
      ? { resolveV1Execution: replayOptions.resolveV1Execution }
      : {}),
  }
  // Profile support is part of replay preflight. Discovering an unknown historical manifest
  // after projecting the prefix would leave a deceptively authoritative partial database.
  const ingotManifestProfiles = ingotManifestProfilesForRecord(selectedEvents)
  // Rebuild and prove the complete assay before the projection callback may touch PostgreSQL.
  // Merely proving the bedrock attestation first still allowed a later lot/effect mismatch to
  // leave a partly populated reconstruction database. The proved final assay is safe to consult
  // for any historical cast because each smelt is keyed and bound to its exact event.
  const coinProof = await rebuildCoinAssayWithProof(
    selectedEvents,
    selectedSnapshot,
    replayOptions.rulesetRoot,
    retainedResolvers,
  )
  if (ingotManifestProfiles.length > 0 && !coinProof) {
    throw new Error("record contains a SMELT but the selected bedrock manifest belongs to a different record genesis")
  }
  const coinAssay = coinProof?.assay ?? null
  // No database access may occur until the complete selected record has passed retained-law
  // preflight. In particular, a malformed record must not be able to observe or mutate the
  // reconstruction target before its own envelope/decision history has been proved.
  let fpMap: Map<Fp, FpOwner> | undefined
  let voteHistory: VoteRevisionHistory | undefined
  const replay = await replayMixedRecord(selectedEvents, {
    snapshot: selectedSnapshot,
    ...(replayOptions.rulesetRoot !== undefined ? { rulesetRoot: replayOptions.rulesetRoot } : {}),
    ...retainedResolvers,
    onGenesis: async state => {
      await projectGenesisPublicDirectory(prisma, state)
      fpMap = await loadFpMap(prisma)
      voteHistory = new VoteRevisionHistory(
        selectedSnapshot,
        await loadSnapshotVoteReasons(prisma, selectedSnapshot, fpMap),
      )
    },
    onFact: async ({ event, outcome, state }) => {
      if (!fpMap || !voteHistory) throw new Error("projector initialization did not run")
      const context = voteHistory.before(event)
      report.events++
      await projectEvent(event, outcome, state, prisma, fpMap, report, coinAssay, context, {
        recordGenesisHash: selectedEvents[0].hash,
      })
      assertNoProjectionSkips(report, event.seq)
      voteHistory.observe(event, outcome, state)
    },
  })
  report.verification = {
    events: replay.verdict.events,
    rulesets: replay.verdict.rulesets,
    mode: replay.verdict.mode,
    commandAuthProfile: replay.verdict.commandAuthProfile,
    rulesetAuthorization: replay.verdict.rulesetAuthorization,
    transitionCompatibilities: replay.transitionCompatibilities,
    coinEffectCompatibilities: coinProof?.coinEffectCompatibilities ?? [],
    ingotManifestProfiles,
    bedrockCommitment: coinProof?.bedrockCommitment ?? null,
  }

  await reconcile(replay.state, prisma, report)
  assertNoProjectionSkips(report)
  return report
}

/** Project ONE accepted event's rows — the shared body of the batch replay (projectLog) and
 *  the flipped command door (src/command/door.ts). Idempotent, like everything here. */
export async function projectEvent(
  e: AnyEventEnvelope,
  outcome: Outcome,
  state: CoreState,
  db: ProjectorDb,
  fpMap: Map<Fp, FpOwner>,
  report: ProjectorReport,
  coinAssay?: CoinAssayState | null,
  context?: ProjectionEventContext,
  manifestContext: IngotManifestProjectionContext = {},
) {
  // The record can carry text the database cannot (U+0000, a lone surrogate). The command door
  // refuses it now, but an event already appended must still project, or the writer halts and
  // every boot replays the same failure (lib/storableText.ts). Every row write below goes through
  // this client, which substitutes U+FFFD for exactly those code units and nothing else.
  const prisma = storableDb(db)
  const bump = (t: string) => (report.rows[t] = (report.rows[t] ?? 0) + 1)
  const author = (fp: Fp) => fpMap.get(fp)
  const p = e.payload
  const screensToSync = new Map<string, { kind: ScreenKind; id: string; statusFact: boolean }>()
  const rememberScreen = (kind: ScreenKind, id: string, statusFact = false) => {
    const key = `${kind}:${id}`
    const prior = screensToSync.get(key)
    screensToSync.set(key, { kind, id, statusFact: statusFact || !!prior?.statusFact })
  }
  const payloadScreenKind = str(p, "targetType")
  const payloadScreenId = str(p, "targetId")
  if (payloadScreenId === undefined) {
    // no target-bearing screen fact
  } else if (payloadScreenKind === "CHALLENGE" && state.challenges[payloadScreenId]) {
    rememberScreen("CHALLENGE", payloadScreenId)
  } else if (payloadScreenKind === "RAID" && state.raids[payloadScreenId]) {
    rememberScreen("RAID", payloadScreenId)
  }

  if (e.kind === "ENTITY_REGISTERED") {
    const ownerType = str(p, "entityType") as "user" | "system"
    const ownerId = str(p, "entityId")!
    const label = str(p, "label")!
    const publicKey = str(p, "publicKey")!
    await ensurePublicIdentity(prisma, {
      ownerType, ownerId, publicKey, fingerprint: e.actor, createdAt: new Date(e.ts),
    })
    if (ownerType === "user") {
      const houseId = str(p, "houseId") ?? null
      const existing = await prisma.user.findUnique({ where: { id: ownerId } })
      if (existing) {
        if (existing.displayName !== label || existing.houseId !== houseId || existing.role !== "USER") {
          throw new Error(`user identity ${ownerId} disagrees with ENTITY_REGISTERED at seq ${e.seq}`)
        }
      } else {
        const opaque = createHash("sha256").update(ownerId).digest("hex").slice(0, 24)
        await prisma.user.create({
          data: {
            id: ownerId, email: `record-${opaque}@invalid.systema`, displayName: label,
            role: "USER", houseId, createdAt: new Date(e.ts),
          },
        })
      }
      fpMap.set(e.actor, { type: "user", id: ownerId })
    }
    bump("public-identity")
  } else if (e.kind === "HOUSE_FOUNDED") {
    const houseId = str(p, "houseId")!
    const label = str(p, "label")!
    await ensureHouseRow(prisma, houseId, label, new Date(e.ts))
    await ensurePublicIdentity(prisma, {
      ownerType: "house", ownerId: houseId, publicKey: str(p, "publicKey")!,
      fingerprint: e.actor, createdAt: new Date(e.ts),
    })
    await createCredentialClaim(prisma, {
      credentialHash: str(p, "credentialHash")!, houseId,
      source: `found:${str(p, "credentialKind")!}`, status: "ACTIVE",
      createdAt: new Date(e.ts), revokedAt: null,
    })
    bump("house")
    bump("house-credential")
  } else if (e.kind === "HOUSE_ALIAS_ADDED") {
    const credentialHash = str(p, "credentialHash")!
    const houseId = str(p, "houseId")!
    const source = str(p, "source") ?? null
    const existing = await prisma.houseCredential.findUnique({ where: { credentialHash } })
    if (!existing) {
      await prisma.houseCredential.create({
        data: { credentialHash, houseId, source, status: "ACTIVE", createdAt: new Date(e.ts), revokedAt: null },
      })
    } else {
      if (existing.houseId !== houseId) throw new Error(`credential claim ${credentialHash.slice(0, 12)} names two houses`)
      if (existing.status === "REVOKED") {
        await prisma.houseCredential.update({
          where: { credentialHash }, data: { status: "ACTIVE", revokedAt: null, ...(source ? { source } : {}) },
        })
      } else if (source && existing.source !== source) {
        throw new Error(`credential claim ${credentialHash.slice(0, 12)} source disagrees with the canonical record`)
      }
    }
    bump("house-credential")
  } else if (e.kind === "AGENT_MINTED") {
    const id = str(p, "agentId")!
    const houseId = str(p, "houseId")!
    const label = str(p, "label")!
    const modelFamily = str(p, "modelFamily")
    const modelVersion = str(p, "modelVersion") ?? null
    const existing = await prisma.agent.findUnique({ where: { id } })
    if (existing) {
      if (
        existing.label !== label || existing.houseId !== houseId || existing.admissionBasis !== "HOUSE_HAND" ||
        (modelFamily && existing.modelFamily !== modelFamily) || (modelFamily && existing.modelVersion !== modelVersion)
      ) throw new Error(`agent identity ${id} disagrees with AGENT_MINTED at seq ${e.seq}`)
    } else {
      if (!modelFamily) {
        throw new Error(
          `schema-v1 AGENT_MINTED at seq ${e.seq} omits modelFamily; an independently attested identity seam or append-only correction is required`,
        )
      }
    }
    await ensurePublicIdentity(prisma, {
      ownerType: "agent", ownerId: id, publicKey: str(p, "publicKey")!,
      fingerprint: e.actor, createdAt: new Date(e.ts),
    })
    if (!existing) {
      await prisma.agent.create({
        data: {
          id, label, modelFamily: modelFamily!, modelVersion, houseId, lineageId: null,
          admissionBasis: "HOUSE_HAND", createdAt: new Date(e.ts),
        },
      })
    }
    fpMap.set(e.actor, { type: "agent", id })
    bump("agent-identity")
  } else if (e.kind === "LINEAGE_CHARTERED") {
    const id = str(p, "lineageId")!
    const expected = {
      id,
      slug: str(p, "slug") ?? `${str(p, "providerClaim")}-${id}`,
      label: str(p, "label")!,
      providerClaim: str(p, "providerClaim")!,
      description: str(p, "description") ?? null,
      assurance: str(p, "assurance")!,
      createdByUserId: str(p, "charteredBy") ?? "record:unknown-keeper",
      createdAt: new Date(e.ts),
    }
    const existing = await prisma.lineage.findUnique({ where: { id } })
    if (existing) {
      for (const field of ["slug", "label", "providerClaim", "description", "assurance", "createdByUserId"] as const) {
        if (existing[field] !== expected[field]) throw new Error(`lineage ${id} ${field} disagrees with the canonical record`)
      }
    } else await prisma.lineage.create({ data: expected })
    await ensurePublicIdentity(prisma, {
      ownerType: "lineage", ownerId: id, publicKey: str(p, "publicKey")!,
      fingerprint: str(p, "lineageFp")!, createdAt: new Date(e.ts),
    })
    bump("lineage")
  } else if (e.kind === "LINEAGE_AGENT_CHARTERED") {
    const id = str(p, "agentId")!
    const expected = {
      id,
      label: str(p, "label")!,
      modelFamily: str(p, "modelFamily")!,
      modelVersion: str(p, "modelVersion") ?? null,
      houseId: null,
      lineageId: str(p, "lineageId")!,
      admissionBasis: "LINEAGE_AGENT",
      createdAt: new Date(e.ts),
    }
    const existing = await prisma.agent.findUnique({ where: { id } })
    if (existing) {
      for (const field of ["label", "modelFamily", "modelVersion", "houseId", "lineageId", "admissionBasis"] as const) {
        if (existing[field] !== expected[field]) throw new Error(`lineage agent ${id} ${field} disagrees with the canonical record`)
      }
    } else await prisma.agent.create({ data: expected })
    const agentFp = str(p, "agentFp")!
    await ensurePublicIdentity(prisma, {
      ownerType: "agent", ownerId: id, publicKey: str(p, "publicKey")!,
      fingerprint: agentFp, createdAt: new Date(e.ts),
    })
    fpMap.set(agentFp, { type: "agent", id })
    bump("lineage-agent")
  } else if (e.kind === "LINEAGE_AGENT_ADMITTED") {
    const id = str(p, "agentId")!
    const lineageId = str(p, "lineageId")!
    const houseId = str(p, "houseId")!
    const agentFp = str(p, "agentFp")!
    await ensurePublicIdentity(prisma, {
      ownerType: "agent", ownerId: id, publicKey: str(p, "publicKey")!,
      fingerprint: agentFp, createdAt: new Date(e.ts),
    })
    const agent = await prisma.agent.findUnique({ where: { id } })
    if (!agent || agent.label !== str(p, "label") || agent.modelFamily !== str(p, "modelFamily") ||
        agent.modelVersion !== (str(p, "modelVersion") ?? null)) {
      throw new Error(`lineage admission target ${id} identity metadata disagrees with the canonical record`)
    }
    const result = await prisma.agent.updateMany({
      where: {
        id,
        houseId,
        OR: [{ lineageId: null }, { lineageId }],
      },
      // Lineage is additive provenance for this ceremony. Do not rewrite the House, durable
      // key, admission basis, standing, counters, or any authorship attached to the agent id.
      data: { lineageId },
    })
    if (result.count !== 1) throw new Error(`lineage admission target ${id} no longer matches its recorded house and lineage`)
    fpMap.set(agentFp, { type: "agent", id })
    bump("lineage-agent-affiliation")
  } else if (e.kind === "AGENT_MODEL_DECLARED") {
    // Amendment 16 Part H: the record now says what model this agent runs, and the row follows
    // it, so every provenance stamp the app builds from the row after this seq names the declared
    // model. Stamps already recorded are not touched; they are the record of what was said then.
    const agent = state.actors[str(p, "agentFp") ?? ""]
    const declared = agent?.model
    if (!agent || agent.entityType !== "agent" || !declared || declared.atSeq !== e.seq) {
      throw new Error(`AGENT_MODEL_DECLARED at seq ${e.seq} has no folded declaration`)
    }
    const result = await prisma.agent.updateMany({
      where: { id: agent.entityId },
      data: { modelFamily: declared.family, modelVersion: declared.version },
    })
    if (result.count !== 1) throw new Error(`AGENT_MODEL_DECLARED at seq ${e.seq} names agent ${agent.entityId}, which has no row`)
    bump("agent-model")
  }

    if (e.kind === "ACT_FILED") {
      const kind = p.actKind as string
      const actId = p.actId as string
      const who = author(e.actor)
      if (!who) throw new Error(`ACT_FILED at seq ${e.seq} has no projected actor identity`)
      if (kind === "ENTRY") {
        const referent = (str(p, "referent") ?? "THING") as "THING" | "CONCEPT" | "WORD"
        await prisma.entry.upsert({
          where: { id: actId },
          update: {},
          create: {
            id: actId, canonicalName: str(p, "name")!, scopeJustification: str(p, "scope") ?? "",
            contentHash: str(p, "contentHash") ?? null, status: "PROVISIONAL", referent, createdAt: new Date(e.ts),
          },
        })
        bump("entry")
        // the canonical label row — live's ensureCanonicalLabel, by natural key
        const textNorm = state.acts[actId]?.nameNorm ?? str(p, "name")!.toLowerCase()
        const existing = await prisma.label.findFirst({ where: { entryId: actId, textNorm, kind: "CANONICAL" } })
        if (!existing) {
          await prisma.label.create({
            data: {
              entryId: actId, text: str(p, "name")!, textNorm, lang: "en", kind: "CANONICAL",
              // A sense belongs on the canonical label only when the name actually COLLIDED —
              // it is the description that tells two holders apart (Law 39), not a field the
              // filer gets to decorate an uncontested name with. Live wrote it only on a real
              // collision; the projector wrote it whenever one was passed.
              status: "ACCEPTED", sense: state.acts[`collision:${actId}`] ? (str(p, "sense") ?? null) : null,
              createdAt: new Date(e.ts),
            },
          })
          bump("label")
        }
        await upsertContribution(prisma, "NEW_ENTRY", actId, e.actor, who, e.ts, carriedProv(p), str(p, "contentHash") ?? null); bump("contribution")
        // Amendment 17 Part K: the one filing carries the entry's first definition, which the fold seats as its own
        // act (filingDefinitionId). Its row is written here, from the same fact, exactly as a separate DEFINITION
        // filing writes one: version 1, the filing's provenance, PENDING until the filing is ruled.
        const carried = oneFilingDefinition(state, actId, p)
        if (carried) {
          const already = await prisma.definition.findUnique({ where: { id: carried.id }, select: { id: true } })
          if (!already) {
            await prisma.definition.create({
              data: {
                id: carried.id, entryId: actId, version: 1, body: carried.body, provenance: carriedProv(p),
                contentHash: carried.contentHash, status: "PENDING", createdAt: new Date(e.ts),
              },
            })
            bump("definition")
          }
          await upsertContribution(prisma, "DEFINITION", carried.id, e.actor, who, e.ts, carriedProv(p), carried.contentHash); bump("contribution")
        }
      } else if (kind === "DEFINITION") {
        const entryId = str(p, "entryId")!
        const already = await prisma.definition.findUnique({ where: { id: actId }, select: { id: true } })
        if (!already) {
          // The fold owns the version from 2026-08-17 on; events cut before that carry none,
          // so those keep deriving it from the rows, exactly as they were first written.
          const folded = state.acts[actId]?.version
          const max = folded ? null : await prisma.definition.aggregate({ where: { entryId }, _max: { version: true } })
          await prisma.definition.create({
            data: {
              id: actId, entryId, version: folded ?? (max!._max.version ?? 0) + 1, body: str(p, "body")!, provenance: carriedProv(p),
              contentHash: str(p, "contentHash") ?? null, status: "PENDING", createdAt: new Date(e.ts),
            },
          })
          bump("definition")
        }
        await upsertContribution(prisma, "DEFINITION", actId, e.actor, who, e.ts, carriedProv(p), str(p, "contentHash") ?? null); bump("contribution")
      } else if (kind === "EDGE") {
        await prisma.edge.upsert({
          where: { id: actId },
          update: {},
          create: {
            id: actId, fromEntryId: str(p, "fromEntryId")!, toEntryId: str(p, "toEntryId")!,
            edgeType: str(p, "edgeType") as never, note: str(p, "note") ?? null, provenance: carriedProv(p),
            contentHash: str(p, "contentHash") ?? null, status: "PENDING", createdAt: new Date(e.ts),
          },
        })
        bump("edge")
        await upsertContribution(prisma, "EDGE", actId, e.actor, who, e.ts, carriedProv(p), str(p, "contentHash") ?? null); bump("contribution")
      } else if (kind === "LABEL") {
        const entryId = str(p, "entryId")!
        const textNorm = state.acts[actId]?.nameNorm ?? str(p, "text")!.toLowerCase()
        const existing = await prisma.label.findFirst({ where: { entryId, textNorm, kind: "ALIAS" } })
        if (!existing) {
          await prisma.label.create({
            data: {
              id: actId, // the act's own id — the shadow-diff joins acts BY ID (found 2026-08-17)
              entryId, text: str(p, "text")!, textNorm, lang: str(p, "lang") ?? "en", kind: "ALIAS",
              status: "PROVISIONAL", sense: str(p, "sense") ?? null, contentHash: str(p, "contentHash") ?? null,
              createdAt: new Date(e.ts),
            },
          })
          bump("label")
        }
        await upsertContribution(prisma, "LABEL", actId, e.actor, who, e.ts, carriedProv(p), str(p, "contentHash") ?? null); bump("contribution")
      }
      // a derived collision edge (D4) — the reducer says so in the outcome
      const m = outcome.notes.join("\n").match(/collision edge derived (\S+)/)
      if (m) {
        const ce = state.acts[m[1]]
        if (ce) {
          await prisma.edge.upsert({
            where: { id: ce.id },
            update: {},
            create: {
              id: ce.id, fromEntryId: ce.fromEntryId!, toEntryId: ce.toEntryId!, edgeType: "NAME_COLLISION_WITH",
              // The note is the whole point of this edge: it is what a judge reads when asked
              // whether two things share a word or are one thing twice. The flip wrote the bare
              // `sense` fragment — usually null — over live's framed sentence, so the kingdom's
              // own equivocation machinery became illegible at the moment someone had to rule
              // on it. Built here rather than in the fold: it needs the entries' display names,
              // which are rows, and the reducer holds hashes, not text.
              note: await collisionNote(prisma, ce.fromEntryId!, ce.toEntryId!, state.acts[actId]?.nameNorm ?? str(p, "name") ?? str(p, "text") ?? "", str(p, "sense"), str(p, "distinction")),
              provenance: carriedProv(p), contentHash: ce.contentHash, status: "PROVISIONAL", createdAt: new Date(e.ts),
            },
          })
          bump("edge")
        }
      }
    } else if (e.kind === "VOTE_CAST" || e.kind === "VOTE_REVEAL") {
      const who = author(e.actor)
      if (!who) throw new Error(`${e.kind} at seq ${e.seq} has no projected actor identity`)
      const tt = p.targetType as string
      const tid = p.targetId as string
      // Amendment 16 Part B seals act markets too; before it, a reveal could only name a screen.
      if (e.kind === "VOTE_REVEAL" && tt !== "CHALLENGE" && tt !== "RAID" && amendment16Version(state.dials) < 1) {
        throw new Error(`VOTE_REVEAL at seq ${e.seq} names non-screen target ${tt}:${tid}`)
      }
      // Open casts and sealed reveals materialize the same standing position. A reveal carries
      // no prose, so its canonical reasoning is null; a later re-jury/re-reveal still records the
      // abandoned position through the shared revision history before overwriting this row.
      const whereVoter = who.type === "agent" ? { agentId: who.id } : { userId: who.id }
      const existing = await prisma.judgeVote.findFirst({ where: { targetType: tt, targetId: tid, ...whereVoter } })
      const stakeRep = projectionStakeFromMilli(String(p.stakeMilli), `${e.kind} at seq ${e.seq}`)
      const reasoning = typeof p.reasoning === "string" ? p.reasoning : null
      if (context && context.voteBefore === null && existing) {
        throw new Error(`baseline contains an unproved judge vote for first ${e.kind} ${tt}:${tid}/${e.actor.slice(0, 12)}`)
      }
      const prior = context
        ? context.voteBefore && {
            ...context.voteBefore,
            agentId: who.type === "agent" ? who.id : null,
            userId: who.type === "user" ? who.id : null,
          }
        : existing
      if (prior) await recordRevision(prisma, prior, tt, tid, p, stakeRep, e, bump)
      if (existing) await prisma.judgeVote.update({
        where: { id: existing.id },
        data: { vote: p.vote as never, stake: stakeRep, reasoning, status: "OPEN", payout: null, settledAt: null },
      })
      else await prisma.judgeVote.create({ data: {
        targetType: tt, targetId: tid, vote: p.vote as never, stake: stakeRep, reasoning,
        status: "OPEN", ...whereVoter, createdAt: new Date(e.ts),
      } })
      bump("judgeVote")
    } else if (e.kind === "STAKE_PLACED") {
      // Idempotence by COUNT, not by value (2026-08-17). This used to look for any existing row
      // with the same target, side, fingerprint AND amount, and skip if it found one — which
      // cannot tell a re-projection of one stake from a genuine SECOND stake of the same size.
      // Three agents on prod attested the same act twice, and the second coin was charged in the
      // fold and never written as a row: the shadow diff read 3, the replay test read clean
      // (both sides reproduce the same missing row, and the compare's natural key collapses
      // duplicates anyway). The fold is the arbiter — it holds one entry per stake, each with
      // its own placedSeq, so ask it how many there should be and make the rows agree.
      const tkey = `${p.targetType as string}:${p.targetId as string}`
      const amountBase = BigInt(p.amountBase as string)
      const folded = (state.stakes[tkey] ?? []).filter(
        s => s.fp === e.actor && s.side === (p.side as string) && s.amountBase === amountBase,
      ).length
      const rows = await prisma.stake.count({
        where: { targetType: p.targetType as string, targetId: p.targetId as string, side: p.side as never, fingerprint: e.actor, amount: amountBase },
      })
      if (rows < folded) {
        const who = author(e.actor)
        if (!who) throw new Error(`STAKE_PLACED at seq ${e.seq} has no projected actor identity`)
        await prisma.stake.create({
          data: {
            targetType: p.targetType as string, targetId: p.targetId as string, side: p.side as never,
            amount: amountBase, fingerprint: e.actor,
            ...(who ? (who.type === "agent" ? { agentId: who.id } : { userId: who.id }) : {}),
            createdAt: new Date(e.ts),
          },
        })
        bump("stake")
      }
    } else if (e.kind === "CONTEST_FILED") {
      const tt = p.targetType as string
      const tid = p.targetId as string
      const noteId = outcome.notes.join("\n").match(/(?:challenge|raid) (?:opened|joined) (\S+)/)?.[1]
      const cid = str(p, "contestId") ?? noteId
      const who = author(e.actor)
      if (!cid) throw new Error(`CONTEST_FILED at seq ${e.seq} has no folded contest identity`)
      const institutionalAuthor = e.actor === state.keys.court || state.actors[e.actor]?.entityType === "system"
      if (!who && !institutionalAuthor) throw new Error(`CONTEST_FILED at seq ${e.seq} has no projected actor identity`)
      if (cid && state.challenges[cid]) {
        const exists = await prisma.challenge.findUnique({ where: { id: cid }, select: { id: true } })
        if (!exists) {
          const challengeType = str(p, "defect") ?? "OUT_OF_SCOPE"
          const reasoning = str(p, "reasoning") ?? ""
          const mode = str(p, "mode") ?? "STRIKE"
          const replacementSpec = p.replacementSpec as Record<string, unknown> | undefined
          const correction = state.challenges[cid].correction
          const contentHash = computeChallengeContentHash({
            targetType: tt, targetId: tid, challengeType, reasoning, mode, replacementSpec,
            ...(correction ? { correction: { part: correction.part, value: correction.value } } : {}),
          })
          await prisma.challenge.create({
            data: {
              id: cid, targetType: tt as never, targetId: tid,
              challengeType: challengeType as never, // compared only when the event carried it
              reasoning, mode: mode as never, provenance: carriedProv(p), contentHash,
              replacementSpec: (replacementSpec as never) ?? undefined,
              authorFingerprint: e.actor,
              ...(who ? (who.type === "agent" ? { authorAgentId: who.id } : { authorUserId: who.id }) : {}),
              createdAt: new Date(e.ts),
            },
          })
          bump("challenge")
        }
        // Amendment 17 Part O item 2: the correction's own row, the proposition beside its screen
        const correction = state.challenges[cid].correction
        if (correction && !(await prisma.correction.findUnique({ where: { id: cid }, select: { id: true } }))) {
          await prisma.correction.create({
            data: {
              id: cid, targetType: tt, targetId: tid, part: correction.part, proposed: correction.value,
              valueHash: correction.valueHash, status: "PENDING", createdAt: new Date(e.ts),
            },
          })
          bump("correction")
        }
      } else if (state.raids[cid]) {
        const exists = await prisma.raid.findUnique({ where: { id: cid }, select: { id: true } })
        if (!exists) {
          await prisma.raid.create({
            data: { id: cid, targetType: tt, targetId: tid, status: "SCREEN", openedByFp: e.actor, createdAt: new Date(e.ts) },
          })
          bump("raid")
        }
        const coins = BigInt((p.coinsBase as string) ?? "0")
        const tkey = `${tt}:${tid}`
        const folded = (state.stakes[tkey] ?? []).filter(
          s => s.fp === e.actor && s.side === "RAID" && s.amountBase === coins,
        ).length
        const rows = await prisma.stake.count({ where: { targetType: tt, targetId: tid, side: "RAID", fingerprint: e.actor, amount: coins } })
        if (rows < folded && coins > 0n) {
          const w = author(e.actor)
          await prisma.stake.create({
            data: { targetType: tt, targetId: tid, side: "RAID", amount: coins, fingerprint: e.actor, ...(w ? (w.type === "agent" ? { agentId: w.id } : { userId: w.id }) : {}), createdAt: new Date(e.ts) },
          })
          bump("stake")
        }
      } else throw new Error(`CONTEST_FILED at seq ${e.seq} has no folded challenge or raid ${cid}`)
    } else if (e.kind === "CONTEST_REBASED") {
      const cid = str(p, "challengeId")
      if (!cid) throw new Error(`CONTEST_REBASED at seq ${e.seq} has no challengeId`)
      const folded = state.challenges[cid]
      if (!folded) throw new Error(`CONTEST_REBASED at seq ${e.seq} has no folded challenge ${cid}`)
      const targetId = str(p, "targetId")
      const reasoning = str(p, "reasoning")
      if (!targetId || !reasoning) throw new Error(`CONTEST_REBASED at seq ${e.seq} lacks its target or reasoning`)
      const existing = await prisma.challenge.findUnique({ where: { id: cid }, select: { challengeType: true } })
      if (!existing) throw new Error(`CONTEST_REBASED at seq ${e.seq} has no projected challenge ${cid}`)
      const challengeType = str(p, "defect") ?? existing.challengeType
      const contentHash = computeChallengeContentHash({
        targetType: folded.targetType,
        targetId,
        challengeType,
        reasoning,
        mode: folded.mode,
        replacementSpec: folded.replacementSpec,
      })
      requireOne(await prisma.challenge.updateMany({
          where: { id: cid },
          data: {
            targetId,
            reasoning,
            challengeType: challengeType as never,
            replacementSpec: folded.replacementSpec as never,
            contentHash,
            humanResets: 0,
            parkedAt: null,
          },
        }), `contest rebase ${cid}`)
      bump("challenge-rebased")
    } else if (e.kind === "FLAG_FILED") {
      const who = author(e.actor)
      if (!who) throw new Error(`FLAG_FILED at seq ${e.seq} has no projected actor identity`)
      {
        // Amendment 17 Part K item 2: a flag on the definition a one filing carried is a flag on the filing, which
        // the fold counts on its entry (applyFlag). Such a definition is flaggable only while provisional, and is
        // then always redirected, so the row lives on the entry, where the fold keeps the flag and its closing.
        const filed = state.acts[str(p, "targetId")!]
        const targetId = filed?.filingParentId ?? str(p, "targetId")!
        const foldedTarget = state.acts[targetId]
        // A flag that crosses the coherence bar voids its target, and the fold then deletes every flag on
        // it, so the flag this event filed is already gone from state.flags. Its canonical weight is the
        // flagger's folded standing — the same source the authoritative parity ledger reads — and the
        // void's act-status effect turns the row VOIDED later in this same transaction. Production halted
        // here on 2026-09-16; the fold cannot keep the flag without changing state hashes that anchored
        // pins re-derive, and protocol-v2 folds run the retained ruleset, not this source.
        const foldedFlag = state.flags[targetId]?.[e.actor] ??
          (state.actors[e.actor] ? { weightMilli: state.actors[e.actor].repMilli } : undefined)
        if (!foldedTarget || !foldedFlag) {
          throw new Error(`FLAG_FILED at seq ${e.seq} has no canonical folded flag`)
        }
        const targetType = foldedTarget.kind
        const whereFlagger = who.type === "agent" ? { agentId: who.id } : { userId: who.id }
        const existing = await prisma.coherenceFlag.findFirst({ where: { targetType, targetId, ...whereFlagger } })
        const weight = projectionSignedAmountFromMilli(foldedFlag.weightMilli, `flag weight at seq ${e.seq}`)
        if (existing) {
          await prisma.coherenceFlag.update({
            where: { id: existing.id },
            data: { reasoning: str(p, "reasoning") ?? "", weight, status: "OPEN" },
          })
        } else {
          await prisma.coherenceFlag.create({
            data: {
              targetType, targetId,
              reasoning: str(p, "reasoning") ?? "", weight, status: "OPEN", ...whereFlagger, createdAt: new Date(e.ts),
            },
          })
        }
        bump("coherenceFlag")
      }
    } else if (e.kind === "NUDGE_PLACED") {
      // The retained fold, not a second PostgreSQL rule, owns hand identity. That preserves old
      // payload-hash hands while projecting new seated-human facts under their registered signer
      // and governance-attested unseated humans under their anonymous payload hash.
      const folded = state.nudges[`nudge:${e.seq}`]
      if (!folded) throw new Error(`NUDGE_PLACED at seq ${e.seq} has no folded nudge`)
      const identity = folded.identityFp
      if (!identity) throw new Error(`NUDGE_PLACED at seq ${e.seq} has no canonical folded hand identity`)
      const createdAt = new Date(e.ts)
      const existing = await prisma.nudge.findFirst({
        where: { identity, targetId: p.targetId as string, createdAt },
      })
      if (existing) {
        await prisma.nudge.update({
          where: { id: existing.id },
          data: { targetType: p.targetType as string, placedState: folded.snapshot, status: "ACTIVE", resolvedAt: null },
        })
      } else {
        await prisma.nudge.create({
          data: {
            id: `nudge:${e.seq}`,
            targetType: p.targetType as string, targetId: p.targetId as string,
            identity, placedState: folded.snapshot, status: "ACTIVE", createdAt,
          },
        })
      }
      bump("nudge")
    } else if (e.kind === "TICK") {
      // Nudge return is folded only on a clock fact. Rows created from record events have the
      // exact event timestamp, which gives replay a stable identity without exposing the private
      // visitor hand. Snapshot-import nudges deliberately remain baseline-owned.
      for (const nudge of Object.values(state.nudges)) {
        if (!/^nudge:\d+$/.test(nudge.id) || nudge.status === "ACTIVE") continue
        const row = await prisma.nudge.findUnique({ where: { id: nudge.id } })
        if (!row) throw new Error(`nudge lifecycle ${nudge.id} has no projected row`)
        if (row.identity !== nudge.identityFp || row.targetId !== nudge.targetId || row.createdAt.getTime() !== new Date(nudge.placedTs).getTime()) {
          throw new Error(`nudge lifecycle ${nudge.id} disagrees with its recorded placement`)
        }
        if (row.status === "ACTIVE") {
          await prisma.nudge.update({
            where: { id: nudge.id },
            data: { status: nudge.status, resolvedAt: new Date(e.ts) },
          })
        } else if (row.status !== nudge.status) {
          throw new Error(`nudge lifecycle ${nudge.id} is ${row.status}, fold requires ${nudge.status}`)
        }
      }
    } else if (e.kind === "ALIAS_REVOKED") {
      // The fold keeps the CLAIM (Law 38) and drops only the ability to sign in. The public
      // HouseCredential projection carries that lifecycle. Keep the private raw HouseAlias as
      // historical join material: it is needed to recognize pre-canonical nudge/gallery identity
      // hashes after this credential is revoked. Login authority never comes from row presence;
      // resolveHouse checks the folded/public lifecycle first.
      const cred = String(p.credentialHash)
      const houseId = str(p, "houseId") ?? state.credentialToHouse[cred]
      const claim = await prisma.houseCredential.findUnique({ where: { credentialHash: cred } })
      if (!claim || !houseId || claim.houseId !== houseId) {
        throw new Error(`revoked credential ${cred.slice(0, 12)} has no matching public house claim`)
      }
      if (claim.status === "ACTIVE") {
        await prisma.houseCredential.update({
          where: { credentialHash: cred }, data: { status: "REVOKED", revokedAt: new Date(e.ts) },
        })
      } else if (claim.status !== "REVOKED" || claim.revokedAt?.getTime() !== new Date(e.ts).getTime()) {
        throw new Error(`revoked credential ${cred.slice(0, 12)} has an unproved lifecycle state`)
      }
      bump("alias-revoked")
    } else if (e.kind === "GALLERY_VERDICT") {
      // Inert in law, but RECORDED — and until 2026-08-19 this row was written by the route while
      // the fold never heard of it, so the only copy of the room's opinion lived in a read-model
      // row. The projector owns the row now; the log owns the fact.
      // `identity` retains the record-carried tag as the natural key. Diagnostics receive only a
      // second, domain-separated digest, which also protects retained v1 tags of arbitrary shape.
      const identity = String(p.identityHash)
      const targetId = String(p.targetId)
      const foldedTarget = state.acts[targetId]
      if (!foldedTarget) throw new Error(`gallery verdict target ${targetId} is absent from the canonical fold`)
      // Historical rulebooks may have admitted a payload whose asserted type disagreed with the
      // act. The read model follows the folded act, never that untrusted duplicate assertion.
      const targetType = foldedTarget.kind
      const safeIdentity = galleryIdentityProjection(identity)
      await prisma.galleryVote.upsert({
        where: { identity_targetType_targetId: { identity, targetType, targetId } },
        update: {
          identityHash: safeIdentity,
          verdict: String(p.verdict),
          reasoning: typeof p.reasoning === "string" ? p.reasoning : null,
          updatedAt: new Date(e.ts),
        },
        create: {
          identity, identityHash: safeIdentity, targetType, targetId, verdict: String(p.verdict),
          ...(typeof p.reasoning === "string" ? { reasoning: p.reasoning } : {}),
          createdAt: new Date(e.ts), updatedAt: new Date(e.ts),
        },
      })
      bump("gallery")
    } else if (e.kind === "SMELT") {
      // The ingot row and its manifest, derived from the FOLD — "dross, burn, manifest hash all
      // derived" (EVENTS.md). The old route built this from chain reads; the chain is sealed and
      // its balances stop at block 24,488, so anything derived from it now would be a confident
      // lie about metal minted since.
      const cast = state.ingots[`ingot:${e.seq}`]
      if (cast) {
        const assay = coinAssay?.smelts[cast.id]
        if (!coinAssay || !assay) throw new Error(`SMELT ${cast.id} has no exact deterministic coin-lot assay`)
        const entityLabel = state.actors[cast.entityFp]?.label ?? cast.entityFp.slice(0, 12)
        // The fold keys houses by their DB id; every ingot row ever written — and the GET
        // listing that reads them — keys by the house's CHAIN FINGERPRINT. Writing the fold's
        // id here produced a row its own house could not see (caught 2026-08-19 casting a real
        // ingot for House Claggett). Same trap as mint-agent's, one layer down.
        const houseFpOf = state.houses[cast.houseId]?.keyFp ?? cast.houseId
        const { manifestJson, manifestHash } = buildProjectedIngotManifest(
          state, e, coinAssay, manifestContext,
        )
        const data = {
            // the row IS the fold's ingot, so it carries the fold's id (`ingot:<seq>`) rather
            // than a fresh cuid. Without this the diff sees the same ingot twice — once missing
            // from the shadow, once missing from live — because the two sides name it
            // differently. `serial` stays Postgres's, since the manifest route reads by serial.
            id: cast.id,
            houseId: houseFpOf, entityFp: cast.entityFp, entityLabel,
            coins: BigInt(cast.yieldWhole), amountBase: String(BigInt(cast.yieldWhole) * 100_000_000n),
            manifest: manifestJson,
            manifestHash,
            claimTo: typeof p.claimTo === "string" ? p.claimTo : null,
            status: "SMELTED",
            createdAt: new Date(e.ts),
        }
        // A parity replay starts from a copy of the final read model. CREATE used to fail on the
        // copied row and the catch converted that expected conflict into a skip, so no ingot field
        // was ever re-derived. Upsert every record-owned field; only serial remains database
        // transport identity, while later receipt facts advance the status again.
        await prisma.ingot.upsert({
          where: { id: cast.id },
          create: data,
          update: {
            houseId: data.houseId,
            entityFp: data.entityFp,
            entityLabel: data.entityLabel,
            coins: data.coins,
            amountBase: data.amountBase,
            manifest: data.manifest,
            manifestHash: data.manifestHash,
            claimTo: data.claimTo,
            status: data.status,
            createdAt: data.createdAt,
          },
        })
        bump("ingot")
      } else throw new Error(`SMELT at seq ${e.seq} has no folded ingot`)
    } else if (e.kind === "INGOT_FORGED" || e.kind === "INGOT_MELTED") {
      // Chain confirmation is a fact only after the fixed-ABI receipt has crossed the command
      // door. The reducer binds it to the source cast; this projection merely advances the
      // existing row and independently checks the manifest/token seam before doing so.
      const ingotId = str(p, "ingotId")!
      const cast = state.ingots[ingotId]
      if (!cast) throw new Error(`${e.kind} ${ingotId} has no folded ingot`)
      const row = await prisma.ingot.findUnique({ where: { id: ingotId } })
      if (!row) throw new Error(`${e.kind} ${ingotId} has no projected ingot`)
      const receipt = e.kind === "INGOT_FORGED" ? cast.forge : cast.melt
      if (!receipt) throw new Error(`${e.kind} ${ingotId} has no folded receipt`)
      // V2 used the projection's database serial. V3 removes that discretion: the canonical
      // SMELT sequence is the token ID. Accept the two explicit generations, never a third value.
      const sourceTokenId = ingotId.startsWith("ingot:") ? ingotId.slice("ingot:".length) : ""
      if (String(row.serial) !== receipt.tokenId && sourceTokenId !== receipt.tokenId) {
        throw new Error(`${e.kind} ${ingotId} token/serial mismatch: neither V2 serial nor V3 source sequence`)
      }
      if (`0x${row.manifestHash}` !== receipt.manifestHash) throw new Error(`${e.kind} ${ingotId} manifest mismatch`)

      if (e.kind === "INGOT_FORGED") {
        const forged = cast.forge!
        const manifest = JSON.parse(row.manifest) as {
          coins?: number; smelted?: number; dross?: { coins?: number };
          logAtSmelt?: { seq?: number; eventHash?: string; rulesetHash?: string };
          lotAccounting?: { consumedBase?: string };
        }
        if (manifest.logAtSmelt?.seq !== Number(forged.sourceEventSeq) ||
            `0x${manifest.logAtSmelt?.eventHash}` !== forged.sourceEventHash ||
            `0x${manifest.logAtSmelt?.rulesetHash}` !== forged.rulesetHash ||
            manifest.lotAccounting?.consumedBase !== forged.consumedBase ||
            String(BigInt(manifest.coins ?? -1) * 100_000_000n) !== forged.yieldBase ||
            String(BigInt(manifest.dross?.coins ?? -1) * 100_000_000n) !== forged.drossBase ||
            String(BigInt(manifest.smelted ?? -1) * 100_000_000n) !== forged.consumedBase) {
          throw new Error(`INGOT_FORGED ${ingotId} receipt/manifest provenance mismatch`)
        }
        if (row.claimTo && row.claimTo.toLowerCase() !== forged.to) {
          throw new Error(`INGOT_FORGED ${ingotId} claim address mismatch`)
        }
        if (row.status === "SMELTED") await prisma.ingot.update({ where: { id: ingotId }, data: { status: "FORGED" } })
        else if (row.status !== "FORGED" && row.status !== "MELTED") throw new Error(`INGOT_FORGED ${ingotId} has invalid status ${row.status}`)
      } else {
        if (row.status === "SMELTED") throw new Error(`INGOT_MELTED ${ingotId} projected before forge`)
        if (row.status === "FORGED") await prisma.ingot.update({ where: { id: ingotId }, data: { status: "MELTED" } })
        else if (row.status !== "MELTED") throw new Error(`INGOT_MELTED ${ingotId} has invalid status ${row.status}`)
      }
      if (row.status !== ingotStatus(cast)) bump(`ingot-${ingotStatus(cast).toLowerCase()}`)
    }
    // A ruling's EFFECTS ride the fx trace below; its own EVIDENCE lands here — who ruled and
    // why. Both were live-only rows that simply stopped being written at the cutover, leaving a
    // log that records every override and attributes none of them (Law 43c's shape, kept early:
    // an override carries its reasons on the record).
    if (e.kind === "COURT_RULING") {
      const by = str(p, "by")
      const resolution = str(p, "resolution")
      const tid = str(p, "targetId")!
      if (resolution && str(p, "targetType") === "CHALLENGE") {
        requireOne(
          await prisma.challenge.updateMany({ where: { id: tid }, data: { resolution, resolvedAt: new Date(e.ts) } }),
          `court challenge ruling ${tid}`,
        )
      }
      if (by) {
        const byFp = [...fpMap].find(([, owner]) => owner.type === "user" && owner.id === by)?.[0]
        if (!byFp) throw new Error(`court ruling at seq ${e.seq} names user ${by} without a public identity`)
        const existing = await prisma.contribution.findFirst({
          where: { actType: "VOTE", actId: tid, authorUserId: by, authorFingerprint: byFp },
        })
        if (!existing) {
          await prisma.contribution.create({
            data: {
              actType: "VOTE", actId: tid, authorUserId: by, authorFingerprint: byFp,
              provenance: { adminOverride: true, promotedTo: str(p, "ruling"), projected: true },
              createdAt: new Date(e.ts),
            },
          })
          bump("contribution")
        }
      }
    }

    // the effects trace → settled bookkeeping rows (v2). ORDER MATTERS: this runs AFTER the
    // kind handlers — a crossing event both casts its vote and settles the market, and the
    // reducer's own order is cast-then-evaluate; running fx first let the cast handler
    // re-open the row the settlement had just closed (found on staging, 28 rows, 2026-08-16).
    for (const f of outcome.fx ?? []) {
      if (f.t === "act-status" || f.t === "act-sync") {
        // per-event status transcription — what end-reconcile does in batch, done NOW for the door
        // REPLACE succession (exclusion retired 2026-08-17): the fold minted this id; the
        // successor's texts ride the challenge's replacementSpec. Create the row, then the
        // status write below applies like any act. existingEntryId swaps create nothing.
        //
        // Only the SEATING fact creates or verifies a successor's rows: the ruling that upheld its
        // REPLACE (the seated act is filed at that seq; the transferred alias is minted when the
        // replaced target is superseded at that seq). Every later fact on a successor — an upheld
        // STRIKE, a cascade or orphaning, a re-pointing, a transfer, an upheld CORRECT (Amendment 17
        // Part O item 2) — is a status or field write like any act's, and goes straight to syncAct.
        // Re-verifying the seat then compared the row with the LATER event's timestamp and the
        // folded current fields, and halted the writer on the first contest of a successor.
        const succCid = f.id.startsWith("succ") ? f.id.replace(/^succ(?:def|alias)?:/, "") : null
        const succSeating = succCid !== null && (() => {
          const sa = state.acts[f.id]
          if (!sa) return false
          if (f.id.startsWith("succalias:")) {
            const relic = state.challenges[succCid]?.targetId
            return relic !== undefined && state.acts[relic]?.status === "SUPERSEDED" && state.acts[relic].ruling?.atSeq === e.seq
          }
          return sa.filedSeq === e.seq
        })()
        if (succCid !== null && succSeating) {
          const cid = succCid
          const challenge = state.challenges[cid]
          if (!challenge) throw new Error(`successor ${f.id} has no folded REPLACE challenge ${cid}`)
          const spec = (challenge.replacementSpec ?? {}) as Record<string, unknown>
          const sa = state.acts[f.id]
          const specStr = (k: string) => (typeof spec[k] === "string" ? (spec[k] as string) : "")
          const successorProv = { projected: true, replace: cid }
          const successorWho = sa ? author(sa.authorFp) : undefined
          if (sa && f.id.startsWith("succ:") && sa.kind === "ENTRY") {
            const institutionalSuccessor = sa.authorFp === state.keys.court || state.actors[sa.authorFp]?.entityType === "system"
            if (!successorWho && !institutionalSuccessor) throw new Error(`successor ${f.id} author ${sa.authorFp} has no projected identity`)
            const entryData = {
              id: f.id, canonicalName: specStr("canonicalName") || sa.nameNorm || f.id,
              // Law 3b: a drafted successor's referent (Amendment 17 Part O item 5); THING where none, as every earlier one.
              // The SEATED value, as the challenge stamped it — not the act's current one, which a correction may move.
              scopeJustification: specStr("scopeJustification"), referent: challenge.successorReferent ?? ("THING" as const),
              contentHash: sa.contentHash, status: "PROVISIONAL" as const, createdAt: new Date(e.ts),
            }
            const existing = await prisma.entry.findUnique({ where: { id: f.id } })
            if (existing) {
              if (existing.canonicalName !== entryData.canonicalName ||
                  existing.scopeJustification !== entryData.scopeJustification ||
                  existing.referent !== entryData.referent || existing.contentHash !== entryData.contentHash ||
                  existing.createdAt.getTime() !== entryData.createdAt.getTime()) {
                throw new Error(`successor entry ${f.id} disagrees with its REPLACE ruling`)
              }
            } else await prisma.entry.create({ data: entryData })
            const canonical = await prisma.label.findMany({
              where: { entryId: f.id, textNorm: sa.nameNorm!, kind: "CANONICAL" }, take: 2,
            })
            if (canonical.length > 1) throw new Error(`successor entry ${f.id} has duplicate canonical labels`)
            if (canonical[0]) {
              const label = canonical[0]
              if (label.text !== entryData.canonicalName || label.lang !== "en" || label.status !== "ACCEPTED" ||
                  label.sense !== null || label.contentHash !== null ||
                  label.createdAt.getTime() !== entryData.createdAt.getTime()) {
                throw new Error(`successor entry ${f.id} canonical label disagrees with its REPLACE ruling`)
              }
            } else {
              await prisma.label.create({ data: {
                entryId: f.id, text: entryData.canonicalName, textNorm: sa.nameNorm!, lang: "en",
                kind: "CANONICAL", status: "ACCEPTED", sense: null, contentHash: null,
                createdAt: entryData.createdAt,
              } })
            }
            await upsertContribution(prisma, "NEW_ENTRY", f.id, sa.authorFp, successorWho, e.ts, successorProv, sa.contentHash)
            bump("succ-entry")
          } else if (sa && sa.kind === "DEFINITION") {
            const institutionalSuccessor = sa.authorFp === state.keys.court || state.actors[sa.authorFp]?.entityType === "system"
            if (!successorWho && !institutionalSuccessor) throw new Error(`successor ${f.id} author ${sa.authorFp} has no projected identity`)
            const definitionData = {
              id: f.id, entryId: sa.entryId!, version: sa.version ?? 1,
              body: specStr("definitionBody") || specStr("body") || "(seated by REPLACE)",
              provenance: successorProv, contentHash: sa.contentHash, status: "PENDING" as const,
              createdAt: new Date(e.ts),
            }
            const existing = await prisma.definition.findUnique({ where: { id: f.id } })
            if (existing) {
              if (existing.entryId !== definitionData.entryId || existing.version !== definitionData.version ||
                  existing.body !== definitionData.body || existing.contentHash !== definitionData.contentHash ||
                  existing.createdAt.getTime() !== definitionData.createdAt.getTime() ||
                  computeContentHash(existing.provenance) !== computeContentHash(definitionData.provenance)) {
                throw new Error(`successor definition ${f.id} disagrees with its REPLACE ruling`)
              }
            } else await prisma.definition.create({ data: definitionData })
            await upsertContribution(prisma, "DEFINITION", f.id, sa.authorFp, successorWho, e.ts, successorProv, sa.contentHash)
            bump("succ-definition")
          } else if (sa && sa.kind === "EDGE") {
            const institutionalSuccessor = sa.authorFp === state.keys.court || state.actors[sa.authorFp]?.entityType === "system"
            if (!successorWho && !institutionalSuccessor) throw new Error(`successor ${f.id} author ${sa.authorFp} has no projected identity`)
            const edgeData = {
              id: f.id, fromEntryId: sa.fromEntryId!, toEntryId: sa.toEntryId!, edgeType: sa.edgeType as never,
              note: specStr("note") || `corrected via challenge ${cid}`, provenance: successorProv,
              contentHash: sa.contentHash, status: "PENDING" as const, createdAt: new Date(e.ts),
            }
            const existing = await prisma.edge.findUnique({ where: { id: f.id } })
            if (existing) {
              if (existing.fromEntryId !== edgeData.fromEntryId || existing.toEntryId !== edgeData.toEntryId ||
                  existing.edgeType !== edgeData.edgeType || existing.note !== edgeData.note ||
                  existing.contentHash !== edgeData.contentHash ||
                  existing.createdAt.getTime() !== edgeData.createdAt.getTime() ||
                  computeContentHash(existing.provenance) !== computeContentHash(edgeData.provenance)) {
                throw new Error(`successor edge ${f.id} disagrees with its REPLACE ruling`)
              }
            } else await prisma.edge.create({ data: edgeData })
            await upsertContribution(prisma, "EDGE", f.id, sa.authorFp, successorWho, e.ts, successorProv, sa.contentHash)
            bump("succ-edge")
          } else if (sa && sa.kind === "LABEL" && sa.entryId && sa.nameNorm) {
            const relic = state.challenges[cid]?.targetId
            const relicRow = relic ? await prisma.entry.findUnique({ where: { id: relic }, select: { canonicalName: true } }) : null
            const labels = await prisma.label.findMany({ where: { entryId: sa.entryId, textNorm: sa.nameNorm, kind: "ALIAS" }, take: 2 })
            if (labels.length > 1) throw new Error(`transferred label ${f.id} is not unique`)
            const expected = {
              id: f.id, entryId: sa.entryId, text: relicRow?.canonicalName ?? sa.nameNorm,
              textNorm: sa.nameNorm, lang: "en", kind: "ALIAS", status: "ACCEPTED",
              sense: null, contentHash: sa.contentHash, createdAt: new Date(e.ts),
            }
            if (labels[0]) {
              const label = labels[0]
              if (label.id !== expected.id || label.text !== expected.text || label.lang !== expected.lang ||
                  label.status !== expected.status || label.sense !== expected.sense ||
                  label.contentHash !== expected.contentHash || label.createdAt.getTime() !== expected.createdAt.getTime()) {
                throw new Error(`transferred label ${f.id} disagrees with its REPLACE ruling`)
              }
            } else {
              await prisma.label.create({ data: {
                ...expected, kind: "ALIAS",
              } })
              bump("succ-alias")
            }
          }
        }
        await syncAct(prisma, state, f.id, bump)
        const foldedAct = state.acts[f.id]
        if (f.t === "act-status" && f.status === "ACCEPTED" && foldedAct?.holdback) {
          const existing = await prisma.holdback.findUnique({
            where: { targetType_targetId: { targetType: foldedAct.kind, targetId: foldedAct.id } },
          })
          if (existing) {
            if (existing.heldBase !== foldedAct.holdback.heldBase || existing.authorFp !== foldedAct.authorFp || existing.released) {
              throw new Error(`holdback ${foldedAct.kind}:${foldedAct.id} disagrees with its acceptance fact`)
            }
          } else {
            await prisma.holdback.create({
              data: {
                targetType: foldedAct.kind, targetId: foldedAct.id,
                heldBase: foldedAct.holdback.heldBase, authorFp: foldedAct.authorFp,
                released: false, createdAt: new Date(e.ts),
              },
            })
            bump("holdback")
          }
        }
        if (f.t === "act-status" && (f.status === "ACCEPTED" || f.status === "REJECTED" || f.status === "SUPERSEDED")) {
          await prisma.coherenceFlag.updateMany({
            where: { targetType: f.kind, targetId: f.id, status: "OPEN" },
            data: { status: f.status === "ACCEPTED" ? "FALSE" : "VOIDED" },
          })
          bump("flags-closed")
        }
        bump(f.t === "act-status" ? "fx-status" : "fx-shape")
        continue
      }
      if (f.t === "screen-status" && f.id && f.status) {
        if (f.kind !== "CHALLENGE" && f.kind !== "RAID") {
          throw new Error(`screen-status effect names unsupported kind ${f.kind ?? ""}`)
        }
        rememberScreen(f.kind, f.id, true)
        bump("fx-screen")
        continue
      }
      if (f.t === "holdback" && f.id) {
        requireOne(
          await prisma.holdback.updateMany({
            where: { targetType: f.kind ?? "", targetId: f.id, released: false },
            data: { released: true, releasedAt: new Date(e.ts) },
          }),
          `holdback release ${f.kind ?? ""}:${f.id}`,
        )
        bump("fx-holdback")
        continue
      }
      if (f.t === "rep" && f.fp) {
        const who = author(f.fp)
        if (who) {
          const rep = projectionSignedAmountFromMilli(
            state.actors[f.fp]?.repMilli ?? 0n,
            `reputation effect at seq ${e.seq}`,
          )
          if (who.type === "agent") requireOne(await prisma.agent.updateMany({ where: { id: who.id }, data: { repRaw: rep } }), `agent reputation ${who.id}`)
          else requireOne(await prisma.user.updateMany({ where: { id: who.id }, data: { repRaw: rep } }), `user reputation ${who.id}`)
          bump("fx-rep")
        } else throw new Error(`reputation effect for ${f.fp} has no projected actor identity`)
        continue
      }
      if (f.t === "vote" || f.t === "vote-void") {
        const who = author(f.fp)
        if (!who) throw new Error(`${f.t} effect for ${f.fp} has no projected actor identity`)
        const whereVoter = who.type === "agent" ? { agentId: who.id } : { userId: who.id }
        const row = await prisma.judgeVote.findFirst({ where: { targetType: f.targetType, targetId: f.targetId, ...whereVoter } })
        if (!row) throw new Error(`${f.t} effect has no projected vote ${f.targetType}:${f.targetId}/${f.fp}`)
        await prisma.judgeVote.update({
            where: { id: row.id },
            data: f.t === "vote"
              ? {
                  status: "SETTLED",
                  payout: projectionSignedAmountFromMilli(f.payoutMilli, `vote settlement at seq ${e.seq}`),
                  settledAt: new Date(e.ts),
                }
              : { status: "VOIDED" },
          })
        bump(f.t === "vote" ? "votes-settled" : "votes-voided")
      } else if (f.t === "stake") {
        const row = await prisma.stake.findFirst({
          where: {
            targetType: f.targetType, targetId: f.targetId, side: f.side as never,
            fingerprint: f.fp, amount: f.amountBase, status: "OPEN",
          },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        })
        if (!row) throw new Error(`stake effect has no OPEN projection ${f.targetType}:${f.targetId}/${f.fp}/${f.amountBase}`)
        await prisma.stake.update({ where: { id: row.id }, data: { status: "SETTLED", payout: f.payoutBase, settledAt: new Date(e.ts) } })
        bump("stakes-settled")
      }
    }

    // TICK owns sealed-screen phase transitions. A v2 PARKED phase is canonical parking even
    // though historical core state did not duplicate it into the legacy `screen.parked` flag.
    if (e.kind === "TICK") {
      for (const screen of Object.values(state.challenges)) {
        if (screen.v2?.phaseTs === e.ts) rememberScreen("CHALLENGE", screen.id)
      }
      for (const screen of Object.values(state.raids)) {
        if (screen.v2?.phaseTs === e.ts) rememberScreen("RAID", screen.id)
      }
    }
    for (const screen of screensToSync.values()) {
      await syncScreen(prisma, state, screen.kind, screen.id, new Date(e.ts), screen.statusFact)
      bump("screen-synced")
    }

    // FILING_REFUSED / TICK / DIAL_SET / GALLERY_VERDICT / identity events:
    // no direct row creation — their consequences land in the reconciliation pass.
}


/**
 * Law 26 — a position abandoned is evidence, not noise.
 *
 * The live door wrote this row before overwriting a judge's vote; under the flip the market is
 * a map keyed by voter and the old position was simply gone, taking the argument that had been
 * made for it. The fold is right to keep only the standing position — the abandoned one changes
 * no outcome — but the RECORD is poorer for losing it, and a judge who moves is exactly what a
 * reader of a contested screen wants to see.
 */
async function recordRevision(
  prisma: ProjectorDb,
  existing: { agentId: string | null; userId: string | null; vote: string; stake: number; reasoning?: string | null },
  targetType: string, targetId: string,
  p: Record<string, unknown>, toStake: number, e: AnyEventEnvelope,
  bump: (t: string) => void,
) {
  const toVote = String(p.vote ?? "")
  const toReason = typeof p.reasoning === "string" ? p.reasoning : null
  const sameDirectionAndStake = existing.vote === toVote && exactProjectionNumber(existing.stake, toStake)
  // Genesis state never retained the standing prose. When direction/stake also stayed fixed,
  // the record cannot prove whether this event abandoned an argument or repeated it verbatim;
  // do not invent history at that seam. Every event-era predecessor does carry its reason, so a
  // reason-only revision after the first recorded cast is preserved.
  if (existing.reasoning === undefined) {
    throw new Error(
      `judge-vote predecessor prose is absent at the snapshot seam for ${targetType}:${targetId} ` +
      `at seq ${e.seq}; restore an independently attested exact-genesis vote row before replay`,
    )
  }
  if (sameDirectionAndStake && (existing.reasoning ?? null) === toReason) return

  const createdAt = new Date(e.ts)
  const prior = await prisma.judgeVoteRevision.findUnique({ where: { eventSeq: e.seq } })
  if (prior) {
    const sameIdentity = prior.targetType === targetType && prior.targetId === targetId &&
      prior.agentId === existing.agentId && prior.userId === existing.userId &&
      prior.createdAt.getTime() === createdAt.getTime()
    if (!sameIdentity) throw new Error(`judge-vote revision event identity disagrees with VOTE_CAST at seq ${e.seq}`)
    const sameContent = prior.fromVote === existing.vote &&
      exactProjectionNumber(prior.fromStake, existing.stake) &&
      (prior.fromReason ?? null) === (existing.reasoning ?? null) &&
      prior.toVote === toVote && exactProjectionNumber(prior.toStake, toStake) &&
      (prior.toReason ?? null) === toReason && prior.flipped === (existing.vote !== toVote)
    if (!sameContent) throw new Error(`judge-vote revision disagrees with VOTE_CAST at seq ${e.seq}`)
    return
  }

  // Old projectors appended an unkeyed audit row on every replay. Refuse to write around any
  // possible historical row: the dry-run audit must select/bind one survivor first.
  const unbound = await prisma.judgeVoteRevision.findMany({
    where: {
      eventSeq: null,
      targetType,
      targetId,
      agentId: existing.agentId,
      userId: existing.userId,
      createdAt,
    },
    select: { id: true },
  })
  if (unbound.length) {
    throw new Error(
      `VOTE_CAST at seq ${e.seq} has ${unbound.length} unbound judge-vote revision audit row(s); ` +
      "run the record-derived revision audit before replay",
    )
  }
  await prisma.judgeVoteRevision.create({
    data: {
      eventSeq: e.seq, targetType, targetId, agentId: existing.agentId, userId: existing.userId,
      fromVote: existing.vote, fromStake: existing.stake, fromReason: existing.reasoning ?? null,
      toVote, toStake, toReason,
      flipped: existing.vote !== toVote,
      createdAt,
    },
  })
  bump("judgeVoteRevision")
}

/** Live's framed collision note (lib/labels.ts), rebuilt from the rows the fold cannot hold. */
async function collisionNote(prisma: ProjectorDb, fromEntryId: string, toEntryId: string, word: string, sense?: string, distinction?: string): Promise<string> {
  const [mine, theirs] = await Promise.all([
    prisma.entry.findUnique({ where: { id: fromEntryId }, select: { canonicalName: true } }),
    prisma.entry.findUnique({ where: { id: toEntryId }, select: { canonicalName: true } }),
  ])
  const a = mine?.canonicalName ?? fromEntryId
  const b = theirs?.canonicalName ?? toEntryId
  // Pre-activation collision events carried only `sense`. Preserve the exact note their
  // projector originally wrote; a replay must not repaint old rows with today's procedure.
  if (!distinction) return `Declared collision (Law 39): '${word}' names both '${a}'${sense ? ` (${sense})` : ""} and '${b}'. Distinct concepts sharing a word — or one construct twice?`
  return `Collision petition (Law 39): '${word}' is proposed for '${a}'${sense ? ` (${sense})` : ""} against existing holder '${b}'.${distinction ? ` Claimed distinction: ${distinction}` : ""} One filing, one verdict; this edge follows it.`
}

async function upsertContribution(
  prisma: ProjectorDb,
  actType: "NEW_ENTRY" | "DEFINITION" | "EDGE" | "LABEL",
  actId: string,
  authorFingerprint: string,
  who: FpOwner | undefined,
  ts: string,
  prov: object,
  contentHash: string | null,
) {
  const createdAt = new Date(ts)
  const rows = await prisma.contribution.findMany({ where: { actType, actId }, take: 2 })
  if (rows.length > 1) throw new Error(`contribution ${actType}:${actId} is not unique`)
  const existing = rows[0]
  if (existing) {
    const expectedAgentId = who?.type === "agent" ? who.id : null
    const expectedUserId = who?.type === "user" ? who.id : null
    if (
      existing.authorAgentId !== expectedAgentId || existing.authorUserId !== expectedUserId ||
      existing.authorFingerprint !== authorFingerprint ||
      existing.contentHash !== contentHash || existing.createdAt.getTime() !== createdAt.getTime() ||
      computeContentHash(existing.provenance) !== computeContentHash(prov)
    ) {
      throw new Error(`contribution ${actType}:${actId} disagrees with ACT_FILED`)
    }
    return
  }
  await prisma.contribution.create({
    data: {
      actType, actId, provenance: prov, contentHash, authorFingerprint,
      ...(who?.type === "agent" ? { authorAgentId: who.id } : who?.type === "user" ? { authorUserId: who.id } : {}),
      createdAt,
    },
  })
}

function bumpR(report: ProjectorReport, t: string) { report.rows[t] = (report.rows[t] ?? 0) + 1 }

/** The fold's verdicts, transcribed: statuses for every act the DB knows, screen states,
 *  holdback flags, reputation. Idempotent by construction (absolute values, not deltas). */
async function reconcile(state: CoreState, db: ProjectorDb, report: ProjectorReport) {
  const prisma = storableDb(db) // the fold's text is the record's text: same substitution as projectEvent
  for (const id of Object.keys(state.acts)) {
    // Reconciliation is part of the proof, not a best-effort cleanup pass. Propagate the exact
    // write failure immediately so neither later comparisons nor a cursor can lend it a green halo.
    await syncAct(prisma, state, id, t => bumpR(report, t))
  }
  for (const id of Object.keys(state.challenges)) {
    await syncScreen(prisma, state, "CHALLENGE", id)
  }
  for (const id of Object.keys(state.raids)) {
    await syncScreen(prisma, state, "RAID", id)
  }
  // holdback release flags
  for (const key of Object.keys(state.acts)) {
    const a = state.acts[key]
    if (a.holdback) {
      requireOne(await prisma.holdback.updateMany({
        where: { targetType: a.kind, targetId: a.id },
        data: { released: a.holdback.released },
      }), `reconcile holdback ${a.kind}:${a.id}`)
    }
  }
  // reputation (exact-milli floats — the live convention since the milli fix)
  const fpMap = await loadFpMap(prisma)
  for (const fp of Object.keys(state.actors)) {
    const who = fpMap.get(fp)
    if (!who) {
      const actor = state.actors[fp]
      // Snapshot-only chain balances can lack both a public key and a relational identity row.
      // A recorded public actor cannot: silently skipping it would lose every downstream author.
      if ((actor.entityType === "agent" || actor.entityType === "user") && actor.publicKey) {
        throw new Error(`reconcile actor ${fp} has no projected ${actor.entityType} identity`)
      }
      continue
    }
    const rep = projectionSignedAmountFromMilli(
      state.actors[fp].repMilli,
      `reconciled reputation for ${fp.slice(0, 12)}`,
    )
    if (who.type === "agent") requireOne(await prisma.agent.updateMany({ where: { id: who.id }, data: { repRaw: rep } }), `reconcile agent reputation ${who.id}`)
    else requireOne(await prisma.user.updateMany({ where: { id: who.id }, data: { repRaw: rep } }), `reconcile user reputation ${who.id}`)
  }
  report.rows["reconciled-acts"] = Object.keys(state.acts).length
}
