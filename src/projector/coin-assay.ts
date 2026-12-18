import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { canonical, stateHashOf } from "../core/canonical"
import {
  applyCoinEffects,
  assertAssayBalances,
  BEDROCK_ATTESTATION_ID,
  initCoinAssay,
  type BedrockManifest,
  type CoinAssayState,
} from "../core/coin-lots"
import type { AnyEventEnvelope, CoreState, EventEnvelope, EventEnvelopeV2, Outcome } from "../core/types"
import { stateFromJson, stateToJson } from "../record/codec"
import { replaceDurableFile } from "../record/store"
import {
  replayMixedRecord,
  type MixedRecordReplay,
  type MixedRecordReplayOptions,
} from "../verifier/mixed-record"
import {
  createRetainedExecutionResolver,
  createRetainedExecutionResolverV1,
} from "../verifier/ruleset-resolver"
import { withExecutionTransitionCompatibility } from "../verifier/transition-compatibility"
import { RETAINED_V1_EXECUTOR_HASH } from "../verifier/v1-compatibility"

const DEFAULT_MANIFEST = "records/systema-bedrock-provenance-v1.json"
const CHECKPOINT_KIND = "systema.coin-assay-checkpoint"
const CHECKPOINT_FILE = "coin-assay-checkpoint.json"
const hex64 = /^[0-9a-f]{64}$/

/**
 * Coin effects are a non-constitutional projection trace. Protocol v1 and the first two v2
 * artifacts predate that trace: their retained reducers evolve every authoritative balance but return no
 * `coin-credit`/`coin-debit` effects. Reinterpreting those facts with whatever reducer happens
 * to be current would make historical lot IDs mutable; collapsing balance deltas would lose
 * component order (a stake can debit one lot and release a different holdback in the same fact).
 *
 * These closed profiles instead name the first content-addressed artifact that added the trace,
 * and bind its use to exact record genesis, protocol/ruleset epochs, every epoch-closing event
 * and state hash, and a digest of every traced output (including empty outputs). Its parallel fold
 * starts at the proved genesis. Every event's traced net change is reconciled actor-by-actor and
 * supply-bucket-by-supply-bucket with the authoritative fold. Anything else stops.
 */
export const COIN_EFFECT_TRACE_RULESET =
  "507cad2ef7c810411d7efdf6282c1bf69fe8e724f16af52f6492cd52ffb6db1a" as const

export interface CoinEffectCompatibilitySpan {
  fromSeq: number
  throughSeq: number
  protocol: 1 | 2
  rulesetHash: string
  throughHash: string
  throughStateHash: string
}

export interface CoinEffectCompatibilityProfile {
  profile: string
  genesisHash: string
  before: { seq: number; hash: string }
  spans: readonly CoinEffectCompatibilitySpan[]
  traceRulesetHash: string
  effectTraceHash: string
}

export const COIN_EFFECT_COMPATIBILITY_PROFILES: readonly CoinEffectCompatibilityProfile[] = Object.freeze([
  Object.freeze({
    profile: "systema.coin-effects.prod-pretrace.v1",
    genesisHash: "1a5bbf1d05ba66b8852ef746654a907428f6ad29a7ad8ccb018bd7df17b52a0b",
    before: Object.freeze({ seq: 0, hash: "1a5bbf1d05ba66b8852ef746654a907428f6ad29a7ad8ccb018bd7df17b52a0b" }),
    spans: Object.freeze([
      Object.freeze({
        fromSeq: 1,
        throughSeq: 3285,
        protocol: 1,
        rulesetHash: RETAINED_V1_EXECUTOR_HASH,
        throughHash: "47b4362aed112b5ebf377ab312d523d419e35dc7bf5ceef2adaf496ca8eeef29",
        throughStateHash: "a6b42005cb27b2defe730385d5dee1c3587c36ac5633ae8c2b46d6e541815d2a",
      }),
      Object.freeze({
        fromSeq: 3286,
        throughSeq: 3352,
        protocol: 2,
        rulesetHash: "4504cc55b354ec2d6f834f8e938aa0fe2faa5c01f200445b80e48d4005e49a55",
        throughHash: "efec506caa288c60f58d01c220170fe85f93f8f87f7b646563836d5e446bfe17",
        throughStateHash: "8e4fcda867b8a8b50c8b21b3b916e02c185bbeca780df783e557dfadc4fd92c4",
      }),
      Object.freeze({
        fromSeq: 3353,
        throughSeq: 3746,
        protocol: 2,
        rulesetHash: "955f3108ad5aafd013405e122196ed8daa50249d6b963793bec4cfcc817ed5ff",
        throughHash: "42f1e971304ee58122f1cf30c2dcbabb25eab74983cf8dc4eae07980ef16d939",
        throughStateHash: "8e0e0387822af4f5e1c73298eae9bfade6d0b84df124c904be5c5411074594e5",
      }),
    ]),
    traceRulesetHash: COIN_EFFECT_TRACE_RULESET,
    effectTraceHash: "aa81d3ee621da56515ffb6f5f1b42948cc52cb1474fa3927ba9408e59430ccbe",
  }),
  Object.freeze({
    profile: "systema.coin-effects.staging-pretrace.v1",
    genesisHash: "8e6464aee7a9f9a0219618e41ac1f95574fe65657d50f3d9aca6d4672787f3c7",
    before: Object.freeze({ seq: 0, hash: "8e6464aee7a9f9a0219618e41ac1f95574fe65657d50f3d9aca6d4672787f3c7" }),
    spans: Object.freeze([
      Object.freeze({
        fromSeq: 1,
        throughSeq: 80938,
        protocol: 1,
        rulesetHash: RETAINED_V1_EXECUTOR_HASH,
        throughHash: "67af2f06582d57862925b1a1f9f0a8f99cde118b8d4e21836508bc51d4a61a44",
        throughStateHash: "5f9e79586f144477fcfc608691b718a0272a985a56e3bec0756e572d696a0f72",
      }),
      Object.freeze({
        fromSeq: 80939,
        throughSeq: 84943,
        protocol: 2,
        rulesetHash: "4504cc55b354ec2d6f834f8e938aa0fe2faa5c01f200445b80e48d4005e49a55",
        throughHash: "64226e810568ba19b20046f03f068df0a90d440d2e6c098e7c90a46670f988c0",
        throughStateHash: "cdccb132413a3a3cd9299b9e8516c8a9e364da179aab9b28e7d6d94df451572a",
      }),
      Object.freeze({
        fromSeq: 84944,
        throughSeq: 113907,
        protocol: 2,
        rulesetHash: "955f3108ad5aafd013405e122196ed8daa50249d6b963793bec4cfcc817ed5ff",
        throughHash: "fbf2c92466f1ca8faec4de5af292dce837d2d0fe061d530eb1fd62bae7a594b2",
        throughStateHash: "fb8d274c3414dc642d30585d6c6578f08f14f80d53012bd6e80e54f9bf0b53be",
      }),
    ]),
    traceRulesetHash: COIN_EFFECT_TRACE_RULESET,
    effectTraceHash: "863d5926dcab37754d35e6dc731163b446d446e54b5abeda25c84504bb68bbcb",
  }),
])

