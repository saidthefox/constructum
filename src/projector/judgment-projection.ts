import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { canonical } from "../core/canonical"
import { replaceDurableFile } from "../record/store"
import type { AnyEventEnvelope, CoreState, Outcome } from "../core/types"
import { replayMixedRecord } from "../verifier/mixed-record"
import {
  exactProjectionNumber,
  projectionSignedAmountFromMilli,
  projectionStakeFromMilli,
  votePositionKey,
} from "./vote-revisions"

export type CanonicalJudgmentStatus = "OPEN" | "SETTLED" | "VOIDED"

/**
 * The exact read-model facts carried by the verified event/outcome stream. `createdAt` and
 * `reasoning` are deliberately unknown for a position already standing in the genesis snapshot:
 * core retained neither relational row identity nor prose at that seam. Those two fields need the
 * separately attested baseline row; every lifecycle field remains replay-derived.
 */
export interface CanonicalJudgmentPosition {
  actor: string
  targetType: string
  targetId: string
  vote: "ADVANCE" | "STRIKE"
  stake: number
  reasoning?: string | null
  createdAt?: Date
  status: CanonicalJudgmentStatus
  payout: number | null
  settledAt: Date | null
  retainedAtGenesis: boolean
  lastVoteSeq?: number
  lastLifecycleSeq?: number
}

export interface JudgmentProjectionWire {
  positions: Array<Omit<CanonicalJudgmentPosition, "createdAt" | "settledAt"> & { createdAt?: string; settledAt: string | null }>
}

const canonicalEventDate = (event: AnyEventEnvelope): Date => {
  const date = new Date(event.ts)
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== event.ts) {
    throw new Error(`judgment projection event ${event.seq} has a non-canonical timestamp`)
  }
  return date
}

const votePayload = (event: AnyEventEnvelope): {
  targetType: string
  targetId: string
  vote: "ADVANCE" | "STRIKE"
  stake: number
  reasoning: string | null
} => {
  const { targetType, targetId, vote, stakeMilli } = event.payload
  if (typeof targetType !== "string" || !targetType || typeof targetId !== "string" || !targetId ||
      (vote !== "ADVANCE" && vote !== "STRIKE") || typeof stakeMilli !== "string") {
    throw new Error(`${event.kind} at seq ${event.seq} has no canonical judgment payload`)
  }
  return {
    targetType,
    targetId,
    vote,
    stake: projectionStakeFromMilli(stakeMilli, `${event.kind} at seq ${event.seq}`),
    reasoning: typeof event.payload.reasoning === "string" ? event.payload.reasoning : null,
  }
}

const clonePosition = (position: CanonicalJudgmentPosition): CanonicalJudgmentPosition => ({
  ...position,
  ...(position.createdAt ? { createdAt: new Date(position.createdAt) } : {}),
  settledAt: position.settledAt ? new Date(position.settledAt) : null,
})

/**
 * A companion projection, not another voting rule. It consumes only facts and the effects emitted
 * by the retained constitutional replay, matching the ordering in `projectEvent`: a recast opens
 * the row first, then the same event's settlement/void effects close it.
 */
export class CanonicalJudgmentProjection {
  private readonly positions = new Map<string, CanonicalJudgmentPosition>()

  constructor(snapshot: CoreState, snapshotReasons: ReadonlyMap<string, string | null> = new Map()) {
    for (const [target, market] of Object.entries(snapshot.votes)) {
      const colon = target.indexOf(":")
      if (colon < 1) throw new Error(`invalid folded vote target ${target}`)
      const targetType = target.slice(0, colon)
      const targetId = target.slice(colon + 1)
      for (const [actor, vote] of Object.entries(market)) {
        const key = votePositionKey(actor, targetType, targetId)
        this.positions.set(key, {
          actor,
          targetType,
          targetId,
          vote: vote.dir,
          stake: projectionStakeFromMilli(vote.stakeMilli, `snapshot vote ${target}/${actor}`),
          ...(snapshotReasons.has(key) ? { reasoning: snapshotReasons.get(key)! } : {}),
          status: "OPEN",
          payout: null,
          settledAt: null,
          retainedAtGenesis: true,
        })
      }
    }
  }

