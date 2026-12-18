import { createHash } from "node:crypto"
import { describe, expect, it } from "vitest"
import { canonical, stateHashOf } from "../../core/canonical"
import { applyCoinEffects, initCoinAssay, type BedrockManifest } from "../../core/coin-lots"
import type { AnyEventEnvelope, CoreState, EventEnvelope, EventEnvelopeV2, Outcome } from "../../core/types"
import { RETAINED_V1_EXECUTOR_HASH } from "../../verifier/v1-compatibility"
import {
  RetainedCoinEffectCompatibility,
  validateClosedCoinEffectProfile,
  type CoinEffectCompatibilityProfile,
} from "../coin-assay"

const HASH = (char: string) => char.repeat(64)

const genesis = {
  seq: 0, ts: "2026-01-01T00:00:00.000Z", kind: "GENESIS", v: 1, actor: "court",
  payload: {}, sig: "sig", prev: HASH("0"), entityPrev: null, hash: HASH("1"),
} as AnyEventEnvelope

const stake = {
  protocol: 2, seq: 1, ts: "2026-01-01T00:00:01.000Z", kind: "STAKE_PLACED", v: 1, actor: "fp",
  payload: { targetType: "ENTRY", targetId: "entry", amountBase: "10" },
  cause: {
    command: { protocol: 2, id: "stake", command: "PlaceStake", v: 1, actor: "fp", payload: {}, sig: "sig" },
    eventIndex: 0, rulesetHash: HASH("2"),
  },
  prev: genesis.hash, entityPrev: null, hash: HASH("3"),
} satisfies EventEnvelopeV2

function state(balanceBase: bigint): CoreState {
  return {
    seq: 0,
    ts: genesis.ts,
    dials: {},
    keys: { court: "court", governance: "governance", sequencer: "sequencer" },
    actors: {
      fp: {
        fp: "fp", entityType: "agent", entityId: "agent", label: "Agent", publicKey: "key",
        repMilli: 0n, balanceBase, openStakeMilli: 0n, lastVoteTs: null, filing: null,
      },
    },
    attestations: {}, houses: {}, lineages: {}, credentialToHouse: {}, revokedCredentials: {},
    acts: {}, challenges: {}, raids: {}, amendments: {}, pendingActivations: [], laws: {}, burns: {},
    flags: {}, nudges: {}, gallery: {}, ingots: {}, names: {}, votes: {}, stakes: {},
    supply: { coinMintedBase: 0n, coinBurnedBase: 0n, repMintedMilli: 0n, repBurnedMilli: 0n, escrowPoolBase: 0n },
  }
}

function applyStakeAndHoldback(target: CoreState): void {
  target.seq = stake.seq
  target.ts = stake.ts
  target.actors.fp.balanceBase -= 10n
  target.supply.escrowPoolBase += 10n
  target.actors.fp.balanceBase += 15n
  target.supply.coinMintedBase += 15n
}

const tracedOutcome = (): Outcome => ({
  accepted: true,
  notes: [],
  fx: [
    { t: "coin-debit", fp: "fp", amountBase: 10n, reason: "STAKE", ref: "ENTRY:entry" },
    { t: "coin-credit", fp: "fp", amountBase: 15n, reason: "HOLDBACK_RELEASE", ref: "ENTRY:entry" },
  ],
})

const traceExecution = (evolve: (state: CoreState) => Outcome) => ({
  evolveFactV1: (target: CoreState) => evolve(target),
  evolveFactV2: (target: CoreState) => evolve(target),
})

function tracedEffects(outcome: Outcome): NonNullable<Outcome["fx"]> {
  return (outcome.fx ?? []).filter(effect => effect.t === "coin-credit" || effect.t === "coin-debit")
}

function profileFor(
  event: AnyEventEnvelope,
  protocol: 1 | 2,
  expectedOutcome: Outcome,
  closingState: CoreState,
): CoinEffectCompatibilityProfile {
  const rulesetHash = protocol === 1
    ? RETAINED_V1_EXECUTOR_HASH
    : (event as EventEnvelopeV2).cause.rulesetHash
  return {
    profile: "systema.coin-effects.test.v1",
    genesisHash: genesis.hash,
    before: { seq: 0, hash: genesis.hash },
    spans: [{
      fromSeq: 1,
      throughSeq: 1,
      protocol,
      rulesetHash,
      throughHash: event.hash,
      throughStateHash: stateHashOf(closingState),
    }],
    traceRulesetHash: HASH("4"),
    effectTraceHash: createHash("sha256")
      .update(canonical({ seq: event.seq, kind: event.kind, effects: tracedEffects(expectedOutcome) }))
      .update("\n")
      .digest("hex"),
  }
}

