import { beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"

const harness = vi.hoisted(() => ({
  submit: vi.fn(),
  findUnique: vi.fn(),
  findMany: vi.fn(),
  inventory: vi.fn(),
  queue: vi.fn(),
  flipped: vi.fn(),
  fold: vi.fn(),
  recipient: vi.fn(),
}))

vi.mock("@/command/http-idempotency", () => ({ commandId: () => "smelt-test" }))
vi.mock("@/lib/worldSession", () => ({ verifySession: () => "verified-human" }))
vi.mock("@/lib/house", () => ({ resolveHouse: () => ({ id: "house-1", fingerprint: "house-fp" }) }))
vi.mock("@/lib/prisma", () => ({
  prisma: { ingot: { findUnique: (...args: unknown[]) => harness.findUnique(...args), findMany: (...args: unknown[]) => harness.findMany(...args) } },
}))
vi.mock("@/lib/forgeInventory", () => ({ readForgeInventory: (...args: unknown[]) => harness.inventory(...args) }))
vi.mock("@/lib/stagingMeltRequest", () => ({
  StagingMeltRequestError: class StagingMeltRequestError extends Error { constructor(message: string, readonly status: number) { super(message) } },
  queueStagingMeltRequest: (...args: unknown[]) => harness.queue(...args),
  queuedStagingMeltTokenIds: () => [],
  stagingMeltExecution: () => ({ mode: "staging-relay", ready: true }),
}))
vi.mock("@/lib/forgeRecipient", () => ({ checkForgeRecipient: (...args: unknown[]) => harness.recipient(...args) }))
vi.mock("../../../command/door", () => ({
  flipped: () => harness.flipped(),
  foldState: () => harness.fold(),
  submitCommand: (...args: unknown[]) => harness.submit(...args),
}))

import { POST } from "./route"

const request = (coins: unknown) => new NextRequest("http://systema.test/api/ingot", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ token: "session", smelt: { entityFp: "agent-fp", coins, claimTo: `0x${"a".repeat(40)}` } }),
})

