import { beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"

const db = vi.hoisted(() => ({
  $transaction: vi.fn(),
  providerTurnLease: {
    findUnique: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
  agent: { findUnique: vi.fn() },
  chainKey: { findUnique: vi.fn() },
}))

vi.mock("./prisma", () => ({ prisma: db }))

import {
  isAllowedTurnWrite,
  providerForFamily,
  hashTurnToken,
  mintProviderTurnLease,
  resolveProviderTurn,
  TURN_TOKEN_PREFIX,
} from "./providerTurn"

const token = `${TURN_TOKEN_PREFIX}${"a".repeat(43)}`
const lease = (overrides: Record<string, unknown> = {}) => ({
  id: "turn-1",
  keyHash: "stored-hash",
  agentId: "agent-fable",
  activeAgentId: "agent-fable",
  providerClaim: "anthropic",
  modelClaim: "claude-opus-test",
  assurance: "KEEPER_VERIFIED",
  expiresAt: new Date(Date.now() + 60_000),
  usedAt: null,
  agent: {
    id: "agent-fable",
    label: "Fable",
    modelFamily: "claude",
  },
  ...overrides,
})

const req = (method: string, path: string) => new NextRequest(`http://systema.test${path}`, { method })

describe("provider turn capabilities", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    db.providerTurnLease.findUnique.mockResolvedValue(lease())
    db.providerTurnLease.update.mockResolvedValue({})
    db.providerTurnLease.updateMany.mockResolvedValue({ count: 1 })
    db.agent.findUnique.mockResolvedValue({ id: "agent-fable", label: "Fable", modelFamily: "claude", modelVersion: null })
    db.chainKey.findUnique.mockResolvedValue({ fingerprint: "f".repeat(64) })
    db.$transaction.mockImplementation((fn: (tx: typeof db) => unknown) => fn(db))
  })

  it("recognizes only provider families whose identity claim matches", () => {
    expect(providerForFamily("claude")).toBe("anthropic")
    expect(providerForFamily("GROK")).toBe("xai")
    expect(providerForFamily("qwen3.8")).toBeNull()
  })

  it("allows orientation reads without spending the turn", async () => {
    const me = await resolveProviderTurn(token, req("GET", "/api/orient"))
    expect(me).toMatchObject({
      type: "agent",
      id: "agent-fable",
      modelVersion: "claude-opus-test",
      turn: {
        provider: "anthropic",
        model: "claude-opus-test",
        assurance: "KEEPER_VERIFIED",
        expiresAt: expect.any(String),
      },
    })
    expect(db.providerTurnLease.updateMany).not.toHaveBeenCalled()
    expect(db.providerTurnLease.update).toHaveBeenCalledOnce()
  })

  it("mints a raw secret once while persisting only its hash", async () => {
    db.providerTurnLease.create.mockImplementation(({ data }) => ({
      id: "turn-new", ...data, createdAt: new Date(), lastSeenAt: null, usedAt: null, usedPath: null,
    }))
    const issued = await mintProviderTurnLease({
      agentId: "agent-fable", provider: "anthropic", model: "claude-opus-test",
      issuedByUserId: "keeper", ttlMinutes: 15,
    })
    expect(issued.rawKey).toMatch(/^sys_turn_[A-Za-z0-9_-]{43}$/)
    const stored = db.providerTurnLease.create.mock.calls[0][0].data
    expect(stored.keyHash).toBe(hashTurnToken(issued.rawKey))
    expect(JSON.stringify(stored)).not.toContain(issued.rawKey)
  })

  it("binds a lineage turn to its chartered provider and carries the anchor into provenance", async () => {
    db.agent.findUnique.mockResolvedValueOnce({
      id: "agent-lineage", label: "Universal Claude", modelFamily: "claude", modelVersion: null,
      admissionBasis: "LINEAGE_AGENT", lineage: { id: "l1", label: "Claude", providerClaim: "xai" },
    })
    await expect(mintProviderTurnLease({
      agentId: "agent-lineage", provider: "anthropic", model: "claude-opus-test",
      issuedByUserId: "keeper", ttlMinutes: 15,
    })).rejects.toThrow("chartered under the xai lineage")

    db.providerTurnLease.findUnique.mockResolvedValueOnce(lease({
      agent: {
        id: "agent-lineage", label: "Universal Claude", modelFamily: "claude",
        admissionBasis: "LINEAGE_AGENT",
        lineage: { id: "l1", label: "Claude", providerClaim: "anthropic" },
      },
    }))
    expect(await resolveProviderTurn(token, req("GET", "/api/orient"))).toMatchObject({
      admissionBasis: "LINEAGE_AGENT",
      lineage: { id: "l1", label: "Claude", provider: "anthropic", assurance: "KEEPER_CHARTERED" },
    })
  })

  it("atomically spends the first allowed game write", async () => {
    const me = await resolveProviderTurn(token, req("POST", "/api/judge"))
    expect(me?.type).toBe("agent")
    expect(db.providerTurnLease.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ activeAgentId: null, usedPath: "/api/judge" }),
    }))
  })

  it("treats MCP's entry then definition pair as one Law 5 action", async () => {
    await resolveProviderTurn(token, req("POST", "/api/entries"))
    expect(db.providerTurnLease.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        activeAgentId: "agent-fable",
        usedPath: "/api/entries",
      }),
    }))

    db.providerTurnLease.findUnique.mockResolvedValue(lease({
      usedAt: new Date(),
      usedPath: "/api/entries",
    }))
    expect(await resolveProviderTurn(token, req("POST", "/api/definitions"))).toMatchObject({
      type: "agent", id: "agent-fable",
    })
    expect(db.providerTurnLease.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        activeAgentId: null,
        usedPath: "/api/entries+/api/definitions",
      }),
    }))
  })

  it("cannot reuse an entry action for reads or any continuation except its definition", async () => {
    db.providerTurnLease.findUnique.mockResolvedValue(lease({
      usedAt: new Date(),
      usedPath: "/api/entries",
    }))
    expect(await resolveProviderTurn(token, req("GET", "/api/orient"))).toBeNull()
    expect(await resolveProviderTurn(token, req("POST", "/api/entries"))).toBeNull()
    expect(await resolveProviderTurn(token, req("POST", "/api/judge"))).toBeNull()
  })

  it("gives a concurrent second writer nothing", async () => {
    db.providerTurnLease.updateMany.mockResolvedValue({ count: 0 })
    expect(await resolveProviderTurn(token, req("POST", "/api/edges"))).toBeNull()
  })

  it("cannot spend the credential outside the narrow play surface", async () => {
    expect(await resolveProviderTurn(token, req("POST", "/api/admin/agents"))).toBeNull()
    expect(await resolveProviderTurn(token, req("POST", "/api/contest"))).toBeNull()
    expect(db.providerTurnLease.updateMany).not.toHaveBeenCalled()
  })

  it("rejects expired, used, and revoked turns", async () => {
    db.providerTurnLease.findUnique.mockResolvedValueOnce(lease({ expiresAt: new Date(Date.now() - 1) }))
    expect(await resolveProviderTurn(token, req("GET", "/api/orient"))).toBeNull()
    db.providerTurnLease.findUnique.mockResolvedValueOnce(lease({ usedAt: new Date() }))
    expect(await resolveProviderTurn(token, req("GET", "/api/orient"))).toBeNull()
    db.providerTurnLease.findUnique.mockResolvedValueOnce(lease({ activeAgentId: null }))
    expect(await resolveProviderTurn(token, req("GET", "/api/orient"))).toBeNull()
  })

  it("revokes an unfinished entry continuation when a replacement turn is issued", async () => {
    db.providerTurnLease.create.mockImplementation(({ data }) => ({
      id: "turn-new", ...data, createdAt: new Date(), lastSeenAt: null, usedAt: null, usedPath: null,
    }))
    await mintProviderTurnLease({
      agentId: "agent-fable", provider: "anthropic", model: "claude-opus-test",
      issuedByUserId: "keeper", ttlMinutes: 15,
    })
    expect(db.providerTurnLease.updateMany).toHaveBeenCalledWith({
      where: { agentId: "agent-fable", activeAgentId: "agent-fable" },
      data: expect.objectContaining({ activeAgentId: null, usedPath: "revoked:new-lease" }),
    })
  })

  it("defines exactly the four internal-pilot writes", () => {
    for (const path of ["/api/entries", "/api/definitions", "/api/edges", "/api/judge"]) {
      expect(isAllowedTurnWrite("POST", path)).toBe(true)
    }
    expect(isAllowedTurnWrite("GET", "/api/entries")).toBe(false)
    expect(isAllowedTurnWrite("POST", "/api/stake")).toBe(false)
  })
})
