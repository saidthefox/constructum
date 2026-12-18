import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { canonical, STATE_HASH_V, stateHashOf } from "../core/canonical"
import { protocolForNextCommand } from "../core/activation"
import {
  PROTOCOL_V2_RULESET_AUTHORIZATION_PROFILE,
  isProtocolV2RulesetFact,
  protocolV2RulesetFactError,
  protocolV2RulesetSelection,
  protocolV2RulesetTarget,
  type ProtocolV2RulesetSelection,
} from "../core/ruleset-policy"
import {
  COMMAND_AUTH_V2_PROFILE, commandEnvelopeV2Error, commandIdentityV2, sealEventV2,
  verifyEnvelopeChain,
} from "../core/protocol"
import type { V2SubmitResult } from "../core/protocol-v2"
import {
  applyRetainedFactV1,
  applyRetainedFactV2,
  assertRetainedV1Handoff,
  assertRetainedV1Record,
  type ExecutionResolverV1,
  type ResolvedExecutionV1,
  type V1ExecutionCommitment,
} from "../core/verify"
import type { AnyEventEnvelope, CommandEnvelopeV2, CoreState, EventEnvelope, EventEnvelopeV2, Outcome } from "../core/types"
import type { RetainedExecutionResolverV2, RetainedExecutionV2 } from "../verifier/ruleset-resolver"
import {
  RETAINED_TRANSITION_SEMANTICS,
  transitionCompatibilitiesForRecord,
  withExecutionTransitionCompatibility,
  type TransitionCompatibility,
} from "../verifier/transition-compatibility"
import { stateFromJson, stateToJson } from "./codec"
import { JsonlLog, replaceDurableFile, writeDurableFile } from "./store"
import { ONE_FILING_RULESETS, carriesOneFiling, oneFilingClosedReason } from "../lib/oneFiling"

const JOURNAL_KIND = "systema.v2.decision"
const CHECKPOINT_KIND = "systema.v1-handoff-checkpoint"
const CHECKPOINT_FILE = "v1-handoff-checkpoint.json"
const RECOVERY_CHECKPOINT_KIND = "systema.v2-recovery-checkpoint"
const RECOVERY_CHECKPOINT_VERSION = 5 as const
const RECOVERY_CHECKPOINT_FILE = "v2-recovery-checkpoint.json"
const DEFAULT_RECOVERY_CHECKPOINT_INTERVAL = 10_000

interface DecisionReceiptV2 {
  journal: typeof JOURNAL_KIND
  version: 1
  identity: string
  head: { seq: number; hash: string }
  ts: string
  rulesetHash: string
  command: CommandEnvelopeV2
  accepted: boolean
  reason?: string
  charged?: boolean
  events: EventEnvelopeV2[]
}

interface CachedReceipt {
  commandHash: string
  accepted: boolean
  reason?: string
  charged?: boolean
  eventSeqs: number[]
}

interface JournalCut {
  bytes: number
  count: number
  sha256: string
}

interface V2RecoveryCheckpointBody {
  checkpoint: typeof RECOVERY_CHECKPOINT_KIND
  version: typeof RECOVERY_CHECKPOINT_VERSION
  commandAuthProfile: typeof COMMAND_AUTH_V2_PROFILE
  rulesetAuthorizationProfile: typeof PROTOCOL_V2_RULESET_AUTHORIZATION_PROFILE
  activeRuleset: ProtocolV2RulesetSelection
  transitionSemantics: typeof RETAINED_TRANSITION_SEMANTICS
  transitionCompatibilities: TransitionCompatibility[]
  v1Execution: V1ExecutionCommitment
  stateHashV: typeof STATE_HASH_V
  stateHash: string
  head: { seq: number; hash: string; ts: string }
  journal: JournalCut
  stateJson: string
  submissions: Array<{ identity: string } & CachedReceipt>
}

interface V2RecoveryCheckpoint extends V2RecoveryCheckpointBody {
  checkpointHash: string
}

interface V1HandoffCheckpoint {
  checkpoint: typeof CHECKPOINT_KIND
  version: 2
  v1Execution: V1ExecutionCommitment
  stateHashV: typeof STATE_HASH_V
  stateHash: string
  head: { seq: number; hash: string; ts: string }
  stateJson: string
}

export interface DurableV2WriterConfig {
  dir: string
  resolveRuleset: RetainedExecutionResolverV2
  /** Exact retained compatibility/bootstrap executor for this record's v1 prefix. */
  resolveV1Execution: ExecutionResolverV1
  /** Implementation seam for the frozen COMMAND_AUTH_V2_PROFILE; production uses verifyCommandV2. */
  verifyCommand: (command: CommandEnvelopeV2, stateBefore: CoreState) => boolean
  snapshot?: CoreState
  clock?: () => string
  /** Runs after the fact and decision receipt are durable, inside the writer's serial queue. */
  projectAccepted?: (event: EventEnvelopeV2, outcome: Outcome, state: CoreState) => Promise<void>
  /** Fold a nonconstitutional derived projection while recovery is already re-proving v2 facts. */
  recoverAccepted?: (event: EventEnvelopeV2, outcome: Outcome, state: CoreState) => void | Promise<void>
  /** Persist derived recovery state that must advance before the v2 checkpoint (coin assay). */
  beforeRecoveryCheckpoint?: (state: CoreState, head: AnyEventEnvelope) => void
  /** Bound routine restart work; zero disables periodic checkpoints. */
  recoveryCheckpointInterval?: number
  /** Refuse a v2 cache ahead of a coupled derived checkpoint. */
  recoveryCheckpointMaxSeq?: number
  /** Test seam for a process death after the receipt fsync and before the canonical append. */
  afterPrepare?: (receipt: Readonly<DecisionReceiptV2>) => void
  /** The rulesets whose selection opens the one filing (lib/oneFiling.ts ONE_FILING_RULESETS); tests name their own. */
  oneFilingRulesets?: ReadonlySet<string>
  /**
   * Same-process activation handoff from the idle v1 writer. The source writer has already
   * parsed and constitutionally folded these exact events; v2 still rechecks their wire chain,
   * clones the state and proves the disk head under lock. Never use this for v2 restart recovery.
   */
  v1Handoff?: {
    events: readonly EventEnvelope[]
    state: CoreState
  }
}

