import { describe, expect, it, vi } from "vitest"
import { PROTOCOL_V2_FROM_SEQ } from "../../core/activation"
import { ClosedV2Harness, verifyDecisionV2 } from "../../core/protocol-v2"
import { sealEventV2 } from "../../core/protocol"
import { applyEvent, evolveV1, factualEvent, fold, initState } from "../../core/reducer"
import { stateHashOf } from "../../core/canonical"
import { LogSim } from "../../core/sequencer"
import type { AnyEventEnvelope, Candidate, CommandEnvelopeV2, EventEnvelope } from "../../core/types"
import type { ExecutionResolverV1 } from "../../core/verify"
import {
  preflightMixedRecord as preflightMixedRecordCore,
  replayMixedRecord as replayMixedRecordCore,
  type MixedRecordPreflightOptions,
  type MixedRecordReplayOptions,
} from "../mixed-record"
import { STAGING_SMELT_133187_COMPATIBILITY as TRANSITION_PROFILE } from "../transition-compatibility"

const T0 = "2027-01-01T00:00:00.000Z"
const T1 = "2027-01-01T00:01:00.000Z"
const T2 = "2027-01-01T00:02:00.000Z"
const RULESET = "ee7e5c4efce9f9fa4e70ac5bba5e6ecda9e26a75b5d8a71598b42bd985b861cb"

function boundary() {
  const sim = new LogSim({
    ts: T0,
    keys: { court: "court", governance: "gov", sequencer: "seq" },
  })
  const schedule: Candidate = {
    kind: "DIAL_SET", v: 1, actor: "gov",
    payload: { key: PROTOCOL_V2_FROM_SEQ, value: 2 }, sig: "fixture",
  }
  const result = sim.submit(schedule, T1)
  if (!result.accepted) throw new Error(result.reason)
  return sim
}

function validMixedRecord(): AnyEventEnvelope[] {
  const sim = boundary()
  const command: CommandEnvelopeV2 = {
    protocol: 2, id: "retained-replay", command: "SetDial", v: 1, actor: "gov",
    payload: { key: "RETAINED_REPLAY", value: 7 }, sig: "fixture",
  }
  const decided = new ClosedV2Harness(sim.state, sim.events, RULESET, () => true).submit(command, T2)
  if (!decided.events.length) throw new Error(decided.reason)
  return [...sim.events, ...decided.events]
}

const retained = async (hash: string) => hash === RULESET ? {
  verifyDecisionV2,
  evolveFactV2: (state: Parameters<typeof evolveV1>[0], event: Parameters<typeof factualEvent>[0]) =>
    evolveV1(state, factualEvent(event)),
} : null

const explicitCurrentV1: ExecutionResolverV1 = async events => {
  const firstV2 = events.findIndex(event => "protocol" in event && event.protocol === 2)
  const prefix = events.slice(0, firstV2 < 0 ? events.length : firstV2) as EventEnvelope[]
  const head = prefix.at(-1)!
  let stateHash = "0".repeat(64)
  try { stateHash = stateHashOf(fold(prefix).state) } catch { /* invalid-prefix tests fail earlier */ }
  return {
    commitment: {
      profile: "test.protocol-v1.explicit-current.v1",
      claim: "explicit-bootstrap",
      rulesetHash: "1".repeat(64),
      recordGenesisHash: events[0].hash,
      through: { seq: head.seq, hash: head.hash, stateHashV: 2, stateHash },
    },
    initState,
    admitFactV1: applyEvent,
    evolveFactV1: evolveV1,
  }
}

const preflightMixedRecord = (
  events: readonly AnyEventEnvelope[],
  options: MixedRecordPreflightOptions = {},
) => preflightMixedRecordCore(events, { ...options, resolveV1Execution: explicitCurrentV1 })

const replayMixedRecord = (
  events: readonly AnyEventEnvelope[],
  options: MixedRecordReplayOptions = {},
) => replayMixedRecordCore(events, { ...options, resolveV1Execution: explicitCurrentV1 })

