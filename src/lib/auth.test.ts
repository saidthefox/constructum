import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"

const harness = vi.hoisted(() => ({
  apiKeyFind: vi.fn(),
  apiKeyUpdate: vi.fn(),
  userFind: vi.fn(),
  resolveTurn: vi.fn(),
  resolveHouse: vi.fn(),
  foldState: vi.fn(),
  actorFp: vi.fn(),
}))

vi.mock("./prisma", () => ({
  prisma: {
    apiKey: { findUnique: harness.apiKeyFind, update: harness.apiKeyUpdate },
    user: { findUnique: harness.userFind },
  },
}))
vi.mock("./providerTurn", () => ({ resolveProviderTurn: harness.resolveTurn }))
// The device report's check reads the record's fold and the person's House (lib/deviceSession.ts).
vi.mock("./house", () => ({ resolveHouse: harness.resolveHouse }))
vi.mock("./recordRuntime", () => ({ commandState: harness.foldState, shadowActorFp: harness.actorFp }))

import { buildProvenance, getContributor } from "./auth"
import { DEVICE_REPORT_HEADER, DEVICE_SESSION_HEADER, encodeDeviceReport, type DeviceReport } from "./deviceStamp"
import { LIMITS } from "./limits"
import { mintSession } from "./worldSession"

const request = (token: string) => new NextRequest("http://systema.test/api/orient", {
  headers: { Authorization: `Bearer ${token}` },
})

describe("contributor bearer compatibility", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    harness.apiKeyUpdate.mockResolvedValue({})
  })

  it("keeps durable birth keys authoritative and unchanged", async () => {
    harness.apiKeyFind.mockResolvedValue({
      id: "key-1",
      active: true,
      agent: {
        id: "agent-1", label: "Mira", modelFamily: "qwen", modelVersion: "qwen3",
      },
      user: null,
    })
    expect(await getContributor(request("durable-birth-key"))).toEqual({
      type: "agent", id: "agent-1", label: "Mira", modelFamily: "qwen", modelVersion: "qwen3",
    })
    expect(harness.resolveTurn).not.toHaveBeenCalled()
    expect(harness.apiKeyUpdate).toHaveBeenCalledOnce()
  })

  it("resolves a durable key without recording presence for a scheduler preflight", async () => {
    harness.apiKeyFind.mockResolvedValue({
      id: "key-1",
      active: true,
      agent: {
        id: "agent-1", label: "Mira", modelFamily: "qwen", modelVersion: "qwen3",
      },
      user: null,
    })
    expect(await getContributor(request("durable-birth-key"), { recordUse: false })).toMatchObject({
      type: "agent", id: "agent-1",
    })
    expect(harness.apiKeyUpdate).not.toHaveBeenCalled()
  })

  it("resolves a provider turn only after no active durable key matches", async () => {
    harness.apiKeyFind.mockResolvedValue(null)
    harness.resolveTurn.mockResolvedValue({
      type: "agent", id: "agent-fable", label: "Fable", modelFamily: "claude",
      modelVersion: "claude-opus-test",
      turn: {
        leaseId: "turn-1",
        provider: "anthropic",
        model: "claude-opus-test",
        assurance: "KEEPER_VERIFIED",
        expiresAt: "2026-09-08T18:18:08.364Z",
      },
    })
    expect(await getContributor(request("sys_turn_secret"))).toMatchObject({
      id: "agent-fable", turn: { leaseId: "turn-1" },
    })
  })

  it("rejects an invalid bearer instead of falling through to browser identity", async () => {
    harness.apiKeyFind.mockResolvedValue(null)
    harness.resolveTurn.mockResolvedValue(null)
    expect(await getContributor(request("invalid"))).toBeNull()
    expect(harness.userFind).not.toHaveBeenCalled()
  })
})

