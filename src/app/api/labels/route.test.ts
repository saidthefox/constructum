import { NextRequest } from "next/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({ state: vi.fn(), entry: vi.fn(), entries: vi.fn(), labels: vi.fn() }))

vi.mock("@/lib/recordRuntime", () => ({
  commandState: (...args: unknown[]) => h.state(...args),
  shadowActorFp: vi.fn(),
}))
vi.mock("@/lib/auth", () => ({ getContributor: vi.fn(), buildProvenance: vi.fn() }))
vi.mock("@/lib/prisma", () => ({
  prisma: {
    entry: {
      findUnique: (...args: unknown[]) => h.entry(...args),
      findMany: (...args: unknown[]) => h.entries(...args),
    },
    label: { findMany: (...args: unknown[]) => h.labels(...args) },
  },
}))

import { GET } from "./route"

describe("GET /api/labels", () => {
  beforeEach(() => {
    h.state.mockReset().mockReturnValue({
      seq: 83,
      ts: "2026-09-13T04:30:00.000Z",
      dials: {},
      names: { signal: ["entry-1"], waveform: ["label-1"] },
      acts: {
        "entry-1": { id: "entry-1", kind: "ENTRY", status: "ACCEPTED", nameNorm: "signal", filedSeq: 1 },
        "label-1": { id: "label-1", kind: "LABEL", status: "ACCEPTED", nameNorm: "waveform", entryId: "entry-1", filedSeq: 2 },
        "label-pending": { id: "label-pending", kind: "LABEL", status: "PROVISIONAL", nameNorm: "pending", entryId: "entry-1", filedSeq: 3 },
      },
    })
    h.entry.mockReset().mockResolvedValue({ id: "entry-1", canonicalName: "signal", status: "ACCEPTED" })
    h.entries.mockReset().mockResolvedValue([{ id: "entry-1", canonicalName: "signal", status: "ACCEPTED" }])
    h.labels.mockReset().mockResolvedValue([{
      id: "label-1", entryId: "entry-1", text: "waveform", textNorm: "waveform",
      lang: "en", kind: "ALIAS", sense: null, status: "ACCEPTED",
    }])
  })

  it("lists only the concept names held by the canonical registry", async () => {
    const response = await GET(new NextRequest("http://systema.test/api/labels?entryId=entry-1"))
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      labels: [
        { id: "entry-1", text: "signal", kind: "CANONICAL", status: "ACCEPTED" },
        { id: "label-1", text: "waveform", kind: "ALIAS", status: "ACCEPTED" },
      ],
      source: { record: "canonical-fold", atSeq: 83 },
    })
    expect(h.labels).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: ["label-1"] } } }))
  })

  it("resolves a word through canonical holder order", async () => {
    const response = await GET(new NextRequest("http://systema.test/api/labels?text=waveform"))
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      text: "waveform",
      holders: [{ entryId: "entry-1", canonicalName: "signal", label: "waveform", kind: "ALIAS" }],
      source: { record: "canonical-fold", atSeq: 83 },
    })
  })
})
