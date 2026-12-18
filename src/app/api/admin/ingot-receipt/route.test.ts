import { beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"

const INGOT = `0x${"1".repeat(40)}`
const MOLT = `0x${"2".repeat(40)}`
const TX = `0x${"a".repeat(64)}`

const harness = vi.hoisted(() => ({
  contributor: { type: "user", role: "ADMIN", id: "keeper" } as object | null,
  state: { dials: {}, ingots: {} } as {
    dials: Record<string, unknown>
    ingots: Record<string, { id: string; forge?: Record<string, unknown> }>
  },
  fetchReceipt: vi.fn(),
  submit: vi.fn(),
}))

vi.mock("@/lib/auth", () => ({ getContributor: () => harness.contributor }))
vi.mock("@/lib/recordRuntime", () => ({ courtFp: () => "court-fp" }))
vi.mock("@/command/door", () => ({
  foldState: () => harness.state,
  submitCommand: (...args: unknown[]) => harness.submit(...args),
}))
vi.mock("@/lib/forgeReceipt", () => ({
  fetchFinalizedForgeReceipts: (...args: unknown[]) => harness.fetchReceipt(...args),
  ForgeReceiptMalformedError: class ForgeReceiptMalformedError extends Error {},
}))

import { POST } from "./route"

const request = (body: object) => new NextRequest("http://systema.test/api/admin/ingot-receipt", {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
})

describe("POST /api/admin/ingot-receipt", () => {
  beforeEach(() => {
    harness.contributor = { type: "user", role: "ADMIN", id: "keeper" }
    harness.state = {
      dials: {
        FORGE_RECEIPTS_OPEN: true, FORGE_CHAIN_ID: 4801,
        FORGE_INGOT_CONTRACT: INGOT, FORGE_MOLT_CONTRACT: MOLT,
      },
      ingots: {},
    }
    harness.fetchReceipt.mockReset()
    harness.submit.mockReset().mockResolvedValue({ accepted: true, seq: 120_001, notes: [], replayed: false })
    process.env.FORGE_RPC_URL = "https://rpc.invalid/operator-configured"
    delete process.env.FORGE_RECEIPT_CROSSCHECK_RPC_URL
    delete process.env.FORGE_LIFECYCLE_ENVIRONMENT
  })

  it("in production, refuses to admit on one provider's word", async () => {
    process.env.FORGE_LIFECYCLE_ENVIRONMENT = "prod"
    const response = await POST(request({ txHash: TX }))
    expect(response.status).toBe(503)
    expect((await response.json()).error).toContain("FORGE_RECEIPT_CROSSCHECK_RPC_URL")
    expect(harness.fetchReceipt).not.toHaveBeenCalled()
    process.env.FORGE_RECEIPT_CROSSCHECK_RPC_URL = "https://rpc.invalid/another-path"
    expect((await POST(request({ txHash: TX }))).status).toBe(503)
    expect(harness.fetchReceipt).not.toHaveBeenCalled()
  })

  it("admits only what a second, independent provider confirms", async () => {
    process.env.FORGE_LIFECYCLE_ENVIRONMENT = "prod"
    process.env.FORGE_RECEIPT_CROSSCHECK_RPC_URL = "https://second.invalid/rpc"
    const payload = { ingotId: "ingot:114160", txHash: TX, logIndex: "7", tokenId: "11" }
    harness.fetchReceipt.mockImplementation(async (_tx: string, url: string) =>
      [{ kind: "INGOT_FORGED", logIndex: 7, payload: url.includes("second") ? { ...payload, tokenId: "12" } : payload }])
    const refused = await POST(request({ txHash: TX }))
    expect(refused.status).toBe(502)
    expect(await refused.json()).toMatchObject({ permanent: false })
    expect(harness.fetchReceipt).toHaveBeenCalledWith(TX, "https://second.invalid/rpc", expect.anything())
    expect(harness.submit).not.toHaveBeenCalled()

    harness.fetchReceipt.mockResolvedValue([{ kind: "INGOT_FORGED", logIndex: 7, payload }])
    expect((await POST(request({ txHash: TX }))).status).toBe(201)
    expect(harness.submit).toHaveBeenCalledTimes(1)
  })

  it("admits only a server-decoded receipt with deterministic retry identity", async () => {
    const payload = { ingotId: "ingot:114160", txHash: TX, logIndex: "7", tokenId: "11" }
    harness.fetchReceipt.mockResolvedValue([{ kind: "INGOT_FORGED", logIndex: 7, payload }])
    const response = await POST(request({ txHash: TX.toUpperCase().replace("0X", "0x"), metadata: "ignored" }))
    expect(response.status).toBe(201)
    expect(harness.fetchReceipt).toHaveBeenCalledWith(TX, process.env.FORGE_RPC_URL, {
      chainId: 4801, ingotContract: INGOT, moltContract: MOLT,
    })
    expect(harness.submit).toHaveBeenCalledWith(
      "INGOT_FORGED", "court-fp", payload, `forge-receipt:4801:${TX}:7`,
    )
  })

  it("resolves a melt to exactly one previously admitted forge", async () => {
    const common = { chainId: "4801", contract: INGOT, tokenId: "11", sourceId: `0x${"f".repeat(64)}`, manifestHash: `0x${"c".repeat(64)}` }
    harness.state.ingots["ingot:114160"] = { id: "ingot:114160", forge: common }
    const payload = { ...common, txHash: TX, ingotLogIndex: "3", moltLogIndex: "4" }
    harness.fetchReceipt.mockResolvedValue([{ kind: "INGOT_MELTED", logIndex: 3, payload }])
    const response = await POST(request({ txHash: TX }))
    expect(response.status).toBe(201)
    expect(harness.submit).toHaveBeenCalledWith(
      "INGOT_MELTED", "court-fp", { ingotId: "ingot:114160", ...payload },
      `forge-receipt:4801:${TX}:3`,
    )
  })

  it("fails before RPC access when the recorded gate is closed", async () => {
    harness.state.dials.FORGE_RECEIPTS_OPEN = false
    const response = await POST(request({ txHash: TX }))
    expect(response.status).toBe(409)
    expect(harness.fetchReceipt).not.toHaveBeenCalled()
    expect(harness.submit).not.toHaveBeenCalled()
  })

  it("admits every log of one transaction in order, re-folding so a melt finds the forge just admitted", async () => {
    const common = { chainId: "4801", contract: INGOT, tokenId: "11", sourceId: `0x${"f".repeat(64)}`, manifestHash: `0x${"c".repeat(64)}` }
    const forge = { ingotId: "ingot:81", ...common, txHash: TX, logIndex: "2" }
    const melt = { ...common, txHash: TX, ingotLogIndex: "6", moltLogIndex: "5" }
    harness.fetchReceipt.mockResolvedValue([
      { kind: "INGOT_FORGED", logIndex: 2, payload: forge },
      { kind: "INGOT_MELTED", logIndex: 6, payload: melt },
    ])
    harness.submit.mockImplementation(async (kind: string) => {
      if (kind === "INGOT_FORGED") harness.state.ingots["ingot:81"] = { id: "ingot:81", forge: common }
      return { accepted: true, seq: kind === "INGOT_FORGED" ? 120_001 : 120_002, notes: [] }
    })
    const response = await POST(request({ txHash: TX }))
    expect(response.status).toBe(201)
    const body = await response.json()
    expect(body).toMatchObject({ admitted: "INGOT_FORGED", txHash: TX, ingotId: "ingot:81", seq: 120_001, replayed: false })
    expect(body.receipts.map((r: { admitted: string; logIndex: string; seq: number }) => [r.admitted, r.logIndex, r.seq]))
      .toEqual([["INGOT_FORGED", "2", 120_001], ["INGOT_MELTED", "6", 120_002]])
    expect(harness.submit.mock.calls.map(call => call[3])).toEqual([
      `forge-receipt:4801:${TX}:2`, `forge-receipt:4801:${TX}:6`,
    ])
  })

  it("marks a reducer refusal permanent and reports the logs admitted before it", async () => {
    harness.fetchReceipt.mockResolvedValue([
      { kind: "INGOT_FORGED", logIndex: 2, payload: { ingotId: "ingot:81", logIndex: "2" } },
      { kind: "INGOT_FORGED", logIndex: 9, payload: { ingotId: "ingot:82", logIndex: "9" } },
    ])
    harness.submit
      .mockResolvedValueOnce({ accepted: true, seq: 120_001, notes: [], replayed: true })
      .mockResolvedValueOnce({ accepted: false, reason: "INGOT_FORGED source event is not a SMELT", notes: [] })
    const response = await POST(request({ txHash: TX }))
    expect(response.status).toBe(422)
    const body = await response.json()
    expect(body.permanent).toBe(true)
    expect(body.error).toContain("log 9: INGOT_FORGED source event is not a SMELT")
    expect(body.receipts).toEqual([{ admitted: "INGOT_FORGED", logIndex: "2", ingotId: "ingot:81", seq: 120_001, replayed: true }])
  })

  it("never marks weather permanent: a closed writer, an RPC failure, an unfinalized block", async () => {
    harness.fetchReceipt.mockResolvedValue([{ kind: "INGOT_FORGED", logIndex: 2, payload: { ingotId: "ingot:81" } }])
    harness.submit.mockResolvedValue({ accepted: false, reason: "the command door is closed (FLIP_WRITES unset or writer halted)", notes: [] })
    let response = await POST(request({ txHash: TX }))
    expect(response.status).toBe(503)
    expect((await response.json()).permanent).toBe(false)

    harness.fetchReceipt.mockRejectedValue(new Error("HTTP request failed"))
    response = await POST(request({ txHash: TX }))
    expect(response.status).toBe(502)
    expect((await response.json()).permanent).toBe(false)

    harness.fetchReceipt.mockRejectedValue(new Error("transaction block 101 is not finalized (finalized head 100)"))
    response = await POST(request({ txHash: TX }))
    expect(response.status).toBe(409)
    expect((await response.json()).permanent).toBe(false)
  })
})
