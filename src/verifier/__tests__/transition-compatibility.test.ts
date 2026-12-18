import { beforeEach, describe, expect, it, vi } from "vitest"
import { LogSim } from "../../core/sequencer"
import type { AnyEventEnvelope, CoreState, EventEnvelopeV2, Outcome } from "../../core/types"
import type { ResolvedRulesetV2 } from "../../core/verify"
import type { RetainedExecutionV2 } from "../ruleset-resolver"
import {
  RETAINED_TRANSITION_SEMANTICS,
  STAGING_SMELT_133187_COMPATIBILITY as PROFILE,
  isStagingSmelt133187,
  transitionCompatibilitiesForRecord,
  transitionCompatibilityHashError,
  withExecutionTransitionCompatibility,
  withTransitionCompatibility,
} from "../transition-compatibility"

const stateHashOf = vi.hoisted(() => vi.fn<(state: CoreState) => string>())
vi.mock("../../core/canonical", async importOriginal => ({
  ...await importOriginal<typeof import("../../core/canonical")>(),
  stateHashOf,
}))

const exactEvent = (): EventEnvelopeV2 => ({
  protocol: 2,
  seq: PROFILE.eventSeq,
  ts: "2026-09-10T04:26:58.600Z",
  kind: PROFILE.eventKind,
  v: 1,
  actor: "ca5ee1240d64b0a832b94e3e02540ed19931f86539503aeebf3703851076f893",
  payload: {
    entityFp: "d7569061bfdac421a90ff19bffea89f0e32504c7ef220bea5af225ff54d605ee",
    coinsWhole: "5",
    claimTo: PROFILE.claimTo,
  },
  cause: {
    command: {
      protocol: 2,
      id: "window:99bd369ea5a2491e9450e57642c47abb:1:cast-ingot",
      command: "Smelt",
      v: 1,
      actor: "ca5ee1240d64b0a832b94e3e02540ed19931f86539503aeebf3703851076f893",
      payload: {
        entityFp: "d7569061bfdac421a90ff19bffea89f0e32504c7ef220bea5af225ff54d605ee",
        coinsWhole: "5",
        claimTo: PROFILE.claimTo,
      },
      sig: "fixture",
    },
    eventIndex: 0,
    rulesetHash: PROFILE.causeRulesetHash,
  },
  prev: "e10d51cf2093f3cf0e7433c4c1be966af2edfd18096c80975cc3d3a08ac8ec42",
  entityPrev: "9da65f58d7c411df921a65a3c409537703b8321512c5997aad1253ed6f16637b",
  hash: PROFILE.eventHash,
})

const accepted: Outcome = { accepted: true, notes: [] }