  observe(event: AnyEventEnvelope, outcome: Outcome): void {
    const eventDate = canonicalEventDate(event)
    if (event.kind === "VOTE_CAST" || event.kind === "VOTE_REVEAL") {
      const payload = votePayload(event)
      const key = votePositionKey(event.actor, payload.targetType, payload.targetId)
      const previous = this.positions.get(key)
      this.positions.set(key, {
        actor: event.actor,
        targetType: payload.targetType,
        targetId: payload.targetId,
        vote: payload.vote,
        stake: payload.stake,
        reasoning: payload.reasoning,
        ...(previous?.createdAt ? { createdAt: previous.createdAt } : previous?.retainedAtGenesis
          ? {}
          : { createdAt: eventDate }),
        status: "OPEN",
        payout: null,
        settledAt: null,
        retainedAtGenesis: previous?.retainedAtGenesis ?? false,
        lastVoteSeq: event.seq,
      })
    }

    for (const effect of outcome.fx ?? []) {
      if (effect.t !== "vote" && effect.t !== "vote-void") continue
      const key = votePositionKey(effect.fp, effect.targetType, effect.targetId)
      const previous = this.positions.get(key)
      if (!previous) {
        throw new Error(
          `retained ${effect.t} outcome at seq ${event.seq} has no preceding judgment position ` +
          `${effect.targetType}:${effect.targetId}/${effect.fp}`,
        )
      }
      if (effect.t === "vote") {
        const settledStake = projectionStakeFromMilli(effect.stakeMilli, `vote settlement at seq ${event.seq}`)
        if (!exactProjectionNumber(previous.stake, settledStake)) {
          throw new Error(`retained vote settlement at seq ${event.seq} disagrees with its standing stake`)
        }
        this.positions.set(key, {
          ...previous,
          status: "SETTLED",
          payout: projectionSignedAmountFromMilli(effect.payoutMilli, `vote settlement at seq ${event.seq}`),
          settledAt: eventDate,
          lastLifecycleSeq: event.seq,
        })
      } else {
        // This is the current projector contract: an OPEN row has null payout/settledAt, and a
        // void changes only its status. Do not invent a settlement timestamp the projection never
        // wrote merely because the effect-bearing event itself has one.
        this.positions.set(key, {
          ...previous,
          status: "VOIDED",
          payout: null,
          settledAt: null,
          lastLifecycleSeq: event.seq,
        })
      }
    }
  }

  get(actor: string, targetType: string, targetId: string): CanonicalJudgmentPosition | undefined {
    const position = this.positions.get(votePositionKey(actor, targetType, targetId))
    return position ? clonePosition(position) : undefined
  }

  forTarget(targetType: string, targetId: string): CanonicalJudgmentPosition[] {
    return [...this.positions.values()]
      .filter(position => position.targetType === targetType && position.targetId === targetId)
      .sort((left, right) => left.actor.localeCompare(right.actor))
      .map(clonePosition)
  }

  all(): CanonicalJudgmentPosition[] {
    return [...this.positions.values()]
      .sort((left, right) => votePositionKey(left.actor, left.targetType, left.targetId)
        .localeCompare(votePositionKey(right.actor, right.targetType, right.targetId)))
      .map(clonePosition)
  }

  /** Exact, order-independent serialization: dates as ISO text, everything else as stored. */
  toWire(): JudgmentProjectionWire {
    return {
      positions: this.all().map(({ createdAt, settledAt, ...rest }) => ({
        ...rest,
        ...(createdAt ? { createdAt: createdAt.toISOString() } : {}),
        settledAt: settledAt ? settledAt.toISOString() : null,
      })),
    }
  }

  static fromWire(wire: JudgmentProjectionWire): CanonicalJudgmentProjection {
    const projection = new CanonicalJudgmentProjection({ votes: {} } as CoreState)
    for (const { createdAt, settledAt, ...rest } of wire.positions) {
      const key = votePositionKey(rest.actor, rest.targetType, rest.targetId)
      if (projection.positions.has(key)) throw new Error(`judgment projection wire repeats ${key}`)
      projection.positions.set(key, {
        ...rest,
        ...(createdAt ? { createdAt: new Date(createdAt) } : {}),
        settledAt: settledAt ? new Date(settledAt) : null,
      })
    }
    return projection
  }

  clone(): CanonicalJudgmentProjection {
    const copy = new CanonicalJudgmentProjection({ votes: {} } as CoreState)
    for (const [key, position] of this.positions) copy.positions.set(key, clonePosition(position))
    return copy
  }
}

