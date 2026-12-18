import { describe, expect, it, vi } from "vitest"
import { PROTOCOL_V2_FROM_SEQ } from "../../core/activation"
import { LogSim } from "../../core/sequencer"
import type { Candidate, CommandEnvelopeV2, EventEnvelopeV2 } from "../../core/types"
import { DormantProtocolDoor, type DormantProtocolDoorConfig } from "../protocol-door"

const T0 = "2027-01-01T00:00:00.000Z"
const cand = (kind: string, actor: string, payload: Record<string, unknown>): Candidate =>
  ({ kind, v: 1, actor, payload, sig: "fixture" })

function scheduled() {
  const sim = new LogSim({ ts: T0, keys: { court: "court", governance: "gov", sequencer: "seq" } })
  const schedule = sim.submit(cand("DIAL_SET", "gov", { key: PROTOCOL_V2_FROM_SEQ, value: 3 }), "2027-01-01T00:01:00.000Z")
  expect(schedule.accepted, schedule.reason).toBe(true)
  return sim
}

function config(sim: LogSim): DormantProtocolDoorConfig & {
  signV2: ReturnType<typeof vi.fn>
  submitV1: ReturnType<typeof vi.fn>
  submitV2: ReturnType<typeof vi.fn>
} {
  let time = Date.parse(sim.state.ts)
  const submitV1 = vi.fn(async (command: Candidate) => {
    const result = sim.submit(command, new Date((time += 60_000)).toISOString())
    return { accepted: result.accepted, reason: result.reason, seq: result.event?.seq, notes: ["v1"] }
  })
  const submitV2 = vi.fn(async (command: CommandEnvelopeV2) => ({
    accepted: true,
    facts: [{ kind: "ACT_FILED", v: 1, actor: command.actor, payload: command.payload }],
    events: [{ seq: sim.state.seq + 1 } as EventEnvelopeV2],
    replayed: false,
  }))
  return {
    state: () => sim.state,
    signV1: async () => "v1-signature",
    signV2: vi.fn(async () => "v2-signature"),
    submitV1,
    submitV2,
  }
}

