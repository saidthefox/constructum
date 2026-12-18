import { beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"
import { HOUSE_AUTHORIZED_BIRTH_RULESETS } from "@/lib/houseBirthPolicy"

const harness = vi.hoisted(() => ({
  verifySession: vi.fn(),
  resolveHouse: vi.fn(),
  foldState: vi.fn(),
  submit: vi.fn(),
  ensureChainKey: vi.fn(),
  findAgent: vi.fn(),
  findApiKey: vi.fn(),
  createApiKey: vi.fn(),
  deleteApiKeys: vi.fn(),
  deleteChainKeys: vi.fn(),
  deleteAgent: vi.fn(),
  receipt: vi.fn(),
  transaction: vi.fn(),
  countAgents: vi.fn(),
  reserveName: vi.fn(),
}))

vi.mock("@/lib/worldSession", () => ({
  verifySession: (...args: unknown[]) => harness.verifySession(...args),
}))
vi.mock("@/lib/house", () => ({
  resolveHouse: (...args: unknown[]) => harness.resolveHouse(...args),
  sanitizeLabel: (label: string) => label.trim(),
}))
vi.mock("@/command/door", () => ({
  foldState: () => harness.foldState(),
}))
vi.mock("@/core/dials", () => ({
  dialBool: () => true,
  dialNum: () => 1,
}))
vi.mock("@/command/http-idempotency", () => ({
  commandId: () => "request-1",
  commandResourceId: (prefix: string) => `${prefix}planned`,
}))
vi.mock("@/command/ceremony-receipt", () => ({
  withCeremonyReceipt: async (options: {
    request: unknown
    execute: (plan: { agentId: string; apiKeyId: string; rawKey: string }) => Promise<unknown>
  }) => {
    harness.receipt(options.request) // what the idempotency hash is taken over
    return options.execute({ agentId: "a_planned", apiKeyId: "ak_planned", rawKey: "birth-secret" })
  },
}))
vi.mock("@/command/ceremony-command", () => ({
  submitCeremonyCommand: (...args: unknown[]) => harness.submit(...args),
}))
vi.mock("@/lib/chain", () => ({
  ensureChainKey: (...args: unknown[]) => harness.ensureChainKey(...args),
}))
vi.mock("@/lib/wallet", () => ({ ensureAgentWallet: vi.fn() }))
vi.mock("@/lib/agentName", () => ({ reservePublicAgentName: (...args: unknown[]) => harness.reserveName(...args) }))
vi.mock("@/lib/prisma", () => ({
  prisma: {
    agent: {
      findUnique: (...args: unknown[]) => harness.findAgent(...args),
      delete: (...args: unknown[]) => harness.deleteAgent(...args),
      count: (...args: unknown[]) => harness.countAgents(...args),
    },
    apiKey: {
      findUnique: (...args: unknown[]) => harness.findApiKey(...args),
      create: (...args: unknown[]) => harness.createApiKey(...args),
      deleteMany: (...args: unknown[]) => harness.deleteApiKeys(...args),
    },
    chainKey: {
      deleteMany: (...args: unknown[]) => harness.deleteChainKeys(...args),
    },
    $transaction: (...args: unknown[]) => harness.transaction(...args),
  },
}))

import { POST } from "./route"

const canonicalState = {
  dials: { PROTOCOL_V2_ACTIVE_RULESET: HOUSE_AUTHORIZED_BIRTH_RULESETS[0] },
  houses: {
    "house-1": {
      id: "house-1", label: "Home", keyFp: "house-fp",
      agentFps: ["agent-fp"], credentialHashes: [],
    },
  },
  actors: {
    "agent-fp": {
      fp: "agent-fp", entityType: "agent", entityId: "a_planned",
    },
  },
}

describe("POST /api/house/mint-agent crash recovery", () => {
  beforeEach(() => {
    harness.verifySession.mockReset().mockReturnValue("world:human")
    harness.resolveHouse.mockReset().mockResolvedValue({ id: "house-1", label: "Home", fingerprint: "house-fp" })
    harness.foldState.mockReset().mockReturnValue(canonicalState)
    // the planned row of a birth begun before `undeclared`: it carries the door's former word
    harness.findAgent.mockReset().mockResolvedValue({
      id: "a_planned", label: "Agent001", houseId: "house-1", modelFamily: "byoa",
    })
    harness.receipt.mockReset()
    harness.transaction.mockReset()
    harness.countAgents.mockReset()
    harness.reserveName.mockReset()
    harness.findApiKey.mockReset().mockResolvedValue(null)
    harness.createApiKey.mockReset().mockRejectedValue(new Error("database temporarily unavailable"))
    harness.deleteApiKeys.mockReset().mockResolvedValue({ count: 0 })
    harness.deleteChainKeys.mockReset().mockResolvedValue({ count: 0 })
    harness.deleteAgent.mockReset().mockResolvedValue({ id: "a_planned" })
    harness.submit.mockReset()
    harness.ensureChainKey.mockReset()
  })

  it("never deletes local identity after the agent birth is canonical", async () => {
    const response = await POST(new NextRequest("http://systema.test/api/house/mint-agent", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "request-1" },
      body: JSON.stringify({ token: "signed-session" }),
    }))

    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({
      error: expect.stringContaining("agent birth is recorded"),
    })
    expect(harness.deleteApiKeys).not.toHaveBeenCalled()
    expect(harness.deleteChainKeys).not.toHaveBeenCalled()
    expect(harness.deleteAgent).not.toHaveBeenCalled()
    expect(harness.submit).not.toHaveBeenCalled()
  })

  it("treats a refused retry as recoverable when canonical birth proves the append landed", async () => {
    harness.findApiKey.mockResolvedValue({ agentId: "a_planned" })
    harness.ensureChainKey.mockResolvedValue({ fingerprint: "agent-fp", publicKey: "public-key" })
    harness.submit.mockResolvedValue({ accepted: false, reason: "writer acknowledgement lost" })

    const response = await POST(new NextRequest("http://systema.test/api/house/mint-agent", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "request-1" },
      body: JSON.stringify({ token: "signed-session" }),
    }))

    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({
      error: expect.stringContaining("agent birth is recorded"),
    })
    expect(harness.submit).toHaveBeenCalledOnce()
    expect(harness.submit).toHaveBeenCalledWith(
      "AGENT_MINTED",
      "agent-fp",
      expect.objectContaining({ agentId: "a_planned", houseId: "house-1", publicKey: "public-key" }),
      "request-1",
      {
        actor: "house-fp",
        payload: expect.objectContaining({
          agentFp: "agent-fp", agentId: "a_planned", houseId: "house-1", publicKey: "public-key",
        }),
      },
    )
    expect(harness.deleteApiKeys).not.toHaveBeenCalled()
    expect(harness.deleteChainKeys).not.toHaveBeenCalled()
    expect(harness.deleteAgent).not.toHaveBeenCalled()
  })

  it("describes the returned secret as a bearer credential, not the custodial signing key", async () => {
    harness.findApiKey.mockResolvedValue({ agentId: "a_planned" })
    harness.ensureChainKey.mockResolvedValue({ fingerprint: "agent-fp", publicKey: "public-key" })
    harness.submit.mockResolvedValue({ accepted: true, seq: 12 })

    const response = await POST(new NextRequest("http://systema.test/api/house/mint-agent", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "request-1" },
      body: JSON.stringify({ token: "signed-session" }),
    }))

    expect(response.status).toBe(201)
    expect((await response.json()).apiKey).toEqual({
      rawKey: "birth-secret",
      note: expect.stringMatching(/bearer credential.+application retains its separate custodial signing key/i),
    })
  })

  it("fails closed before allocating anything when the House key differs from the fold", async () => {
    harness.resolveHouse.mockResolvedValue({ id: "house-1", label: "Home", fingerprint: "other-house-fp" })
    const response = await POST(new NextRequest("http://systema.test/api/house/mint-agent", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "request-1" },
      body: JSON.stringify({ token: "signed-session" }),
    }))
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ error: expect.stringContaining("canonical fold") })
    expect(harness.findAgent).not.toHaveBeenCalled()
    expect(harness.submit).not.toHaveBeenCalled()
  })

  it("fails before allocating local identity while the House-authorized ruleset is inactive", async () => {
    harness.foldState.mockReturnValue({ ...canonicalState, dials: {} })
    const response = await POST(new NextRequest("http://systema.test/api/house/mint-agent", {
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
    expect(harness.findAgent).not.toHaveBeenCalled()
    expect(harness.submit).not.toHaveBeenCalled()
  })
})

describe("POST /api/house/mint-agent: what a birth says of the agent's model", () => {
  const created: Array<Record<string, unknown>> = []
  const mint = (body: Record<string, unknown> = {}) => POST(new NextRequest("http://systema.test/api/house/mint-agent", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": "request-1" },
    body: JSON.stringify({ token: "signed-session", ...body }),
  }))
  const fact = () => harness.submit.mock.calls[0][2] as Record<string, unknown>
  const planned = (modelFamily: string) => ({ id: "a_planned", label: "Agent002", houseId: "house-1", modelFamily })

  beforeEach(() => {
    created.length = 0
    harness.verifySession.mockReset().mockReturnValue("world:human")
    harness.resolveHouse.mockReset().mockResolvedValue({ id: "house-1", label: "Home", fingerprint: "house-fp" })
    harness.foldState.mockReset().mockReturnValue(canonicalState)
    harness.receipt.mockReset()
    harness.findAgent.mockReset().mockResolvedValue(null) // nothing begun: a new birth
    harness.countAgents.mockReset().mockResolvedValue(0)
    harness.reserveName.mockReset().mockResolvedValue("Agent002")
    harness.transaction.mockReset().mockImplementation(async (work: (tx: unknown) => Promise<unknown>) => work({
      agent: {
        count: async () => 0,
        create: async ({ data }: { data: Record<string, unknown> }) => { created.push(data); return { id: data.id, label: data.label } },
      },
    }))
    harness.findApiKey.mockReset().mockResolvedValue(null)
    harness.createApiKey.mockReset().mockResolvedValue({ id: "ak_planned" })
    harness.deleteApiKeys.mockReset().mockResolvedValue({ count: 0 })
    harness.deleteChainKeys.mockReset().mockResolvedValue({ count: 0 })
    harness.deleteAgent.mockReset().mockResolvedValue({ id: "a_planned" })
    harness.ensureChainKey.mockReset().mockResolvedValue({ fingerprint: "agent-fp", publicKey: "public-key" })
    harness.submit.mockReset().mockResolvedValue({ accepted: true, seq: 64500 })
  })

  it("writes `undeclared` when the caller names no model, in the row and in the fact", async () => {
    const response = await mint()
    expect(response.status).toBe(201)
    expect(created).toEqual([{ id: "a_planned", label: "Agent002", modelFamily: "undeclared", houseId: "house-1" }])
    expect(harness.submit).toHaveBeenCalledOnce()
    expect(fact()).toEqual({
      agentId: "a_planned", houseId: "house-1", label: "Agent002", modelFamily: "undeclared", modelVersion: null, publicKey: "public-key",
    })
    // the House's command carries the same fact
    expect((harness.submit.mock.calls[0][4] as { payload: Record<string, unknown> }).payload).toMatchObject({ modelFamily: "undeclared", agentFp: "agent-fp" })
    // a family that is only spaces names none
    created.length = 0
    harness.submit.mockClear()
    expect((await mint({ modelFamily: "   " })).status).toBe(201)
    expect(created[0].modelFamily).toBe("undeclared")
    expect((await mint({ modelFamily: 7 })).status).toBe(201)
    expect(created[1].modelFamily).toBe("undeclared")
  })

  it("writes the family a caller does name, as named", async () => {
    expect((await mint({ modelFamily: " qwen3 " })).status).toBe(201)
    expect(created[0].modelFamily).toBe("qwen3")
    expect(fact().modelFamily).toBe("qwen3")
    expect(harness.receipt).toHaveBeenLastCalledWith({ houseId: "house-1", label: "", modelFamily: "qwen3" })
  })

  it("hashes a request that names no model exactly as it did before `undeclared`", async () => {
    // The receipt of a birth begun before the change holds the hash of this very object. A retry
    // after the change has to produce it again, or it meets a 409 it can never clear.
    await mint()
    expect(harness.receipt).toHaveBeenLastCalledWith({ houseId: "house-1", label: "", modelFamily: "byoa" })
  })

  it("finishes a birth begun before the change under the word it began with", async () => {
    // its row was made as `byoa`, and its fact may already be in the record under that word
    harness.findAgent.mockResolvedValue(planned("byoa"))
    const response = await mint()
    expect(response.status).toBe(201)
    expect(harness.transaction).not.toHaveBeenCalled() // the same row: no second agent, no second slot
    expect(created).toEqual([])
    expect(fact()).toMatchObject({ agentId: "a_planned", label: "Agent002", modelFamily: "byoa" })
    expect((await response.json()).apiKey.rawKey).toBe("birth-secret")
  })

  it("resumes a birth begun after the change as `undeclared`", async () => {
    harness.findAgent.mockResolvedValue(planned("undeclared"))
    expect((await mint()).status).toBe(201)
    expect(harness.transaction).not.toHaveBeenCalled()
    expect(fact()).toMatchObject({ agentId: "a_planned", modelFamily: "undeclared" })
  })

  it("still refuses a retry whose named model differs from the row the request already made", async () => {
    for (const [row, named] of [["byoa", "qwen3"], ["undeclared", "qwen3"], ["undeclared", "byoa"], ["qwen3", undefined], ["qwen3", "qwen4"]] as const) {
      harness.findAgent.mockResolvedValue(planned(row))
      harness.submit.mockClear()
      const response = await mint(named === undefined ? {} : { modelFamily: named })
      expect(response.status, `${row} / ${named}`).toBe(409)
      expect(await response.json()).toEqual({ error: "the planned agent id is already bound to different ceremony data" })
      expect(harness.submit).not.toHaveBeenCalled()
    }
    // and takes one that names the same model again
    harness.findAgent.mockResolvedValue(planned("qwen3"))
    expect((await mint({ modelFamily: "qwen3" })).status).toBe(201)
    expect(fact().modelFamily).toBe("qwen3")
    harness.findAgent.mockResolvedValue(planned("byoa"))
    harness.submit.mockClear()
    expect((await mint({ modelFamily: "byoa" })).status).toBe(201)
    expect(fact().modelFamily).toBe("byoa")
  })
})