describe("closed staging transition compatibility", () => {
  beforeEach(() => stateHashOf.mockReset())

  it("publishes one immutable, complete evidence tuple", () => {
    expect(RETAINED_TRANSITION_SEMANTICS).toBe(
      "systema.retained-transition.cause-plus-closed-compatibility.v1",
    )
    for (const hash of [
      PROFILE.recordGenesisHash,
      PROFILE.eventHash,
      PROFILE.causeRulesetHash,
      PROFILE.transitionRulesetHash,
      PROFILE.preStateHash,
      PROFILE.strictPostStateHash,
      PROFILE.livedPostStateHash,
    ]) expect(hash).toMatch(/^[0-9a-f]{64}$/)
    expect(PROFILE).toMatchObject({ eventSeq: 133187, eventKind: "SMELT", claimTo: /^0x[0-9a-f]{40}$/ })
    expect(Object.isFrozen(PROFILE)).toBe(true)
  })

  it("selects only the complete genesis/event tuple", () => {
    const event = exactEvent()
    expect(isStagingSmelt133187(PROFILE.recordGenesisHash, event)).toBe(true)

    const mutations: Array<[string, string, AnyEventEnvelope]> = [
      ["genesis", "0".repeat(64), event],
      ["sequence", PROFILE.recordGenesisHash, { ...event, seq: event.seq - 1 }],
      ["event hash", PROFILE.recordGenesisHash, { ...event, hash: "0".repeat(64) }],
      ["kind", PROFILE.recordGenesisHash, { ...event, kind: "TICK" }],
      ["cause ruleset", PROFILE.recordGenesisHash, {
        ...event,
        cause: { ...event.cause, rulesetHash: "0".repeat(64) },
      }],
      ["claim target", PROFILE.recordGenesisHash, {
        ...event,
        payload: { ...event.payload, claimTo: "0x" + "0".repeat(40) },
      }],
    ]
    for (const [label, genesis, candidate] of mutations) {
      expect(isStagingSmelt133187(genesis, candidate), label).toBe(false)
    }
  })

  it("reports the profile only when the exact event is inside the selected record cut", () => {
    const genesis = { hash: PROFILE.recordGenesisHash } as AnyEventEnvelope
    expect(transitionCompatibilitiesForRecord([genesis])).toEqual([])
    expect(transitionCompatibilitiesForRecord([genesis, exactEvent()])).toEqual([PROFILE])
    expect(transitionCompatibilitiesForRecord([
      { hash: "0".repeat(64) } as AnyEventEnvelope,
      exactEvent(),
    ])).toEqual([])
  })

  it("fails each pre/strict/lived state commitment independently", () => {
    const exact = {
      preStateHash: PROFILE.preStateHash,
      strictPostStateHash: PROFILE.strictPostStateHash,
      livedPostStateHash: PROFILE.livedPostStateHash,
    }
    expect(transitionCompatibilityHashError(exact)).toBeNull()
    for (const field of Object.keys(exact) as Array<keyof typeof exact>) {
      const error = transitionCompatibilityHashError({ ...exact, [field]: "0".repeat(64) })
      expect(error, field).toContain(field.replace("StateHash", "-state hash").replace("Post", " post"))
    }
  })

  it("checks pre-state, strict clone, and lived state in order before accepting", async () => {
    const event = exactEvent()
    const state = new LogSim({
      ts: "2026-09-10T04:25:00.000Z",
      keys: { court: "court", governance: "governance", sequencer: "sequencer" },
    }).state
    state.seq = event.seq - 1
    state.dials.COMPATIBILITY_TEST_STAGE = "pre"
    const observedStages: unknown[] = []
    stateHashOf.mockImplementation(candidate => {
      if (!candidate) {
        observedStages.push("missing")
        return "0".repeat(64)
      }
      const stage = candidate.dials.COMPATIBILITY_TEST_STAGE
      observedStages.push(stage)
      if (stage === "pre") return PROFILE.preStateHash
      if (stage === "strict") return PROFILE.strictPostStateHash
      if (stage === "lived") return PROFILE.livedPostStateHash
      return "0".repeat(64)
    })
    const causeEvolve = vi.fn((candidate: CoreState) => {
      expect(candidate).not.toBe(state)
      candidate.seq = event.seq
      candidate.ts = event.ts
      candidate.dials.COMPATIBILITY_TEST_STAGE = "strict"
      return accepted
    })
    const livedEvolve = vi.fn((candidate: CoreState) => {
      expect(candidate).toBe(state)
      expect(candidate.dials.COMPATIBILITY_TEST_STAGE).toBe("pre")
      candidate.seq = event.seq
      candidate.ts = event.ts
      candidate.dials.COMPATIBILITY_TEST_STAGE = "lived"
      return accepted
    })
    const resolve = withTransitionCompatibility(
      async hash => ({
        verifyDecisionV2: async () => ({ valid: true }),
        evolveFactV2: hash === PROFILE.transitionRulesetHash ? livedEvolve : causeEvolve,
      }),
      [{ hash: PROFILE.recordGenesisHash } as AnyEventEnvelope, event],
    )
    const retained = await resolve(PROFILE.causeRulesetHash)

    expect(retained?.evolveFactV2(state, event)).toBe(accepted)
    expect(causeEvolve).toHaveBeenCalledOnce()
    expect(livedEvolve).toHaveBeenCalledOnce()
    expect(observedStages).toEqual(["pre", "strict", "lived"])
  })

  it("keeps cause verification but integrity-loads the lived transition artifact", async () => {
    const causeVerify = vi.fn(async () => ({ valid: true as const }))
    const causeEvolve = vi.fn(() => accepted)
    const livedEvolve = vi.fn(() => accepted)
    const cause: ResolvedRulesetV2 = { verifyDecisionV2: causeVerify, evolveFactV2: causeEvolve }
    const lived: ResolvedRulesetV2 = {
      verifyDecisionV2: vi.fn(async () => ({ valid: false as const, reason: "must not admit" })),
      evolveFactV2: livedEvolve,
    }
    const raw = vi.fn(async (hash: string) =>
      hash === PROFILE.causeRulesetHash ? cause : hash === PROFILE.transitionRulesetHash ? lived : null)
    const resolved = await withTransitionCompatibility(
      raw,
      [{ hash: PROFILE.recordGenesisHash } as AnyEventEnvelope, exactEvent()],
    )(PROFILE.causeRulesetHash)

    expect(resolved?.verifyDecisionV2).toBe(causeVerify)
    expect(raw.mock.calls.map(([hash]) => hash)).toEqual([
      PROFILE.causeRulesetHash,
      PROFILE.transitionRulesetHash,
    ])
    expect(() => resolved?.evolveFactV2({} as never, exactEvent())).toThrow("pre-state hash mismatch")
    expect(causeEvolve).not.toHaveBeenCalled()
    expect(livedEvolve).not.toHaveBeenCalled()
  })

  it("uses strict cause evolution for every near match and never loads the alternate on other records", async () => {
    const causeEvolve = vi.fn(() => accepted)
    const livedEvolve = vi.fn(() => accepted)
    const raw = vi.fn(async (hash: string): Promise<ResolvedRulesetV2 | null> => ({
      verifyDecisionV2: async () => ({ valid: true }),
      evolveFactV2: hash === PROFILE.transitionRulesetHash ? livedEvolve : causeEvolve,
    }))

    const otherRecord = await withTransitionCompatibility(
      raw,
      [{ hash: "0".repeat(64) } as AnyEventEnvelope, exactEvent()],
    )(PROFILE.causeRulesetHash)
    expect(raw).toHaveBeenCalledTimes(1)
    expect(otherRecord?.evolveFactV2({} as never, exactEvent())).toBe(accepted)
    expect(causeEvolve).toHaveBeenCalledTimes(1)
    expect(livedEvolve).not.toHaveBeenCalled()

    const exactRecord = await withTransitionCompatibility(
      raw,
      [{ hash: PROFILE.recordGenesisHash } as AnyEventEnvelope, exactEvent()],
    )(PROFILE.causeRulesetHash)
    const nearEvent = { ...exactEvent(), hash: "0".repeat(64) }
    expect(exactRecord?.evolveFactV2({} as never, nearEvent)).toBe(accepted)
    expect(causeEvolve).toHaveBeenCalledTimes(2)
    expect(livedEvolve).not.toHaveBeenCalled()
  })

  it("fails closed if the transition artifact is unavailable", async () => {
    const cause: ResolvedRulesetV2 = {
      verifyDecisionV2: async () => ({ valid: true }),
      evolveFactV2: () => accepted,
    }
    await expect(withTransitionCompatibility(
      async hash => hash === PROFILE.causeRulesetHash ? cause : null,
      [{ hash: PROFILE.recordGenesisHash } as AnyEventEnvelope, exactEvent()],
    )(PROFILE.causeRulesetHash)).rejects.toThrow(`requires retained ruleset ${PROFILE.transitionRulesetHash}`)
  })

  it("keeps cause decision code in durable recovery and adapts only evolution", async () => {
    const causeDecide = vi.fn(() => ({ accepted: true, facts: [] }))
    const livedDecide = vi.fn(() => ({ accepted: false, facts: [] }))
    const cause: RetainedExecutionV2 = { decideV2: causeDecide, evolveFactV2: () => accepted }
    const lived: RetainedExecutionV2 = { decideV2: livedDecide, evolveFactV2: () => accepted }
    const raw = vi.fn(async (hash: string) =>
      hash === PROFILE.causeRulesetHash ? cause : hash === PROFILE.transitionRulesetHash ? lived : null)
    const resolved = await withExecutionTransitionCompatibility(
      raw,
      [{ hash: PROFILE.recordGenesisHash } as AnyEventEnvelope, exactEvent()],
    )(PROFILE.causeRulesetHash)

    expect(resolved?.decideV2).toBe(causeDecide)
    expect(resolved?.decideV2({} as never, {} as never, "2026-09-10T04:26:58.600Z")).toEqual({
      accepted: true,
      facts: [],
    })
    expect(livedDecide).not.toHaveBeenCalled()
  })
})