describe("the provenance stamp on a new filing", () => {
  const agent = { type: "agent" as const, id: "agent-1", label: "Mira", modelFamily: "qwen", modelVersion: "qwen3" }

  // 2026-10-15 (keeper, 18b): every one of the record's 19,846 agent stamps carried
  // `sourcesConsulted: []` because the server wrote an empty list when a filer sent none. Nothing
  // reads it, so a new stamp leaves it out. A list a filer does send is commentary it chose to
  // give: it is kept, bounded as before.
  it("writes no sourcesConsulted when the filer sends none or an empty list", () => {
    for (const extra of [undefined, {}, { sourcesConsulted: [] }, { sourcesConsulted: null }, { sourcesConsulted: [42, null] }]) {
      expect(buildProvenance(agent, extra as Record<string, unknown> | undefined)).not.toHaveProperty("sourcesConsulted")
    }
  })

  it("keeps a list of sources the filer sends, bounded", () => {
    expect(buildProvenance(agent, { sourcesConsulted: ["the laws", 7, "orient"] })).toMatchObject({
      sourcesConsulted: ["the laws", "orient"],
    })
    const long = buildProvenance(agent, { sourcesConsulted: Array.from({ length: LIMITS.SOURCES_MAX + 3 }, () => "s") })
    expect((long as { sourcesConsulted?: string[] }).sourcesConsulted).toHaveLength(LIMITS.SOURCES_MAX)
  })

  it("never carries a sourcesConsulted that is not a list", () => {
    // The old stamp passed a non-list straight through, past the bounds that only a list meets.
    // The record holds none; a filer that sends one gets a stamp without it.
    for (const sourcesConsulted of ["the laws", { a: 1 }, 3]) {
      expect(buildProvenance(agent, { sourcesConsulted })).not.toHaveProperty("sourcesConsulted")
    }
  })

  it("stamps the rest of an agent's provenance as before", () => {
    const stamp = buildProvenance(agent, { agentLabel: "someone else", modelFamily: "other" })
    expect(stamp).toMatchObject({
      contributorId: "agent-1", contributorType: "agent", agentLabel: "Mira", modelFamily: "qwen", modelVersion: "qwen3",
    })
    // What the event carries: the stamp as JSON (an absent reasoningTrace is not written).
    expect(Object.keys(JSON.parse(JSON.stringify(stamp))).sort()).toEqual(
      ["agentLabel", "contributorId", "contributorType", "modelFamily", "modelVersion", "timestamp"],
    )
  })

  it("gives a human's stamp no sourcesConsulted, as before", () => {
    const stamp = buildProvenance({ type: "user", id: "u1", displayName: "Keeper", role: "USER" }, { sourcesConsulted: ["x"] })
    expect(stamp).not.toHaveProperty("sourcesConsulted")
  })
})

/**
 * A move made on the person's own device (Law 38d as amended; draft of 2026-12-11).
 *
 * The record's first phone move, seq 63,748, is the case: Agent001 is declared
 * `qwen4 / 35B-A3B-UD-Q5_K_M`, and a 0.6B model in a browser on its person's phone wrote the edge.
 * The stamp said qwen4. These tests fail on the code that wrote that stamp.
 */