export interface GovernanceBedrockCommitment {
  attestationSeq: number
  attestationHash: string
  manifestHash: string
  governanceAtCommit: string
}

/**
 * The manifest is operator-supplied bytes until the proved record binds its exact SHA-256 to the
 * governance office in force immediately before the ATTESTATION. Keep this as a replay lifecycle:
 * checking only the final governance key would silently reinterpret commitments across rotation.
 */
export class GovernanceBedrockBinding {
  private priorGovernance: string | null = null
  private commitment: GovernanceBedrockCommitment | null = null

  constructor(
    private readonly attestation: AnyEventEnvelope,
    readonly manifestHash: string,
  ) {}

  onGenesis(state: CoreState): void {
    this.priorGovernance = state.keys.governance
  }

  onFact(event: AnyEventEnvelope, state: CoreState): void {
    if (event.seq === this.attestation.seq) {
      if (event.hash !== this.attestation.hash || event.kind !== "ATTESTATION" ||
          event.payload.actId !== BEDROCK_ATTESTATION_ID || event.payload.actHash !== this.manifestHash) {
        throw new Error("bedrock provenance commitment differs from the selected record")
      }
      if (!this.priorGovernance) {
        throw new Error("retained replay did not capture governance before the bedrock commitment")
      }
      if (event.actor !== this.priorGovernance) {
        throw new Error("bedrock manifest commitment was not made by the governance key at commit")
      }
      this.commitment = {
        attestationSeq: event.seq,
        attestationHash: event.hash,
        manifestHash: this.manifestHash,
        governanceAtCommit: this.priorGovernance,
      }
    }
    this.priorGovernance = state.keys.governance
  }

  finish(): GovernanceBedrockCommitment {
    if (!this.commitment) throw new Error("retained replay did not reach the bedrock provenance commitment")
    return this.commitment
  }
}

/** Select the same exact-hash ATTESTATION used by systema-verify; replay proves its signature. */
export function prepareGovernanceBedrockBinding(
  events: readonly AnyEventEnvelope[],
  manifestHash: string,
): GovernanceBedrockBinding {
  if (!hex64.test(manifestHash)) throw new Error("bedrock manifest has an invalid SHA-256")
  const attestation = events.find(event =>
    event.kind === "ATTESTATION" &&
    event.payload.actId === BEDROCK_ATTESTATION_ID &&
    event.payload.actHash === manifestHash)
  if (!attestation || attestation.seq <= 0) {
    throw new Error("event record does not contain the governance bedrock manifest commitment")
  }
  return new GovernanceBedrockBinding(attestation, manifestHash)
}

/** Prove the commitment in a side-effect-free retained replay before any assay-backed write. */
export async function proveGovernanceBedrockCommitment(
  events: readonly AnyEventEnvelope[],
  snapshot: CoreState | undefined,
  manifestHash: string,
  rulesetRoot = join(process.cwd(), "rulesets"),
  replayOptions: Pick<MixedRecordReplayOptions, "resolveRuleset" | "resolveV1Execution"> = {},
): Promise<GovernanceBedrockCommitment> {
  const binding = prepareGovernanceBedrockBinding(events, manifestHash)
  await replayMixedRecord(events, {
    snapshot,
    rulesetRoot,
    ...(replayOptions.resolveRuleset ? { resolveRuleset: replayOptions.resolveRuleset } : {}),
    ...(replayOptions.resolveV1Execution ? { resolveV1Execution: replayOptions.resolveV1Execution } : {}),
    onGenesis: state => { binding.onGenesis(state) },
    onFact: ({ event, state }) => { binding.onFact(event, state) },
  })
  return binding.finish()
}

