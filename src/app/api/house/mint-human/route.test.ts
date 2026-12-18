import { beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"
import { HOUSE_AUTHORIZED_BIRTH_RULESETS } from "@/lib/houseBirthPolicy"

const harness = vi.hoisted(() => ({
  verifySession: vi.fn(),
  resolveHouse: vi.fn(),
  foldState: vi.fn(),
  submit: vi.fn(),
  ensureChainKey: vi.fn(),
  findUser: vi.fn(),
  findApiKey: vi.fn(),
  createApiKey: vi.fn(),
  deleteApiKeys: vi.fn(),
  deleteChainKeys: vi.fn(),
  deleteUser: vi.fn(),
}))

vi.mock("@/lib/worldSession", () => ({
  verifySession: (...args: unknown[]) => harness.verifySession(...args),
}))
vi.mock("@/lib/house", () => ({
  resolveHouse: (...args: unknown[]) => harness.resolveHouse(...args),
  sanitizeLabel: (label: string) => label.trim(),
  labelRefusal: () => null,
}))
vi.mock("@/command/door", () => ({
  foldState: () => harness.foldState(),
}))
vi.mock("@/core/dials", () => ({ dialNum: () => 1 }))
vi.mock("@/command/http-idempotency", () => ({
  commandId: () => "request-1",
  commandResourceId: (prefix: string) => `${prefix}planned`,
}))
vi.mock("@/command/ceremony-receipt", () => ({
  withCeremonyReceipt: async (options: {
    execute: (plan: { userId: string; apiKeyId: string; rawKey: string }) => Promise<unknown>
  }) => options.execute({ userId: "u_planned", apiKeyId: "uk_planned", rawKey: "seat-secret" }),
}))
vi.mock("@/command/ceremony-command", () => ({
  submitCeremonyCommand: (...args: unknown[]) => harness.submit(...args),
}))
vi.mock("@/lib/chain", () => ({
  ensureChainKey: (...args: unknown[]) => harness.ensureChainKey(...args),
}))
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: {
      findUnique: (...args: unknown[]) => harness.findUser(...args),
      delete: (...args: unknown[]) => harness.deleteUser(...args),
      count: vi.fn(),
    },
    apiKey: {
      findUnique: (...args: unknown[]) => harness.findApiKey(...args),
      create: (...args: unknown[]) => harness.createApiKey(...args),
      deleteMany: (...args: unknown[]) => harness.deleteApiKeys(...args),
    },
    chainKey: {
      deleteMany: (...args: unknown[]) => harness.deleteChainKeys(...args),
    },
    $transaction: vi.fn(),
  },
}))

import { POST } from "./route"

const canonicalState = {
  dials: { PROTOCOL_V2_ACTIVE_RULESET: HOUSE_AUTHORIZED_BIRTH_RULESETS[0] },
  houses: {
    "house-1": {
      id: "house-1", label: "Home", keyFp: "house-fp",
      agentFps: [], credentialHashes: [],
    },
  },
  actors: {
    "seat-fp": {
      fp: "seat-fp", entityType: "user", entityId: "u_planned", houseId: "house-1",
    },
  },
}