export interface DurableV2SubmitResult extends V2SubmitResult {
  /** The fact is durable even when its read-model transaction failed. */
  projectionError?: string
}

const isV2 = (event: AnyEventEnvelope): event is EventEnvelopeV2 =>
  "protocol" in event && event.protocol === 2

function freshSnapshot(snapshot?: CoreState): CoreState | undefined {
  return snapshot ? stateFromJson(stateToJson(snapshot)) : undefined
}

function foldV1Prefix(
  events: AnyEventEnvelope[],
  execution: ResolvedExecutionV1,
  snapshot?: CoreState,
): CoreState {
  if (!events.length || isV2(events[0])) throw new Error("a v1 prefix needs the frozen v1 genesis")
  const state = execution.initState(events[0], freshSnapshot(snapshot))
  for (let i = 1; i < events.length; i++) {
    const event = events[i]
    if (isV2(event)) throw new Error("v1 prefix unexpectedly contains a protocol-v2 fact")
    applyRetainedFactV1(state, event, execution.evolveFactV1)
  }
  assertRetainedV1Handoff(events, state, execution)
  return state
}

function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex")
}

function commandHash(commandBytes: string): string {
  return sha256(commandBytes)
}

function readJournal(path: string, prefix?: JournalCut): { receipts: DecisionReceiptV2[]; cut: JournalCut } {
  const raw = existsSync(/* turbopackIgnore: true */ path)
    ? readFileSync(/* turbopackIgnore: true */ path)
    : Buffer.alloc(0)
  if (raw.length && raw[raw.length - 1] !== 0x0a) throw new Error(`${path}: torn final decision receipt`)
  let from = 0
  let priorCount = 0
  if (prefix) {
    if (!Number.isSafeInteger(prefix.bytes) || prefix.bytes < 0 || prefix.bytes > raw.length ||
        !Number.isSafeInteger(prefix.count) || prefix.count < 0 || !/^[0-9a-f]{64}$/.test(prefix.sha256)) {
      throw new Error("v2 recovery checkpoint has invalid journal coordinates")
    }
    if (prefix.bytes > 0 && raw[prefix.bytes - 1] !== 0x0a) throw new Error("v2 recovery checkpoint journal cut splits a receipt")
    const prefixBytes = raw.subarray(0, prefix.bytes)
    if (prefixBytes.reduce((count, byte) => count + (byte === 0x0a ? 1 : 0), 0) !== prefix.count) {
      throw new Error("v2 recovery checkpoint journal prefix count mismatch")
    }
    if (sha256(prefixBytes) !== prefix.sha256) throw new Error("v2 recovery checkpoint journal prefix hash mismatch")
    from = prefix.bytes
    priorCount = prefix.count
  }
  const suffix = raw.subarray(from).toString("utf8")
  const lines = suffix ? suffix.slice(0, -1).split("\n") : []
  const receipts = lines.map((line, index) => {
    try {
      return JSON.parse(line) as DecisionReceiptV2
    } catch {
      throw new Error(`${path}: line ${priorCount + index + 1} is not a valid decision receipt`)
    }
  })
  return {
    receipts,
    cut: { bytes: raw.length, count: priorCount + receipts.length, sha256: sha256(raw) },
  }
}

function receiptResult(receipt: DecisionReceiptV2): V2SubmitResult {
  return {
    accepted: receipt.accepted,
    ...(receipt.reason !== undefined ? { reason: receipt.reason } : {}),
    ...(receipt.charged !== undefined ? { charged: receipt.charged } : {}),
    facts: receipt.events.map(event => ({
      kind: event.kind, v: event.v, actor: event.actor, payload: event.payload,
    })),
    events: [...receipt.events],
    replayed: false,
  }
}

function cachedReceipt(receipt: DecisionReceiptV2): CachedReceipt {
  return {
    commandHash: commandHash(canonical(receipt.command)),
    accepted: receipt.accepted,
    ...(receipt.reason !== undefined ? { reason: receipt.reason } : {}),
    ...(receipt.charged !== undefined ? { charged: receipt.charged } : {}),
    eventSeqs: receipt.events.map(event => event.seq),
  }
}

function decisionBytes(result: Pick<V2SubmitResult, "accepted" | "reason" | "charged" | "facts">): string {
  return canonical({
    accepted: result.accepted,
    reason: result.reason,
    charged: result.charged,
    facts: result.facts,
  })
}

/**
 * Active protocol-v2 writer with durable actor-scoped idempotency.
 *
 * Each authenticated decision is first fsynced to `v2-decisions.jsonl` while the canonical
 * writer lock is held. Its fact is then fsynced to `events.jsonl`. Startup walks the receipts in
 * order, re-proves each decision with its receipt's exact retained ruleset at its recorded head,
 * evolves it under the checkpoint-bound retained-transition profile, and completes a prepared
 * fact that did not reach the canonical log.
 */
