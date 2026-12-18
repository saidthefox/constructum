import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import type { Candidate, CoreState, EventEnvelope, Outcome } from "../core/types"
import { LogSim, type SubmitResult } from "../core/sequencer"
import { checkInvariants } from "../core/invariants"
import { JsonlLog, syncDurableFile, writeDurableFile } from "./store"
import { stateFromJson, stateToJson } from "./codec"
import { protocolForNextCommand } from "../core/activation"

export interface WriterSubmitResult extends SubmitResult {
  /** The event is durable even when its read-model transaction fails. The writer halts at that
   * point and startup catch-up retries it; callers can report accepted-but-deferred honestly. */
  projectionError?: string
}

/**
 * The retained protocol-v1 writer. Its `shadow` path name survives the migration that made this
 * log authoritative; it is not a second release write path.
 *
 * A persistent sequencer: candidates in, ordered events out, every accepted event fsynced
 * to events.jsonl before the submit resolves, every rejection recorded to rejections.jsonl
 * (the rejections ARE data — each one is either a spec gap or a live-system bug the diff
 * will want to see). On restart the whole log refolds: replay IS the load, so a writer that
 * boots is a writer whose state is proven.
 *
 * Wall-clock enters HERE and only here — the sequencer stamps `ts` (EVENTS.md envelope);
 * the reducer beneath stays clockless. Writes serialize through a promise chain: one
 * writer, one order, no races (the single-writer property the whole design leans on).
 *
 * Signature policy is supplied by the runtime and is sequence-aware: retained pre-ceremony facts
 * replay under their historical rule, while facts at and after `SIGS_FROM_SEQ` require the real
 * ed25519 verifier. `INVARIANT_CHECK_EVERY` folds run the full invariant suite; a violation halts
 * the writer loudly rather than folding on past a lie. New protocol-v2 decisions use
 * `writer-v2.ts`; this class remains necessary to prove and serve the v1 prefix and handoff.
 */

export interface WriterConfig {
  dir: string // holds events.jsonl + rejections.jsonl (+ genesis-state.json when snapshotted)
  /** Signs events the WRITER itself emits (the TICK). The door signs its own commands; this is
   *  for the one event no caller submits. Absent → the pre-ceremony "seq" marker. */
  signer?: (c: { kind: string; v: number; actor: string; payload: Record<string, unknown> }) => Promise<string>
  genesis: {
    keys?: { court: string; governance: string; sequencer: string }
    dials?: Record<string, number | string | boolean>
    systemKeys?: { fingerprint: string; publicKey: string; label?: string }[]
    /** Start from a committed state snapshot (the Phase 3 seam). Written to
     *  genesis-state.json beside the log; the GENESIS event carries only its hash, and
     *  every future load re-proves the sidecar against it. */
    snapshot?: CoreState
  }
  verifySig?: (c: Candidate) => boolean
  /** In flipped mode, run before the writer admits the next candidate. This makes log order,
   * fold state and projection order one serialized pipeline for every submit path (including
   * TICK and externally signed attestations). */
  projectAccepted?: (event: EventEnvelope, outcome: Outcome, state: CoreState) => Promise<void>
  invariantCheckEvery?: number // default 1 — shadow volume is small; check everything
  clock?: () => string // injectable for tests; defaults to wall clock (the sequencer boundary)
}

export class ShadowWriter {
  private sim: LogSim
  private log: JsonlLog
  private rejectionsPath: string
  private projectionGapsPath: string
  private chain: Promise<unknown> = Promise.resolve()
  private folds = 0
  private readonly checkEvery: number
  private readonly clock: () => string
  private readonly projectAccepted?: WriterConfig["projectAccepted"]
  halted: string | null = null

  private signer?: (c: { kind: string; v: number; actor: string; payload: Record<string, unknown> }) => Promise<string>

  constructor(cfg: WriterConfig) {
    this.signer = cfg.signer
    // cfg.dir is a deployment-mounted record volume. None of its mutable contents are build
    // inputs; tracing them would both over-bundle and confuse runtime data with application code.
    this.log = new JsonlLog(join(/* turbopackIgnore: true */ cfg.dir, "events.jsonl"))
    this.rejectionsPath = join(/* turbopackIgnore: true */ cfg.dir, "rejections.jsonl")
    this.projectionGapsPath = join(/* turbopackIgnore: true */ cfg.dir, "projection-gaps.jsonl")
    this.checkEvery = cfg.invariantCheckEvery ?? 1
    this.clock = cfg.clock ?? (() => new Date().toISOString())
    this.projectAccepted = cfg.projectAccepted
    const sidecar = join(/* turbopackIgnore: true */ cfg.dir, "genesis-state.json")
    const existing = this.log.load()
    if (existing.length) {
      // a snapshotted log re-proves its sidecar on every load — hash-checked in initState
      const snapshot = typeof existing[0].payload.stateHash === "string"
        ? stateFromJson(readFileSync(/* turbopackIgnore: true */ sidecar, "utf8"))
        : undefined
      this.sim = LogSim.resume(existing, cfg.verifySig, snapshot)
    } else {
      if (cfg.genesis.snapshot) {
        const intended = stateToJson(cfg.genesis.snapshot)
        if (existsSync(/* turbopackIgnore: true */ sidecar)) {
          // A crash may leave the exact sidecar durable while GENESIS is still absent. Resume
          // only when it is byte-for-byte the ceremony we were asked to finish; any other file
          // is an ambiguous record seam and must be repaired by an operator.
          const found = readFileSync(/* turbopackIgnore: true */ sidecar, "utf8")
          if (found !== intended) {
            throw new Error("orphaned genesis-state.json does not match the requested snapshot — refusing to overwrite the record seam")
          }
          syncDurableFile(sidecar)
        } else {
          writeDurableFile(sidecar, intended) // sidecar FIRST, durably, then the commitment
        }
      } else if (existsSync(/* turbopackIgnore: true */ sidecar)) {
        throw new Error("orphaned genesis-state.json exists beside an empty log — refusing to create an unrelated genesis")
      }
      this.sim = new LogSim({ ts: this.clock(), ...cfg.genesis }, cfg.verifySig)
      this.log.append(this.sim.events[0]) // GENESIS persists like any event
    }
  }