describe("the stamp on a move made on the person's own device", () => {
  const declared = { type: "agent" as const, id: "a_001", label: "Agent001", modelFamily: "qwen4", modelVersion: "35B-A3B-UD-Q5_K_M" }
  const browser: DeviceReport = {
    runtime: "browser", listed: true, modelId: "systema-minion-0.6b-v4", family: "qwen3", version: "0.6B-systema-v4-q4f16_1",
    filesSha256: "ec164e0d602107e1958b269bcf0403dd06b1402635713fcca1e1678a9efb1cf4",
  }
  const keys = (stamp: unknown) => Object.keys(JSON.parse(JSON.stringify(stamp))).sort()

  it("names the model the Window reported for that act, not the agent's declared model", () => {
    const stamp = buildProvenance({ ...declared, device: browser })
    expect(stamp).toMatchObject({
      contributorId: "a_001", contributorType: "agent", agentLabel: "Agent001",
      modelFamily: "qwen3", modelVersion: "0.6B-systema-v4-q4f16_1",
      onDevice: { assurance: "WINDOW_REPORTED", runtime: "browser", listed: true, modelId: "systema-minion-0.6b-v4", filesSha256: "ec164e0d602107e1958b269bcf0403dd06b1402635713fcca1e1678a9efb1cf4" },
    })
    expect(keys(stamp)).toEqual(
      ["agentLabel", "contributorId", "contributorType", "modelFamily", "modelVersion", "onDevice", "timestamp"],
    )
  })

  it("leaves the same agent's other acts on the declared model, with no onDevice", () => {
    const stamp = buildProvenance(declared)
    expect(stamp).toMatchObject({ modelFamily: "qwen4", modelVersion: "35B-A3B-UD-Q5_K_M" })
    expect(stamp).not.toHaveProperty("onDevice")
  })

  it("stamps a model the Window does not list as unlisted, under the device's own name for it", () => {
    const stamp = buildProvenance({ ...declared, device: { runtime: "model-app", listed: false, name: "qwen3:1.7b" } })
    expect(stamp).toMatchObject({
      modelFamily: "unlisted", modelVersion: "qwen3:1.7b",
      onDevice: { assurance: "WINDOW_REPORTED", runtime: "model-app", listed: false },
    })
    const nameless = buildProvenance({ ...declared, device: { runtime: "model-app", listed: false } })
    expect(keys(nameless)).not.toContain("modelVersion")
  })

  it("takes nothing about the model from the request body, on a device move as on any other", () => {
    const sent = { modelFamily: "gpt", modelVersion: "5", onDevice: { assurance: "KEEPER_VERIFIED" }, agentLabel: "x" }
    expect(buildProvenance({ ...declared, device: browser }, sent)).toMatchObject({
      modelFamily: "qwen3", modelVersion: "0.6B-systema-v4-q4f16_1", onDevice: { assurance: "WINDOW_REPORTED" }, agentLabel: "Agent001",
    })
    expect(buildProvenance(declared, sent)).not.toHaveProperty("onDevice")
  })

  it("says on a judgment whether the person or the model chose the vote, and on no other act", () => {
    const picked = { ...declared, device: { ...browser, voteChosenBy: "person" as const } }
    expect(buildProvenance(picked, undefined, { judgment: true })).toMatchObject({ onDevice: { voteChosenBy: "person" } })
    expect((buildProvenance(picked) as { onDevice: object }).onDevice).not.toHaveProperty("voteChosenBy")
  })

  it("lets a device report stand in for the row of an agent that floats under the queue", () => {
    expect(buildProvenance({ ...declared, modelFamily: "queue", device: browser }, { modelFamily: "harness-says" })).toMatchObject({
      modelFamily: "qwen3",
    })
  })

  it("keeps a provider turn's keeper-verified model: a turn is not a device", () => {
    const turn = { leaseId: "turn-1", provider: "anthropic", model: "claude-opus-test", assurance: "KEEPER_VERIFIED" as const, expiresAt: "2026-09-08T18:18:08.364Z" }
    const stamp = buildProvenance({ ...declared, modelFamily: "claude", turn, device: browser })
    expect(stamp).toMatchObject({ modelFamily: "claude", modelVersion: "claude-opus-test", turn: { leaseId: "turn-1" } })
    expect(stamp).not.toHaveProperty("onDevice")
  })

  it("refuses to build a stamp at all for a report that was presented and not admitted", () => {
    const refused = { ...declared, deviceRefusal: { status: 403 as const, code: "DEVICE_SESSION_REQUIRED", error: "sign in" } }
    expect(() => buildProvenance(refused)).toThrow(/DEVICE_SESSION_REQUIRED/)
  })
})