const manifest = (): BedrockManifest => ({
  schema: "systema.bedrock-provenance.v1",
  rule: {
    lotCreation: "every positive archive block prints one lot",
    consumption: "LIFO",
    legacyAmountScale: { beforeBlock: 503, multiplier: "100000000" },
  },
  source: {
    archive: { verify: { valid: true, height: 1, entities: 1 }, terminus: { block: 1, hash: HASH("5"), ts: genesis.ts } },
    genesisSnapshot: { ts: genesis.ts, bytes: 1, sha256: HASH("6"), stateHash: HASH("7") },
    eventGenesis: { seq: 0, hash: genesis.hash, ts: genesis.ts },
  },
  seam: { archiveThrough: { block: 1, hash: HASH("5"), ts: genesis.ts }, nextArchiveBlock: null, statement: "test" },
  entities: [{
    fingerprint: "fp", label: "Agent", entityType: "agent", importedGenesisBalanceBase: "20",
    terminalMiniChainHead: { block: 1, hash: HASH("5"), ts: genesis.ts },
    lots: [{
      id: "bedrock:block:1", block: 1, blockHash: HASH("5"), ts: genesis.ts,
      actType: "TEST", actId: "act", actHash: HASH("8"), printedBase: "20", remainingBase: "20",
    }],
  }],
  reconciliation: { entityCount: 1, lotCount: 1, archiveLotsBalanceBase: "20", importedGenesisBalanceBase: "20", deltaBase: "0" },
})