describe("the dormant protocol activation door", () => {
  it("uses v1 before the recorded sequence and v2 exactly at it", async () => {
    const sim = scheduled() // schedule fact is seq 1; activation is seq 3
    const cfg = config(sim)
    const door = new DormantProtocolDoor(cfg)
    const before = await door.submit({ kind: "TICK", actor: "seq", payload: {} })
    expect(before).toMatchObject({ accepted: true, protocol: 1, seq: 2, notes: ["v1"] })
    expect(cfg.submitV1).toHaveBeenCalledOnce()
    expect(cfg.submitV2).not.toHaveBeenCalled()

    const at = await door.submit({ kind: "ACT_FILED", actor: "agent", id: "http-retry-1", payload: { actKind: "ENTRY" } })
    expect(at).toMatchObject({ accepted: true, protocol: 2, seq: 3, replayed: false })
    expect(cfg.submitV2).toHaveBeenCalledWith(expect.objectContaining({
      protocol: 2, id: "http-retry-1", command: "FileAct", actor: "agent", sig: "v2-signature",
    }))
  })

  it("requires a caller id after activation and never falls back to v1", async () => {
    const sim = scheduled()
    expect(sim.submit(cand("TICK", "seq", {}), "2027-01-01T00:02:00.000Z").accepted).toBe(true)
    const cfg = config(sim)
    cfg.submitV2.mockRejectedValue(new Error("backend unavailable"))
    const door = new DormantProtocolDoor(cfg)

    const missing = await door.submit({ kind: "VOTE_CAST", actor: "judge", payload: {} })
    expect(missing).toMatchObject({ accepted: false, protocol: 2 })
    expect(missing.reason).toContain("caller-supplied idempotency key")
    expect(cfg.submitV1).not.toHaveBeenCalled()

    const failed = await door.submit({ kind: "VOTE_CAST", actor: "judge", id: "vote-1", payload: {} })
    expect(failed).toMatchObject({ accepted: false, protocol: 2 })
    expect(failed.reason).toContain("failed closed")
    expect(cfg.submitV1).not.toHaveBeenCalled()
  })

  it("uses a separate v2 ceremony authority but preserves the v1 fact-shaped command", async () => {
    const beforeActivation = scheduled()
    const beforeCfg = config(beforeActivation)
    const beforeDoor = new DormantProtocolDoor(beforeCfg)
    await beforeDoor.submit({
      kind: "AGENT_MINTED",
      actor: "child-fp",
      payload: { agentId: "agent-1", houseId: "house-1" },
      v2Authority: {
        actor: "house-fp",
        payload: { agentFp: "child-fp", agentId: "agent-1", houseId: "house-1" },
      },
    })
    expect(beforeCfg.submitV1).toHaveBeenCalledWith(expect.objectContaining({
      kind: "AGENT_MINTED",
      actor: "child-fp",
      payload: { agentId: "agent-1", houseId: "house-1" },
    }))

    const afterActivation = scheduled()
    expect(afterActivation.submit(cand("TICK", "seq", {}), "2027-01-01T00:02:00.000Z").accepted).toBe(true)
    const afterCfg = config(afterActivation)
    const afterDoor = new DormantProtocolDoor(afterCfg)
    await afterDoor.submit({
      kind: "AGENT_MINTED",
      actor: "child-fp",
      payload: { agentId: "agent-1", houseId: "house-1" },
      id: "birth-1",
      v2Authority: {
        actor: "house-fp",
        payload: { agentFp: "child-fp", agentId: "agent-1", houseId: "house-1" },
      },
    })
    expect(afterCfg.signV2).toHaveBeenCalledWith(expect.objectContaining({
      command: "MintAgent",
      actor: "house-fp",
      payload: { agentFp: "child-fp", agentId: "agent-1", houseId: "house-1" },
    }))
    expect(afterCfg.submitV2).toHaveBeenCalledWith(expect.objectContaining({
      actor: "house-fp",
      sig: "v2-signature",
    }))
  })

  it("refuses a malformed caller id before signing or submitting", async () => {
    const sim = scheduled()
    expect(sim.submit(cand("TICK", "seq", {}), "2027-01-01T00:02:00.000Z").accepted).toBe(true)
    const cfg = config(sim)
    const result = await new DormantProtocolDoor(cfg).submit({
      kind: "DIAL_SET", actor: "governance", payload: { key: "X", value: 1 }, id: "not safe!",
    })
    expect(result).toMatchObject({ accepted: false, protocol: 2 })
    expect(result.reason).toContain("safe ASCII")
    expect(cfg.signV2).not.toHaveBeenCalled()
    expect(cfg.submitV1).not.toHaveBeenCalled()
    expect(cfg.submitV2).not.toHaveBeenCalled()
  })

  it("does not expose derived facts as client commands", async () => {
    const sim = scheduled()
    expect(sim.submit(cand("TICK", "seq", {}), "2027-01-01T00:02:00.000Z").accepted).toBe(true)
    const cfg = config(sim)
    const result = await new DormantProtocolDoor(cfg).submit({
      kind: "FILING_REFUSED", actor: "agent", id: "derived-1", payload: { actKind: "ENTRY" },
    })
    expect(result.reason).toContain("not a client-submittable")
    expect(cfg.submitV1).not.toHaveBeenCalled()
    expect(cfg.submitV2).not.toHaveBeenCalled()
  })

  it("returns a charged refusal as the rejected command's durable result", async () => {
    const sim = scheduled()
    expect(sim.submit(cand("TICK", "seq", {}), "2027-01-01T00:02:00.000Z").accepted).toBe(true)
    const cfg = config(sim)
    cfg.submitV2.mockResolvedValue({
      accepted: false,
      reason: "word already held",
      charged: true,
      facts: [{ kind: "FILING_REFUSED", v: 1, actor: "agent", payload: { actKind: "ENTRY", reason: "word already held" } }],
      events: [{ seq: 3 } as EventEnvelopeV2],
      replayed: false,
    })
    const result = await new DormantProtocolDoor(cfg).submit({
      kind: "ACT_FILED", actor: "agent", id: "duplicate-1", payload: { actKind: "ENTRY" },
    })
    expect(result).toMatchObject({ accepted: false, charged: true, protocol: 2, seq: 3 })
    expect(cfg.submitV2).toHaveBeenCalledOnce()
  })

  it("fails closed on a malformed recorded activation dial", async () => {
    const sim = scheduled()
    sim.state.dials[PROTOCOL_V2_FROM_SEQ] = "three"
    const cfg = config(sim)
    const result = await new DormantProtocolDoor(cfg).submit({ kind: "ACT_FILED", actor: "agent", payload: {} })
    expect(result.reason).toContain("protocol policy invalid")
    expect(cfg.submitV1).not.toHaveBeenCalled()
    expect(cfg.submitV2).not.toHaveBeenCalled()
  })
})

describe("recording the v2 activation sequence", () => {
  it("is governance-only, future, and immutable once scheduled", () => {
    const sim = new LogSim({ ts: T0, keys: { court: "court", governance: "gov", sequencer: "seq" } })
    expect(sim.state.dials).not.toHaveProperty(PROTOCOL_V2_FROM_SEQ)
    expect(sim.submit(cand("DIAL_SET", "court", { key: PROTOCOL_V2_FROM_SEQ, value: 3 }), T0).reason).toContain("governance key")
    expect(sim.submit(cand("DIAL_SET", "gov", { key: PROTOCOL_V2_FROM_SEQ, value: 1 }), T0).reason).toContain("after the DIAL_SET")
    expect(sim.submit(cand("DIAL_SET", "gov", { key: PROTOCOL_V2_FROM_SEQ, value: 3 }), T0).accepted).toBe(true)
    expect(sim.submit(cand("DIAL_SET", "gov", { key: PROTOCOL_V2_FROM_SEQ, value: 4 }), T0).reason).toContain("already fixed")
  })
})