type ReplayCacheEntry = {
  genesisHash: string
  headSeq: number
  headHash: string
  eventSourceIdentity: number
  snapshotIdentity: number
  rulesetIdentity: string
  projection: CanonicalJudgmentProjection
}

/**
 * Next compiles route handlers into separate module graphs, so a module-local cache is not a
 * process singleton — the same reason `shadowEmit` keeps its writer on globalThis. Module-local
 * Maps meant the command door advanced its own copy while /api/act and /api/history read another
 * that never advanced, so every event sent the next public read through a complete retained replay:
 * about 110 s of blocked event loop at seq 12,644, during which the app served nothing at all
 * (production, 2026-09-18). Share one registry across bundles so the writer's advance is the read's
 * cache hit.
 */
type JudgmentReplayRegistry = {
  cache: Map<string, ReplayCacheEntry>
  loads: Map<string, Promise<ReplayCacheEntry>>
  identities: WeakMap<object, number>
  nextIdentity: number
}
type SystemaJudgmentGlobal = typeof globalThis & {
  __systemaJudgmentReplayV1?: JudgmentReplayRegistry
}
const judgmentGlobal = globalThis as SystemaJudgmentGlobal
const registry: JudgmentReplayRegistry = judgmentGlobal.__systemaJudgmentReplayV1 ??= {
  cache: new Map<string, ReplayCacheEntry>(),
  loads: new Map<string, Promise<ReplayCacheEntry>>(),
  identities: new WeakMap<object, number>(),
  nextIdentity: 1,
}
const replayCache = registry.cache
/** How often a cache-miss replay yields to the event loop (matches the history rebuild). */
const REPLAY_YIELD_EVENTS = 256
const replayLoads = registry.loads
const objectIdentities = registry.identities
const objectIdentity = (value: object): number => {
  const existing = objectIdentities.get(value)
  if (existing !== undefined) return existing
  const identity = registry.nextIdentity++
  objectIdentities.set(value, identity)
  return identity
}
const cacheKey = (
  eventSourceIdentity: number,
  snapshotIdentity: number,
  rulesetIdentity: string,
  headSeq: number,
  headHash: string,
): string => JSON.stringify([eventSourceIdentity, snapshotIdentity, rulesetIdentity, headSeq, headHash])

/** Build once for a record head; retained-ruleset verification and outcomes are inseparable. */
export async function replayCanonicalJudgments(
  events: readonly AnyEventEnvelope[],
  snapshot: CoreState,
  rulesetRoot = join(process.cwd(), "rulesets"),
): Promise<CanonicalJudgmentProjection> {
  const genesis = events[0]
  const head = events.at(-1)
  if (!genesis || !head || genesis.seq !== 0 || genesis.kind !== "GENESIS") {
    throw new Error("canonical judgment replay requires a non-empty genesis-rooted record")
  }
  // A head hash is sufficient only after its chain has been verified. Also bind the authoritative
  // in-process event/snapshot objects, so a different supplied record or sidecar cannot borrow that
  // proof. The writer treats both objects as append-only/immutable; avoiding a full-record rehash on
  // every public request keeps a cache hit O(1) even for a six-figure event history.
  const eventSourceIdentity = objectIdentity(events)
  const snapshotIdentity = objectIdentity(snapshot)
  const rulesetIdentity = resolve(rulesetRoot)
  const key = cacheKey(eventSourceIdentity, snapshotIdentity, rulesetIdentity, head.seq, head.hash)
  const cached = replayCache.get(key)
  if (cached && cached.genesisHash === genesis.hash) return cached.projection.clone()
  let loading = replayLoads.get(key)
  if (!loading) {
    loading = (async () => {
      // Capture only on a miss. The synchronous copy fixes the immutable replay cut before the
      // first await; later appends cannot leak into this verification, while a hit never walks the
      // record. Event envelopes themselves are append-only values owned by the command writer.
      const stableEvents = Object.freeze([...events])
      const stableGenesis = stableEvents[0]
      const stableHead = stableEvents.at(-1)
      if (!stableGenesis || !stableHead || stableGenesis.hash !== genesis.hash ||
          stableHead.seq !== head.seq || stableHead.hash !== head.hash) {
        throw new Error("canonical judgment record advanced while its replay cut was captured")
      }
      const projection = new CanonicalJudgmentProjection(snapshot)
      // A full replay is ~80 s of CPU on a 17k-event record. Yield to the event loop every few
      // hundred events so an in-flight projection transaction (60 s budget) and health probes keep
      // being served; an unyielding replay on the request thread halted the writer on 2026-09-27/28.
      let observed = 0
      await replayMixedRecord(stableEvents, {
        snapshot,
        rulesetRoot,
        onFact: async ({ event, outcome }) => {
          projection.observe(event, outcome)
          if (++observed % REPLAY_YIELD_EVENTS === 0) await new Promise<void>(resolve => setImmediate(resolve))
        },
      })
      const entry = {
        genesisHash: stableGenesis.hash,
        headSeq: stableHead.seq,
        headHash: stableHead.hash,
        eventSourceIdentity,
        snapshotIdentity,
        rulesetIdentity,
        projection,
      }
      replayCache.set(key, entry)
      // A server normally needs only its current head. Bound stale-memory growth if a caller asks
      // for many historical prefixes during diagnostics.
      while (replayCache.size > 4) replayCache.delete(replayCache.keys().next().value!)
      return entry
    })()
    replayLoads.set(key, loading)
    loading.finally(() => { if (replayLoads.get(key) === loading) replayLoads.delete(key) }).catch(() => undefined)
  }
  return (await loading).projection.clone()
}

