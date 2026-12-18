import { afterAll, beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const TOKEN = "t".repeat(64)
const HEAD = { seq: 42, hash: "a".repeat(64) }
const CANDIDATE = "77b338bd5cd602ac729d041860991122d5b38855c2e8ecdf4dfa76da25f921fe"
const SUPERSEDED = "6a878105d5e62fa3177e72364fcf9f77a0a17110827b4cf891cc885deb5e71c6"
const PAYOFF = "5c529ff6cdc2cfd656fc3b9d70939f975146a5d248e06fa11285ba25797e10b6"
const AMENDMENT_16 = "5b95185d8c484b8d07e65c7376a9db757e6fa67867e3e433aef12758f40e7ff9"
const AMENDMENT_17 = "4482e35e9efcd9ed2f6462108ae83138c0b5c82c8049a605937de7b9e8afbaaf"
const temp = mkdtempSync(join(tmpdir(), "systema-governance-ceremony-test-"))
const tokenFile = join(temp, "token")

const harness = vi.hoisted(() => ({
  status: { seq: 42, hash: "a".repeat(64), halted: null as string | null },
  dials: {} as Record<string, unknown>,
  submit: vi.fn(),
}))

vi.mock("@/lib/recordRuntime", () => ({
  getFlipWriterStatus: () => harness.status,
  commandState: () => ({ dials: harness.dials }),
  governanceFp: () => "fp-governance",
  protocolSubmit: (...args: unknown[]) => harness.submit(...args),
}))

import { POST } from "./route"

function request(body: Record<string, unknown>, token = TOKEN) {
  return new NextRequest("http://127.0.0.1/api/internal/governance-ceremony", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  })
}

const select = (mode: string, extra: Record<string, unknown> = {}) =>
  request({ mode, command: "SelectRuleset", rulesetHash: CANDIDATE, expectHead: HEAD, ...extra })

const ratify = (mode: string, extra: Record<string, unknown> = {}) =>
  request({
    mode, command: "RatifyAmendment", id: "amendment-15", docHash: "b".repeat(64), activationSeq: 1043,
    dials: { PAYOFF_RULE_VERSION: 2, CONCURRENCE_BONUS_MILLI: 0 }, expectHead: HEAD, ...extra,
  })

