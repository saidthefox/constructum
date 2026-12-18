import { appendFileSync, existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { prisma } from "./prisma"
import { unstorableTextRefusal } from "./storableText"
import type { Contributor } from "./types"
import { ShadowWriter } from "../record/writer"
import { DurableV2Writer, type DurableV2SubmitResult, type DurableV2WriterConfig } from "../record/writer-v2"
import { realVerifier, verifyCommandV2 } from "../core/verify"
import { dialNum } from "../core/dials"
import { commandSignaturePayloadV2 } from "../core/protocol"
import { protocolForNextCommand } from "../core/activation"
import type { AnyEventEnvelope, Candidate, CommandEnvelopeV2, CoreState } from "../core/types"
import type { CoinAssayState } from "../core/coin-lots"
import { acquireWriterLease, type WriterLease } from "../record/lease"
import { stateFromJson } from "../record/codec"
import {
  DormantProtocolDoor,
  type ProtocolDoorInput,
  type ProtocolDoorResult,
} from "../command/protocol-door"
import { ensureHourlyTick } from "../command/tick-driver"
import { createRetainedExecutionResolver } from "../verifier/ruleset-resolver"
import {
  createRetainedV1CompatibilityResolver,
  v1BootstrapCommitmentFromEnv,
} from "../verifier/v1-compatibility"
import { JsonlLog } from "../record/store"
import {
  cachedCanonicalJudgmentProjection,
  judgmentProjectionCheckpointPath,
  loadJudgmentProjectionCheckpoint,
  observeProjectedJudgmentOutcome,
  seedCanonicalJudgmentReplay,
  writeJudgmentProjectionCheckpoint,
  type LoadedJudgmentProjectionCheckpoint,
} from "../projector/judgment-projection"
import {
  graphHistoryCheckpointPath,
  installGraphHistoryCheckpoint,
  loadGraphHistoryCheckpoint,
  observeGraphHistoryState,
  resetGraphHistoryIndex,
  writeGraphHistoryCheckpoint,
  type LoadedGraphHistoryCheckpoint,
} from "./graphHistoryIndex"

/**
 * AUTHORITATIVE RECORD RUNTIME — the filename and `SHADOW_*` environment names are migration
 * archaeology, not an optional dual-write mode.
 *
 * In a release runtime `SHADOW_LOG=1` and `FLIP_WRITES=1` are fail-closed boot assertions. Game
 * commands enter through `protocolSubmit`, are signed, decided under the recorded protocol era,
 * durably sequenced into events.jsonl, folded, and transactionally projected before the next
 * command is admitted. The retained v1 writer owns only the historical prefix; the durable v2
 * writer owns the record after each kingdom's one-way activation boundary. PostgreSQL is the read
 * model and control plane, never a competing game-state authority.
 *
 * The exported `shadowEmit` helper near the end of this file is a retired pre-flip compatibility
 * emitter with no authoritative route call sites. It must not be mistaken for this module's live
 * command path or reintroduced into one.
 */

const enabled = () => process.env.SHADOW_LOG === "1"

/**
 * Next compiles route handlers into separate module graphs. A module-local `writer` therefore
 * is not a process singleton: /api/attest and the command door can each own a writer and timer
 * while believing they are alone. Keep the live sequencer on globalThis, keyed by its mounted
 * record directory, so every bundle in this Node process reaches the same writer and clock.
 *
 * The disk store still performs a locked compare-and-append. This registry prevents ordinary
 * route-bundle splits; the disk guard is the final refusal if another process or an operator
 * changes the head underneath this one.
 */
type ShadowRuntime = {
  writer: ShadowWriter | null
  v2Writer: DurableV2Writer | null
  v2WriterPromise: Promise<DurableV2Writer> | null
  tickTimer: ReturnType<typeof setInterval> | null
  lease: WriterLease | null
  leasePromise: Promise<void> | null
  coinAssay: CoinAssayState | null
  /** Parsed once: snapshot sidecars are several MiB and public reads need only their exact cut. */
  genesisState: CoreState | null | undefined
}
type SystemaGlobal = typeof globalThis & {
  __systemaShadowRuntimesV1?: Map<string, ShadowRuntime>
}

const systemaGlobal = globalThis as SystemaGlobal
const runtimes = systemaGlobal.__systemaShadowRuntimesV1 ??= new Map<string, ShadowRuntime>()

function runtimeFor(dir: string): ShadowRuntime {
  let runtime = runtimes.get(dir)
  if (!runtime) {
    runtime = {
      writer: null, v2Writer: null, v2WriterPromise: null, tickTimer: null,
      lease: null, leasePromise: null, coinAssay: null, genesisState: undefined,
    }
    runtimes.set(dir, runtime)
  }
  return runtime
}

function ensureTickTimer(runtime: ShadowRuntime): void {
  runtime.tickTimer = ensureHourlyTick(
    runtime.tickTimer,
    () => commandState()?.keys.sequencer,
    (actor, id) => protocolSubmit("TICK", actor, {}, id),
  )
}

/**
 * THE DOOR'S VERIFIER, gated by SIGS_FROM_SEQ (2026-08-18).
 *
 * Signing without checking is theatre: for a day every event carried a real ed25519 signature
 * and NOTHING verified one, because the writer still ran LogSim's default stub — a function that
 * returns true. This is the check.
 *
 * It is era-aware by construction. The dial names the seq from which signatures are REQUIRED;
 * below it the writer accepts as before, because the custodial era is part of the record and
 * re-judging it under a later rule would refuse history the kingdom already lived. At and above
 * it, an event that cannot be verified under a key the log itself registered never becomes an
 * event at all.
 *
 * `state.seq + 1` is the seq this candidate would take — the sequencer assigns it after we run,
 * so the door has to look one ahead to know which era it is judging.
 */
function enforcingVerifier(stateOf: () => CoreState) {
  const real = realVerifier(stateOf)
  return (c: Candidate): boolean => {
    const st = stateOf()
    const from = dialNum(st.dials, "SIGS_FROM_SEQ")
    if (!from || st.seq + 1 < from) return true
    return real(c)
  }
}

function getWriter(): ShadowWriter {
  const dir = process.env.SHADOW_LOG_DIR || "/shadow"
  const runtime = runtimeFor(dir)
  if (enabled() && !runtime.lease) {
    throw new Error(`shadow writer lease is not held for ${dir}`)
  }
  if (enabled()) runtime.lease!.assertHeld()
  if (!runtime.writer) {
    const w: { ref?: ShadowWriter } = {}
    runtime.writer = new ShadowWriter({
      verifySig: c => enforcingVerifier(() => w.ref!.state)(c),
      dir,
      // Every accepted path — ordinary commands, TICK, external attestations and admin
      // instruments — crosses this one hook before the writer admits the next candidate.
      projectAccepted: process.env.FLIP_WRITES === "1"
        ? async (event, outcome, state) => {
            const assay = runtime.coinAssay
            if (assay) {
              const { applyCoinEffects, assertAssayBalances } = await import("../core/coin-lots")
              applyCoinEffects(assay, event, outcome.fx ?? [])
              assertAssayBalances(assay, state.actors)
            }
            // Advance the fold-side caches BEFORE the PostgreSQL transaction. The writer has already
            // appended this event to the record, so a public read arriving during the transaction sees
            // a head one past the cache; a miss there starts a full retained replay on the request
            // thread, which starved the very transaction it raced and halted the writer three times
            // (seq 16750, 16854, 16934 — 2026-09-27/28). The fold decides; the cache follows the fold.
            try {
              const { observeProjectedJudgmentOutcome } = await import("../projector/judgment-projection")
              observeProjectedJudgmentOutcome(event, outcome)
            } catch (error) {
              console.warn("judgment replay cache advance failed; next public read will rebuild", error)
            }
            const { projectEventAtomically } = await import("../projector/cursor")
            await projectEventAtomically(event, outcome, state, prisma, undefined, assay)
            // Amendment 16 Part B: a market whose reveal is open gets its kept sides revealed, after
            // this event's own transaction and outside the writer's turn.
            if (Object.values(state.sealed ?? {}).some(m => m.phase === "REVEAL" && Object.keys(m.commits).length)) {
              setTimeout(() => {
                void import("./sealedJudgment").then(m => m.scheduleSealedReveals())
                  .catch(error => console.warn("sealed reveal scheduling failed", error))
              }, 0)
            }
          }
        : undefined,
      // The clock signs too, once the sequencer holds a key (key ceremony, 2026-08-18).
      signer: async c => {
        try {
          const { sigPayload } = await import("../core/sequencer")
          const { signPayload } = await import("./chain")
          const k = await prisma.chainKey.findFirst({ where: { fingerprint: c.actor }, select: { privateKey: true } })
          if (!k?.privateKey) return "seq"
          return signPayload(k.privateKey, sigPayload(c as never))
        } catch { return "seq" }
      },
      genesis: {
        // placeholder role fps for shadow — real keys arrive with the genesis ceremony (Phase 3)
        keys: { court: "shadow:court", governance: "shadow:governance", sequencer: "shadow:sequencer" },
        dials: { A7_ACTIVE: process.env.AMENDMENT_7_ACTIVE === "1" }, // mirror the live rules
      },
    })
    w.ref = runtime.writer
    // TTLs, nudge returns and maturation fold on clock events. Clock ownership is independent
    // of this legacy writer; installV2Writer repeats this idempotent call for checkpoint recovery.
    ensureTickTimer(runtime)
  }
  return runtime.writer
}

function genesisSnapshot(dir: string, writer: { events: readonly AnyEventEnvelope[] }): CoreState | undefined {
  const runtime = runtimeFor(dir)
  if (runtime.genesisState !== undefined) return runtime.genesisState ?? undefined
  if (typeof writer.events[0]?.payload.stateHash !== "string") {
    runtime.genesisState = null
    return undefined
  }
  const path = join(/* turbopackIgnore: true */ dir, "genesis-state.json")
  if (!existsSync(/* turbopackIgnore: true */ path)) throw new Error("snapshot genesis sidecar is absent")
  runtime.genesisState = stateFromJson(readFileSync(/* turbopackIgnore: true */ path, "utf8"))
  return runtime.genesisState
}

function v2WriterConfig(
  dir: string,
  v1?: ShadowWriter,
  recoverAccepted?: DurableV2WriterConfig["recoverAccepted"],
  recoveryCheckpoint?: Pick<DurableV2WriterConfig, "beforeRecoveryCheckpoint" | "recoveryCheckpointMaxSeq">,
): DurableV2WriterConfig {
  const rulesetRoot = join(process.cwd(), "rulesets")
  const bootstrap = v1BootstrapCommitmentFromEnv(process.env)
  return {
    dir,
    resolveRuleset: createRetainedExecutionResolver(rulesetRoot),
    resolveV1Execution: createRetainedV1CompatibilityResolver(
      rulesetRoot,
      bootstrap ? [bootstrap] : [],
    ),
    verifyCommand: (command, state) => verifyCommandV2(state, command),
    ...(v1 ? { snapshot: genesisSnapshot(dir, v1) } : {}),
    ...(recoverAccepted ? { recoverAccepted } : {}),
    ...recoveryCheckpoint,
    projectAccepted: process.env.FLIP_WRITES === "1"
      ? async (event, outcome, state) => {
          const runtime = runtimeFor(dir)
          const assay = runtime.coinAssay
          if (assay) {
            const { applyCoinEffects, assertAssayBalances } = await import("../core/coin-lots")
            applyCoinEffects(assay, event, outcome.fx ?? [])
            assertAssayBalances(assay, state.actors)
          }
          // Fold-side caches advance BEFORE the PostgreSQL transaction (see the v1 hook above for the
          // race this closes). Both are derived from the fold alone; if the transaction fails the
          // writer halts and the next boot re-seeds them from their checkpoints.
          try {
            observeProjectedJudgmentOutcome(event, outcome)
          } catch (error) {
            console.warn("judgment replay cache advance failed; next public read will rebuild", error)
          }
          try {
            observeGraphHistoryState(state)
          } catch (error) {
            console.warn("graph history cut capture failed; the daily self-check will rebuild", error)
          }
          const { projectEventAtomically } = await import("../projector/cursor")
          await projectEventAtomically(event, outcome, state, prisma, undefined, assay)
        }
      : undefined,
    recoveryCheckpointInterval: recoveryCheckpointInterval(),
  }
}

/** Every 500 receipts, about a day of the fleet's play: the next boot then re-proves at most that
 * much instead of everything since the previous restart (the default was 10,000). */
function recoveryCheckpointInterval(): number {
  const raw = process.env.SYSTEMA_RECOVERY_CHECKPOINT_INTERVAL
  if (raw === undefined || raw === "") return 500
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("SYSTEMA_RECOVERY_CHECKPOINT_INTERVAL must be a nonnegative safe integer")
  return value
}

/**
 * Persist the two fold-riding projections at the record's current head. Called before the writer's
 * own recovery checkpoint and once at the end of boot, so a restart finds all three files naming
 * one cut. A projection that is not at the head (no cache yet) is skipped, never written stale.
 */
export function persistDerivedCheckpoints(dir: string, head: Pick<AnyEventEnvelope, "seq" | "hash" | "ts">): void {
  const runtime = runtimeFor(dir)
  const events = runtime.v2Writer?.events
  if (!events?.length || events.at(-1)!.seq !== head.seq) return
  try {
    const snapshot = genesisSnapshot(dir, { events })
    const projection = snapshot ? cachedCanonicalJudgmentProjection(events, snapshot) : null
    if (projection) writeJudgmentProjectionCheckpoint(judgmentProjectionCheckpointPath(dir), projection, head)
  } catch (error) {
    console.warn("judgment projection checkpoint not written; the next boot replays it", error)
  }
  try {
    writeGraphHistoryCheckpoint(graphHistoryCheckpointPath(dir), head)
  } catch (error) {
    console.warn("graph history checkpoint not written; the next boot rebuilds it", error)
  }
}

async function installV2Writer(runtime: ShadowRuntime, opening: Promise<DurableV2Writer>): Promise<DurableV2Writer> {
  runtime.v2WriterPromise = opening
  try {
    runtime.v2Writer = await opening
    ensureTickTimer(runtime)
    return runtime.v2Writer
  } finally {
    runtime.v2WriterPromise = null
  }
}

/** Open the v2 half only after the record itself says it is active. The v1 writer remains as a
 * read-only historical fold and independently refuses any candidate at the boundary. */
async function getV2Writer(): Promise<DurableV2Writer> {
  const dir = process.env.SHADOW_LOG_DIR || "/shadow"
  const runtime = runtimeFor(dir)
  if (!runtime.lease) throw new Error(`shadow writer lease is not held for ${dir}`)
  runtime.lease.assertHeld()
  if (runtime.v2Writer) return runtime.v2Writer
  if (runtime.v2WriterPromise) return runtime.v2WriterPromise
  const v1 = getWriter()
  // A boundary v1 fact is durable before its projector finishes. Do not let the independent v2
  // queue race that projection and mistake the intentionally one-behind cursor for a gap.
  await v1.whenIdle()
  if (runtime.v2Writer) return runtime.v2Writer // another route completed the same handoff
  if (runtime.v2WriterPromise) return runtime.v2WriterPromise
  if (protocolForNextCommand(v1.state) !== 2) throw new Error("protocol v2 is not active at the next sequence")
  // The v1 writer's state decides only that the one-way boundary has arrived. Durable recovery
  // independently executes the exact content-addressed v1 profile; it never adopts mutable
  // current-source history merely because that fold is already in memory.
  return installV2Writer(runtime, DurableV2Writer.open(v2WriterConfig(dir, v1)))
}

/** Mixed-record restart: the durable activation checkpoint replaces the historical v1 writer.
 * `DurableV2Writer.open` still wire-verifies the whole record and re-proves every v2 receipt. */
async function recoverV2WriterFromCheckpoint(): Promise<DurableV2Writer> {
  const dir = process.env.SHADOW_LOG_DIR || "/shadow"
  const runtime = runtimeFor(dir)
  if (!runtime.lease) throw new Error(`shadow writer lease is not held for ${dir}`)
  runtime.lease.assertHeld()
  if (runtime.v2Writer) return runtime.v2Writer
  if (runtime.v2WriterPromise) return runtime.v2WriterPromise
  const assayModule = await import("../projector/coin-assay")
  const projector = await import("../projector/cursor")
  const recovery = assayModule.loadCoinAssayCheckpoint(dir)
  if (recovery) {
    // The checkpoint checksum authenticates only itself. Rebuild its complete prefix before its
    // lots can influence suffix recovery or any PostgreSQL projection.
    const checkpointEvents = new JsonlLog<AnyEventEnvelope>(join(dir, "events.jsonl")).load()
    await assayModule.proveCoinAssayCheckpoint(
      recovery,
      checkpointEvents,
      genesisSnapshot(dir, { events: checkpointEvents }),
      join(process.cwd(), "rulesets"),
    )
  }
  const recoveryCursor = await projector.projectionPosition(prisma)
  runtime.coinAssay = recovery?.assay ?? null
  let recoveredProjectionSeq = recoveryCursor?.seq ?? -1

  // The two fold-riding projections persist beside the assay. Each joins the record only if its
  // head is a canonical event and recovery walks contiguously from there; a gap or a hash mismatch
  // discards it, and the boot then replays that projection as before. They are caches with the
  // trust of the writer's own recovery checkpoint, never proofs.
  let judgment: LoadedJudgmentProjectionCheckpoint | null = null
  try {
    judgment = loadJudgmentProjectionCheckpoint(judgmentProjectionCheckpointPath(dir))
  } catch (error) {
    console.warn("judgment projection checkpoint unusable; the projection will be replayed", error)
  }
  let judgmentNext = judgment ? judgment.head.seq + 1 : -1
  let history: LoadedGraphHistoryCheckpoint | null = null
  try {
    history = loadGraphHistoryCheckpoint(graphHistoryCheckpointPath(dir))
  } catch (error) {
    console.warn("graph history checkpoint unusable; the cuts will be rebuilt", error)
  }
  let historyNext = history ? history.head.seq + 1 : -1
  if (history) installGraphHistoryCheckpoint(history)

  const coupledHeads = [recovery?.head.seq, recoveryCursor?.seq, judgment?.head.seq, history?.head.seq]
    .filter((seq): seq is number => seq !== undefined)
  const opening = DurableV2Writer.open(v2WriterConfig(
    dir,
    undefined,
    async (event, outcome, state) => {
      if (recovery) assayModule.recoverCoinAssayEvent(recovery, event, outcome, state)
      if (event.seq > recoveredProjectionSeq) {
        await projector.projectEventAtomically(event, outcome, state, prisma, undefined, runtime.coinAssay)
        recoveredProjectionSeq = event.seq
      }
      if (judgment) {
        if (event.seq === judgmentNext) { judgment.projection.observe(event, outcome); judgmentNext++ }
        else if (event.seq > judgmentNext) { judgment = null }
      }
      if (history) {
        if (event.seq === historyNext) { observeGraphHistoryState(state); historyNext++ }
        else if (event.seq > historyNext) { history = null; resetGraphHistoryIndex() }
      }
    },
    {
      ...(coupledHeads.length ? { recoveryCheckpointMaxSeq: Math.min(...coupledHeads) } : {}),
      beforeRecoveryCheckpoint: (_state, head) => {
        const assay = runtime.coinAssay
        if (assay) {
          const path = process.env.COIN_ASSAY_CHECKPOINT_PATH || join(dir, "coin-assay-checkpoint.json")
          assayModule.writeCoinAssayCheckpoint(path, assay, head)
        }
        persistDerivedCheckpoints(dir, head)
      },
    },
  )).then(async writer => {
    if (recovery) assayModule.finishCoinAssayRecovery(recovery, writer.events, writer.state)
    const head = writer.events.at(-1)!
    const snapshot = genesisSnapshot(dir, writer)
    if (judgment) {
      const joined = judgmentNext === head.seq + 1 && writer.events[judgment.head.seq]?.hash === judgment.head.hash && !!snapshot &&
        seedCanonicalJudgmentReplay(writer.events, snapshot, judgment.projection, head)
      if (joined) console.log(`judgment projection: seeded from its checkpoint at seq ${judgment.head.seq}, ridden to ${head.seq}`)
      else console.warn("judgment projection checkpoint did not join the record; the projection will be replayed")
    }
    if (history) {
      if (historyNext === head.seq + 1 && writer.events[history.head.seq]?.hash === history.head.hash) {
        console.log(`graph history: seeded from its checkpoint at seq ${history.head.seq}, ridden to ${head.seq}`)
      } else {
        resetGraphHistoryIndex()
        console.warn("graph history checkpoint did not join the record; the cuts will be rebuilt")
      }
    }
    return writer
  })
  return installV2Writer(runtime, opening)
}

/** Boot's last step: write both fold-riding projections at the current head. */
export function persistDerivedCheckpointsAtHead(): void {
  if (process.env.FLIP_WRITES !== "1" || !enabled()) return
  const dir = process.env.SHADOW_LOG_DIR || "/shadow"
  const head = runtimeFor(dir).v2Writer?.events.at(-1)
  if (head) persistDerivedCheckpoints(dir, head)
}

/** The authoritative fold state across the one-way writer handoff. */
export function commandState(): CoreState | null {
  if (process.env.FLIP_WRITES !== "1" || !enabled()) return null
  return activeState()
}

function activeState(): CoreState {
  const dir = process.env.SHADOW_LOG_DIR || "/shadow"
  const runtime = runtimeFor(dir)
  if (!runtime.lease) throw new Error(`shadow writer lease is not held for ${dir}`)
  runtime.lease.assertHeld()
  return runtime.v2Writer?.state ?? getWriter().state
}

/** Fold the production record during server registration, before readiness is announced. A
 * malformed ledger must make the deployment fail closed at boot, not wait for the first person
 * to discover it through a write route. */
export async function assertFlipWriterReady(): Promise<void> {
  try {
    // The event log is no longer an experiment in a production server. Allowing either flag to
    // fall away would silently resurrect the imperative Postgres/archived-chain branches still
    // kept for tests and historical reconstruction. Production therefore has one bootable mode:
    // record on, command door on. Recovery is forward catch-up or a stopped snapshot restore,
    // never a live switch back to two authorities.
    if (process.env.NODE_ENV === "production" && (!enabled() || process.env.FLIP_WRITES !== "1")) {
      throw new Error("legacy game-state writes are retired: production requires SHADOW_LOG=1 and FLIP_WRITES=1")
    }
    if (!enabled()) return
    const dir = process.env.SHADOW_LOG_DIR || "/shadow"
    const runtime = runtimeFor(dir)
    if (!runtime.lease && !runtime.leasePromise) {
      runtime.leasePromise = acquireWriterLease(dir, err => {
        console.error("shadow: writer lease lost — failing closed", err)
        process.exit(1)
      }).then(lease => { runtime.lease = lease }).finally(() => { runtime.leasePromise = null })
    }
    await runtime.leasePromise
    runtime.lease?.assertHeld()
    if (process.env.FLIP_WRITES !== "1") return // non-production shadow/replay development only
    const bootStarted = Date.now()
    const phases: string[] = []
    const phase = (name: string, since: number) => { phases.push(`${name} ${Date.now() - since} ms`); return Date.now() }
    let since = bootStarted
    const writer = DurableV2Writer.hasV1HandoffCheckpoint(dir)
      ? await recoverV2WriterFromCheckpoint()
      : (() => {
          const legacyWriter = getWriter()
          return protocolForNextCommand(legacyWriter.state) === 2 ? getV2Writer() : legacyWriter
        })()
    const readyWriter = await writer
    since = phase("writer recovery", since)
    if (readyWriter.halted) throw new Error(`shadow writer is halted: ${readyWriter.halted}`)
    const [{ catchUpProjection, projectionPosition, ingotManifestProfilesForRecord }, { rebuildCoinAssay }] = await Promise.all([
      import("../projector/cursor"),
      import("../projector/coin-assay"),
    ])
    const head = readyWriter.events[readyWriter.events.length - 1]
    const position = await projectionPosition(prisma)
    // ShadowWriter construction immediately above has already refolded and proved the entire
    // record. When the cursor names that exact head, doing the same O(record) fold again proves
    // nothing new (and cost ~3 minutes on 72k-event staging). A lag or hash mismatch still takes
    // the full reconstruction path below so every missed event gets its exact state/outcome.
    const atHead = position?.seq === head.seq && position.eventHash === head.hash
    const catchUp = atHead
      ? {
          fromSeq: head.seq,
          toSeq: head.seq,
          applied: 0,
          coinAssay: runtime.coinAssay ?? await rebuildCoinAssay(readyWriter.events, genesisSnapshot(dir, readyWriter)),
          ingotManifestProfiles: ingotManifestProfilesForRecord(readyWriter.events),
        }
      : await catchUpProjection(readyWriter.events, dir, prisma)
    runtime.coinAssay = catchUp.coinAssay
    since = phase("projection catch-up", since)
    if (readyWriter instanceof DurableV2Writer) await readyWriter.checkpointRecovery()
    phase("recovery checkpoint", since)
    console.log(`boot: record proven and projected in ${Date.now() - bootStarted} ms (${phases.join(", ")})`)
    if (catchUp.applied) {
      appendFileSync(join(dir, "projection-gap-resolutions.jsonl"), JSON.stringify({
        ts: new Date().toISOString(), fromSeq: catchUp.fromSeq, toSeq: catchUp.toSeq,
        events: catchUp.applied, ingotManifestProfiles: catchUp.ingotManifestProfiles,
        reason: "startup transactional catch-up completed",
      }) + "\n")
      console.info(`projection: caught up ${catchUp.applied} event(s), ${catchUp.fromSeq} -> ${catchUp.toSeq}`)
    }
  } catch (err) {
    // Next currently logs a rejected instrumentation hook but may leave the server process alive.
    // A writer that did not prove its lease or fold must not become a listening zombie.
    console.error("shadow: boot readiness failed — exiting", err)
    process.exitCode = 1
    setImmediate(() => process.exit(1))
    throw err
  }
}

/** The actor fingerprint under which a command is signed. Authoritative routes fail closed when
 * the contributor has no bound key; a missing identity is never an accepted-but-unrecorded act. */
export async function shadowActorFp(contributor: Pick<Contributor, "type" | "id">): Promise<string | null> {
  const key = await prisma.chainKey.findUnique({
    where: { ownerType_ownerId: { ownerType: contributor.type, ownerId: contributor.id } },
    select: { fingerprint: true },
  })
  return key?.fingerprint ?? null
}

export const milli = (rep: number): string => String(Math.round(rep * 1000))

/**
 * Retired pre-flip compatibility emitter. No authoritative route calls this function; the route
 * boundary tests prevent that regression. Unlike `protocolSubmit`, its void return cannot report
 * admission or projection failure to a caller, so it is unsuitable for canonical work even though
 * retained historical signatures are real. The asynchronous chain preserves call order for old
 * non-production fixtures that still exercise it.
 */
let emitChain: Promise<unknown> = Promise.resolve()
export function shadowEmit(kind: string, actorFp: string | null, payload: Record<string, unknown>): void {
  if (!enabled()) return
  if (!actorFp) {
    console.error(`shadow: no chain fingerprint for ${kind} — emission skipped (will surface in the diff)`)
    return
  }
  emitChain = emitChain
    .then(async () => {
      const sig = await signAs(actorFp, kind, payload)
      const r = await getWriter().submit({ kind, v: 1, actor: actorFp, payload, sig })
      if (!r.accepted) console.error(`shadow: ${kind} rejected — ${r.reason}`)
    })
    .catch(err => console.error(`shadow: ${kind} failed —`, err))
}

/** The protocol-v1 command door's writer handle: same singleton and canonical log.
 *  The legacy-named FLIP_WRITES/SHADOW_LOG settings are mandatory fail-closed assertions. This
 *  returns null once the v2 writer owns the post-activation era, so no second submitter can wake. */
export function getFlipWriter(): ShadowWriter | null {
  if (process.env.FLIP_WRITES !== "1" || !enabled()) return null
  const dir = process.env.SHADOW_LOG_DIR || "/shadow"
  // This handle exists only for the v1 submit contract. Once v2 is installed, constructing the
  // retired writer would synchronously refold the whole record and expose the wrong submit API.
  if (runtimeFor(dir).v2Writer) return null
  const w = getWriter()
  return w.halted ? null : w
}

/** Read-only canonical envelopes across the one-way handoff. Ceremony retry reconciliation needs
 * history, not a legacy submit handle; do not wake the retired writer after v2 is installed. */
export function commandEvents(): readonly AnyEventEnvelope[] | null {
  if (process.env.FLIP_WRITES !== "1" || !enabled()) return null
  const dir = process.env.SHADOW_LOG_DIR || "/shadow"
  const runtime = runtimeFor(dir)
  return runtime.v2Writer?.events ?? getWriter().events
}

/** Exact boundary between retained database evidence and event-era projection. Snapshot state is
 * captured before its GENESIS envelope is emitted, so the envelope timestamp is not a substitute. */
export function commandGenesisCutTs(): string | null {
  if (process.env.FLIP_WRITES !== "1" || !enabled()) return null
  const dir = process.env.SHADOW_LOG_DIR || "/shadow"
  const runtime = runtimeFor(dir)
  const events = runtime.v2Writer?.events ?? getWriter().events
  return genesisSnapshot(dir, { events })?.ts ?? events[0]?.ts ?? null
}

/** Exact state sidecar at the record seam. Public history needs this to tell a first event-era
 * vote from a recast of a position that already existed before GENESIS. */
export function commandGenesisState(): CoreState | null {
  if (process.env.FLIP_WRITES !== "1" || !enabled()) return null
  const dir = process.env.SHADOW_LOG_DIR || "/shadow"
  const runtime = runtimeFor(dir)
  const events = runtime.v2Writer?.events ?? getWriter().events
  return genesisSnapshot(dir, { events }) ?? null
}

/** Health/status view that remains available after a projection failure halts the write door. */
export function getFlipWriterStatus(): { seq: number; hash: string; halted: string | null } | null {
  if (process.env.FLIP_WRITES !== "1" || !enabled()) return null
  const dir = process.env.SHADOW_LOG_DIR || "/shadow"
  const runtime = runtimeFor(dir)
  if (runtime.v2Writer) {
    const head = runtime.v2Writer.events[runtime.v2Writer.events.length - 1]
    return { seq: head.seq, hash: head.hash, halted: runtime.v2Writer.halted }
  }
  const legacy = getWriter()
  if (protocolForNextCommand(legacy.state) === 2) {
    const head = legacy.events[legacy.events.length - 1]
    return { seq: head.seq, hash: head.hash, halted: "protocol v2 handoff pending" }
  }
  const head = legacy.events[legacy.events.length - 1]
  return { seq: head.seq, hash: head.hash, halted: legacy.halted }
}

/** The court's shadow actor (admin actions map to COURT_RULING under the court key). */
export const SHADOW_COURT = "shadow:court"

/**
 * THE OFFICES, AS THE LOG CURRENTLY HOLDS THEM (2026-08-18).
 *
 * These were constants — `shadow:court`, `shadow:governance` — the placeholder fingerprints
 * GENESIS was cut with. The reducer checks a ruling against `state.keys.court`, so the moment
 * the key ceremony rotates that role, a hardcoded caller is no longer the court and every
 * admin ruling is refused. Reading the role from the fold makes a rotation free: the door
 * always speaks as whoever the log currently says holds the office, which is also the only
 * definition of the office that means anything.
 */
/**
 * SIGN AS AN ACTOR — the one place. The door had its own copy and `shadowSubmit` had none, so
 * a governance DIAL_SET went in unsigned while a player's vote beside it was signed: two write
 * paths, one of them silently weaker, which is exactly how a signed log stops meaning anything.
 * Returns the pre-ceremony marker when the actor holds no key, never a forged one.
 */
export async function signAs(actorFp: string, kind: string, payload: Record<string, unknown>, fallback = "shadow"): Promise<string> {
  try {
    const { sigPayload } = await import("../core/sequencer")
    const { signPayload } = await import("./chain")
    const k = await prisma.chainKey.findFirst({ where: { fingerprint: actorFp }, select: { privateKey: true } })
    if (!k?.privateKey) return fallback
    return signPayload(k.privateKey, sigPayload({ kind, v: 1, actor: actorFp, payload, sig: "" } as never))
  } catch (err) {
    console.error(`sign: could not sign ${kind} for ${actorFp.slice(0, 12)} —`, err)
    return fallback
  }
}

async function signAsV2(command: Omit<CommandEnvelopeV2, "sig">): Promise<string> {
  const { signPayload } = await import("./chain")
  const key = await prisma.chainKey.findFirst({ where: { fingerprint: command.actor }, select: { privateKey: true } })
  if (!key?.privateKey) throw new Error(`no custodial signing key for ${command.actor.slice(0, 12)}`)
  return signPayload(key.privateKey, commandSignaturePayloadV2(command))
}

/** One route-era entry point across the recorded protocol boundary. */
export async function protocolSubmit(
  kind: string,
  actorFp: string,
  payload: Record<string, unknown>,
  id?: string,
  v2Authority?: ProtocolDoorInput["v2Authority"],
): Promise<ProtocolDoorResult> {
  if (!enabled()) {
    return { accepted: false, reason: "SHADOW_LOG is not enabled on this kingdom", notes: [], protocol: 1 }
  }
  // Refused here, before anything is signed or journaled: the record could carry this text, the
  // database cannot, and an appended event the projector cannot write halts the writer for good.
  const unstorable = unstorableTextRefusal(payload, id)
  if (unstorable) {
    let protocol: 1 | 2 = 1
    try { protocol = protocolForNextCommand(activeState()) } catch { /* the refusal stands either way */ }
    return { accepted: false, reason: unstorable, notes: [], protocol }
  }
  const door = new DormantProtocolDoor({
    state: activeState,
    signV1: unsigned => signAs(unsigned.actor, unsigned.kind, unsigned.payload),
    signV2: signAsV2,
    submitV1: async command => {
      const result = await getWriter().submit(command)
      return {
        accepted: result.accepted,
        ...(result.reason !== undefined ? { reason: result.reason } : {}),
        ...(result.event ? { seq: result.event.seq } : {}),
        notes: result.outcome?.notes ?? [],
        ...(result.projectionError !== undefined ? { projectionError: result.projectionError } : {}),
      }
    },
    submitV2: async command => (await getV2Writer()).submit(command),
  })
  return door.submit({
    kind,
    actor: actorFp,
    payload,
    ...(id !== undefined ? { id } : {}),
    ...(v2Authority !== undefined ? { v2Authority } : {}),
  })
}

/** Outside-signing door for commands whose key the kingdom does not hold. Custodial routes must
 * use protocolSubmit; this path never signs, rewrites or falls back to v1. */
export async function submitExternalCommandV2(command: CommandEnvelopeV2): Promise<DurableV2SubmitResult> {
  // The same refusal as the custodial door, and for the same reason (see protocolSubmit). It reads
  // only the command, so it is decided before the door's own state is consulted.
  const unstorable = unstorableTextRefusal(command.payload, command.id)
  if (unstorable) return { accepted: false, reason: unstorable, facts: [], events: [], replayed: false }
  if (!enabled() || process.env.FLIP_WRITES !== "1") {
    throw new Error("the event-log command door is not open")
  }
  if (protocolForNextCommand(activeState()) !== 2) {
    throw new Error("protocol v2 is not active at the next sequence")
  }
  return (await getV2Writer()).submit(command)
}

export const courtFp = () => activeState().keys.court || SHADOW_COURT
export const governanceFp = () => activeState().keys.governance || SHADOW_GOVERNANCE

/** Governance's shadow actor — DIAL_SET / AMENDMENT_RATIFIED speak with this voice. */
export const SHADOW_GOVERNANCE = "shadow:governance"

/** Awaited submit through the running writer, for admin instruments (the dial console).
 *  Unlike shadowEmit this reports the reducer's acceptance to the caller. */
export async function shadowSubmit(kind: string, actorFp: string, payload: Record<string, unknown>, id?: string): Promise<{ accepted: boolean; reason?: string; seq?: number; protocol?: 1 | 2; charged?: boolean; replayed?: boolean }> {
  const r = await protocolSubmit(kind, actorFp, payload, id)
  return {
    accepted: r.accepted,
    ...(r.reason !== undefined ? { reason: r.reason } : {}),
    ...(r.seq !== undefined ? { seq: r.seq } : {}),
    protocol: r.protocol,
    ...(r.charged !== undefined ? { charged: r.charged } : {}),
    ...(r.replayed !== undefined ? { replayed: r.replayed } : {}),
  }
}