export class DurableV2Writer {
  private readonly log: JsonlLog<AnyEventEnvelope>
  private readonly journalPath: string
  private readonly checkpointPath: string
  private readonly recoveryCheckpointPath: string
  private readonly genesisSidecarPath: string
  private readonly resolveRuleset: RetainedExecutionResolverV2
  private readonly resolveV1Execution: ExecutionResolverV1
  private readonly transitionCompatibilities: TransitionCompatibility[]
  private readonly verifyCommand: DurableV2WriterConfig["verifyCommand"]
  private readonly clock: () => string
  private readonly afterPrepare?: DurableV2WriterConfig["afterPrepare"]
  private readonly projectAccepted?: DurableV2WriterConfig["projectAccepted"]
  private readonly recoverAccepted?: DurableV2WriterConfig["recoverAccepted"]
  private readonly oneFilingRulesets: ReadonlySet<string>
  private readonly beforeRecoveryCheckpoint?: DurableV2WriterConfig["beforeRecoveryCheckpoint"]
  private readonly recoveryCheckpointInterval: number
  private readonly recoveryCheckpointMaxSeq?: number
  private readonly projectionGapsPath: string
  private readonly submissions = new Map<string, CachedReceipt>()
  private readonly entityHeads = new Map<string, string>()
  private readonly executions = new Map<string, Promise<RetainedExecutionV2 | null>>()
  private chain: Promise<unknown> = Promise.resolve()
  private record: AnyEventEnvelope[]
  private current!: CoreState
  private v1Execution!: ResolvedExecutionV1
  private journalCut: JournalCut = { bytes: 0, count: 0, sha256: sha256("") }
  private checkpointedReceiptCount = 0
  halted: string | null = null

  private constructor(cfg: DurableV2WriterConfig) {
    this.log = new JsonlLog<AnyEventEnvelope>(join(/* turbopackIgnore: true */ cfg.dir, "events.jsonl"))
    this.journalPath = join(/* turbopackIgnore: true */ cfg.dir, "v2-decisions.jsonl")
    this.checkpointPath = join(/* turbopackIgnore: true */ cfg.dir, CHECKPOINT_FILE)
    this.recoveryCheckpointPath = join(/* turbopackIgnore: true */ cfg.dir, RECOVERY_CHECKPOINT_FILE)
    this.genesisSidecarPath = join(/* turbopackIgnore: true */ cfg.dir, "genesis-state.json")
    this.projectionGapsPath = join(/* turbopackIgnore: true */ cfg.dir, "projection-gaps.jsonl")
    this.verifyCommand = cfg.verifyCommand
    this.resolveV1Execution = cfg.resolveV1Execution
    this.clock = cfg.clock ?? (() => new Date().toISOString())
    this.afterPrepare = cfg.afterPrepare
    this.projectAccepted = cfg.projectAccepted
    this.recoverAccepted = cfg.recoverAccepted
    this.oneFilingRulesets = cfg.oneFilingRulesets ?? ONE_FILING_RULESETS
    this.beforeRecoveryCheckpoint = cfg.beforeRecoveryCheckpoint
    this.recoveryCheckpointInterval = cfg.recoveryCheckpointInterval ?? DEFAULT_RECOVERY_CHECKPOINT_INTERVAL
    this.recoveryCheckpointMaxSeq = cfg.recoveryCheckpointMaxSeq
    if (!Number.isSafeInteger(this.recoveryCheckpointInterval) || this.recoveryCheckpointInterval < 0) {
      throw new Error("v2 recovery checkpoint interval must be a nonnegative safe integer")
    }
    this.record = cfg.v1Handoff ? [...cfg.v1Handoff.events] : this.log.load()

    const wire = verifyEnvelopeChain(this.record)
    if (!wire.valid) throw new Error(`invalid record at seq ${wire.failedAt}: ${wire.reason}`)
    if (!this.record.length) throw new Error("durable v2 writer needs an existing v1 record")
    this.resolveRuleset = withExecutionTransitionCompatibility(cfg.resolveRuleset, this.record)
    this.transitionCompatibilities = transitionCompatibilitiesForRecord(this.record)
  }

  /** Recovery is asynchronous because retained source modules are loaded and integrity-checked. */
  static async open(cfg: DurableV2WriterConfig): Promise<DurableV2Writer> {
    const writer = new DurableV2Writer(cfg)
    writer.v1Execution = await writer.resolveV1Execution(writer.record) ?? (() => {
      throw new Error("protocol-v1 retained execution unavailable for this record")
    })()
    assertRetainedV1Record(writer.record, writer.v1Execution)
    const recovery = cfg.v1Handoff ? null : writer.readV2RecoveryCheckpoint()
    const journal = readJournal(writer.journalPath, recovery?.journal)
    writer.journalCut = journal.cut
    writer.checkpointedReceiptCount = recovery?.journal.count ?? 0
    writer.current = cfg.v1Handoff
      ? writer.acceptV1Handoff(cfg.v1Handoff, journal.receipts)
      : await writer.recoverAndProve(journal.receipts, cfg.snapshot, recovery)
    const selected = protocolV2RulesetSelection(writer.current)
    if (!await writer.executionFor(selected.rulesetHash)) {
      throw new Error(`${selected.source === "recorded-dial" ? "recorded active" : "legacy fallback"} ruleset ${selected.rulesetHash} is unavailable`)
    }
    for (const event of writer.record) writer.entityHeads.set(event.actor, event.hash)
    return writer
  }