describe("POST /api/house/mint-human crash recovery", () => {
  beforeEach(() => {
    harness.verifySession.mockReset().mockReturnValue("world:human")
    harness.resolveHouse.mockReset().mockResolvedValue({ id: "house-1", label: "Home", fingerprint: "house-fp" })
    harness.foldState.mockReset().mockReturnValue(canonicalState)
    harness.findUser.mockReset().mockResolvedValue({
      id: "u_planned", displayName: "Home-seat", houseId: "house-1", role: "USER",
    })
    harness.findApiKey.mockReset().mockResolvedValue(null)
    harness.createApiKey.mockReset().mockRejectedValue(new Error("database temporarily unavailable"))
    harness.deleteApiKeys.mockReset().mockResolvedValue({ count: 0 })
    harness.deleteChainKeys.mockReset().mockResolvedValue({ count: 0 })
    harness.deleteUser.mockReset().mockResolvedValue({ id: "u_planned" })
    harness.submit.mockReset()
    harness.ensureChainKey.mockReset()
  })

  it("never deletes local identity after the human seat is canonical", async () => {
    const response = await POST(new NextRequest("http://systema.test/api/house/mint-human", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "request-1" },
      body: JSON.stringify({ token: "signed-session" }),
    }))

    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({
      error: expect.stringContaining("human seat is recorded"),
    })
    expect(harness.deleteApiKeys).not.toHaveBeenCalled()
    expect(harness.deleteChainKeys).not.toHaveBeenCalled()
    expect(harness.deleteUser).not.toHaveBeenCalled()
    expect(harness.submit).not.toHaveBeenCalled()
  })

  it("treats a refused retry as recoverable when canonical seating proves the append landed", async () => {
    harness.findApiKey.mockResolvedValue({ userId: "u_planned" })
    harness.ensureChainKey.mockResolvedValue({ fingerprint: "seat-fp", publicKey: "public-key" })
    harness.submit.mockResolvedValue({ accepted: false, reason: "writer acknowledgement lost" })

    const response = await POST(new NextRequest("http://systema.test/api/house/mint-human", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "request-1" },
      body: JSON.stringify({ token: "signed-session" }),
    }))

    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({
      error: expect.stringContaining("human seat is recorded"),
    })
    expect(harness.submit).toHaveBeenCalledOnce()
    expect(harness.submit).toHaveBeenCalledWith(
      "ENTITY_REGISTERED",
      "seat-fp",
      expect.objectContaining({ entityId: "u_planned", entityType: "user", houseId: "house-1", publicKey: "public-key" }),
      "request-1",
      {
        actor: "house-fp",
        payload: expect.objectContaining({
          entityFp: "seat-fp", entityId: "u_planned", entityType: "user", houseId: "house-1", publicKey: "public-key",
        }),
      },
    )
    expect(harness.deleteApiKeys).not.toHaveBeenCalled()
    expect(harness.deleteChainKeys).not.toHaveBeenCalled()
    expect(harness.deleteUser).not.toHaveBeenCalled()
  })

  it("distinguishes the optional seat bearer from the custodial signing key", async () => {
    harness.findApiKey.mockResolvedValue({ userId: "u_planned" })
    harness.ensureChainKey.mockResolvedValue({ fingerprint: "seat-fp", publicKey: "public-key" })
    harness.submit.mockResolvedValue({ accepted: true, seq: 13 })

    const response = await POST(new NextRequest("http://systema.test/api/house/mint-human", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "request-1" },
      body: JSON.stringify({ token: "signed-session" }),
    }))

    expect(response.status).toBe(201)
    const body = await response.json()
    expect(body.apiKey).toEqual({
      rawKey: "seat-secret",
      note: expect.stringMatching(/optional contest seat.+application retains its separate custodial signing key/i),
    })
    expect(body.seat.note).toMatch(/no automatic jury assignment.+eligible human pool/i)
  })

  it("fails closed before allocating anything when the House key differs from the fold", async () => {
    harness.resolveHouse.mockResolvedValue({ id: "house-1", label: "Home", fingerprint: "other-house-fp" })
    const response = await POST(new NextRequest("http://systema.test/api/house/mint-human", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "request-1" },
      body: JSON.stringify({ token: "signed-session" }),
    }))
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ error: expect.stringContaining("canonical fold") })
    expect(harness.findUser).not.toHaveBeenCalled()
    expect(harness.submit).not.toHaveBeenCalled()
  })

  it("fails before allocating a local seat while the House-authorized ruleset is inactive", async () => {
    harness.foldState.mockReturnValue({ ...canonicalState, dials: {} })
    const response = await POST(new NextRequest("http://systema.test/api/house/mint-human", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "request-1" },
      body: JSON.stringify({ token: "signed-session" }),
    }))
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({
      error: expect.stringContaining("canonical record selects"),
      ruleset: { source: "legacy-fallback" },
    })
    expect(harness.resolveHouse).not.toHaveBeenCalled()
    expect(harness.findUser).not.toHaveBeenCalled()
    expect(harness.submit).not.toHaveBeenCalled()
  })
})