interface WireCoinAssay {
  schema: CoinAssayState["schema"]
  bedrockManifestHash: string
  throughSeq: number
  stacks: Record<string, Array<{
    id: string
    printedBase: string
    remainingBase: string
    origin: CoinAssayState["stacks"][string][number]["origin"]
  }>>
  smelts: Record<string, {
    ingotId: string
    seq: number
    eventHash: string
    entityFp: string
    consumedBase: string
    fragments: Array<{
      lotId: string
      amountBase: string
      origin: CoinAssayState["stacks"][string][number]["origin"]
    }>
  }>
}

interface CoinAssayCheckpoint {
  checkpoint: typeof CHECKPOINT_KIND
  version: 1
  head: { seq: number; hash: string; ts: string }
  assayHash: string
  assay: WireCoinAssay
}

export interface LoadedCoinAssayCheckpoint {
  /** Throws until `proveCoinAssayCheckpoint` reconstructs this checkpoint's exact prefix. */
  readonly assay: CoinAssayState
  head: CoinAssayCheckpoint["head"]
  expectedGenesisHash: string
}

interface CoinAssayCheckpointProofState {
  canonicalAssay: string
  assay: CoinAssayState
  proved: boolean
}

/** Loaded checkpoint bytes are inert until their complete prefix has independently rebuilt. */
const checkpointProof = new WeakMap<LoadedCoinAssayCheckpoint, CoinAssayCheckpointProofState>()

const sha256 = (text: string | Buffer): string => createHash("sha256").update(text).digest("hex")

type ProjectionCoinEffect =
  | { t: "coin-credit"; fp: string; amountBase: bigint; reason: string; ref?: string }
  | { t: "coin-debit"; fp: string; amountBase: bigint; reason: string; ref?: string }

interface CoinTraceExecution {
  evolveFactV1: (state: CoreState, event: EventEnvelope) => Outcome
  evolveFactV2: (state: CoreState, event: EventEnvelopeV2) => Outcome
}

interface CoinSurface {
  balances: Record<string, bigint>
  supply: {
    coinMintedBase: bigint
    coinBurnedBase: bigint
    escrowPoolBase: bigint
  }
}

const coinSurface = (state: CoreState): CoinSurface => ({
  balances: Object.fromEntries(Object.entries(state.actors).map(([fp, actor]) => [fp, actor.balanceBase])),
  supply: {
    coinMintedBase: state.supply.coinMintedBase,
    coinBurnedBase: state.supply.coinBurnedBase,
    escrowPoolBase: state.supply.escrowPoolBase,
  },
})

function coinEffects(outcome: Outcome): ProjectionCoinEffect[] {
  const effects: ProjectionCoinEffect[] = []
  for (const raw of outcome.fx ?? []) {
    if (raw.t !== "coin-credit" && raw.t !== "coin-debit") continue
    const effect = raw as Partial<ProjectionCoinEffect>
    if (typeof effect.fp !== "string" || !effect.fp || typeof effect.amountBase !== "bigint" || effect.amountBase <= 0n ||
      typeof effect.reason !== "string" || !effect.reason || (effect.ref !== undefined && (typeof effect.ref !== "string" || !effect.ref))) {
      throw new Error("coin-effect compatibility trace emitted a malformed coin effect")
    }
    effects.push(effect as ProjectionCoinEffect)
  }
  return effects
}

const delta = (after: bigint, before: bigint): bigint => after - before

function assertSameCoinSurface(expected: CoinSurface, actual: CoinSurface, seq: number): void {
  const fps = new Set([...Object.keys(expected.balances), ...Object.keys(actual.balances)])
  for (const fp of [...fps].sort()) {
    if ((expected.balances[fp] ?? 0n) !== (actual.balances[fp] ?? 0n)) {
      throw new Error(`coin-effect compatibility diverged from retained balance at seq ${seq} for ${fp}`)
    }
  }
  for (const key of ["coinMintedBase", "coinBurnedBase", "escrowPoolBase"] as const) {
    if (expected.supply[key] !== actual.supply[key]) {
      throw new Error(`coin-effect compatibility diverged from retained ${key} at seq ${seq}`)
    }
  }
}