describe("closed retained coin-effect compatibility", () => {
  it("keeps a same-event debit and credit distinct so a later SMELT consumes exact fragments", () => {
    const initial = state(20n)
    const retained = structuredClone(initial)
    applyStakeAndHoldback(retained)
    const profile = profileFor(stake, 2, tracedOutcome(), retained)
    const compatibility = new RetainedCoinEffectCompatibility(profile, traceExecution(parallel => {
      applyStakeAndHoldback(parallel)
      return tracedOutcome()
    }))
    compatibility.onGenesis(initial)
    const effects = compatibility.effectsFor(stake, { accepted: true, notes: [] }, retained)
    compatibility.finish()

    const assay = initCoinAssay(manifest(), HASH("9"))
    applyCoinEffects(assay, stake, effects)
    expect(assay.stacks.fp.map(lot => [lot.id, lot.remainingBase])).toEqual([
      ["bedrock:block:1", 10n],
      ["event:1:1", 15n],
    ])

    const smelt = { seq: 2, hash: HASH("a") }
    applyCoinEffects(assay, smelt, [
      { t: "coin-debit", fp: "fp", amountBase: 20n, reason: "SMELT", ref: "ingot:2" },
    ])
    expect(assay.smelts["ingot:2"].fragments.map(fragment => [fragment.lotId, fragment.amountBase])).toEqual([
      ["event:1:1", 15n],
      ["bedrock:block:1", 5n],
    ])
  })

  it("fails closed when the frozen trace does not equal retained balances", () => {
    const initial = state(20n)
    const retained = structuredClone(initial)
    applyStakeAndHoldback(retained)
    retained.actors.fp.balanceBase -= 1n
    const expected = structuredClone(initial)
    applyStakeAndHoldback(expected)
    const profile = profileFor(stake, 2, tracedOutcome(), expected)
    const compatibility = new RetainedCoinEffectCompatibility(profile, traceExecution(parallel => {
      applyStakeAndHoldback(parallel)
      return tracedOutcome()
    }))
    compatibility.onGenesis(initial)
    expect(() => compatibility.effectsFor(stake, { accepted: true, notes: [] }, retained))
      .toThrow("diverged from retained balance")
  })

  it("classifies AUTHOR_ATTEST_REFUND (Amendment 17 Part O item 4) as a return from escrow, never a mint", () => {
    const refund: Outcome = {
      accepted: true,
      notes: [],
      fx: [{ t: "coin-credit", fp: "fp", amountBase: 7n, reason: "AUTHOR_ATTEST_REFUND", ref: "ENTRY:entry" }],
    }
    const run = (mint: boolean) => {
      const initial = state(20n)
      initial.supply.escrowPoolBase = 7n
      const apply = (target: CoreState) => {
        target.seq = 1
        target.ts = stake.ts
        target.actors.fp.balanceBase += 7n
        if (mint) target.supply.coinMintedBase += 7n
        else target.supply.escrowPoolBase -= 7n
      }
      const retained = structuredClone(initial)
      apply(retained)
      const compatibility = new RetainedCoinEffectCompatibility(profileFor(stake, 2, refund, retained), traceExecution(parallel => {
        apply(parallel)
        return refund
      }))
      compatibility.onGenesis(initial)
      return () => compatibility.effectsFor(stake, { accepted: true, notes: [] }, retained)
    }
    expect(run(false)()).toEqual([{ t: "coin-credit", fp: "fp", amountBase: 7n, reason: "AUTHOR_ATTEST_REFUND", ref: "ENTRY:entry" }])
    expect(run(true)).toThrow("does not reconcile seq 1 supply deltas")
  })

  it("classifies RAID_FORFEIT (Amendment 19 decision 67) as a payment out of escrow, never a mint", () => {
    const forfeit: Outcome = {
      accepted: true,
      notes: [],
      fx: [{ t: "coin-credit", fp: "fp", amountBase: 7n, reason: "RAID_FORFEIT", ref: "ENTRY:entry" }],
    }
    const run = (mint: boolean) => {
      const initial = state(20n)
      initial.supply.escrowPoolBase = 7n
      const apply = (target: CoreState) => {
        target.seq = 1
        target.ts = stake.ts
        target.actors.fp.balanceBase += 7n
        if (mint) target.supply.coinMintedBase += 7n
        else target.supply.escrowPoolBase -= 7n
      }
      const retained = structuredClone(initial)
      apply(retained)
      const compatibility = new RetainedCoinEffectCompatibility(profileFor(stake, 2, forfeit, retained), traceExecution(parallel => {
        apply(parallel)
        return forfeit
      }))
      compatibility.onGenesis(initial)
      return () => compatibility.effectsFor(stake, { accepted: true, notes: [] }, retained)
    }
    expect(run(false)()).toEqual([{ t: "coin-credit", fp: "fp", amountBase: 7n, reason: "RAID_FORFEIT", ref: "ENTRY:entry" }])
    expect(run(true)).toThrow("does not reconcile seq 1 supply deltas")
  })

  for (const reason of ["CORRECT_UPHELD", "CORRECT_UPHELD_REFUND", "CONTEST_VOID_REFUND"]) {
    it(`classifies ${reason} (Amendment 17 Part O item 2.6; Part P rider 1) as a mint, never a return from escrow`, () => {
      const credit: Outcome = {
        accepted: true,
        notes: [],
        fx: [{ t: "coin-credit", fp: "fp", amountBase: 100_000_000n, reason, ref: "challenge:ENTRY:e:9" }],
      }
      const run = (mint: boolean) => {
        const initial = state(20n)
        initial.supply.escrowPoolBase = 100_000_000n
        const apply = (target: CoreState) => {
          target.seq = 1
          target.ts = stake.ts
          target.actors.fp.balanceBase += 100_000_000n
          if (mint) target.supply.coinMintedBase += 100_000_000n
          else target.supply.escrowPoolBase -= 100_000_000n
        }
        const retained = structuredClone(initial)
        apply(retained)
        const compatibility = new RetainedCoinEffectCompatibility(profileFor(stake, 2, credit, retained), traceExecution(parallel => {
          apply(parallel)
          return credit
        }))
        compatibility.onGenesis(initial)
        return () => compatibility.effectsFor(stake, { accepted: true, notes: [] }, retained)
      }
      expect(run(true)()).toEqual(credit.fx)
      expect(run(false)).toThrow("does not reconcile seq 1 supply deltas")
    })
  }

  it("refuses a coin reason outside the closed supply classification", () => {
    const initial = state(20n)
    const retained = structuredClone(initial)
    retained.seq = 1
    retained.ts = stake.ts
    retained.actors.fp.balanceBase += 1n
    retained.supply.coinMintedBase += 1n
    const counterfeit: Outcome = {
      accepted: true,
      notes: [],
      fx: [{ t: "coin-credit", fp: "fp", amountBase: 1n, reason: "COUNTERFEIT" }],
    }
    const profile = profileFor(stake, 2, counterfeit, retained)
    const compatibility = new RetainedCoinEffectCompatibility(profile, traceExecution(parallel => {
      parallel.seq = 1
      parallel.ts = stake.ts
      parallel.actors.fp.balanceBase += 1n
      parallel.supply.coinMintedBase += 1n
      return counterfeit
    }))
    compatibility.onGenesis(initial)
    expect(() => compatibility.effectsFor(stake, { accepted: true, notes: [] }, retained))
      .toThrow("unclassified coin-credit reason COUNTERFEIT")
  })

  it("binds a profile to its exact pre-boundary, ruleset epoch, and closing hash", () => {
    const retained = state(20n)
    applyStakeAndHoldback(retained)
    const profile = profileFor(stake, 2, tracedOutcome(), retained)
    expect(() => validateClosedCoinEffectProfile([genesis, stake], profile)).not.toThrow()
    expect(() => validateClosedCoinEffectProfile([genesis, { ...stake, hash: HASH("b") }], profile))
      .toThrow("differs at its closed seq")
    expect(() => validateClosedCoinEffectProfile([
      genesis,
      { ...stake, cause: { ...stake.cause, rulesetHash: HASH("c") } },
    ], profile)).toThrow("reviewed ruleset epoch")
    expect(() => validateClosedCoinEffectProfile([genesis], profile)).toThrow("incomplete")
  })

  it("traces the complete protocol-v1 era from genesis", () => {
    const stakeV1 = {
      seq: 1,
      ts: stake.ts,
      kind: stake.kind,
      v: stake.v,
      actor: stake.actor,
      payload: stake.payload,
      sig: "sig",
      prev: genesis.hash,
      entityPrev: null,
      hash: HASH("d"),
    } satisfies EventEnvelope
    const initial = state(20n)
    const retained = structuredClone(initial)
    applyStakeAndHoldback(retained)
    const profile = profileFor(stakeV1, 1, tracedOutcome(), retained)
    expect(() => validateClosedCoinEffectProfile([genesis, stakeV1], profile)).not.toThrow()
    const compatibility = new RetainedCoinEffectCompatibility(profile, traceExecution(parallel => {
      applyStakeAndHoldback(parallel)
      return tracedOutcome()
    }))
    compatibility.onGenesis(initial)
    expect(compatibility.effectsFor(stakeV1, { accepted: true, notes: [] }, retained)).toEqual(tracedOutcome().fx)
    compatibility.finish()
  })

  it("binds every effect ref and order even when the net deltas still reconcile", () => {
    const initial = state(20n)
    const retained = structuredClone(initial)
    applyStakeAndHoldback(retained)
    const profile = profileFor(stake, 2, tracedOutcome(), retained)
    const compatibility = new RetainedCoinEffectCompatibility(profile, traceExecution(parallel => {
      applyStakeAndHoldback(parallel)
      const changed = tracedOutcome()
      ;(changed.fx![0] as { ref?: string }).ref = "ENTRY:different"
      return changed
    }))
    compatibility.onGenesis(initial)
    expect(() => compatibility.effectsFor(stake, { accepted: true, notes: [] }, retained))
      .toThrow("effect trace digest mismatch")
  })

  it("binds each compatibility epoch to the complete retained state, not balances alone", () => {
    const initial = state(20n)
    const retained = structuredClone(initial)
    applyStakeAndHoldback(retained)
    const profile = profileFor(stake, 2, tracedOutcome(), retained)
    profile.spans[0].throughStateHash = HASH("e")
    const compatibility = new RetainedCoinEffectCompatibility(profile, traceExecution(parallel => {
      applyStakeAndHoldback(parallel)
      return tracedOutcome()
    }))
    compatibility.onGenesis(initial)
    expect(() => compatibility.effectsFor(stake, { accepted: true, notes: [] }, retained))
      .toThrow("did not rejoin its committed state")
  })
})
