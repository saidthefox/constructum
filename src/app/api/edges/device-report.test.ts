import { NextRequest } from "next/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

/**
 * POST /api/edges and a move made on the person's own device (Law 38d as amended; draft of
 * 2026-12-11). The record's first phone move, seq 63,748, was an edge. A report that was
 * presented and not admitted stops the filing before anything is signed; an admitted one reaches
 * the stamp builder on the contributor.
 */

const h = vi.hoisted(() => ({ me: vi.fn(), stamp: vi.fn(), submit: vi.fn(), edge: vi.fn() }))

vi.mock("@/lib/auth", () => ({
  getContributor: (...args: unknown[]) => h.me(...args),
  buildProvenance: (...args: unknown[]) => h.stamp(...args),
}))
vi.mock("@/lib/recordRuntime", () => ({
  commandState: vi.fn(() => null),
  shadowActorFp: vi.fn(async () => "fp-agent-001"),
}))
vi.mock("@/lib/prisma", () => ({ prisma: { edge: { findUnique: (...args: unknown[]) => h.edge(...args) } } }))
vi.mock("../../../command/door", () => ({
  submitCommand: (...args: unknown[]) => h.submit(...args),
  commandReceipt: (r: { seq?: number }) => ({ seq: r.seq ?? null }),
}))

import { POST } from "./route"

const agent = { type: "agent", id: "a_001", label: "Agent001", modelFamily: "qwen4", modelVersion: "35B-A3B-UD-Q5_K_M" }
const device = { runtime: "browser", listed: true, modelId: "systema-v6-qwen3-0.6b", family: "qwen3", version: "0.6B-systema-v6-q4f16_1", filesSha256: "7b723445cba859c81694ad6b13ae2cdae8a834cce43615b64a707d1fd4411955" }
const file = () => POST(new NextRequest("http://systema.test/api/edges", {
  method: "POST",
  headers: { "content-type": "application/json", "idempotency-key": "window-brain:1" },
  body: JSON.stringify({ fromEntryId: "right", toEntryId: "stage-direction", edgeType: "DERIVED_FROM", note: "which came first: the stage" }),
}))

describe("POST /api/edges — a move made on a device", () => {
  beforeEach(() => {
    h.me.mockReset()
    h.stamp.mockReset().mockReturnValue({ stamped: true })
    h.submit.mockReset().mockResolvedValue({ accepted: true, seq: 64400, notes: [], protocol: 2 })
    h.edge.mockReset().mockResolvedValue({ id: "edge" })
  })

  it("stops a filing whose device report was not admitted, before anything is stamped or signed", async () => {
    h.me.mockResolvedValue({ ...agent, deviceRefusal: { status: 403, code: "DEVICE_SESSION_REQUIRED", error: "a move from this device needs its person signed in" } })
    const response = await file()
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: "a move from this device needs its person signed in", code: "DEVICE_SESSION_REQUIRED" })
    expect(h.stamp).not.toHaveBeenCalled()
    expect(h.submit).not.toHaveBeenCalled()
  })

  it("files a device move with the stamp built from the contributor that carries the admitted report", async () => {
    const me = { ...agent, device }
    h.me.mockResolvedValue(me)
    const response = await file()
    expect(response.status).toBe(201)
    expect(h.stamp).toHaveBeenCalledWith(me, undefined)
    expect(h.submit).toHaveBeenCalledOnce()
    expect(h.submit.mock.calls[0][0]).toBe("ACT_FILED")
    expect(h.submit.mock.calls[0][2]).toMatchObject({ actKind: "EDGE", edgeType: "DERIVED_FROM", provenance: { stamped: true } })
  })

  it("files a desk move as before", async () => {
    h.me.mockResolvedValue(agent)
    expect((await file()).status).toBe(201)
    expect(h.stamp).toHaveBeenCalledWith(agent, undefined)
  })
})