function assertTraceReconciles(
  event: AnyEventEnvelope,
  before: CoinSurface,
  after: CoinSurface,
  effects: readonly ProjectionCoinEffect[],
): void {
  const traced = new Map<string, bigint>()
  let minted = 0n
  let burned = 0n
  let escrowIn = 0n
  let escrowOut = 0n
  const mintReasons = new Set([
    "ACT_ACCEPTANCE",
    "CHALLENGE_EXPIRED_REFUND", // Law 31e (payoff.v2): the clock refunds a filing burn
    "CHALLENGE_UPHELD",
    "COMPENSATION",
    "CONTEST_VOID_REFUND", // Amendment 17 Part P rider 1: a contest voided with its target refunds its burn
    "CORRECT_UPHELD", // Amendment 17 Part O item 2.6: an upheld correction's award, CORRECT_AWARD_BASE
    "CORRECT_UPHELD_REFUND", // …and the refund of its 2-coin burn, which it mirrors as compensation does
    "EDGE_ROYALTY",
    "EDGE_WRITER_YIELD",
    "HOLDBACK_RELEASE",
  ])
  const burnReasons = new Set(["CHALLENGE_BURN", "SMELT"])
  const escrowInReasons = new Set(["RAID_STAKE", "STAKE"])
  const escrowOutReasons = new Set([
    "AUTHOR_ATTEST_REFUND", // Amendment 17 Part O item 4: an upheld challenge returns the author's own attestations
    "NO_VERDICT_REFUND", // Amendment 18 decision 66: a sealed market at its round cap returns every coin stake
    "STAKE_REFUND", "STAKE_SETTLEMENT",
    "RAID_FAILED_REFUND", // Amendment 18 decision 64: a failed raid returns the raiders' coins
    "RAID_FORFEIT", // Amendment 19 decision 67: a failed raid's coins go from escrow to the act's attesters
  ])
  for (const effect of effects) {
    const sign = effect.t === "coin-credit" ? 1n : -1n
    traced.set(effect.fp, (traced.get(effect.fp) ?? 0n) + sign * effect.amountBase)
    if (effect.t === "coin-credit" && mintReasons.has(effect.reason)) minted += effect.amountBase
    else if (effect.t === "coin-debit" && burnReasons.has(effect.reason)) burned += effect.amountBase
    else if (effect.t === "coin-debit" && escrowInReasons.has(effect.reason)) escrowIn += effect.amountBase
    else if (effect.t === "coin-credit" && escrowOutReasons.has(effect.reason)) escrowOut += effect.amountBase
    else throw new Error(`coin-effect compatibility encountered unclassified ${effect.t} reason ${effect.reason} at seq ${event.seq}`)
  }
  const fps = new Set([...Object.keys(before.balances), ...Object.keys(after.balances), ...traced.keys()])
  for (const fp of [...fps].sort()) {
    const folded = delta(after.balances[fp] ?? 0n, before.balances[fp] ?? 0n)
    if ((traced.get(fp) ?? 0n) !== folded) {
      throw new Error(`coin-effect compatibility does not reconcile seq ${event.seq} balance delta for ${fp}`)
    }
  }
  if (minted !== delta(after.supply.coinMintedBase, before.supply.coinMintedBase) ||
    burned !== delta(after.supply.coinBurnedBase, before.supply.coinBurnedBase) ||
    escrowIn - escrowOut !== delta(after.supply.escrowPoolBase, before.supply.escrowPoolBase)) {
    throw new Error(`coin-effect compatibility does not reconcile seq ${event.seq} supply deltas`)
  }
}

const lastSpan = (profile: CoinEffectCompatibilityProfile): CoinEffectCompatibilitySpan =>
  profile.spans[profile.spans.length - 1]

const profileForGenesis = (genesisHash: string): CoinEffectCompatibilityProfile | undefined =>
  COIN_EFFECT_COMPATIBILITY_PROFILES.find(profile => profile.genesisHash === genesisHash)

export function validateClosedCoinEffectProfile(
  events: readonly AnyEventEnvelope[],
  profile: CoinEffectCompatibilityProfile,
): void {
  if (!hex64.test(profile.genesisHash) || !hex64.test(profile.traceRulesetHash) ||
      !hex64.test(profile.effectTraceHash) || !profile.spans.length) {
    throw new Error(`${profile.profile} has an invalid closed profile commitment`)
  }
  const before = events[profile.before.seq]
  if (!before || before.seq !== profile.before.seq || before.hash !== profile.before.hash) {
    throw new Error(`${profile.profile} does not match its pre-epoch record boundary`)
  }
  let expectedFrom = profile.before.seq + 1
  for (const span of profile.spans) {
    if (span.fromSeq !== expectedFrom || span.throughSeq < span.fromSeq ||
        (span.protocol !== 1 && span.protocol !== 2) || !hex64.test(span.rulesetHash) ||
        !hex64.test(span.throughHash) || !hex64.test(span.throughStateHash)) {
      throw new Error(`${profile.profile} has an invalid span definition`)
    }
    const closing = events[span.throughSeq]
    if (!closing || closing.seq !== span.throughSeq || closing.hash !== span.throughHash) {
      throw new Error(`${profile.profile} is incomplete or differs at its closed seq ${span.throughSeq}`)
    }
    for (let seq = span.fromSeq; seq <= span.throughSeq; seq++) {
      const event = events[seq]
      const matchesProtocol = span.protocol === 1
        ? Boolean(event && !("protocol" in event) && span.rulesetHash === RETAINED_V1_EXECUTOR_HASH)
        : Boolean(event && "protocol" in event && event.protocol === 2 && event.cause.rulesetHash === span.rulesetHash)
      if (!event || event.seq !== seq || !matchesProtocol) {
        throw new Error(`${profile.profile} differs from its reviewed ruleset epoch at seq ${seq}`)
      }
    }
    expectedFrom = span.throughSeq + 1
  }
}

/** Stateful, testable projection adapter for one exact already-closed no-trace epoch. */
export class RetainedCoinEffectCompatibility {
  private parallel: CoreState | null = null
  private completed = false
  private readonly traceDigest = createHash("sha256")

  constructor(
    readonly profile: CoinEffectCompatibilityProfile,
    private readonly trace: CoinTraceExecution,
  ) {}

