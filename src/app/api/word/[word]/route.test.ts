import { NextRequest } from "next/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({ state: vi.fn(), entries: vi.fn(), labels: vi.fn(), edges: vi.fn() }))

vi.mock("@/lib/recordRuntime", () => ({ commandState: (...args: unknown[]) => h.state(...args) }))
vi.mock("@/lib/prisma", () => ({
  prisma: {
    entry: { findMany: (...args: unknown[]) => h.entries(...args) },
    label: { findMany: (...args: unknown[]) => h.labels(...args) },
    edge: { findMany: (...args: unknown[]) => h.edges(...args) },
  },
}))

import { GET } from "./route"

describe("GET /api/word/:word", () => {
  beforeEach(() => {
    h.state.mockReset().mockReturnValue({
      seq: 80,
      ts: "2026-09-13T04:00:00.000Z",
      dials: {},
      names: { signal: ["entry-1", "label-1"] },
      acts: {
        "entry-1": { id: "entry-1", kind: "ENTRY", status: "ACCEPTED", nameNorm: "signal", filedSeq: 1 },
        "entry-2": { id: "entry-2", kind: "ENTRY", status: "ACCEPTED", nameNorm: "radio", filedSeq: 2 },
        "label-1": { id: "label-1", kind: "LABEL", status: "ACCEPTED", nameNorm: "signal", entryId: "entry-2", filedSeq: 3, collisionSense: "radio waveform" },
        // PostgreSQL used to include this pending claim as a word facet even though it holds no name.
        "label-pending": { id: "label-pending", kind: "LABEL", status: "PROVISIONAL", nameNorm: "signal", entryId: "entry-2", filedSeq: 4 },
      },
    })
    h.entries.mockReset().mockResolvedValue([
      { id: "entry-1", canonicalName: "signal", status: "ACCEPTED" },
      { id: "entry-2", canonicalName: "radio", status: "ACCEPTED" },
    ])
    h.labels.mockReset().mockResolvedValue([{
      id: "label-1", entryId: "entry-2", text: "signal", textNorm: "signal",
      lang: "en", kind: "ALIAS", sense: "radio waveform", status: "ACCEPTED",
    }])
    h.edges.mockReset().mockResolvedValue([])
  })

  it("derives word facets from canonical holders and excludes a pending alias", async () => {
    const response = await GET(new NextRequest("http://systema.test/api/word/signal"), {
      params: Promise.resolve({ word: "signal" }),
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      facetCount: 2,
      distinctConcepts: 2,
      facets: [
        { entryId: "entry-1", text: "signal", kind: "CANONICAL", labelStatus: "ACCEPTED" },
        { entryId: "entry-2", text: "signal", kind: "ALIAS", sense: "radio waveform", labelStatus: "ACCEPTED" },
      ],
      source: { record: "canonical-fold", atSeq: 80 },
    })
    expect(h.labels).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: { in: ["label-1"] } },
    }))
  })

  it("fails closed when a held name is missing from the searchable projection", async () => {
    h.labels.mockResolvedValueOnce([])
    const response = await GET(new NextRequest("http://systema.test/api/word/signal"), {
      params: Promise.resolve({ word: "signal" }),
    })
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ source: "canonical-fold", recordSeq: 80 })
  })
})
