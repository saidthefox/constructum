import { beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"

const h = vi.hoisted(() => ({
  state: vi.fn(),
  events: vi.fn(),
  entries: vi.fn(),
  definitions: vi.fn(),
  edges: vi.fn(),
  labels: vi.fn(),
  facets: vi.fn(),
}))

vi.mock("@/lib/recordRuntime", () => ({
  commandState: (...args: unknown[]) => h.state(...args),
  commandEvents: (...args: unknown[]) => h.events(...args),
}))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    entry: { findMany: (...args: unknown[]) => h.entries(...args) },
    definition: { findMany: (...args: unknown[]) => h.definitions(...args) },
    edge: { findMany: (...args: unknown[]) => h.edges(...args) },
    label: { findMany: (...args: unknown[]) => h.labels(...args) },
    facet: { findMany: (...args: unknown[]) => h.facets(...args) },
  },
}))

import { GET } from "./route"

describe("GET /api/accepted", () => {
  beforeEach(() => {
    h.state.mockReset().mockReturnValue({
      seq: 91,
      ts: "2026-09-13T01:00:00.000Z",
      acts: {
        "successor-edge": {
          id: "successor-edge",
          kind: "EDGE",
          authorFp: "court-successor-fp",
          status: "ACCEPTED",
          fromEntryId: "mid-side",
          toEntryId: "signal",
          edgeType: "DEPENDS_ON",
          ruling: { status: "ACCEPTED", atSeq: 91, rule: "successor.v1" },
        },
      },
    })
    h.events.mockReset().mockReturnValue([{
      seq: 91,
      ts: "2026-09-13T00:59:59.000Z",
      kind: "EDGE_PROPOSED",
      actor: "court-successor-fp",
      payload: {},
    }])
    h.entries.mockReset().mockResolvedValue([])
    h.definitions.mockReset().mockResolvedValue([])
    h.edges.mockReset().mockResolvedValue([{
      id: "successor-edge",
      edgeType: "DEPENDS_ON",
      status: "ACCEPTED",
      from: { canonicalName: "mid-side-processing" },
      to: { canonicalName: "signal" },
    }])
    h.labels.mockReset().mockResolvedValue([])
    h.facets.mockReset().mockResolvedValue([])
  })

  it("includes a record-ruled institutional successor with no judge-vote row", async () => {
    const response = await GET(new NextRequest("http://systema.test/api/accepted?limit=10"))
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      items: [{
        id: "successor-edge",
        type: "EDGE",
        name: "mid-side-processing —DEPENDS_ON→ signal",
        acceptedAt: "2026-09-13T00:59:59.000Z",
        acceptedSeq: 91,
        rulingRule: "successor.v1",
      }],
      source: { record: "canonical-fold", atSeq: 91, scope: "record-timed acceptances" },
    })
    expect(h.edges).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: { in: ["successor-edge"] } },
    }))
  })

  it("fails closed when the public name projection has a stale status", async () => {
    h.edges.mockResolvedValueOnce([{
      id: "successor-edge",
      edgeType: "DEPENDS_ON",
      status: "PENDING",
      from: { canonicalName: "mid-side-processing" },
      to: { canonicalName: "signal" },
    }])
    const response = await GET(new NextRequest("http://systema.test/api/accepted"))
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({
      source: "canonical-fold",
      recordSeq: 91,
    })
  })
})
