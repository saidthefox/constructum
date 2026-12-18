import { beforeEach, describe, expect, it, vi } from "vitest"

const harness = vi.hoisted(() => ({
  events: [] as Array<{ protocol?: number; seq: number; kind: string; actor: string; payload: Record<string, unknown> }>,
  submit: vi.fn(),
}))

vi.mock("../../lib/recordRuntime", () => ({
  commandEvents: () => harness.events,
}))

vi.mock("../door", () => ({
  submitCommand: harness.submit,
}))

import { submitCeremonyCommand } from "../ceremony-command"

const payload = { agentId: "a_planned", houseId: "h1", label: "Fable", publicKey: "pk" }

describe("ceremony command reconciliation", () => {
  beforeEach(() => {
    harness.events.length = 0
    harness.submit.mockReset()
  })

  it("recovers an exact v1 append without resubmitting or losing its original sequence", async () => {
    harness.events.push({ seq: 41, kind: "AGENT_MINTED", actor: "agent-fp", payload: { ...payload } })
    expect(await submitCeremonyCommand("AGENT_MINTED", "agent-fp", payload, "birth-1")).toEqual({
      accepted: true, seq: 41, notes: [], protocol: 1, replayed: true,
    })
    expect(harness.submit).not.toHaveBeenCalled()
  })

  it("does not reconcile a different signer, kind, or payload", async () => {
    harness.events.push({ seq: 41, kind: "AGENT_MINTED", actor: "other-fp", payload: { ...payload } })
    harness.submit.mockResolvedValue({ accepted: false, reason: "agent key already registered", notes: [], protocol: 1 })
    expect(await submitCeremonyCommand("AGENT_MINTED", "agent-fp", payload, "birth-1")).toMatchObject({
      accepted: false,
    })
    expect(harness.submit).toHaveBeenCalledTimes(1)
  })

  it("leaves v2 retries to the command-id receipt instead of mistaking an equal fact for v1 recovery", async () => {
    harness.events.push({
      protocol: 2,
      seq: 41,
      kind: "AGENT_MINTED",
      actor: "agent-fp",
      payload: { ...payload },
    })
    harness.submit.mockResolvedValue({ accepted: true, seq: 41, notes: [], protocol: 2, replayed: true })
    const authority = {
      actor: "house-fp",
      payload: { ...payload, agentFp: "agent-fp" },
    }
    expect(await submitCeremonyCommand("AGENT_MINTED", "agent-fp", payload, "birth-1", authority))
      .toMatchObject({ accepted: true, protocol: 2, replayed: true })
    expect(harness.submit).toHaveBeenCalledWith("AGENT_MINTED", "agent-fp", payload, "birth-1", authority)
  })

  it("closes the v1 race by checking for an exact append again after refusal", async () => {
    harness.submit.mockImplementation(async () => {
      harness.events.push({ seq: 42, kind: "AGENT_MINTED", actor: "agent-fp", payload: { ...payload } })
      return { accepted: false, reason: "agent key already registered", notes: [], protocol: 1 }
    })
    expect(await submitCeremonyCommand("AGENT_MINTED", "agent-fp", payload, "birth-1")).toMatchObject({
      accepted: true, seq: 42, replayed: true,
    })
  })

  it("preserves ordinary unkeyed and accepted submissions", async () => {
    harness.submit.mockResolvedValue({ accepted: true, seq: 43, notes: [], protocol: 2, replayed: false })
    expect(await submitCeremonyCommand("AGENT_MINTED", "agent-fp", payload)).toMatchObject({ accepted: true, seq: 43 })
    expect(harness.submit).toHaveBeenCalledTimes(1)
  })
})