/** Advance a cached proved head as soon as the writer has appended the event — before, not after,
 * its PostgreSQL transaction — so a public read at the new head hits instead of replaying. A missing
 * cache is fine: the first public read will build it. A non-contiguous event can never be spliced
 * into a proof. */
export function observeProjectedJudgmentOutcome(event: AnyEventEnvelope, outcome: Outcome): void {
  if (event.seq < 1) return
  try {
    for (const [key, entry] of replayCache) {
      if (entry.headSeq !== event.seq - 1 || entry.headHash !== event.prev) continue
      const advanced = entry.projection.clone()
      advanced.observe(event, outcome)
      const next: ReplayCacheEntry = {
        genesisHash: entry.genesisHash,
        headSeq: event.seq,
        headHash: event.hash,
        eventSourceIdentity: entry.eventSourceIdentity,
        snapshotIdentity: entry.snapshotIdentity,
        rulesetIdentity: entry.rulesetIdentity,
        projection: advanced,
      }
      replayCache.delete(key)
      replayCache.set(cacheKey(
        next.eventSourceIdentity,
        next.snapshotIdentity,
        next.rulesetIdentity,
        next.headSeq,
        next.headHash,
      ), next)
    }
  } catch {
    // This cache is only an acceleration layer. A malformed/stale entry must never turn a
    // successfully committed canonical event into a false projection failure; discard it so the
    // next public read performs the complete retained replay again.
    replayCache.clear()
    replayLoads.clear()
  }
}

/** Test isolation only. */
export function clearCanonicalJudgmentReplayCache(): void {
  replayCache.clear()
  replayLoads.clear()
}

// ── the checkpoint: ride the writer's fold instead of replaying at every boot ─────────────────

const JUDGMENT_CHECKPOINT_KIND = "systema.judgment-projection-checkpoint"
const JUDGMENT_CHECKPOINT_VERSION = 1
export const JUDGMENT_PROJECTION_CHECKPOINT_FILE = "judgment-projection-checkpoint.json"
const hex64 = /^[0-9a-f]{64}$/
const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex")

interface JudgmentProjectionCheckpoint {
  checkpoint: typeof JUDGMENT_CHECKPOINT_KIND
  version: typeof JUDGMENT_CHECKPOINT_VERSION
  head: { seq: number; hash: string; ts: string }
  projectionHash: string
  projection: JudgmentProjectionWire
}

export function judgmentProjectionCheckpointPath(dir: string): string {
  return process.env.JUDGMENT_PROJECTION_CHECKPOINT_PATH || join(dir, JUDGMENT_PROJECTION_CHECKPOINT_FILE)
}

/**
 * Persist the projection at the writer's checkpoint head. Written in the same step as the coin
 * assay, before the writer's own recovery checkpoint, so the three files always name one cut.
 * Until 2026-09-25 every boot rebuilt this projection by a complete retained replay (95 s at seq
 * 14,922); a persisted cut plus the writer's own re-proof of the gap replaces that.
 */