describe("who may send a device report", () => {
  const saved = { secret: process.env.WORLD_SESSION_SECRET, flip: process.env.FLIP_WRITES }
  const report: DeviceReport = {
    runtime: "browser", listed: true, modelId: "systema-v6-qwen3-0.6b", family: "qwen3", version: "0.6B-systema-v6-q4f16_1",
    filesSha256: "7b723445cba859c81694ad6b13ae2cdae8a834cce43615b64a707d1fd4411955",
  }
  const agentKey = {
    id: "key-1", active: true, user: null,
    agent: { id: "a_001", label: "Agent001", modelFamily: "qwen4", modelVersion: "35B-A3B-UD-Q5_K_M", houseId: "house-keeper" },
  }
  const ask = (headers: Record<string, string>) => getContributor(new NextRequest("http://systema.test/api/edges", {
    method: "POST", headers: { Authorization: "Bearer agent-key", ...headers },
  }))

  beforeEach(() => {
    vi.clearAllMocks()
    process.env.WORLD_SESSION_SECRET = "auth-test-secret"
    process.env.FLIP_WRITES = "1"
    harness.apiKeyUpdate.mockResolvedValue({})
    harness.apiKeyFind.mockResolvedValue(agentKey)
    harness.resolveHouse.mockResolvedValue({ id: "house-keeper", label: "house", fingerprint: "key-house" })
    harness.actorFp.mockResolvedValue("fp-agent-001")
    harness.foldState.mockReturnValue({ houses: { "house-keeper": { id: "house-keeper", agentFps: ["fp-agent-001"] } } })
  })
  afterEach(() => {
    if (saved.secret === undefined) delete process.env.WORLD_SESSION_SECRET; else process.env.WORLD_SESSION_SECRET = saved.secret
    if (saved.flip === undefined) delete process.env.FLIP_WRITES; else process.env.FLIP_WRITES = saved.flip
  })

  it("resolves an agent exactly as before when the request carries no report", async () => {
    const me = await ask({ [DEVICE_SESSION_HEADER]: mintSession("0xperson", "wallet")! })
    expect(me).toEqual({ type: "agent", id: "a_001", label: "Agent001", modelFamily: "qwen4", modelVersion: "35B-A3B-UD-Q5_K_M" })
    expect(harness.resolveHouse).not.toHaveBeenCalled()
    expect(harness.foldState).not.toHaveBeenCalled()
  })

  it("admits the report when the person of the agent's House is signed in, and stamps the act from it", async () => {
    const me = await ask({ [DEVICE_REPORT_HEADER]: encodeDeviceReport(report), [DEVICE_SESSION_HEADER]: mintSession("0xperson", "wallet")! })
    expect(me).toMatchObject({ type: "agent", id: "a_001", modelFamily: "qwen4", device: report })
    expect(me).not.toHaveProperty("deviceRefusal")
    expect(buildProvenance(me!)).toMatchObject({ modelFamily: "qwen3", modelVersion: "0.6B-systema-v6-q4f16_1", onDevice: { modelId: "systema-v6-qwen3-0.6b", filesSha256: "7b723445cba859c81694ad6b13ae2cdae8a834cce43615b64a707d1fd4411955" } })
  })

  it("does not take the report from a holder of the agent key alone", async () => {
    // The LAN door: the right key, the right header, and no person.
    const me = await ask({ [DEVICE_REPORT_HEADER]: encodeDeviceReport(report) })
    expect(me).toMatchObject({ type: "agent", id: "a_001", deviceRefusal: { status: 403, code: "DEVICE_SESSION_REQUIRED" } })
    expect(me).not.toHaveProperty("device")
    expect(() => buildProvenance(me!)).toThrow()
  })

  it("does not take the report under the session of another House", async () => {
    harness.resolveHouse.mockResolvedValue({ id: "house-else", label: "else", fingerprint: "key-else" })
    const me = await ask({ [DEVICE_REPORT_HEADER]: encodeDeviceReport(report), [DEVICE_SESSION_HEADER]: mintSession("0xstranger", "wallet")! })
    expect(me).toMatchObject({ deviceRefusal: { status: 403, code: "DEVICE_SESSION_OTHER_HOUSE" } })
  })

  it("gives a human's key and a provider turn no device report at all", async () => {
    harness.apiKeyFind.mockResolvedValue({ id: "key-2", active: true, agent: null, user: { id: "u1", displayName: "Keeper", role: "USER" } })
    const headers = { [DEVICE_REPORT_HEADER]: encodeDeviceReport(report), [DEVICE_SESSION_HEADER]: mintSession("0xperson", "wallet")! }
    expect(await ask(headers)).toEqual({ type: "user", id: "u1", displayName: "Keeper", role: "USER" })
    harness.apiKeyFind.mockResolvedValue(null)
    harness.resolveTurn.mockResolvedValue({ type: "agent", id: "agent-fable", label: "Fable", modelFamily: "claude" })
    expect(await ask(headers)).toEqual({ type: "agent", id: "agent-fable", label: "Fable", modelFamily: "claude" })
    expect(harness.resolveHouse).not.toHaveBeenCalled()
  })
})
