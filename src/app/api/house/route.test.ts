import { beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"
import { HOUSE_AUTHORIZED_BIRTH_RULESETS } from "@/lib/houseBirthPolicy"

const AGENT_FP = "a".repeat(64)
const HUMAN_FP = "b".repeat(64)

const harness = vi.hoisted(() => ({
  session: vi.fn(),
  house: vi.fn(),
  agents: vi.fn(),
  humans: vi.fn(),
  state: vi.fn(),
  authority: vi.fn(),
}))

vi.mock("@/lib/worldSession", () => ({ verifySession: (...args: unknown[]) => harness.session(...args) }))
vi.mock("@/lib/house", () => ({ resolveHouse: (...args: unknown[]) => harness.house(...args) }))
vi.mock("@/lib/humanAuthority", () => ({
  sessionHumanAuthority: (...args: unknown[]) => harness.authority(...args),
}))
vi.mock("@/lib/nudge", () => ({
  nudgeIdentityAliases: (identity: string) => [`hashed:${identity}`, identity],
  nudgeHand: () => ({ size: 12, out: 2, remaining: 10, resolved: 4, expired: 1 }),
}))
vi.mock("@/lib/prisma", () => ({
  prisma: {
    agent: { findMany: (...args: unknown[]) => harness.agents(...args) },
    user: { findMany: (...args: unknown[]) => harness.humans(...args) },
  },
}))
vi.mock("@/command/door", () => ({ foldState: () => harness.state() }))

import { POST } from "./route"

const request = () => new NextRequest("http://systema.test/api/house", {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: "session" }),
})

describe("POST /api/house", () => {
  beforeEach(() => {
    harness.session.mockReset().mockReturnValue("human-nullifier")
    harness.house.mockReset().mockResolvedValue({ id: "house-db", label: "House Test", fingerprint: "house-fp" })
    harness.agents.mockReset().mockResolvedValue([{ id: "agent-db", label: "Twin", modelFamily: "qwen" }])
    harness.humans.mockReset().mockResolvedValue([{ id: "human-db", displayName: "Seat" }])
    harness.authority.mockReset().mockResolvedValue({
      identity: "house:house-db",
      aliases: ["house:house-db", "human-nullifier", "older-nullifier"],
      signer: "house-fp",
      basis: "house",
    })
    harness.state.mockReset().mockReturnValue({
      seq: 81,
      ts: "2026-09-13T12:00:00.000Z",
      dials: {
        PROTOCOL_V2_ACTIVE_RULESET: HOUSE_AUTHORIZED_BIRTH_RULESETS[0],
        MINT_AGENTS_OPEN: true,
        HOUSE_AGENT_SLOTS: 1,
        HOUSE_HUMAN_SLOTS: 1,
      },
      houses: { "house-db": { id: "house-db", label: "House Test", keyFp: "house-fp", agentFps: [AGENT_FP], credentialHashes: [] } },
      actors: {
        [AGENT_FP]: { fp: AGENT_FP, entityType: "agent", entityId: "agent-db", balanceBase: 250_000_000n, repMilli: 2_000n },
        [HUMAN_FP]: { fp: HUMAN_FP, entityType: "user", entityId: "human-db", houseId: "house-db", balanceBase: 100_000_000n, repMilli: 3_000n },
      },
      acts: {
        one: { id: "one", kind: "ENTRY", authorFp: AGENT_FP, status: "ACCEPTED" },
        two: { id: "two", kind: "EDGE", authorFp: AGENT_FP, status: "PROVISIONAL" },
      },
    })
  })

  it("separates exact action identity from the compact display fingerprint", async () => {
    const response = await POST(request())
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.members).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: "Twin", fingerprint: `${AGENT_FP.slice(0, 12)}…`, entityFp: AGENT_FP, coins: 2.5 }),
      expect.objectContaining({ label: "Seat", fingerprint: `${HUMAN_FP.slice(0, 12)}…`, entityFp: HUMAN_FP, coins: 1 }),
    ]))
    expect(body.hand).toEqual({ size: 12, out: 2, remaining: 10, resolved: 4, expired: 1 })
    expect(body.births).toMatchObject({
      source: "canonical-fold",
      atSeq: 81,
      ruleset: { source: "recorded-dial", supported: true },
      agent: { available: false, slots: { used: 1, of: 1, remaining: 0 } },
      humanSeat: { available: false, slots: { used: 1, of: 1, remaining: 0 } },
    })
  })

  it("describes both birth ceremonies as unavailable under the retained fallback", async () => {
    const current = harness.state()
    harness.state.mockReturnValue({ ...current, dials: { ...current.dials, PROTOCOL_V2_ACTIVE_RULESET: undefined } })
    const response = await POST(request())
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.births.ruleset).toMatchObject({ source: "legacy-fallback", supported: false })
    expect(body.births.agent).toMatchObject({ available: false, reason: expect.stringContaining("canonical record") })
    expect(body.births.humanSeat.available).toBe(false)
  })

  it("fails closed when the recorded ruleset selector is malformed", async () => {
    const current = harness.state()
    harness.state.mockReturnValue({ ...current, dials: { ...current.dials, PROTOCOL_V2_ACTIVE_RULESET: "not-a-hash" } })
    const response = await POST(request())
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({
      error: expect.stringContaining("lowercase sha256"),
      source: "canonical-fold",
    })
  })

  it("does not reveal House identity fields to an invalid session", async () => {
    harness.session.mockReturnValue(null)
    const response = await POST(request())
    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ error: "session invalid or expired — sign in again" })
    expect(harness.house).not.toHaveBeenCalled()
  })
})