  onGenesis(state: CoreState): void {
    if (this.profile.before.seq === 0) this.parallel = stateFromJson(stateToJson(state))
  }

  effectsFor(event: AnyEventEnvelope, retainedOutcome: Outcome, retainedState: CoreState): NonNullable<Outcome["fx"]> {
    if (event.seq === this.profile.before.seq) {
      this.parallel = stateFromJson(stateToJson(retainedState))
      return retainedOutcome.fx ?? []
    }
    const final = lastSpan(this.profile).throughSeq
    if (event.seq < this.profile.spans[0].fromSeq || event.seq > final) {
      return retainedOutcome.fx ?? []
    }
    if (!this.parallel) throw new Error(`${this.profile.profile} did not observe its pre-epoch state`)
    if (coinEffects(retainedOutcome).length) {
      throw new Error(`${this.profile.profile} retained reducer unexpectedly emitted coin effects at seq ${event.seq}`)
    }

    const span = this.profile.spans.find(candidate =>
      event.seq >= candidate.fromSeq && event.seq <= candidate.throughSeq)
    if (!span) throw new Error(`${this.profile.profile} has no span for seq ${event.seq}`)
    const before = coinSurface(this.parallel)
    let tracedOutcome: Outcome
    if (span.protocol === 1) {
      if ("protocol" in event) throw new Error(`${this.profile.profile} received a v2 fact in its v1 span at seq ${event.seq}`)
      tracedOutcome = this.trace.evolveFactV1(this.parallel, event)
    } else {
      if (!("protocol" in event) || event.protocol !== 2) {
        throw new Error(`${this.profile.profile} received a v1 fact in its v2 span at seq ${event.seq}`)
      }
      tracedOutcome = this.trace.evolveFactV2(this.parallel, event)
    }
    if (!tracedOutcome.accepted) {
      throw new Error(`${this.profile.profile} trace ruleset refused seq ${event.seq}: ${tracedOutcome.reason ?? "no reason"}`)
    }
    const traced = coinEffects(tracedOutcome)
    const after = coinSurface(this.parallel)
    assertTraceReconciles(event, before, after, traced)
    assertSameCoinSurface(coinSurface(retainedState), after, event.seq)
    this.traceDigest.update(canonical({ seq: event.seq, kind: event.kind, effects: traced })).update("\n")

    if (event.seq === span.throughSeq) {
      const tracedHash = stateHashOf(this.parallel)
      const retainedHash = stateHashOf(retainedState)
      if (tracedHash !== retainedHash || retainedHash !== span.throughStateHash) {
        throw new Error(`${this.profile.profile} parallel fold did not rejoin its committed state at seq ${event.seq}`)
      }
    }
    if (event.seq === final) {
      const traceHash = this.traceDigest.digest("hex")
      if (traceHash !== this.profile.effectTraceHash) {
        throw new Error(`${this.profile.profile} effect trace digest mismatch`)
      }
      this.completed = true
    }
    return tracedOutcome.fx ?? []
  }

  finish(): void {
    if (!this.completed) throw new Error(`${this.profile.profile} did not reach its closed boundary`)
  }
}

export async function prepareCoinEffectCompatibility(
  events: readonly AnyEventEnvelope[],
  rulesetRoot = join(process.cwd(), "rulesets"),
): Promise<RetainedCoinEffectCompatibility | null> {
  const genesisHash = events[0]?.hash
  const profile = genesisHash ? profileForGenesis(genesisHash) : undefined
  if (!profile) return null
  const headSeq = events.at(-1)?.seq ?? -1
  if (headSeq <= profile.before.seq) return null
  validateClosedCoinEffectProfile(events, profile)
  const resolveExecutionV2 = withExecutionTransitionCompatibility(
    createRetainedExecutionResolver(rulesetRoot),
    events,
  )
  const [executionV1, executionV2] = await Promise.all([
    createRetainedExecutionResolverV1(rulesetRoot)(profile.traceRulesetHash),
    resolveExecutionV2(profile.traceRulesetHash),
  ])
  if (!executionV1 || !executionV2) {
    throw new Error(`${profile.profile} trace ruleset ${profile.traceRulesetHash} is unavailable`)
  }
  return new RetainedCoinEffectCompatibility(profile, {
    evolveFactV1: executionV1.evolveFactV1,
    evolveFactV2: executionV2.evolveFactV2,
  })
}

function loadManifest(): { manifest: BedrockManifest; hash: string } {
  const path = process.env.BEDROCK_MANIFEST_PATH || join(process.cwd(), DEFAULT_MANIFEST)
  const bytes = readFileSync(/* turbopackIgnore: true */ path)
  return {
    manifest: JSON.parse(bytes.toString("utf8")) as BedrockManifest,
    hash: createHash("sha256").update(bytes).digest("hex"),
  }
}

function assayWire(assay: CoinAssayState): WireCoinAssay {
  return {
    schema: assay.schema,
    bedrockManifestHash: assay.bedrockManifestHash,
    throughSeq: assay.throughSeq,
    stacks: Object.fromEntries(Object.entries(assay.stacks).map(([fp, stack]) => [fp, stack.map(lot => ({
      ...lot,
      printedBase: lot.printedBase.toString(),
      remainingBase: lot.remainingBase.toString(),
    }))])),
    smelts: Object.fromEntries(Object.entries(assay.smelts).map(([id, smelt]) => [id, {
      ...smelt,
      consumedBase: smelt.consumedBase.toString(),
      fragments: smelt.fragments.map(fragment => ({ ...fragment, amountBase: fragment.amountBase.toString() })),
    }])),
  }
}