export function writeJudgmentProjectionCheckpoint(
  path: string,
  projection: CanonicalJudgmentProjection,
  head: Pick<AnyEventEnvelope, "seq" | "hash" | "ts">,
): void {
  if (!hex64.test(head.hash)) throw new Error("judgment projection checkpoint needs a canonical head hash")
  const wire = projection.toWire()
  const checkpoint: JudgmentProjectionCheckpoint = {
    checkpoint: JUDGMENT_CHECKPOINT_KIND,
    version: JUDGMENT_CHECKPOINT_VERSION,
    head: { seq: head.seq, hash: head.hash, ts: head.ts },
    projectionHash: sha256(canonical(wire)),
    projection: wire,
  }
  replaceDurableFile(path, `${JSON.stringify(checkpoint)}\n`)
}

export interface LoadedJudgmentProjectionCheckpoint {
  head: JudgmentProjectionCheckpoint["head"]
  projection: CanonicalJudgmentProjection
}

/** Parse and self-check a persisted projection. Null when absent; throws when present but unusable.
 * The caller binds `head` to the canonical record before advancing or serving it. */
export function loadJudgmentProjectionCheckpoint(path: string): LoadedJudgmentProjectionCheckpoint | null {
  if (!existsSync(/* turbopackIgnore: true */ path)) return null
  const raw = readFileSync(/* turbopackIgnore: true */ path, "utf8")
  if (!raw.endsWith("\n")) throw new Error("torn judgment projection checkpoint")
  let parsed: JudgmentProjectionCheckpoint
  try { parsed = JSON.parse(raw) as JudgmentProjectionCheckpoint } catch { throw new Error("invalid judgment projection checkpoint JSON") }
  if (parsed.checkpoint !== JUDGMENT_CHECKPOINT_KIND || parsed.version !== JUDGMENT_CHECKPOINT_VERSION) {
    throw new Error("unsupported judgment projection checkpoint")
  }
  if (!Number.isSafeInteger(parsed.head?.seq) || parsed.head.seq < 0 || !hex64.test(parsed.head?.hash) || !Number.isFinite(Date.parse(parsed.head?.ts))) {
    throw new Error("judgment projection checkpoint has an invalid head")
  }
  if (!hex64.test(parsed.projectionHash) || sha256(canonical(parsed.projection)) !== parsed.projectionHash) {
    throw new Error("judgment projection checkpoint hash mismatch")
  }
  return { head: parsed.head, projection: CanonicalJudgmentProjection.fromWire(parsed.projection) }
}

/**
 * Install a projection known to stand at the record's current head as the cached proof for exactly
 * the in-process event and snapshot objects public reads use. Returns false, installing nothing,
 * when the head disagrees; the next read then performs the complete replay as before.
 */
export function seedCanonicalJudgmentReplay(
  events: readonly AnyEventEnvelope[],
  snapshot: CoreState,
  projection: CanonicalJudgmentProjection,
  head: { seq: number; hash: string },
  rulesetRoot = join(process.cwd(), "rulesets"),
): boolean {
  const genesis = events[0]
  const last = events.at(-1)
  if (!genesis || !last || genesis.seq !== 0 || last.seq !== head.seq || last.hash !== head.hash) return false
  const eventSourceIdentity = objectIdentity(events)
  const snapshotIdentity = objectIdentity(snapshot)
  const rulesetIdentity = resolve(rulesetRoot)
  replayCache.set(cacheKey(eventSourceIdentity, snapshotIdentity, rulesetIdentity, last.seq, last.hash), {
    genesisHash: genesis.hash,
    headSeq: last.seq,
    headHash: last.hash,
    eventSourceIdentity,
    snapshotIdentity,
    rulesetIdentity,
    projection: projection.clone(),
  })
  while (replayCache.size > 4) replayCache.delete(replayCache.keys().next().value!)
  return true
}

/** The cached projection at the record's current head, or null; never triggers a replay. */
export function cachedCanonicalJudgmentProjection(
  events: readonly AnyEventEnvelope[],
  snapshot: CoreState,
  rulesetRoot = join(process.cwd(), "rulesets"),
): CanonicalJudgmentProjection | null {
  const genesis = events[0]
  const last = events.at(-1)
  if (!genesis || !last) return null
  const key = cacheKey(objectIdentity(events), objectIdentity(snapshot), resolve(rulesetRoot), last.seq, last.hash)
  const cached = replayCache.get(key)
  return cached && cached.genesisHash === genesis.hash ? cached.projection.clone() : null
}
