import { describe, expect, it } from "vitest"
import { hashOf, stateHashOf } from "../canonical"
import { decideV1, legacyEventDraft, protocolVersionOf } from "../protocol"
import { fold, foldFacts } from "../reducer"
import { LogSim } from "../sequencer"
import type { Candidate, EventEnvelope } from "../types"
import { verifyConstitutionalLog, verifyStateReplay } from "../verify"

const T0 = "2027-01-01T00:00:00.000Z"

const houseFounded: Candidate = {
  kind: "HOUSE_FOUNDED",
  v: 1,
  actor: "house-fp",
  payload: {
    houseId: "h1",
    label: "House One",
    credentialHash: "cred1",
    credentialKind: "uniqueness",
    publicKey: "pk",
  },
  sig: "signed-command",
}

describe("command/event protocol compatibility", () => {
  it("defines an unmarked historical record as protocol v1", () => {
    expect(protocolVersionOf({ kind: "GENESIS" })).toBe(1)
    expect(protocolVersionOf({ kind: "ACT_FILED", protocol: 2 })).toBe(2)
  })

  it("preserves the v1 command-to-event identity rule", () => {
    expect(legacyEventDraft(houseFounded)).toEqual(houseFounded)
  })

  it("makes admission an explicit decision with zero or one v1 fact", () => {
    const accepted = new LogSim({
      ts: T0,
      keys: { court: "court", governance: "gov", sequencer: "seq" },
      dials: { A7_ACTIVE: false },
    })
    expect(decideV1(accepted.state, houseFounded, T0)).toEqual({
      accepted: true,
      events: [houseFounded],
    })

    const rejected = new LogSim({
      ts: T0,
      keys: { court: "court", governance: "gov", sequencer: "seq" },
      dials: { A7_ACTIVE: false },
    })
    expect(decideV1(rejected.state, { ...houseFounded, kind: "NOT_A_REAL_KIND" }, T0)).toMatchObject({
      accepted: false,
      events: [],
    })
  })

  it("keeps the canonical v1 bytes fixed", () => {
    const sim = new LogSim({
      ts: T0,
      keys: { court: "court", governance: "gov", sequencer: "seq" },
      dials: { A7_ACTIVE: false },
    })

    expect(sim.submit(houseFounded, "2027-01-01T00:01:00.000Z").accepted).toBe(true)

    expect(JSON.stringify(sim.events)).toBe(
      '[{"seq":0,"ts":"2027-01-01T00:00:00.000Z","kind":"GENESIS","v":1,"actor":"gov","payload":{"keys":{"court":"court","governance":"gov","sequencer":"seq"},"dials":{"A7_ACTIVE":false}},"sig":"genesis","prev":"0000000000000000000000000000000000000000000000000000000000000000","entityPrev":null,"hash":"8dc03e344c1547ee36cb6cc593d265f67b1e5284d430a9005b14575a48224e41"},{"seq":1,"ts":"2027-01-01T00:01:00.000Z","kind":"HOUSE_FOUNDED","v":1,"actor":"house-fp","payload":{"houseId":"h1","label":"House One","credentialHash":"cred1","credentialKind":"uniqueness","publicKey":"pk"},"sig":"signed-command","prev":"8dc03e344c1547ee36cb6cc593d265f67b1e5284d430a9005b14575a48224e41","entityPrev":null,"hash":"a414b3ddea1115743ce5a5a8285311be56387ea7193e3bda05ad122eb7434841"}]',
    )
  })

  it("does not append a free rejected v1 command", () => {
    const sim = new LogSim({
      ts: T0,
      keys: { court: "court", governance: "gov", sequencer: "seq" },
      dials: { A7_ACTIVE: false },
    })
    const before = sim.events.length

    expect(sim.submit({ ...houseFounded, kind: "NOT_A_REAL_KIND" }, T0).accepted).toBe(false)
    expect(sim.events).toHaveLength(before)
  })

  it("keeps factual and constitutional replay state-identical for a valid v1 log", () => {
    const sim = new LogSim({
      ts: T0,
      keys: { court: "court", governance: "gov", sequencer: "seq" },
      dials: { A7_ACTIVE: false },
    })
    expect(sim.submit(houseFounded, "2027-01-01T00:01:00.000Z").accepted).toBe(true)

    expect(stateHashOf(foldFacts(sim.events).state)).toBe(stateHashOf(fold(sim.events).state))
    expect(verifyStateReplay(sim.events)).toMatchObject({ valid: true, mode: "state-replay" })
    expect(verifyConstitutionalLog(sim.events)).toMatchObject({ valid: true, mode: "constitutional-v1" })
  })

  it("distinguishes an evolvable fact from a lawfully admitted v1 command", () => {
    const sim = new LogSim({
      ts: T0,
      keys: { court: "court", governance: "gov", sequencer: "seq" },
      dials: { A7_ACTIVE: false },
    })
    const genesis = sim.events[0]
    const unsealed = {
      seq: 1,
      ts: "2027-01-01T00:01:00.000Z",
      kind: "LAW_ANCHORED",
      v: 1,
      actor: "stranger",
      payload: { lawId: "law-x", docHash: "d" },
      sig: "custodial-era",
      prev: genesis.hash,
      entityPrev: null,
    }
    const unlawful: EventEnvelope = { ...unsealed, hash: hashOf(unsealed) }
    const events = [genesis, unlawful]

    // It is a known fact with a valid envelope, so ordinary state replay can apply it.
    expect(verifyStateReplay(events)).toMatchObject({ valid: true, mode: "state-replay" })
    // But the v1 command was signed by neither court nor governance, so the stronger proof fails.
    expect(verifyConstitutionalLog(events)).toMatchObject({
      valid: false,
      failedAt: 1,
      mode: "constitutional-v1",
    })
  })

  it("refuses an unknown fact kind in both modes", () => {
    const sim = new LogSim({
      ts: T0,
      keys: { court: "court", governance: "gov", sequencer: "seq" },
      dials: { A7_ACTIVE: false },
    })
    const genesis = sim.events[0]
    const unsealed = {
      seq: 1, ts: T0, kind: "UNKNOWN_FUTURE_FACT", v: 1, actor: "nobody", payload: {},
      sig: "custodial-era", prev: genesis.hash, entityPrev: null,
    }
    const event: EventEnvelope = { ...unsealed, hash: hashOf(unsealed) }

    expect(verifyStateReplay([genesis, event])).toMatchObject({ valid: false, failedAt: 1 })
    expect(verifyConstitutionalLog([genesis, event])).toMatchObject({ valid: false, failedAt: 1 })
  })
})
