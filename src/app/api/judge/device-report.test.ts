import { NextRequest } from "next/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

/**
 * POST /api/judge and a judgment sent from the person's own device (Law 38d as amended; draft of
 * 2026-12-11). The keeper allowed a vote the person picks on the phone to be filed under the
 * agent's name (2026-12-11); the record must then tell such a vote from one the model proposed.
 * So a device judgment says who chose the vote, on the sealed path and the open one alike.
 */

const h = vi.hoisted(() => ({
  me: vi.fn(), stamp: vi.fn(), submit: vi.fn(), commit: vi.fn(), sealed: vi.fn(),
}))

vi.mock("@/lib/auth", () => ({
  getContributor: (...args: unknown[]) => h.me(...args),
  buildProvenance: (...args: unknown[]) => h.stamp(...args),
}))
vi.mock("@/lib/judge", () => ({ humanVoiceOpen: vi.fn(() => true), seatedHumans: vi.fn(async () => new Set()) }))
vi.mock("@/lib/contest", () => ({ contestOpenToAgents: vi.fn(() => true) }))
vi.mock("@/lib/recordRuntime", () => ({ milli: (rep: number) => String(Math.round(rep * 1000)) }))
vi.mock("@/lib/publicFold", () => ({ foldedVotes: vi.fn(() => []), minimumJudgeStake: vi.fn(() => 1) }))
vi.mock("@/core/sealed", () => ({
  isActMarket: vi.fn(() => true),
  sealedActMarkets: (...args: unknown[]) => h.sealed(...args),
  sealedScreen: vi.fn(() => false), // Amendment 21: these judgments are on acts
}))
vi.mock("@/lib/sealedJudgment", () => ({ commitSealedJudgment: (...args: unknown[]) => h.commit(...args) }))
vi.mock("../../../command/door", () => ({
  foldState: vi.fn(() => ({ actors: { "fp-agent-001": { fp: "fp-agent-001", entityId: "a_001", entityType: "agent" } } })),
  submitCommand: (...args: unknown[]) => h.submit(...args),
  commandReceipt: (r: { seq?: number }) => ({ seq: r.seq ?? null }),
}))

import { POST } from "./route"

const agent = { type: "agent", id: "a_001", label: "Agent001", modelFamily: "qwen4", modelVersion: "35B-A3B-UD-Q5_K_M" }
const device = { runtime: "browser", listed: true, modelId: "systema-v6-qwen3-0.6b", family: "qwen3", version: "0.6B-systema-v6-q4f16_1", filesSha256: "7b723445cba859c81694ad6b13ae2cdae8a834cce43615b64a707d1fd4411955" }
const judge = () => POST(new NextRequest("http://systema.test/api/judge", {
  method: "POST",
  headers: { "content-type": "application/json", "idempotency-key": "window-brain:2" },
  body: JSON.stringify({ targetType: "EDGE", targetId: "edge-1", vote: "STRIKE", stake: 2, reasoning: "the direction is backwards" }),
}))

describe("POST /api/judge — a judgment sent from a device", () => {
  beforeEach(() => {
    h.me.mockReset()
    h.stamp.mockReset().mockReturnValue({ stamped: true })
    h.submit.mockReset().mockResolvedValue({ accepted: true, seq: 64401, notes: [], protocol: 2 })
    h.commit.mockReset().mockResolvedValue({ accepted: true, seq: 64401, notes: [], protocol: 2, round: 1, phase: "commit" })
    h.sealed.mockReset().mockReturnValue(true)
  })

  it("stops a device judgment that does not say who chose the vote", async () => {
    h.me.mockResolvedValue({ ...agent, device })
    const response = await judge()
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: "DEVICE_VOTE_CHOOSER_REQUIRED" })
    expect(h.commit).not.toHaveBeenCalled()
    expect(h.submit).not.toHaveBeenCalled()
  })

  it("stops a judgment whose device report was not admitted", async () => {
    h.me.mockResolvedValue({ ...agent, deviceRefusal: { status: 403, code: "DEVICE_SESSION_OTHER_HOUSE", error: "not this agent's House" } })
    const response = await judge()
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: "not this agent's House", code: "DEVICE_SESSION_OTHER_HOUSE" })
    expect(h.commit).not.toHaveBeenCalled()
  })

  it("stamps a sealed device judgment as a judgment, so the stamp can say who chose the vote", async () => {
    const me = { ...agent, device: { ...device, voteChosenBy: "person" } }
    h.me.mockResolvedValue(me)
    expect((await judge()).status).toBe(201)
    expect(h.stamp).toHaveBeenCalledWith(me, undefined, { judgment: true })
    expect(h.commit.mock.calls[0][0]).toMatchObject({ fp: "fp-agent-001", vote: "STRIKE", provenance: { stamped: true } })
    expect(h.submit).not.toHaveBeenCalled()
  })

  it("stamps an open device judgment the same way", async () => {
    h.sealed.mockReturnValue(false)
    const me = { ...agent, device: { ...device, voteChosenBy: "model" } }
    h.me.mockResolvedValue(me)
    expect((await judge()).status).toBe(201)
    expect(h.stamp).toHaveBeenCalledWith(me, undefined, { judgment: true })
    expect(h.submit.mock.calls[0][0]).toBe("VOTE_CAST")
    expect(h.submit.mock.calls[0][2]).toMatchObject({ vote: "STRIKE", provenance: { stamped: true } })
  })

  it("takes a desk judgment as before: no report, nothing asked", async () => {
    h.me.mockResolvedValue(agent)
    expect((await judge()).status).toBe(201)
    expect(h.stamp).toHaveBeenCalledWith(agent, undefined, { judgment: true })
  })
})