describe("POST /api/ingot", () => {
  beforeEach(() => {
    harness.submit.mockReset().mockResolvedValue({ accepted: true, seq: 42 })
    harness.findUnique.mockReset().mockResolvedValue({
      id: "ingot:42", serial: 12, houseId: "house-fp", entityFp: "agent-fp", coins: 1n,
      manifest: JSON.stringify({ logAtSmelt: { seq: 42 } }), status: "SMELTED", claimTo: `0x${"a".repeat(40)}`,
      manifestHash: "b".repeat(64),
    })
    harness.findMany.mockReset().mockResolvedValue([])
    harness.inventory.mockReset().mockResolvedValue({
      house: "untrusted-lower-layer", chain: { chainId: 4801 }, ingots: [],
    })
    harness.queue.mockReset().mockReturnValue({ replayed: false })
    harness.flipped.mockReset().mockReturnValue(true)
    harness.recipient.mockReset().mockResolvedValue({ ok: true, address: `0x${"a".repeat(40)}`, kind: "no-code" })
    harness.fold.mockReset().mockReturnValue({
      seq: 41, ts: "2026-09-13T12:00:00.000Z",
      dials: { FORGE_OPEN: true, SMELT_MIN_WHOLE: 2 }, ingots: {},
      houses: { "house-1": { id: "house-1", keyFp: "house-fp" } },
    })
  })

  it.each([2.9, "2.9", Number.MAX_SAFE_INTEGER + 1, true, "02", "2e0", " 2"])("refuses a non-exact whole-coin amount (%s)", async coins => {
    const response = await POST(request(coins))
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: "smelt needs entityFp and a whole number of coins" })
    expect(harness.submit).not.toHaveBeenCalled()
  })

  it("passes an exact whole amount to the reducer without rounding", async () => {
    const response = await POST(request(2))
    expect(response.status).toBe(201)
    expect(harness.submit).toHaveBeenCalledWith(
      "SMELT",
      "house-fp",
      { entityFp: "agent-fp", coinsWhole: "2", claimTo: `0x${"a".repeat(40)}` },
      "smelt-test",
    )
    expect(harness.findUnique).toHaveBeenCalledWith({ where: { id: "ingot:42" } })
  })

  it("reports an accepted projection lag without inviting a second irreversible burn", async () => {
    harness.findUnique.mockResolvedValue(null)
    const response = await POST(request("2"))
    expect(response.status).toBe(202)
    expect(await response.json()).toMatchObject({ ok: true, sourceSequence: 42, ingot: null, projectionPending: true })
  })

  it("does not report failure if an accepted command response loses its sequence", async () => {
    harness.submit.mockResolvedValue({ accepted: true })
    const response = await POST(request("2"))
    expect(response.status).toBe(202)
    expect(await response.json()).toMatchObject({ ok: true, ingot: null, projectionPending: true })
    expect(harness.findUnique).not.toHaveBeenCalled()
  })

  it("returns the House inventory joined to live chain state", async () => {
    const response = await POST(new NextRequest("http://systema.test/api/ingot", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: "session" }),
    }))
    expect(response.status).toBe(200)
    expect(harness.inventory).toHaveBeenCalledOnce()
    expect(await response.json()).toMatchObject({
      house: "house-fp",
      forgePolicy: { source: "canonical-fold", recordSeq: 41, open: true, minimumWhole: 2 },
      execution: { mode: "staging-relay", ready: true },
    })
  })

  it("fails inventory closed when the folded Forge minimum is unsafe", async () => {
    harness.fold.mockReturnValue({
      seq: 41, ts: "2026-09-13T12:00:00.000Z",
      dials: { FORGE_OPEN: true, SMELT_MIN_WHOLE: 1 }, ingots: {},
      houses: { "house-1": { id: "house-1", keyFp: "house-fp" } },
    })
    const response = await POST(new NextRequest("http://systema.test/api/ingot", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: "session" }),
    }))
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({
      error: expect.stringContaining("SMELT_MIN_WHOLE must be a safe integer >= 2"),
      source: "canonical-fold", recordSeq: 41,
    })
    expect(harness.inventory).not.toHaveBeenCalled()
  })

  it("fails inventory closed when canonical folding itself fails", async () => {
    harness.fold.mockImplementation(() => { throw new Error("record replay mismatch") })
    const response = await POST(new NextRequest("http://systema.test/api/ingot", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: "session" }),
    }))
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({
      error: "canonical fold state is unavailable: record replay mismatch",
      source: "canonical-fold",
    })
    expect(harness.inventory).not.toHaveBeenCalled()
    expect(harness.submit).not.toHaveBeenCalled()
  })

  it("queues only an inventory ingot owned by the authenticated House", async () => {
    const ingot = { id: "ingot-1", tokenId: "133218", moltYield: 7 }
    harness.inventory.mockResolvedValue({ chain: { chainId: 4801 }, ingots: [ingot] })
    const response = await POST(new NextRequest("http://systema.test/api/ingot", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: "session", melt: { ingotId: "ingot-1" } }),
    }))
    expect(response.status).toBe(202)
    expect(harness.queue).toHaveBeenCalledWith({ item: ingot, houseFp: "house-fp", requestId: "smelt-test" })
  })

  it("will not queue an external burn while finalized receipts cannot enter the record", async () => {
    harness.flipped.mockReturnValue(false)
    const response = await POST(new NextRequest("http://systema.test/api/ingot", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: "session", melt: { ingotId: "ingot-1" } }),
    }))
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: "the record door is closed; no melt was queued" })
    expect(harness.inventory).not.toHaveBeenCalled()
    expect(harness.queue).not.toHaveBeenCalled()
  })

  describe("the recipient check before an irreversible burn", () => {
    const proofGated = () => harness.fold.mockReturnValue({
      seq: 41, ts: "2026-09-13T12:00:00.000Z",
      dials: { FORGE_OPEN: true, SMELT_MIN_WHOLE: 2, FORGE_PROOF_V3: true }, ingots: {},
      houses: { "house-1": { id: "house-1", keyFp: "house-fp" } },
    })

    it("burns nothing when the recipient cannot receive an ingot", async () => {
      proofGated()
      harness.recipient.mockResolvedValue({ ok: false, status: 409, error: "this address cannot receive an ingot: no. Nothing was burned; choose a wallet address instead." })
      const response = await POST(request(2))
      expect(response.status).toBe(409)
      expect((await response.json()).error).toContain("Nothing was burned")
      expect(harness.recipient).toHaveBeenCalledWith(expect.objectContaining({ FORGE_PROOF_V3: true }), `0x${"a".repeat(40)}`)
      expect(harness.submit).not.toHaveBeenCalled()
    })

    it("burns nothing when the chain cannot be asked", async () => {
      proofGated()
      harness.recipient.mockResolvedValue({ ok: false, status: 503, error: "the Forge cannot check this recipient on chain right now; nothing was burned" })
      expect((await POST(request(2))).status).toBe(503)
      expect(harness.submit).not.toHaveBeenCalled()
    })

    it("submits the SMELT once the recipient is accepted", async () => {
      proofGated()
      expect((await POST(request(2))).status).toBe(201)
      expect(harness.recipient).toHaveBeenCalledOnce()
      expect(harness.submit).toHaveBeenCalledOnce()
    })

    it("answers a read-only pre-check without submitting anything", async () => {
      proofGated()
      const check = (claim: string) => POST(new NextRequest("http://systema.test/api/ingot", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: "session", checkClaimTo: claim }),
      }))
      const ok = await check(`0x${"a".repeat(40)}`)
      expect(ok.status).toBe(200)
      expect(await ok.json()).toEqual({ ok: true, recipient: { address: `0x${"a".repeat(40)}`, accepts: true, kind: "no-code" } })
      harness.recipient.mockResolvedValue({ ok: false, status: 409, error: "refuses" })
      const refused = await check(`0x${"b".repeat(40)}`)
      expect(refused.status).toBe(409)
      expect(await refused.json()).toEqual({ error: "refuses", recipient: { address: `0x${"b".repeat(40)}`, accepts: false } })
      expect(harness.submit).not.toHaveBeenCalled()
      expect(harness.inventory).not.toHaveBeenCalled()
    })
  })
})