  /** Presence only selects the fast recovery attempt; `open` validates every byte and fails
   * closed. A corrupt cache can stop boot but can never silently fall back around proof. */
  static hasV1HandoffCheckpoint(dir: string): boolean {
    return existsSync(/* turbopackIgnore: true */ join(dir, CHECKPOINT_FILE))
  }

  get state(): CoreState {
    return this.current
  }

  get events(): readonly AnyEventEnvelope[] {
    return this.record
  }

  /** Serialize a proven recovery cut behind the writer's existing serial queue. */
  checkpointRecovery(): Promise<void> {
    const run = this.chain.then(() => { this.persistV2RecoveryCheckpoint() })
    this.chain = run.catch(() => undefined)
    return run
  }

  submit(command: CommandEnvelopeV2): Promise<DurableV2SubmitResult> {
    const run = this.chain.then(async (): Promise<DurableV2SubmitResult> => {
      if (this.halted) return this.haltedResult()

      const shape = commandEnvelopeV2Error(command)
      if (shape) return { accepted: false, reason: shape, facts: [], events: [], replayed: false }

      const identity = commandIdentityV2(command)
      const commandBytes = canonical(command)
      const cached = this.submissions.get(identity)
      if (cached) {
        if (cached.commandHash !== commandHash(commandBytes)) {
          return {
            accepted: false,
            reason: "idempotency key already used for different signed command bytes",
            facts: [], events: [], replayed: true,
          }
        }
        return this.replayCached(cached)
      }

      if (!this.verifyCommand(command, this.current)) {
        return { accepted: false, reason: "v2 command signature verification failed", facts: [], events: [], replayed: false }
      }

      const ts = this.clock()
      if (Date.parse(ts) < Date.parse(this.current.ts)) {
        return { accepted: false, reason: "sequencer clock went backwards", facts: [], events: [], replayed: false }
      }
      if (protocolForNextCommand(this.current) !== 2) {
        return { accepted: false, reason: "protocol v2 is not active at the next sequence", facts: [], events: [], replayed: false }
      }

      let selected: ProtocolV2RulesetSelection
      let execution: RetainedExecutionV2 | null
      try {
        selected = protocolV2RulesetSelection(this.current)
        execution = await this.executionFor(selected.rulesetHash)
      } catch (err) {
        this.halted = `active ruleset resolution failed: ${err instanceof Error ? err.message : String(err)}`
        return this.haltedResult()
      }
      if (!execution) {
        this.halted = `${selected.source === "recorded-dial" ? "recorded active" : "legacy fallback"} ruleset ${selected.rulesetHash} is unavailable`
        return this.haltedResult()
      }

      // Amendment 17 Part K item 8 (keeper's decision 43): an entry carrying its definition is refused here,
      // whole and free, while the one filing is not open — decided in this serial queue, against the state the
      // decision would read, so no race with a ruleset change can hand the call to a ruleset that would record
      // the entry alone, and no two-fact decision reaches the one-line append below (lib/oneFiling.ts).
      if (carriesOneFiling(command)) {
        const closed = oneFilingClosedReason(this.current, this.oneFilingRulesets)
        if (closed) return { accepted: false, reason: closed, facts: [], events: [], replayed: false }
      }
      const decision = execution.decideV2(this.current, command, ts)
      if (decision.facts.length > 1) {
        this.halted = "v2 decision emitted multiple facts before multi-line atomic recovery exists"
        return this.haltedResult()
      }

      const policyFacts = decision.facts.filter(isProtocolV2RulesetFact)
      for (const fact of decision.facts) {
        const policyError = protocolV2RulesetFactError(this.current, fact, command.actor)
        if (policyError) {
          return { accepted: false, reason: policyError, facts: [], events: [], replayed: false }
        }
      }
      const targetRulesetHash = policyFacts.length ? protocolV2RulesetTarget(policyFacts[0]) : null
      if (targetRulesetHash) {
        try {
          if (!await this.executionFor(targetRulesetHash)) {
            this.halted = `prospective active ruleset ${targetRulesetHash} is unavailable; policy fact was not appended`
            return this.haltedResult()
          }
        } catch (err) {
          this.halted = `prospective active ruleset ${targetRulesetHash} failed integrity/load checks; policy fact was not appended: ${err instanceof Error ? err.message : String(err)}`
          return this.haltedResult()
        }
      }

      const head = this.record[this.record.length - 1]
      const events = decision.facts.map((fact, eventIndex) => sealEventV2({
        seq: head.seq + eventIndex + 1,
        ts,
        fact,
        command,
        eventIndex,
        rulesetHash: selected.rulesetHash,
        prev: eventIndex === 0 ? head.hash : "unreachable",
        entityPrev: this.entityHeads.get(fact.actor) ?? null,
      }))
      const receipt: DecisionReceiptV2 = {
        journal: JOURNAL_KIND,
        version: 1,
        identity,
        head: { seq: head.seq, hash: head.hash },
        ts,
        rulesetHash: selected.rulesetHash,
        command,
        accepted: decision.accepted,
        ...(decision.reason !== undefined ? { reason: decision.reason } : {}),
        ...(decision.charged !== undefined ? { charged: decision.charged } : {}),
        events,
      }

      try {
        this.log.appendPrepared(head, events, () => {
          this.log.note(this.journalPath, receipt)
          this.afterPrepare?.(receipt)
        })
      } catch (err) {
        this.halted = `prepared decision did not complete: ${err instanceof Error ? err.message : String(err)}`
        return this.haltedResult()
      }

      for (const event of events) {
        const outcome = applyRetainedFactV2(this.current, event, execution.evolveFactV2)
        this.record.push(event)
        this.entityHeads.set(event.actor, event.hash)
        if (targetRulesetHash) {
          const after = protocolV2RulesetSelection(this.current)
          if (after.source !== "recorded-dial" || after.rulesetHash !== targetRulesetHash) {
            this.halted = `durable policy fact at seq ${event.seq} did not activate ${targetRulesetHash}`
            return this.haltedResult()
          }
        }
        if (this.projectAccepted) {
          try {
            await this.projectAccepted(event, outcome, this.current)
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err)
            this.halted = `projection failed at seq ${event.seq}: ${message}`
            this.log.note(this.projectionGapsPath, {
              ts: new Date().toISOString(), seq: event.seq, kind: event.kind, actor: event.actor,
              error: message,
              heal: "restart the app after correcting the cause; startup catch-up retries from the durable cursor",
            })
            const result: DurableV2SubmitResult = { ...decision, events, replayed: false, projectionError: message }
            this.submissions.set(identity, cachedReceipt(receipt))
            this.journalCut.count++
            return result
          }
        }
      }
      const result: DurableV2SubmitResult = { ...decision, events, replayed: false }
      this.submissions.set(identity, cachedReceipt(receipt))
      this.journalCut.count++
      this.maybePersistV2RecoveryCheckpoint()
      return result
    })
    this.chain = run.catch(() => undefined)
    return run
  }

  private executionFor(rulesetHash: string): Promise<RetainedExecutionV2 | null> {
    const prior = this.executions.get(rulesetHash)
    if (prior) return prior
    const loading = Promise.resolve(this.resolveRuleset(rulesetHash))
    this.executions.set(rulesetHash, loading)
    return loading
  }

  private acceptV1Handoff(
    handoff: NonNullable<DurableV2WriterConfig["v1Handoff"]>,
    receipts: DecisionReceiptV2[],
  ): CoreState {
    if (receipts.length) throw new Error("v1 handoff cannot replace v2 decision-receipt recovery")
    if (this.record.some(isV2)) throw new Error("v1 handoff record already contains a canonical v2 fact")
    const head = this.record[this.record.length - 1]
    if (handoff.state.seq !== head.seq || handoff.state.ts !== head.ts) {
      throw new Error("v1 handoff state does not name its record head")
    }
    if (protocolForNextCommand(handoff.state) !== 2) {
      throw new Error("v1 handoff precedes recorded protocol-v2 activation")
    }
    assertRetainedV1Handoff(this.record, handoff.state, this.v1Execution)
    this.log.assertHead(head)
    const state = stateFromJson(stateToJson(handoff.state))
    this.persistV1Checkpoint(state, head)
    return state
  }

  /**
   * A snapshot-genesis record keeps its genesis state beside the log, exactly as the v1 writer
   * reads it. Checkpoint-first recovery has no v1 writer to supply it, and obsolete checkpoints are
   * deliberately ignored, so a refold must be able to load it here. `initState` hash-checks it.
   */
  private genesisSnapshotFor(supplied?: CoreState): CoreState | undefined {
    if (supplied) return supplied
    if (typeof this.record[0]?.payload.stateHash !== "string") return undefined
    if (!existsSync(/* turbopackIgnore: true */ this.genesisSidecarPath)) {
      throw new Error("snapshot genesis sidecar is absent")
    }
    return stateFromJson(readFileSync(/* turbopackIgnore: true */ this.genesisSidecarPath, "utf8"))
  }

  private async recoverAndProve(
    receipts: DecisionReceiptV2[],
    snapshot?: CoreState,
    recovery?: { state: CoreState; head: V2RecoveryCheckpointBody["head"]; journal: JournalCut } | null,
  ): Promise<CoreState> {
    const checkpoint = this.readV1Checkpoint()
    if (!receipts.length) {
      if (recovery) {
        if (recovery.head.seq + 1 !== this.record.length) throw new Error("canonical v2 fact after the recovery checkpoint has no durable decision receipt")
        return recovery.state
      }
      if (this.record.some(isV2)) throw new Error("canonical v2 fact has no durable decision receipt")
      if (checkpoint) {
        if (checkpoint.head.seq + 1 !== this.record.length) throw new Error("v1 checkpoint is not the canonical record head")
        return checkpoint.state
      }
      const state = foldV1Prefix(this.record, this.v1Execution, this.genesisSnapshotFor(snapshot))
      this.persistV1Checkpoint(state, this.record.at(-1)!)
      return state
    }

    const first = receipts[0]
    if (first.head.seq < 0 || first.head.seq >= this.record.length) throw new Error("first v2 receipt names an unavailable record head")
    let cursor = recovery ? recovery.head.seq + 1 : first.head.seq + 1
    let state: CoreState
    if (recovery) {
      state = recovery.state
    } else if (checkpoint) {
      if (checkpoint.head.seq !== first.head.seq || checkpoint.head.hash !== first.head.hash) {
        throw new Error("v1 checkpoint does not name the first v2 receipt head")
      }
      state = checkpoint.state
    } else {
      state = foldV1Prefix(this.record.slice(0, cursor), this.v1Execution, this.genesisSnapshotFor(snapshot))
      this.persistV1Checkpoint(state, this.record[cursor - 1])
    }

    const priorReceipts = recovery?.journal.count ?? 0
    for (const [index, receipt] of receipts.entries()) {
      const line = priorReceipts + index + 1
      if (receipt.journal !== JOURNAL_KIND || receipt.version !== 1) throw new Error(`unsupported v2 receipt at line ${line}`)
      const shape = commandEnvelopeV2Error(receipt.command)
      if (shape) throw new Error(`invalid v2 receipt command at line ${line}: ${shape}`)
      const identity = commandIdentityV2(receipt.command)
      if (identity !== receipt.identity) throw new Error(`v2 receipt identity mismatch at line ${line}`)
      if (this.submissions.has(identity)) throw new Error(`duplicate v2 receipt identity at line ${line}`)
      if (receipt.events.length > 1) throw new Error("multi-fact v2 receipt cannot recover under the one-line writer")
      if (!/^[0-9a-f]{64}$/.test(receipt.rulesetHash)) throw new Error(`v2 receipt ${line} has an invalid ruleset address`)

      const head = this.record[cursor - 1]
      if (!head || receipt.head.seq !== head.seq || receipt.head.hash !== head.hash) {
        throw new Error(`v2 receipt ${line} does not follow its recorded canonical head`)
      }
      if (!receipt.ts || Number.isNaN(Date.parse(receipt.ts)) || Date.parse(receipt.ts) < Date.parse(state.ts)) {
        throw new Error(`v2 receipt ${line} has an invalid or reversed timestamp`)
      }
      if (!this.verifyCommand(receipt.command, state)) throw new Error(`v2 receipt ${line} command signature does not verify`)
      if (protocolForNextCommand(state) !== 2) throw new Error(`v2 receipt ${line} precedes recorded activation`)

      const selected = protocolV2RulesetSelection(state)
      const policyFacts = receipt.events.filter(isProtocolV2RulesetFact)
      if (policyFacts.length > 1) throw new Error(`v2 receipt ${line} changes the active ruleset more than once`)
      for (const fact of receipt.events) {
        const policyError = protocolV2RulesetFactError(state, fact, receipt.command.actor)
        if (policyError) throw new Error(`v2 receipt ${line} violates active-ruleset policy: ${policyError}`)
      }
      if ((selected.source === "recorded-dial" || policyFacts.length) && receipt.rulesetHash !== selected.rulesetHash) {
        throw new Error(
          `v2 receipt ${line} names ruleset ${receipt.rulesetHash}; recorded policy requires ${selected.rulesetHash}`,
        )
      }

      const execution = await this.executionFor(receipt.rulesetHash)
      if (!execution) throw new Error(`retained ruleset ${receipt.rulesetHash} for v2 receipt ${line} is unavailable`)
      const decided = execution.decideV2(state, receipt.command, receipt.ts)
      const stored = receiptResult(receipt)
      if (decisionBytes(decided) !== decisionBytes(stored)) throw new Error(`v2 receipt ${line} does not match decideV2`)

      const targetRulesetHash = policyFacts.length ? protocolV2RulesetTarget(policyFacts[0]) : null
      if (targetRulesetHash && !await this.executionFor(targetRulesetHash)) {
        throw new Error(`recorded active ruleset ${targetRulesetHash} for v2 receipt ${line} is unavailable`)
      }

      const event = receipt.events[0]
      if (event) {
        if (
          event.ts !== receipt.ts || event.cause.eventIndex !== 0 ||
          event.cause.rulesetHash !== receipt.rulesetHash ||
          canonical(event.cause.command) !== canonical(receipt.command)
        ) throw new Error(`v2 receipt ${line} fact does not carry its recorded cause`)
        if (cursor < this.record.length) {
          if (canonical(this.record[cursor]) !== canonical(event)) throw new Error(`canonical fact at seq ${cursor} differs from its v2 receipt`)
        } else {
          this.log.append(event) // prepared receipt survived; finish its canonical append
          this.record.push(event)
        }
        const outcome = applyRetainedFactV2(state, event, execution.evolveFactV2)
        const selectedAfter = protocolV2RulesetSelection(state)
        if (targetRulesetHash) {
          if (selectedAfter.source !== "recorded-dial" || selectedAfter.rulesetHash !== targetRulesetHash) {
            throw new Error(`v2 receipt ${line} transition did not apply its active-ruleset policy fact`)
          }
        } else if (
          selectedAfter.source !== selected.source || selectedAfter.rulesetHash !== selected.rulesetHash
        ) {
          throw new Error(`v2 receipt ${line} transition changed active-ruleset policy without its DIAL_SET fact`)
        }
        await this.recoverAccepted?.(event, outcome, state)
        cursor++
      }

      this.submissions.set(identity, cachedReceipt(receipt))
    }

    if (cursor !== this.record.length) throw new Error(`canonical event at seq ${cursor} has no ordered v2 receipt`)
    const wire = verifyEnvelopeChain(this.record)
    if (!wire.valid) throw new Error(`recovered record invalid at seq ${wire.failedAt}: ${wire.reason}`)
    return state
  }

  private replayCached(cached: CachedReceipt): V2SubmitResult {
    const events = cached.eventSeqs.map(seq => {
      const event = this.record[seq]
      if (!event || !isV2(event)) throw new Error(`cached v2 submission names unavailable event seq ${seq}`)
      return event
    })
    return {
      accepted: cached.accepted,
      ...(cached.reason !== undefined ? { reason: cached.reason } : {}),
      ...(cached.charged !== undefined ? { charged: cached.charged } : {}),
      facts: events.map(event => ({ kind: event.kind, v: event.v, actor: event.actor, payload: event.payload })),
      events,
      replayed: true,
    }
  }

  private readV2RecoveryCheckpoint(): {
    state: CoreState
    head: V2RecoveryCheckpointBody["head"]
    journal: JournalCut
  } | null {
    if (!existsSync(/* turbopackIgnore: true */ this.recoveryCheckpointPath)) return null
    const raw = readFileSync(/* turbopackIgnore: true */ this.recoveryCheckpointPath, "utf8")
    if (!raw.endsWith("\n")) throw new Error("torn v2 recovery checkpoint")
    let parsed: V2RecoveryCheckpoint
    try { parsed = JSON.parse(raw) as V2RecoveryCheckpoint } catch { throw new Error("invalid v2 recovery checkpoint JSON") }
    if (parsed.checkpoint === RECOVERY_CHECKPOINT_KIND &&
        [1, 2, 3, 4].includes(parsed.version as number)) {
      // Versions 1–4 predate one or more of the complete retained-transition, prospective
      // active-ruleset, and exact v1-execution profiles. They are acceleration caches only, so
      // re-prove the full journal.
      return null
    }
    if (parsed.checkpoint !== RECOVERY_CHECKPOINT_KIND || parsed.version !== RECOVERY_CHECKPOINT_VERSION ||
        parsed.commandAuthProfile !== COMMAND_AUTH_V2_PROFILE ||
        parsed.rulesetAuthorizationProfile !== PROTOCOL_V2_RULESET_AUTHORIZATION_PROFILE ||
        parsed.transitionSemantics !== RETAINED_TRANSITION_SEMANTICS ||
        canonical(parsed.transitionCompatibilities) !== canonical(this.transitionCompatibilities) ||
        canonical(parsed.v1Execution) !== canonical(this.v1Execution.commitment) ||
        parsed.stateHashV !== STATE_HASH_V) {
      throw new Error("unsupported v2 recovery checkpoint")
    }
    if (!/^[0-9a-f]{64}$/.test(parsed.checkpointHash) || !/^[0-9a-f]{64}$/.test(parsed.stateHash) ||
        !/^[0-9a-f]{64}$/.test(parsed.head?.hash)) {
      throw new Error("v2 recovery checkpoint has an invalid hash")
    }
    const { checkpointHash, ...body } = parsed
    if (sha256(canonical(body)) !== checkpointHash) throw new Error("v2 recovery checkpoint hash mismatch")
    if (this.recoveryCheckpointMaxSeq !== undefined && parsed.head.seq > this.recoveryCheckpointMaxSeq) {
      // A process may die after the event receipt/fact fsync but before its read-model commit.
      // The prior cache is still internally valid, but cannot skip the state needed to heal that
      // derived gap. Ignore only this acceleration file and perform the full receipt proof.
      return null
    }
    const event = this.record[parsed.head.seq]
    if (!event || event.hash !== parsed.head.hash || event.ts !== parsed.head.ts) {
      throw new Error("v2 recovery checkpoint does not name its canonical event")
    }
    const state = stateFromJson(parsed.stateJson)
    if (state.seq !== parsed.head.seq || state.ts !== parsed.head.ts) throw new Error("v2 recovery checkpoint state does not name its head")
    if (stateHashOf(state) !== parsed.stateHash) throw new Error("v2 recovery checkpoint state hash mismatch")
    if (canonical(parsed.activeRuleset) !== canonical(protocolV2RulesetSelection(state))) {
      throw new Error("v2 recovery checkpoint active-ruleset selection mismatch")
    }
    if (protocolForNextCommand(state) !== 2) throw new Error("v2 recovery checkpoint precedes protocol-v2 activation")
    if (!Array.isArray(parsed.submissions) || parsed.submissions.length !== parsed.journal?.count) {
      throw new Error("v2 recovery checkpoint submission index does not match its journal cut")
    }
    for (const item of parsed.submissions) {
      if (!item?.identity || !/^[0-9a-f]{64}$/.test(item.commandHash) || !Array.isArray(item.eventSeqs) ||
          item.eventSeqs.length > 1 || this.submissions.has(item.identity)) {
        throw new Error("v2 recovery checkpoint has an invalid or duplicate submission")
      }
      if (item.accepted && item.eventSeqs.length !== 1) throw new Error("v2 recovery checkpoint accepted submission has no fact")
      for (const seq of item.eventSeqs) {
        const accepted = this.record[seq]
        if (!Number.isSafeInteger(seq) || seq < 0 || seq > parsed.head.seq || !accepted || !isV2(accepted) ||
            commandIdentityV2(accepted.cause.command) !== item.identity ||
            commandHash(canonical(accepted.cause.command)) !== item.commandHash) {
          throw new Error("v2 recovery checkpoint submission does not name its canonical fact")
        }
      }
      this.submissions.set(item.identity, {
        commandHash: item.commandHash,
        accepted: item.accepted,
        ...(item.reason !== undefined ? { reason: item.reason } : {}),
        ...(item.charged !== undefined ? { charged: item.charged } : {}),
        eventSeqs: [...item.eventSeqs],
      })
    }
    return { state, head: parsed.head, journal: parsed.journal }
  }

  private maybePersistV2RecoveryCheckpoint(): void {
    if (!this.recoveryCheckpointInterval || this.journalCut.count - this.checkpointedReceiptCount < this.recoveryCheckpointInterval) return
    try {
      this.persistV2RecoveryCheckpoint()
    } catch (error) {
      console.error("v2 recovery checkpoint refresh failed — continuing from the prior proven cut", error)
    }
  }

  private persistV2RecoveryCheckpoint(): void {
    const head = this.record.at(-1)
    if (!head || this.current.seq !== head.seq || this.current.ts !== head.ts) {
      throw new Error("v2 recovery checkpoint state is not at the canonical head")
    }
    if (this.submissions.size !== this.journalCut.count) {
      throw new Error("v2 recovery checkpoint cannot omit a durable submission")
    }
    this.beforeRecoveryCheckpoint?.(this.current, head)
    const journal = existsSync(/* turbopackIgnore: true */ this.journalPath)
      ? readFileSync(/* turbopackIgnore: true */ this.journalPath)
      : Buffer.alloc(0)
    if (journal.length && journal[journal.length - 1] !== 0x0a) throw new Error("cannot checkpoint a torn v2 decision journal")
    const newlineCount = journal.reduce((count, byte) => count + (byte === 0x0a ? 1 : 0), 0)
    if (newlineCount !== this.journalCut.count) throw new Error("v2 decision journal moved outside the writer")
    const cut: JournalCut = { bytes: journal.length, count: newlineCount, sha256: sha256(journal) }
    const stateJson = stateToJson(this.current)
    const body: V2RecoveryCheckpointBody = {
      checkpoint: RECOVERY_CHECKPOINT_KIND,
      version: RECOVERY_CHECKPOINT_VERSION,
      commandAuthProfile: COMMAND_AUTH_V2_PROFILE,
      rulesetAuthorizationProfile: PROTOCOL_V2_RULESET_AUTHORIZATION_PROFILE,
      activeRuleset: protocolV2RulesetSelection(this.current),
      transitionSemantics: RETAINED_TRANSITION_SEMANTICS,
      transitionCompatibilities: this.transitionCompatibilities,
      v1Execution: this.v1Execution.commitment,
      stateHashV: STATE_HASH_V,
      stateHash: stateHashOf(this.current),
      head: { seq: head.seq, hash: head.hash, ts: head.ts },
      journal: cut,
      stateJson,
      submissions: [...this.submissions].map(([identity, cached]) => ({ identity, ...cached })),
    }
    const checkpoint: V2RecoveryCheckpoint = { ...body, checkpointHash: sha256(canonical(body)) }
    replaceDurableFile(this.recoveryCheckpointPath, `${JSON.stringify(checkpoint)}\n`)
    this.journalCut = cut
    this.checkpointedReceiptCount = cut.count
  }

  private readV1Checkpoint(): { state: CoreState; head: V1HandoffCheckpoint["head"] } | null {
    if (!existsSync(/* turbopackIgnore: true */ this.checkpointPath)) return null
    const raw = readFileSync(/* turbopackIgnore: true */ this.checkpointPath, "utf8")
    if (!raw.endsWith("\n")) throw new Error("torn v1 handoff checkpoint")
    let parsed: V1HandoffCheckpoint
    try { parsed = JSON.parse(raw) as V1HandoffCheckpoint } catch { throw new Error("invalid v1 handoff checkpoint JSON") }
    if (parsed.checkpoint === CHECKPOINT_KIND && (parsed.version as number) === 1) {
      // V1 did not bind retained executable identity. It is only an acceleration cache, so a
      // release verifier ignores it and performs the complete retained replay once.
      return null
    }
    if (parsed.checkpoint !== CHECKPOINT_KIND || parsed.version !== 2 || parsed.stateHashV !== STATE_HASH_V ||
        canonical(parsed.v1Execution) !== canonical(this.v1Execution.commitment)) {
      throw new Error("unsupported v1 handoff checkpoint")
    }
    if (!/^[0-9a-f]{64}$/.test(parsed.stateHash) || !/^[0-9a-f]{64}$/.test(parsed.head?.hash)) {
      throw new Error("invalid v1 handoff checkpoint hash")
    }
    const event = this.record[parsed.head.seq]
    if (!event || isV2(event) || event.hash !== parsed.head.hash || event.ts !== parsed.head.ts) {
      throw new Error("v1 handoff checkpoint does not name its canonical event")
    }
    if (this.record.slice(0, parsed.head.seq + 1).some(isV2)) throw new Error("v1 handoff checkpoint crosses into protocol v2")
    const state = stateFromJson(parsed.stateJson)
    if (state.seq !== parsed.head.seq || state.ts !== parsed.head.ts) throw new Error("v1 handoff checkpoint state does not name its head")
    if (stateHashOf(state) !== parsed.stateHash) throw new Error("v1 handoff checkpoint state hash mismatch")
    assertRetainedV1Handoff(this.record.slice(0, parsed.head.seq + 1), state, this.v1Execution)
    if (protocolForNextCommand(state) !== 2) throw new Error("v1 handoff checkpoint precedes protocol-v2 activation")
    return { state, head: parsed.head }
  }

  private persistV1Checkpoint(state: CoreState, head: AnyEventEnvelope): void {
    const stateHash = stateHashOf(state)
    const prior = this.readV1Checkpoint()
    if (prior) {
      if (prior.head.seq !== head.seq || prior.head.hash !== head.hash || stateHashOf(prior.state) !== stateHash) {
        throw new Error("existing v1 handoff checkpoint differs from the proven activation state")
      }
      return
    }
    const checkpoint: V1HandoffCheckpoint = {
      checkpoint: CHECKPOINT_KIND,
      version: 2,
      v1Execution: this.v1Execution.commitment,
      stateHashV: STATE_HASH_V,
      stateHash,
      head: { seq: head.seq, hash: head.hash, ts: head.ts },
      stateJson: stateToJson(state),
    }
    const bytes = JSON.stringify(checkpoint) + "\n"
    if (existsSync(/* turbopackIgnore: true */ this.checkpointPath)) {
      replaceDurableFile(this.checkpointPath, bytes)
    } else {
      writeDurableFile(this.checkpointPath, bytes)
    }
  }

  private haltedResult(): V2SubmitResult {
    return { accepted: false, reason: `writer halted: ${this.halted}`, facts: [], events: [], replayed: false }
  }
}