function decimal(value: unknown, label: string): bigint {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]*)$/.test(value)) throw new Error(`${label} is not a canonical base-unit integer`)
  const parsed = BigInt(value)
  if (parsed <= 0n) throw new Error(`${label} is not positive`)
  return parsed
}

function validateOrigin(lotId: string, origin: CoinAssayState["stacks"][string][number]["origin"], label: string): void {
  if (origin?.era === "bedrock") {
    if (lotId !== `bedrock:block:${origin.block}` || !hex64.test(origin.blockHash)) {
      throw new Error(`${label} has an invalid bedrock origin`)
    }
  } else if (origin?.era === "event") {
    if (lotId !== `event:${origin.seq}:${origin.effectIndex}` || !hex64.test(origin.eventHash) || !origin.reason) {
      throw new Error(`${label} has an invalid event origin`)
    }
  } else throw new Error(`${label} has an unknown origin`)
}

function assayFromWire(wire: WireCoinAssay): CoinAssayState {
  if (wire?.schema !== "systema.coin-lots.v1") throw new Error("unsupported coin assay checkpoint schema")
  if (!hex64.test(wire.bedrockManifestHash)) throw new Error("coin assay checkpoint has an invalid bedrock hash")
  if (!Number.isSafeInteger(wire.throughSeq) || wire.throughSeq < 0) throw new Error("coin assay checkpoint has an invalid sequence")
  if (!wire.stacks || typeof wire.stacks !== "object" || !wire.smelts || typeof wire.smelts !== "object") {
    throw new Error("coin assay checkpoint has invalid collections")
  }
  const lotIds = new Set<string>()
  const stacks: CoinAssayState["stacks"] = {}
  for (const [fp, stack] of Object.entries(wire.stacks)) {
    if (!fp || !Array.isArray(stack)) throw new Error("coin assay checkpoint has an invalid actor stack")
    stacks[fp] = stack.map((lot, index) => {
      if (!lot?.id || lotIds.has(lot.id)) throw new Error(`duplicate or invalid coin lot ${String(lot?.id)}`)
      lotIds.add(lot.id)
      const printedBase = decimal(lot.printedBase, `${fp} lot ${index} printedBase`)
      const remainingBase = decimal(lot.remainingBase, `${fp} lot ${index} remainingBase`)
      if (remainingBase > printedBase) throw new Error(`${fp} lot ${index} exceeds its printed amount`)
      validateOrigin(lot.id, lot.origin, `${fp} lot ${index}`)
      return { ...lot, printedBase, remainingBase }
    })
  }
  const smelts: CoinAssayState["smelts"] = {}
  for (const [id, smelt] of Object.entries(wire.smelts)) {
    if (id !== smelt?.ingotId || id !== `ingot:${smelt.seq}` || !hex64.test(smelt.eventHash) || !Array.isArray(smelt.fragments)) {
      throw new Error(`coin assay checkpoint has an invalid smelt ${id}`)
    }
    const consumedBase = decimal(smelt.consumedBase, `${id} consumedBase`)
    const fragments = smelt.fragments.map((fragment, index) => {
      validateOrigin(fragment.lotId, fragment.origin, `${id} fragment ${index}`)
      return { ...fragment, amountBase: decimal(fragment.amountBase, `${id} fragment ${index}`) }
    })
    if (fragments.reduce((sum, fragment) => sum + fragment.amountBase, 0n) !== consumedBase) {
      throw new Error(`${id} fragments do not equal its consumed amount`)
    }
    smelts[id] = { ...smelt, consumedBase, fragments }
  }
  return { ...wire, stacks, smelts }
}

export function writeCoinAssayCheckpoint(
  path: string,
  assay: CoinAssayState,
  head: Pick<AnyEventEnvelope, "seq" | "hash" | "ts">,
): void {
  if (assay.throughSeq !== head.seq || !hex64.test(head.hash)) throw new Error("coin assay does not name its checkpoint head")
  const wire = assayWire(assay)
  const checkpoint: CoinAssayCheckpoint = {
    checkpoint: CHECKPOINT_KIND,
    version: 1,
    head: { seq: head.seq, hash: head.hash, ts: head.ts },
    assayHash: sha256(canonical(wire)),
    assay: wire,
  }
  replaceDurableFile(path, `${canonical(checkpoint)}\n`)
}

