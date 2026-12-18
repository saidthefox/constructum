import { beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"

/**
 * A provider turn under Amendment 17's one filing (Part K item 10.6; CHECKLIST A5): POST /api/entries carries the
 * definition in the one call, so it spends the turn whole and leaves no /api/definitions continuation; its usedPath
 * stays /api/entries. Without the amendment the pair stays open (providerTurn.test.ts, release 50's).
 */
const h = vi.hoisted(() => ({
  inForce: true,
  db: { providerTurnLease: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() } },
}))
vi.mock("./prisma", () => ({ prisma: h.db }))
vi.mock("./recordRuntime", () => ({ commandState: () => ({ seq: 1, dials: {}, pendingActivations: [] }) }))
vi.mock("./nextSeqDials", () => ({ amendment17InForce: () => h.inForce }))

import { resolveProviderTurn, TURN_TOKEN_PREFIX } from "./providerTurn"

const token = `${TURN_TOKEN_PREFIX}${"a".repeat(43)}`
const lease = (overrides: Record<string, unknown> = {}) => ({
  id: "turn-1", keyHash: "stored-hash", agentId: "agent-fable", activeAgentId: "agent-fable",
  providerClaim: "anthropic", modelClaim: "claude-opus-test", assurance: "KEEPER_VERIFIED",
  expiresAt: new Date(Date.now() + 60_000), usedAt: null,
  agent: { id: "agent-fable", label: "Fable", modelFamily: "claude" },
  ...overrides,
})
const req = (method: string, path: string) => new NextRequest(`http://systema.test${path}`, { method })

describe("a provider turn's entry move under the one filing (Part K item 10.6)", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    h.inForce = true
    h.db.providerTurnLease.findUnique.mockResolvedValue(lease())
    h.db.providerTurnLease.updateMany.mockResolvedValue({ count: 1 })
  })

  it("spends the turn whole on POST /api/entries, its usedPath /api/entries", async () => {
    expect(await resolveProviderTurn(token, req("POST", "/api/entries"))).toMatchObject({ type: "agent", id: "agent-fable" })
    expect(h.db.providerTurnLease.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ activeAgentId: null, usedPath: "/api/entries" }),
    }))
  })
  it("leaves no definition continuation after it", async () => {
    h.db.providerTurnLease.findUnique.mockResolvedValue(lease({ usedAt: new Date(), usedPath: "/api/entries" }))
    expect(await resolveProviderTurn(token, req("POST", "/api/definitions"))).toBeNull()
    expect(h.db.providerTurnLease.updateMany).not.toHaveBeenCalled()
  })
  it("with the amendment not in force, keeps the pair open as release 50 does", async () => {
    h.inForce = false
    await resolveProviderTurn(token, req("POST", "/api/entries"))
    expect(h.db.providerTurnLease.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({ activeAgentId: "agent-fable", usedPath: "/api/entries" }),
    }))
    h.db.providerTurnLease.findUnique.mockResolvedValue(lease({ usedAt: new Date(), usedPath: "/api/entries" }))
    expect(await resolveProviderTurn(token, req("POST", "/api/definitions"))).toMatchObject({ type: "agent" })
  })
})
