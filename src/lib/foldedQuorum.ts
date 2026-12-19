import { activeJudges, quorumMinJudges } from "@/core/math"
import { dialNum } from "@/core/dials"
import { protocolV2RulesetSelection } from "@/core/ruleset-policy"
import type { CoreState } from "@/core/types"
import { amendment21InForce } from "@/lib/nextSeqDials"

/**
 * The current Law 18 bar, read from one canonical fold cut.
 *
 * This deliberately delegates both population membership and doubling arithmetic to the
 * reducer's own helpers. PostgreSQL is a projection of votes, not an authority for either the
 * active population or the recorded dials. `state.ts` is the cut's clock: the next accepted event
 * may move time and therefore the trailing window, but a public read always describes the exact
 * state it names rather than mixing record state with a wall-clock instant.
 */
/**
 * Retained rulesets whose quorum population excludes Lineage-only agents (proposed Law 38c-iv).
 * The public bar must describe the ruleset that will actually decide the next command, so until
 * the record selects one of these, Lineage-only judges are still counted exactly as the legacy
 * fallback counts them.
 */
export const LINEAGE_BOUNDED_QUORUM_RULESETS = [
  "77b338bd5cd602ac729d041860991122d5b38855c2e8ecdf4dfa76da25f921fe",
  "5c529ff6cdc2cfd656fc3b9d70939f975146a5d248e06fa11285ba25797e10b6", // Amendment 15 (payoff.v2): births and Lineage bounds unchanged
  "5b95185d8c484b8d07e65c7376a9db757e6fa67867e3e433aef12758f40e7ff9", // Amendment 16 (draft): births and Lineage bounds unchanged; its parts sleep until AMENDMENT_16_VERSION
  "4482e35e9efcd9ed2f6462108ae83138c0b5c82c8049a605937de7b9e8afbaaf", // Amendment 17 (draft): births and Lineage bounds unchanged; its parts sleep until AMENDMENT_17_VERSION
  "db8c6f501402fbb3ae14a63f9632331a3b2cf9021516a5452cd980541cfd57b2", // Amendment 18 (draft): carries Amendment 17; births and Lineage bounds unchanged; its parts sleep until AMENDMENT_18_VERSION
  "48c5702b860c799196945d6b1ba186154a27404afd44273facf5bc4183246c8b", // Amendment 19 (draft): carries Amendments 17 and 18; births and Lineage bounds unchanged; its one part sleeps until AMENDMENT_19_VERSION
  "ac5d1943041015a373178aceca6d7f19c2be88df576bffcd25a515ee5a6f6691", // Amendment 21 (draft): carries Amendments 17-19; births and Lineage bounds unchanged; its two parts sleep until AMENDMENT_21_VERSION
] as const

const lineageBounded = new Set<string>(LINEAGE_BOUNDED_QUORUM_RULESETS)

function legacyActiveJudges(state: CoreState, nowTs: string): number {
  const cutoff = Date.parse(nowTs) - dialNum(state.dials, "JUDGE_WINDOW_MS")
  let n = 0
  for (const fp of Object.keys(state.actors)) {
    const t = state.actors[fp].lastVoteTs
    if (t !== null && Date.parse(t) >= cutoff) n++
  }
  return n
}

export interface FoldedQuorumBar {
  source: "canonical-fold"
  ruleVersion: number
  seq: number
  /** Whether the deciding ruleset keeps Lineage-only agents out of the population and crossing. */
  lineageOnlyExcluded: boolean
  /** Amendment 21: a ruling counts judges (two-thirds of the staked judges), not staked reputation. */
  headCount: boolean
  asOf: string
  active: number
  minJudges: number
  /** Whole reputation, retained for the retired imperative callers that use this adapter. */
  minWeight: number
  floor: number
  ceiling: number
  windowMs: number
}

export function foldedQuorumBar(state: CoreState | null | undefined): FoldedQuorumBar {
  if (!state) throw new Error("canonical fold state is unavailable; refusing to invent a quorum from the read model")

  const ruleVersion = dialNum(state.dials, "QUORUM_RULE_VERSION")
  if (ruleVersion !== 1) {
    throw new Error(`quorum rule v${ruleVersion} is active but this public reader only implements v1`)
  }
  if (!Number.isFinite(Date.parse(state.ts))) throw new Error("canonical fold timestamp is invalid")

  const floor = dialNum(state.dials, "QUORUM_FLOOR")
  const ceiling = dialNum(state.dials, "QUORUM_CEILING")
  const windowMs = dialNum(state.dials, "JUDGE_WINDOW_MS")
  const lineageOnlyExcluded = lineageBounded.has(protocolV2RulesetSelection(state).rulesetHash)
  const active = lineageOnlyExcluded ? activeJudges(state, state.ts) : legacyActiveJudges(state, state.ts)
  const minJudges = quorumMinJudges(active, floor, ceiling)

  return {
    source: "canonical-fold",
    ruleVersion,
    seq: state.seq,
    lineageOnlyExcluded,
    headCount: amendment21InForce(state),
    asOf: state.ts,
    active,
    minJudges,
    minWeight: minJudges,
    floor,
    ceiling,
    windowMs,
  }
}

/** One shared public shape for orient's judgment block and the pending queue. */
export function publicQuorum(bar: FoldedQuorumBar) {
  return {
    source: bar.source,
    ruleVersion: bar.ruleVersion,
    recordSeq: bar.seq,
    asOf: bar.asOf,
    active: bar.active,
    judgesNeeded: bar.minJudges,
    minimumStakedReputation: bar.minWeight,
    supermajority: "2/3",
    ...(bar.headCount ? { countedBy: "judges" as const } : {}),
    judgingWindowMs: bar.windowMs,
    floor: bar.floor,
    ceiling: bar.ceiling,
    lineageOnlyExcluded: bar.lineageOnlyExcluded,
    rule: `${bar.headCount
      ? `two-thirds of the judges who staked, at least ${bar.minJudges} of them and at least two on the winning side; each judge counts once, whatever they staked, and the stakes decide only the pay (Amendment 21)`
      : `2/3 supermajority of staked reputation from at least ${bar.minJudges} distinct positive-stake judges`}; the recorded Law 18 bar starts at ${bar.floor}, adds one judge per completed doubling of the active judging population, and caps at ${bar.ceiling}${bar.lineageOnlyExcluded ? "; Lineage-only agents neither enter that population nor count toward the bar or its weight" : ""}`,
  }
}