/** Parse a rebuildable assay cache. `proveCoinAssayCheckpoint` must run before it can be used. */
export function loadCoinAssayCheckpoint(dir: string): LoadedCoinAssayCheckpoint | null {
  const path = process.env.COIN_ASSAY_CHECKPOINT_PATH || join(dir, CHECKPOINT_FILE)
  if (!existsSync(/* turbopackIgnore: true */ path)) return null
  const raw = readFileSync(/* turbopackIgnore: true */ path, "utf8")
  if (!raw.endsWith("\n")) throw new Error("torn coin assay checkpoint")
  let parsed: CoinAssayCheckpoint
  try { parsed = JSON.parse(raw) as CoinAssayCheckpoint } catch { throw new Error("invalid coin assay checkpoint JSON") }
  if (parsed.checkpoint !== CHECKPOINT_KIND || parsed.version !== 1 || !hex64.test(parsed.assayHash)) {
    throw new Error("unsupported coin assay checkpoint")
  }
  if (!Number.isSafeInteger(parsed.head?.seq) || parsed.head.seq < 0 || !hex64.test(parsed.head?.hash) || !Number.isFinite(Date.parse(parsed.head?.ts))) {
    throw new Error("coin assay checkpoint has an invalid head")
  }
  if (sha256(canonical(parsed.assay)) !== parsed.assayHash) throw new Error("coin assay checkpoint hash mismatch")
  const { manifest, hash } = loadManifest()
  if (parsed.assay.bedrockManifestHash !== hash) throw new Error("coin assay checkpoint names a different bedrock manifest")
  const compatibilityProfile = profileForGenesis(manifest.source.eventGenesis.hash)
  if (compatibilityProfile && parsed.head.seq < lastSpan(compatibilityProfile).throughSeq) {
    throw new Error(
      `coin assay checkpoint predates closed compatibility boundary ${lastSpan(compatibilityProfile).throughSeq}; rebuild the assay from genesis`,
    )
  }
  const assay = assayFromWire(parsed.assay)
  const bedrockLots = new Map<string, BedrockManifest["entities"][number]["lots"][number]>(
    manifest.entities.flatMap(entity => entity.lots.map(lot => [lot.id, lot])),
  )
  const assayOrigins = [
    ...Object.values(assay.stacks).flat().map(lot => ({ lotId: lot.id, printedBase: lot.printedBase, origin: lot.origin })),
    ...Object.values(assay.smelts).flatMap(smelt => smelt.fragments.map(fragment => ({ lotId: fragment.lotId, printedBase: null, origin: fragment.origin }))),
  ]
  for (const item of assayOrigins) {
    if (item.origin.era !== "bedrock") continue
    const bedrock = bedrockLots.get(item.lotId)
    if (!bedrock || bedrock.blockHash !== item.origin.blockHash || (item.printedBase !== null && BigInt(bedrock.printedBase) !== item.printedBase)) {
      throw new Error(`${item.lotId} does not match the selected bedrock manifest`)
    }
  }
  if (assay.throughSeq !== parsed.head.seq) throw new Error("coin assay checkpoint sequence does not name its head")
  const loaded = {
    head: parsed.head,
    expectedGenesisHash: manifest.source.eventGenesis.hash,
  } as LoadedCoinAssayCheckpoint
  Object.defineProperty(loaded, "assay", {
    enumerable: true,
    get: () => {
      const proof = checkpointProof.get(loaded)
      if (!proof?.proved) {
        throw new Error("coin assay checkpoint has not been proved by deterministic prefix replay")
      }
      return proof.assay
    },
  })
  checkpointProof.set(loaded, { canonicalAssay: canonical(parsed.assay), assay, proved: false })
  return loaded
}

function requireProvedCheckpoint(loaded: LoadedCoinAssayCheckpoint): void {
  if (!checkpointProof.get(loaded)?.proved) {
    throw new Error("coin assay checkpoint has not been proved by deterministic prefix replay")
  }
}

/**
 * Rebuild the checkpoint's complete canonical prefix before allowing its parsed lots to influence
 * suffix recovery or a database projection. A fresh self-checksum cannot authenticate altered lot
 * amounts, reasons, or stack order; exact deterministic reconstruction can.
 */
export async function proveCoinAssayCheckpoint(
  loaded: LoadedCoinAssayCheckpoint,
  events: readonly AnyEventEnvelope[],
  snapshot: CoreState | undefined,
  rulesetRoot?: string,
  replayHooks: Pick<MixedRecordReplayOptions, "resolveV1Execution"> = {},
): Promise<CoinAssayRebuildProof> {
  const proofState = checkpointProof.get(loaded)
  if (!proofState) throw new Error("coin assay checkpoint was not loaded by the checkpoint parser")
  const checkpointEvent = events[loaded.head.seq]
  if (!checkpointEvent || checkpointEvent.seq !== loaded.head.seq ||
      checkpointEvent.hash !== loaded.head.hash || checkpointEvent.ts !== loaded.head.ts) {
    throw new Error("coin assay checkpoint does not name its canonical event")
  }
  const prefix = events.slice(0, loaded.head.seq + 1)
  const rebuilt = await rebuildCoinAssayWithProof(prefix, snapshot, rulesetRoot, replayHooks)
  if (!rebuilt) throw new Error("bedrock manifest belongs to a different record genesis")
  if (canonical(assayWire(rebuilt.assay)) !== proofState.canonicalAssay) {
    throw new Error("coin assay checkpoint does not equal deterministic prefix reconstruction")
  }
  // Recover from the independently derived object, never from the merely self-consistent bytes.
  proofState.assay = rebuilt.assay
  proofState.proved = true
  return rebuilt
}

/** Apply only the canonical suffix after a checkpoint while v2 already re-proves its decisions. */
export function recoverCoinAssayEvent(
  loaded: LoadedCoinAssayCheckpoint,
  event: AnyEventEnvelope,
  outcome: Outcome,
  state: CoreState,
): void {
  requireProvedCheckpoint(loaded)
  if (event.seq <= loaded.head.seq) return
  applyCoinEffects(loaded.assay, event, outcome.fx ?? [])
  assertAssayBalances(loaded.assay, state.actors)
}