describe("POST /api/internal/governance-ceremony", () => {
  beforeEach(() => {
    writeFileSync(tokenFile, `${TOKEN}\n`, { mode: 0o600 })
    process.env.SYSTEMA_ENVIRONMENT = "production"
    process.env.SYSTEMA_ISS = "systema"
    process.env.GOVERNANCE_CEREMONY_TOKEN_FILE = tokenFile
    harness.status = { seq: 42, hash: "a".repeat(64), halted: null }
    harness.dials = {}
    harness.submit.mockReset().mockResolvedValue({ accepted: true, seq: 43, protocol: 2 })
  })

  afterAll(() => {
    delete process.env.SYSTEMA_ENVIRONMENT
    delete process.env.SYSTEMA_ISS
    delete process.env.GOVERNANCE_CEREMONY_TOKEN_FILE
    rmSync(temp, { recursive: true, force: true })
  })

  it("does not exist without the mounted ceremony token or with a tier/issuer mismatch", async () => {
    expect((await POST(select("preview"))).status).toBe(200)
    expect((await POST(request({ mode: "preview" }, "x".repeat(64)))).status).toBe(404)
    process.env.SYSTEMA_ISS = "systema-test"
    expect((await POST(select("preview"))).status).toBe(404)
    process.env.SYSTEMA_ISS = "systema"
    writeFileSync(tokenFile, "short\n", { mode: 0o600 })
    expect((await POST(request({ mode: "preview" }, "short"))).status).toBe(404)
    delete process.env.GOVERNANCE_CEREMONY_TOKEN_FILE
    expect((await POST(select("preview"))).status).toBe(404)
    expect(harness.submit).not.toHaveBeenCalled()
  })

  it("previews the exact governance fact and digest without signing anything", async () => {
    const response = await POST(select("preview"))
    const body = await response.json()
    expect(body).toMatchObject({
      actor: "fp-governance",
      kind: "DIAL_SET",
      payload: { key: "PROTOCOL_V2_ACTIVE_RULESET", value: CANDIDATE },
      expectHead: HEAD,
    })
    expect(body.commandId).toBe(`governance-ceremony:${body.requestDigest}`)
    expect(harness.submit).not.toHaveBeenCalled()
  })

  it("submits the reviewed selector as governance only at the named head", async () => {
    const preview = await (await POST(select("preview"))).json()
    const response = await POST(select("submit"))
    expect(response.status).toBe(201)
    expect(harness.submit).toHaveBeenCalledWith(
      "DIAL_SET", "fp-governance", { key: "PROTOCOL_V2_ACTIVE_RULESET", value: CANDIDATE }, preview.commandId)

    harness.submit.mockClear()
    harness.status = { seq: 43, hash: "b".repeat(64), halted: null }
    const moved = await POST(select("submit"))
    expect(moved.status).toBe(409)
    expect((await moved.json()).head).toEqual({ seq: 43, hash: "b".repeat(64) })
    expect(harness.submit).not.toHaveBeenCalled()
  })

  it("refuses unsupported, malformed, already-selected, or halted selections", async () => {
    expect((await POST(select("submit", { rulesetHash: SUPERSEDED }))).status).toBe(400)
    expect((await POST(select("submit", { rulesetHash: "Z".repeat(64) }))).status).toBe(400)
    expect((await POST(select("submit", { expectHead: { seq: 42 } }))).status).toBe(400)
    expect((await POST(select("launch"))).status).toBe(400)
    expect((await POST(request({ mode: "submit", command: "SetDial", key: "FORGE_OPEN", expectHead: HEAD }))).status).toBe(400)
    harness.dials = { PROTOCOL_V2_ACTIVE_RULESET: CANDIDATE }
    expect((await POST(select("submit"))).status).toBe(409)
    harness.dials = {}
    harness.status = { ...harness.status, halted: "lease lost" }
    expect((await POST(select("submit"))).status).toBe(503)
    expect(harness.submit).not.toHaveBeenCalled()
  })

  it("anchors an approved law hash as governance and reports a refused fact as a conflict", async () => {
    const docHash = "c".repeat(64)
    const law = (extra: Record<string, unknown> = {}) =>
      request({ mode: "submit", command: "AnchorLaw", lawId: "law-35-production-2026-09", docHash, expectHead: HEAD, ...extra })
    expect((await POST(law())).status).toBe(201)
    expect(harness.submit).toHaveBeenCalledWith(
      "LAW_ANCHORED", "fp-governance", { lawId: "law-35-production-2026-09", docHash },
      expect.stringMatching(/^governance-ceremony:[0-9a-f]{64}$/))
    expect((await POST(law({ lawId: "bad id!" }))).status).toBe(400)
    expect((await POST(law({ docHash: "C".repeat(64) }))).status).toBe(400)
    harness.submit.mockResolvedValueOnce({ accepted: false, reason: "refused by the reducer", protocol: 2 })
    const refused = await POST(law())
    expect(refused.status).toBe(409)
    expect((await refused.json()).reason).toBe("refused by the reducer")
  })

  it("declares an agent's model as governance (Amendment 16, Part H), leaving the judgment to the reducer", async () => {
    const agentFp = "f".repeat(64)
    const declare = (extra: Record<string, unknown> = {}) => request({
      mode: "submit", command: "DeclareAgentModel", agentFp, modelFamily: "qwen3.6", modelVersion: "35B-A3B",
      note: "earlier stamps named claude-sonnet-4; the model before 2026-08 is not known exactly", expectHead: HEAD, ...extra,
    })
    expect((await POST(declare())).status).toBe(201)
    expect(harness.submit).toHaveBeenCalledWith(
      "AGENT_MODEL_DECLARED", "fp-governance",
      { agentFp, modelFamily: "qwen3.6", modelVersion: "35B-A3B", note: "earlier stamps named claude-sonnet-4; the model before 2026-08 is not known exactly" },
      expect.stringMatching(/^governance-ceremony:[0-9a-f]{64}$/))
    harness.submit.mockClear()
    expect((await POST(declare({ modelVersion: undefined, note: undefined }))).status).toBe(201)
    expect(harness.submit).toHaveBeenCalledWith("AGENT_MODEL_DECLARED", "fp-governance", { agentFp, modelFamily: "qwen3.6" }, expect.any(String))
    harness.submit.mockClear()
    expect((await POST(declare({ agentFp: "Seth" }))).status).toBe(400)
    expect((await POST(declare({ modelFamily: "" }))).status).toBe(400)
    expect((await POST(declare({ modelVersion: 35 }))).status).toBe(400)
    expect((await POST(declare({ note: { text: "x" } }))).status).toBe(400)
    expect(harness.submit).not.toHaveBeenCalled()
    harness.submit.mockResolvedValueOnce({ accepted: false, reason: "AGENT_MODEL_DECLARED is not yet law (Amendment 16, Part H)", protocol: 2 })
    const refused = await POST(declare())
    expect(refused.status).toBe(409)
    expect((await refused.json()).reason).toContain("not yet law")
  })

  it("names and retires attesters as governance (Amendment 16, Part A)", async () => {
    const fingerprint = "e".repeat(64)
    const name = (extra: Record<string, unknown> = {}) => request({
      mode: "submit", command: "NameAttester", fingerprint, publicKey: "cGs=", name: "Quarter Machines", expectHead: HEAD, ...extra,
    })
    expect((await POST(name())).status).toBe(201)
    expect(harness.submit).toHaveBeenCalledWith(
      "ATTESTER_NAMED", "fp-governance", { fingerprint, publicKey: "cGs=", name: "Quarter Machines" }, expect.any(String))
    harness.submit.mockClear()
    const retire = request({ mode: "submit", command: "RetireAttester", fingerprint, reason: "key retired", expectHead: HEAD })
    expect((await POST(retire)).status).toBe(201)
    expect(harness.submit).toHaveBeenCalledWith("ATTESTER_RETIRED", "fp-governance", { fingerprint, reason: "key retired" }, expect.any(String))
    harness.submit.mockClear()
    expect((await POST(name({ fingerprint: "QM" }))).status).toBe(400)
    expect((await POST(name({ publicKey: "" }))).status).toBe(400)
    expect((await POST(name({ name: 7 }))).status).toBe(400)
    expect((await POST(request({ mode: "submit", command: "RetireAttester", fingerprint, reason: 1, expectHead: HEAD }))).status).toBe(400)
    expect(harness.submit).not.toHaveBeenCalled()
  })

  it("previews and submits an amendment ratification whose dials change only at activation", async () => {
    const preview = await (await POST(ratify("preview"))).json()
    expect(preview).toMatchObject({
      actor: "fp-governance",
      kind: "AMENDMENT_RATIFIED",
      payload: { id: "amendment-15", docHash: "b".repeat(64), activationSeq: 1043, dials: { PAYOFF_RULE_VERSION: 2, CONCURRENCE_BONUS_MILLI: 0 } },
      expectHead: HEAD,
    })
    expect(harness.submit).not.toHaveBeenCalled()
    const response = await POST(ratify("submit"))
    expect(response.status).toBe(201)
    expect(harness.submit).toHaveBeenCalledWith("AMENDMENT_RATIFIED", "fp-governance", preview.payload, preview.commandId)
  })

  it("refuses a malformed or stale ratification at the door", async () => {
    expect((await POST(ratify("preview", { activationSeq: 43 }))).status).toBe(400) // not beyond head + 1
    expect((await POST(ratify("preview", { activationSeq: 1.5 }))).status).toBe(400)
    expect((await POST(ratify("preview", { docHash: "nope" }))).status).toBe(400)
    expect((await POST(ratify("preview", { dials: { "lower_case": 1 } }))).status).toBe(400)
    expect((await POST(ratify("preview", { dials: { PAYOFF_RULE_VERSION: { nested: true } } }))).status).toBe(400)
    expect((await POST(ratify("preview", { dials: [] }))).status).toBe(400)
    expect(harness.submit).not.toHaveBeenCalled()
  })

  it("can select the Amendment 15 ruleset this release retains and describes", async () => {
    const response = await POST(request({ mode: "preview", command: "SelectRuleset", rulesetHash: PAYOFF, expectHead: HEAD }))
    expect(response.status).toBe(200)
    expect((await response.json()).payload).toEqual({ key: "PROTOCOL_V2_ACTIVE_RULESET", value: PAYOFF })
    expect(harness.submit).not.toHaveBeenCalled()
  })

  it("can select the Amendment 16 ruleset this release retains and describes", async () => {
    const response = await POST(request({ mode: "preview", command: "SelectRuleset", rulesetHash: AMENDMENT_16, expectHead: HEAD }))
    expect(response.status).toBe(200)
    expect((await response.json()).payload).toEqual({ key: "PROTOCOL_V2_ACTIVE_RULESET", value: AMENDMENT_16 })
    expect(harness.submit).not.toHaveBeenCalled()
  })

  it("can select the Amendment 17 ruleset this release retains and describes", async () => {
    const response = await POST(request({ mode: "preview", command: "SelectRuleset", rulesetHash: AMENDMENT_17, expectHead: HEAD }))
    expect(response.status).toBe(200)
    expect((await response.json()).payload).toEqual({ key: "PROTOCOL_V2_ACTIVE_RULESET", value: AMENDMENT_17 })
    expect(harness.submit).not.toHaveBeenCalled()
  })
})
