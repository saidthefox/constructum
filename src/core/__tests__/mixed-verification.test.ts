import { describe, expect, it } from "vitest"
import { PROTOCOL_V2_FROM_SEQ } from "../activation"
import {
  LEGACY_PROTOCOL_V2_RULESET_HASH,
  PROTOCOL_V2_ACTIVE_RULESET,
  PROTOCOL_V2_RULESET_AUTHORIZATION_PROFILE,
} from "../ruleset-policy"
import { hashOf, stateHashOf } from "../canonical"
import { ClosedV2Harness, verifyDecisionV2 } from "../protocol-v2"
import { sealEventV2 } from "../protocol"
import { applyEvent, evolveV1, factualEvent, fold, foldMixedFacts, initState } from "../reducer"
import { LogSim } from "../sequencer"
import type { AnyEventEnvelope, Candidate, CommandEnvelopeV2, EventEnvelope } from "../types"
import {
  verifyMixedConstitutionalLog as verifyMixedConstitutionalLogCore,
  type ExecutionResolverV1,
  type VerifyMixedLogOptions,
} from "../verify"

const T0 = "2027-01-01T00:00:00.000Z"
const T1 = "2027-01-01T00:01:00.000Z"
const T2 = "2027-01-01T00:02:00.000Z"
const RULESET = "ee7e5c4efce9f9fa4e70ac5bba5e6ecda9e26a75b5d8a71598b42bd985b861cb"
const RETAINED_EXECUTION = {
  verifyDecisionV2,
  evolveFactV2: (state: Parameters<typeof evolveV1>[0], event: Parameters<typeof factualEvent>[0]) =>
    evolveV1(state, factualEvent(event)),
}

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

const verifyMixedConstitutionalLog = (
  events: AnyEventEnvelope[],
  options: Omit<VerifyMixedLogOptions, "resolveV1Execution">,
) => verifyMixedConstitutionalLogCore(events, { ...options, resolveV1Execution: explicitCurrentV1 })

function boundary() {
  const sim = new LogSim({
    ts: T0,
    keys: { court: "court", governance: "gov", sequencer: "seq" },
  })
  const schedule: Candidate = {
    kind: "DIAL_SET", v: 1, actor: "gov",
    payload: { key: PROTOCOL_V2_FROM_SEQ, value: 2 }, sig: "fixture",
  }
  const scheduled = sim.submit(schedule, T1)
  if (!scheduled.accepted) throw new Error(scheduled.reason)
  return sim
}

function fixture() {
  const sim = boundary()
  const command: CommandEnvelopeV2 = {
    protocol: 2,
    id: "mixed-set-dial",
    command: "SetDial",
    v: 1,
    actor: "gov",
    payload: { key: "MIXED_FIXTURE", value: 1 },
    sig: "fixture",
  }
  const harness = new ClosedV2Harness(sim.state, sim.events, RULESET, () => true)
  const result = harness.submit(command, T2)
  if (!result.events.length) throw new Error(result.reason)
  return { sim, command, event: result.events[0] }
}