export function finishCoinAssayRecovery(
  loaded: LoadedCoinAssayCheckpoint,
  events: readonly AnyEventEnvelope[],
  state: CoreState,
): void {
  requireProvedCheckpoint(loaded)
  if (events[0]?.seq !== 0 || events[0].hash !== loaded.expectedGenesisHash) {
    throw new Error("bedrock manifest belongs to a different record genesis")
  }
  const compatibilityProfile = profileForGenesis(loaded.expectedGenesisHash)
  if (compatibilityProfile) validateClosedCoinEffectProfile(events, compatibilityProfile)
  const checkpointEvent = events[loaded.head.seq]
  if (!checkpointEvent || checkpointEvent.seq !== loaded.head.seq || checkpointEvent.hash !== loaded.head.hash || checkpointEvent.ts !== loaded.head.ts) {
    throw new Error("coin assay checkpoint does not name its canonical event")
  }
  const eventOrigins = [
    ...Object.values(loaded.assay.stacks).flat().map(lot => lot.origin),
    ...Object.values(loaded.assay.smelts).flatMap(smelt => [
      { era: "event" as const, seq: smelt.seq, effectIndex: 0, eventHash: smelt.eventHash, reason: "SMELT" },
      ...smelt.fragments.map(fragment => fragment.origin),
    ]),
  ]
  for (const origin of eventOrigins) {
    if (origin.era !== "event") continue
    if (events[origin.seq]?.hash !== origin.eventHash) throw new Error(`coin assay origin event:${origin.seq} is not canonical`)
  }
  const head = events.at(-1)
  if (!head || loaded.assay.throughSeq !== head.seq) throw new Error("coin assay recovery did not reach the canonical head")
  assertAssayBalances(loaded.assay, state.actors)
}

/** Return null for a different kingdom's genesis; a production cast then refuses explicitly. */
export function initCoinAssayForRecord(genesis: AnyEventEnvelope): CoinAssayState | null {
  const { manifest, hash } = loadManifest()
  if (genesis.seq !== 0 || genesis.hash !== manifest.source.eventGenesis.hash) return null
  return initCoinAssay(manifest, hash)
}

export interface CoinAssayRebuildProof {
  assay: CoinAssayState
  replay: MixedRecordReplay
  coinEffectCompatibilities: CoinEffectCompatibilityProfile[]
  bedrockCommitment: GovernanceBedrockCommitment
}

/**
 * Rebuild the complete assay only after proving the whole cut, applying every v2 fact through
 * its retained transition. This is intentionally async: ruleset source must be integrity-checked.
 */
export async function rebuildCoinAssay(
  events: readonly AnyEventEnvelope[],
  snapshot: CoreState | undefined,
  rulesetRoot?: string,
): Promise<CoinAssayState | null> {
  return (await rebuildCoinAssayWithProof(events, snapshot, rulesetRoot))?.assay ?? null
}

/** Rebuild with the retained-replay and closed coin-trace evidence needed by audit tools. */
export async function rebuildCoinAssayWithProof(
  events: readonly AnyEventEnvelope[],
  snapshot: CoreState | undefined,
  rulesetRoot?: string,
  observer: Pick<
    MixedRecordReplayOptions,
    "onGenesis" | "onFact" | "resolveRuleset" | "resolveV1Execution"
  > = {},
): Promise<CoinAssayRebuildProof | null> {
  if (!events.length) throw new Error("cannot assay an empty event record")
  const assay = initCoinAssayForRecord(events[0])
  if (!assay) return null
  const selectedRulesetRoot = rulesetRoot ?? join(process.cwd(), "rulesets")
  const bedrockBinding = prepareGovernanceBedrockBinding(events, assay.bedrockManifestHash)
  const compatibility = await prepareCoinEffectCompatibility(events, selectedRulesetRoot)
  const replay = await replayMixedRecord(events, {
    snapshot,
    rulesetRoot: selectedRulesetRoot,
    ...(observer.resolveRuleset ? { resolveRuleset: observer.resolveRuleset } : {}),
    ...(observer.resolveV1Execution ? { resolveV1Execution: observer.resolveV1Execution } : {}),
    onGenesis: async state => {
      try {
        assertAssayBalances(assay, state.actors)
      } catch (error) {
        throw new Error(`coin assay disagrees at genesis: ${error instanceof Error ? error.message : String(error)}`)
      }
      compatibility?.onGenesis(state)
      bedrockBinding.onGenesis(state)
      await observer.onGenesis?.(state)
    },
    onFact: async step => {
      const { event, outcome, state } = step
      const effects = compatibility?.effectsFor(event, outcome, state) ?? outcome.fx ?? []
      applyCoinEffects(assay, event, effects)
      try {
        assertAssayBalances(assay, state.actors)
      } catch (error) {
        throw new Error(
          `coin assay disagrees after ${event.kind} at seq ${event.seq}: ` +
          (error instanceof Error ? error.message : String(error)),
        )
      }
      bedrockBinding.onFact(event, state)
      await observer.onFact?.(step)
    },
  })
  compatibility?.finish()
  const bedrockCommitment = bedrockBinding.finish()
  return {
    assay,
    replay,
    coinEffectCompatibilities: compatibility ? [compatibility.profile] : [],
    bedrockCommitment,
  }
}