describe("verified mixed-record replay boundary", () => {
  it("proves a recorded v2 decision before evolving its admitted fact", async () => {
    const visited: number[] = []
    const replay = await replayMixedRecord(validMixedRecord(), {
      resolveRuleset: retained,
      verifyCommand: () => true,
      onFact: ({ event }) => { visited.push(event.seq) },
    })
    expect(replay.verdict.rulesets).toEqual([RULESET])
    expect(replay.state.seq).toBe(2)
    expect(replay.state.dials.RETAINED_REPLAY).toBe(7)
    expect(visited).toEqual([1, 2])
  })

  it("does not invoke a projection/repair visitor when retained preflight fails", async () => {
    const visited: number[] = []
    await expect(replayMixedRecord(validMixedRecord(), {
      resolveRuleset: async () => null,
      verifyCommand: () => true,
      onFact: ({ event }) => { visited.push(event.seq) },
    })).rejects.toThrow(`preflight failed at seq 2: ruleset artifact unavailable: ${RULESET}`)
    expect(visited).toEqual([])
  })

  it("rejects an unverified exact-selector envelope before either retained artifact can load", async () => {
    const resolveRuleset = vi.fn(async () => {
      throw new Error("an invalid wire record must not reach retained execution")
    })
    const genesis = {
      seq: 0,
      ts: "2026-08-15T14:35:13.629Z",
      kind: "GENESIS",
      v: 1,
      actor: "shadow:governance",
      payload: {
        keys: { court: "shadow:court", governance: "shadow:governance", sequencer: "shadow:sequencer" },
        stateHash: "70ca5b32369f956592f46ac45bf6ed613429549b8fee337ae253fb3744c10a6a",
      },
      sig: "genesis",
      prev: "0".repeat(64),
      entityPrev: null,
      hash: TRANSITION_PROFILE.recordGenesisHash,
    } as AnyEventEnvelope
    // The selectors all match, but the event is not at the next sequence and its exact hash does
    // not authenticate these deliberately incomplete bytes. Wire proof must fail before resolver
    // wrapping is allowed to integrity-load either cause or alternate transition code.
    const unverified = {
      protocol: 2,
      seq: TRANSITION_PROFILE.eventSeq,
      ts: "2026-09-10T04:26:58.600Z",
      kind: TRANSITION_PROFILE.eventKind,
      v: 1,
      actor: "tampered",
      payload: { claimTo: TRANSITION_PROFILE.claimTo },
      cause: {
        command: {},
        eventIndex: 0,
        rulesetHash: TRANSITION_PROFILE.causeRulesetHash,
      },
      prev: genesis.hash,
      entityPrev: null,
      hash: TRANSITION_PROFILE.eventHash,
    } as unknown as AnyEventEnvelope

    await expect(preflightMixedRecord([genesis, unverified], {
      resolveRuleset,
      verifyCommand: () => true,
    })).rejects.toThrow("retained-ruleset replay preflight failed")
    expect(resolveRuleset).not.toHaveBeenCalled()
  })

  it("preflights exactly the requested genesis-rooted cut", async () => {
    let resolutions = 0
    const checked = await preflightMixedRecord(validMixedRecord(), {
      maxSeq: 1,
      resolveRuleset: async () => { resolutions++; return null },
      verifyCommand: () => true,
    })
    expect(checked.events.map(event => event.seq)).toEqual([0, 1])
    expect(checked.verdict.rulesets).toEqual([])
    expect(resolutions).toBe(0)
  })

  it("selects v1 compatibility from the supplied record while proving an earlier cut", async () => {
    const events = validMixedRecord()
    const selectV1 = vi.fn(explicitCurrentV1)
    const checked = await preflightMixedRecordCore(events, {
      maxSeq: 0,
      resolveV1Execution: selectV1,
      resolveRuleset: retained,
      verifyCommand: () => true,
    })
    expect(checked.events).toHaveLength(1)
    expect(checked.verdict.v1Execution?.through.seq).toBe(1)
    expect(selectV1).toHaveBeenCalledTimes(1)
    expect(selectV1.mock.calls[0][0]).toHaveLength(events.length)
  })

  it("refuses to describe a shorter record as a requested later cut", async () => {
    await expect(preflightMixedRecord(validMixedRecord(), {
      maxSeq: 3,
      resolveRuleset: retained,
      verifyCommand: () => true,
    })).rejects.toThrow("record cut 3 is unavailable")
  })

  it("evolves a retained-law fact without re-admitting it through today's validator", async () => {
    const sim = boundary()
    const command: CommandEnvelopeV2 = {
      protocol: 2, id: "historical-office", command: "SetDial", v: 1, actor: "gov",
      payload: { key: "HISTORICAL_RULE", value: true }, sig: "fixture",
    }
    const head = sim.events.at(-1)!
    const historicalFact = sealEventV2({
      seq: 2,
      ts: T2,
      fact: {
        kind: "DIAL_SET", v: 1, actor: "retired-governance-office",
        payload: command.payload,
      },
      command,
      eventIndex: 0,
      rulesetHash: RULESET,
      prev: head.hash,
      entityPrev: null,
    })

    const today = fold(sim.events).state
    expect(() => applyEvent(today, factualEvent(historicalFact))).toThrow(/DIAL_SET.*governance/)

    const replay = await replayMixedRecord([...sim.events, historicalFact], {
      resolveRuleset: async () => ({
        verifyDecisionV2: async () => ({ valid: true }),
        evolveFactV2: (state, event) => evolveV1(state, factualEvent(event)),
      }),
      verifyCommand: () => true,
    })
    expect(replay.state.dials.HISTORICAL_RULE).toBe(true)
  })

  it("uses the retained transition for replay and resolves it only once across preflight", async () => {
    let resolutions = 0
    let transitions = 0
    const replay = await replayMixedRecord(validMixedRecord(), {
      resolveRuleset: async () => {
        resolutions++
        return {
          verifyDecisionV2,
          evolveFactV2: (state, event) => {
            transitions++
            const outcome = evolveV1(state, factualEvent(event))
            state.dials.RETAINED_REPLAY = "historical-transition"
            return outcome
          },
        }
      },
      verifyCommand: () => true,
    })
    expect(replay.state.dials.RETAINED_REPLAY).toBe("historical-transition")
    // Once in the write-free constitutional preflight, once in the callback-producing replay.
    expect(transitions).toBe(2)
    expect(resolutions).toBe(1)
  })

  it("rechecks transition postconditions during replay after a successful preflight", async () => {
    let transitions = 0
    await expect(replayMixedRecord(validMixedRecord(), {
      resolveRuleset: async () => ({
        verifyDecisionV2,
        evolveFactV2: (state, event) => {
          transitions++
          if (transitions === 1) return evolveV1(state, factualEvent(event))
          return { accepted: true, notes: [] }
        },
      }),
      verifyCommand: () => true,
    })).rejects.toThrow("retained transition ended at seq 1; fact requires 2")
    expect(transitions).toBe(2)
  })
})