describe("mixed v1/v2 constitutional verification", () => {
  it("fails closed when no explicit retained v1 execution selects the record", async () => {
    const { sim, event } = fixture()
    const verdict = await verifyMixedConstitutionalLogCore([...sim.events, event], {
      resolveV1Execution: async () => null,
      resolveRuleset: async () => RETAINED_EXECUTION,
      verifyCommand: () => true,
    })
    expect(verdict).toMatchObject({
      valid: false,
      failedAt: 0,
      reason: "protocol-v1 retained execution unavailable for this record",
      v1Execution: null,
    })
  })

  it("rejects a v1 executor that does not reproduce its committed handoff state", async () => {
    const { sim, event } = fixture()
    const verdict = await verifyMixedConstitutionalLogCore([...sim.events, event], {
      resolveV1Execution: async events => {
        const selected = await explicitCurrentV1(events)
        return selected && {
          ...selected,
          commitment: {
            ...selected.commitment,
            through: { ...selected.commitment.through, stateHash: "f".repeat(64) },
          },
        }
      },
      resolveRuleset: async () => RETAINED_EXECUTION,
      verifyCommand: () => true,
    })
    expect(verdict).toMatchObject({
      valid: false,
      failedAt: event.seq,
      reason: expect.stringContaining("does not match committed"),
    })
  })

  it("fails closed instead of replaying a v2 fact through today's synchronous reducer", () => {
    const { sim, event } = fixture()
    expect(() => foldMixedFacts([...sim.events, event])).toThrow(
      "protocol-v2 fact at seq 2 requires retained-ruleset replay",
    )
  })

  it("replays v1 admission, resolves the v2 ruleset, proves its decision, and evolves its fact", async () => {
    const { sim, event } = fixture()
    const verdict = await verifyMixedConstitutionalLog([...sim.events, event], {
      verifyCommand: () => true,
      resolveRuleset: async hash => hash === RULESET ? RETAINED_EXECUTION : null,
    })
    expect(verdict).toEqual({
      valid: true,
      events: 3,
      mode: "constitutional-mixed",
      commandAuthProfile: "systema.command-auth.ed25519-spki-sha256.v2",
      rulesets: [RULESET],
      v1Execution: {
        profile: "test.protocol-v1.explicit-current.v1",
        claim: "explicit-bootstrap",
        rulesetHash: "1".repeat(64),
        recordGenesisHash: sim.events[0].hash,
        through: {
          seq: 1,
          hash: sim.events[1].hash,
          stateHashV: 2,
          stateHash: stateHashOf(fold(sim.events).state),
        },
      },
      rulesetAuthorization: {
        profile: PROTOCOL_V2_RULESET_AUTHORIZATION_PROFILE,
        legacyFallback: LEGACY_PROTOCOL_V2_RULESET_HASH,
        legacyUnboundDecisions: 1,
        firstPolicySeq: null,
        active: { rulesetHash: LEGACY_PROTOCOL_V2_RULESET_HASH, source: "legacy-fallback" },
      },
    })
  })

  it("requires the fallback to authorize the first policy fact and the recorded hash thereafter", async () => {
    const sim = boundary()
    const target = "a".repeat(64)
    const activationCommand: CommandEnvelopeV2 = {
      protocol: 2, id: "activate-policy", command: "SetDial", v: 1, actor: "gov",
      payload: { key: PROTOCOL_V2_ACTIVE_RULESET, value: target }, sig: "fixture",
    }
    const activation = new ClosedV2Harness(
      sim.state,
      sim.events,
      LEGACY_PROTOCOL_V2_RULESET_HASH,
      () => true,
    ).submit(activationCommand, T2).events[0]
    const nextCommand: CommandEnvelopeV2 = {
      protocol: 2, id: "after-policy", command: "SetDial", v: 1, actor: "gov",
      payload: { key: "AFTER_POLICY", value: true }, sig: "fixture",
    }
    const next = new ClosedV2Harness(
      sim.state,
      [...sim.events, activation],
      target,
      () => true,
    ).submit(nextCommand, "2027-01-01T00:03:00.000Z").events[0]

    const resolver = async (hash: string) =>
      hash === LEGACY_PROTOCOL_V2_RULESET_HASH || hash === target ? RETAINED_EXECUTION : null
    const verdict = await verifyMixedConstitutionalLog([...sim.events, activation, next], {
      verifyCommand: () => true,
      resolveRuleset: resolver,
    })
    expect(verdict).toMatchObject({
      valid: true,
      rulesetAuthorization: {
        legacyUnboundDecisions: 0,
        firstPolicySeq: activation.seq,
        active: { rulesetHash: target, source: "recorded-dial" },
      },
    })

    const wrong = { ...next, cause: { ...next.cause, rulesetHash: RULESET } }
    const wrongHash = hashOf({
      protocol: wrong.protocol, seq: wrong.seq, ts: wrong.ts, kind: wrong.kind, v: wrong.v,
      actor: wrong.actor, payload: wrong.payload, cause: wrong.cause, prev: wrong.prev,
      entityPrev: wrong.entityPrev,
    })
    const refused = await verifyMixedConstitutionalLog(
      [...sim.events, activation, { ...wrong, hash: wrongHash }],
      { verifyCommand: () => true, resolveRuleset: resolver },
    )
    expect(refused).toMatchObject({
      valid: false,
      failedAt: next.seq,
      reason: expect.stringContaining(`recorded policy requires ${target}`),
    })

    const wrongActivationCause = {
      ...activation,
      cause: { ...activation.cause, rulesetHash: RULESET },
    }
    const wrongActivationHash = hashOf({
      protocol: wrongActivationCause.protocol,
      seq: wrongActivationCause.seq,
      ts: wrongActivationCause.ts,
      kind: wrongActivationCause.kind,
      v: wrongActivationCause.v,
      actor: wrongActivationCause.actor,
      payload: wrongActivationCause.payload,
      cause: wrongActivationCause.cause,
      prev: wrongActivationCause.prev,
      entityPrev: wrongActivationCause.entityPrev,
    })
    const wrongActivationVerdict = await verifyMixedConstitutionalLog(
      [...sim.events, { ...wrongActivationCause, hash: wrongActivationHash }],
      { verifyCommand: () => true, resolveRuleset: async () => RETAINED_EXECUTION },
    )
    expect(wrongActivationVerdict).toMatchObject({
      valid: false,
      failedAt: activation.seq,
      reason: expect.stringContaining(
        `recorded policy requires ${LEGACY_PROTOCOL_V2_RULESET_HASH}`,
      ),
    })
  })

  it("refuses a policy fact when its prospective retained artifact is unavailable", async () => {
    const sim = boundary()
    const target = "b".repeat(64)
    const command: CommandEnvelopeV2 = {
      protocol: 2, id: "missing-policy-target", command: "SetDial", v: 1, actor: "gov",
      payload: { key: PROTOCOL_V2_ACTIVE_RULESET, value: target }, sig: "fixture",
    }
    const activation = new ClosedV2Harness(
      sim.state,
      sim.events,
      LEGACY_PROTOCOL_V2_RULESET_HASH,
      () => true,
    ).submit(command, T2).events[0]

    const verdict = await verifyMixedConstitutionalLog([...sim.events, activation], {
      verifyCommand: () => true,
      resolveRuleset: async hash =>
        hash === LEGACY_PROTOCOL_V2_RULESET_HASH ? RETAINED_EXECUTION : null,
    })
    expect(verdict).toMatchObject({
      valid: false,
      failedAt: activation.seq,
      reason: `recorded active ruleset ${target} is unavailable`,
    })
  })

  it("rejects a retained transition that returns a refusal", async () => {
    const { sim, event } = fixture()
    const verdict = await verifyMixedConstitutionalLog([...sim.events, event], {
      verifyCommand: () => true,
      resolveRuleset: async () => ({
        verifyDecisionV2,
        evolveFactV2: () => ({ accepted: false, reason: "not evolved", notes: [] }),
      }),
    })
    expect(verdict).toMatchObject({
      valid: false,
      failedAt: event.seq,
      reason: expect.stringContaining("retained transition refused fact: not evolved"),
    })
  })

  it("rejects a retained transition that claims success without advancing the fact head", async () => {
    const { sim, event } = fixture()
    const verdict = await verifyMixedConstitutionalLog([...sim.events, event], {
      verifyCommand: () => true,
      resolveRuleset: async () => ({
        verifyDecisionV2,
        evolveFactV2: () => ({ accepted: true, notes: [] }),
      }),
    })
    expect(verdict).toMatchObject({
      valid: false,
      failedAt: event.seq,
      reason: expect.stringContaining(`retained transition ended at seq 1; fact requires ${event.seq}`),
    })
  })

  it("abstains at the exact v2 sequence when its retained ruleset is unavailable", async () => {
    const { sim, event } = fixture()
    const verdict = await verifyMixedConstitutionalLog([...sim.events, event], {
      verifyCommand: () => true,
      resolveRuleset: async () => null,
    })
    expect(verdict).toMatchObject({
      valid: false,
      failedAt: 2,
      reason: `ruleset artifact unavailable: ${RULESET}`,
    })
  })

  it("rejects a wire-valid fact that the named decision rule did not produce", async () => {
    const { sim, command } = fixture()
    const head = sim.events[sim.events.length - 1]
    const wrong = sealEventV2({
      seq: 2,
      ts: T2,
      fact: { kind: "DIAL_SET", v: 1, actor: "gov", payload: { key: "MIXED_FIXTURE", value: 2 } },
      command,
      eventIndex: 0,
      rulesetHash: RULESET,
      prev: head.hash,
      entityPrev: head.hash,
    })
    const verdict = await verifyMixedConstitutionalLog([...sim.events, wrong], {
      verifyCommand: () => true,
      resolveRuleset: async () => RETAINED_EXECUTION,
    })
    expect(verdict).toMatchObject({
      valid: false,
      failedAt: 2,
      reason: expect.stringContaining("fact 0 does not match decideV2"),
    })
  })

  it("refuses a return to protocol v1 after the v2 boundary", async () => {
    const { sim, event } = fixture()
    const unsealed = {
      seq: 3,
      ts: "2027-01-01T00:03:00.000Z",
      kind: "TICK",
      v: 1,
      actor: "seq",
      payload: {},
      sig: "seq",
      prev: event.hash,
      entityPrev: null,
    }
    const regressed: EventEnvelope = { ...unsealed, hash: hashOf(unsealed) }
    const verdict = await verifyMixedConstitutionalLog([...sim.events, event, regressed], {
      verifyCommand: () => true,
      resolveRuleset: async () => RETAINED_EXECUTION,
    })
    expect(verdict).toMatchObject({
      valid: false,
      failedAt: 3,
      reason: "protocol v1 event appears after the v2 boundary",
    })
  })

  it("refuses protocol v2 before a sequence is recorded", async () => {
    const sim = new LogSim({ ts: T0, keys: { court: "court", governance: "gov", sequencer: "seq" } })
    const command: CommandEnvelopeV2 = {
      protocol: 2, id: "too-early", command: "SetDial", v: 1, actor: "gov",
      payload: { key: "EARLY", value: true }, sig: "fixture",
    }
    const genesis = sim.events[0]
    const early = sealEventV2({
      seq: 1, ts: T1,
      fact: { kind: "DIAL_SET", v: 1, actor: "gov", payload: command.payload },
      command, eventIndex: 0, rulesetHash: RULESET,
      prev: genesis.hash, entityPrev: genesis.hash,
    })
    const verdict = await verifyMixedConstitutionalLog([...sim.events, early], {
      verifyCommand: () => true,
      resolveRuleset: async () => RETAINED_EXECUTION,
    })
    expect(verdict).toMatchObject({ valid: false, failedAt: 1, reason: "protocol v2 event appears before recorded activation" })
  })

  it("refuses protocol v1 at the recorded activation even before any v2 fact appears", async () => {
    const { sim } = fixture()
    const head = sim.events[sim.events.length - 1]
    const unsealed = {
      seq: 2, ts: T2, kind: "TICK", v: 1, actor: "seq", payload: {}, sig: "seq",
      prev: head.hash, entityPrev: null,
    }
    const lateV1: EventEnvelope = { ...unsealed, hash: hashOf(unsealed) }
    const verdict = await verifyMixedConstitutionalLog([...sim.events, lateV1], {
      verifyCommand: () => true,
      resolveRuleset: async () => RETAINED_EXECUTION,
    })
    expect(verdict).toMatchObject({
      valid: false, failedAt: 2, reason: "protocol v1 event appears at or after recorded v2 activation",
    })
  })
})