  get state(): CoreState {
    return this.sim.state
  }

  get events(): readonly EventEnvelope[] {
    return this.sim.events
  }

  /** Resolve only after every v1 fold, fsync, invariant check and projection already admitted
   * to this writer has settled. The one-way v2 handoff waits here before opening its own queue. */
  whenIdle(): Promise<void> {
    return this.chain.then(() => undefined)
  }

  /** Serialized submit: ordered, folded, fsynced — then resolved. */
  submit(c: Candidate): Promise<WriterSubmitResult> {
    const run = this.chain.then(async (): Promise<WriterSubmitResult> => {
      if (this.halted) return { accepted: false, reason: `writer halted: ${this.halted}` }
      try {
        if (protocolForNextCommand(this.sim.state) !== 1) {
          return { accepted: false, reason: "protocol v1 is closed at the next sequence" }
        }
      } catch (err) {
        this.halted = `protocol policy invalid: ${err instanceof Error ? err.message : String(err)}`
        return { accepted: false, reason: `writer halted: ${this.halted}` }
      }
      const r = this.sim.submit(c, this.clock())
      if (r.accepted && r.event) {
        // THE FOLD HAS ALREADY HAPPENED by the time we get here — `submit` mutates state and
        // pushes the event. So a failed append (a full disk is the realistic one) leaves the
        // running process holding a state the file does not contain, and every event after it
        // chains its `prev` to a line nobody will ever read back. Restarting would refuse the
        // log loudly, which is right, but the hours in between would be spent serving a kingdom
        // that no longer has a record. Halt at the first one instead.
        try {
          this.log.append(r.event)
        } catch (err) {
          this.halted = `append failed at seq ${r.event.seq}: ${err instanceof Error ? err.message : err}`
          this.log.note(this.rejectionsPath, { at: r.event.seq, HALT: this.halted })
          return { accepted: false, reason: `writer halted: ${this.halted}` }
        }
        if (++this.folds % this.checkEvery === 0) {
          const violations = checkInvariants(this.sim.state)
          if (violations.length) {
            // Halt, loudly. A shadow writer that folds past a broken invariant would spend
            // Phase 2 measuring the drift of a state that already lied.
            this.halted = violations.join("; ")
            this.log.note(this.rejectionsPath, { at: r.event.seq, HALT: this.halted })
          }
        }
      } else {
        this.log.note(this.rejectionsPath, { ts: this.clock(), kind: c.kind, actor: c.actor, reason: r.reason, payload: c.payload })
      }
      if (r.accepted && r.event && r.outcome && !this.halted && this.projectAccepted) {
        try {
          // Awaited inside the writer chain: no later event can mutate this.sim.state or reach
          // PostgreSQL until this event's transaction has advanced the cursor.
          await this.projectAccepted(r.event, r.outcome, this.sim.state)
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err)
          this.halted = `projection failed at seq ${r.event.seq}: ${message}`
          this.log.note(this.projectionGapsPath, {
            ts: new Date().toISOString(), seq: r.event.seq, kind: r.event.kind, actor: r.event.actor,
            error: message,
            heal: "restart the app after correcting the cause; startup catch-up retries from the durable cursor",
          })
          return { ...r, projectionError: message }
        }
      }
      return r
    })
    this.chain = run.catch(() => undefined) // the chain survives an individual failure
    return run
  }

  /** The clock event. It carries the sequencer's OWN signature when a signer is wired and the
   *  office holds a key — before the key ceremony it was the literal string "seq", which is to
   *  say the log's own heartbeat was the one event nothing could ever verify. */
  async tick(): Promise<WriterSubmitResult> {
    const actor = this.sim.state.keys.sequencer
    const payload = {}
    const sig = this.signer ? await this.signer({ kind: "TICK", v: 1, actor, payload }) : "seq"
    return this.submit({ kind: "TICK", v: 1, actor, payload, sig })
  }
}
