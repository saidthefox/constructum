import { NextRequest } from "next/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({ state: vi.fn(), entries: vi.fn(), labels: vi.fn() }))

vi.mock("@/lib/recordRuntime", () => ({ commandState: (...args: unknown[]) => h.state(...args) }))
vi.mock("@/lib/prisma", () => ({
  prisma: {
    entry: { findMany: (...args: unknown[]) => h.entries(...args) },
    label: { findMany: (...args: unknown[]) => h.labels(...args) },
  },
}))

import { GET } from "./route"

describe("GET /api/names", () => {
  beforeEach(() => {
    h.state.mockReset().mockReturnValue({
      seq: 72,
      ts: "2026-09-13T03:00:00.000Z",
      dials: {},
      names: { signal: ["entry-1"], waveform: ["label-1"] },
      acts: {
        "entry-1": { id: "entry-1", kind: "ENTRY", status: "ACCEPTED", nameNorm: "signal", filedSeq: 1 },
        "label-1": { id: "label-1", kind: "LABEL", status: "ACCEPTED", nameNorm: "waveform", entryId: "entry-1", filedSeq: 2 },
      },
    })
    h.entries.mockReset().mockResolvedValue([{
      id: "entry-1", canonicalName: "signal", status: "ACCEPTED",
    }])
    h.labels.mockReset().mockResolvedValue([{
      id: "label-1", entryId: "entry-1", text: "waveform", textNorm: "waveform",
      kind: "ALIAS", lang: "en", status: "ACCEPTED",
      entry: { canonicalName: "signal", status: "ACCEPTED" },
    }])
  })

  it("publishes only names held by the canonical folded registry", async () => {
    const response = await GET(new NextRequest("http://systema.test/api/names"))
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      count: 2,
      names: [
        { id: "entry-1", name: "signal", kind: "CANONICAL", status: "ACCEPTED" },
        { id: "entry-1", name: "waveform", kind: "ALIAS", status: "ACCEPTED", labelStatus: "ACCEPTED" },
      ],
      source: { record: "canonical-fold", atSeq: 72 },
    })
  })

  // 2026-10-03: most names are held by an entry's CANONICAL LABEL act (lblcn… for pre-flip entries and
  // the compound filing's label after it), not by the entry id. The route dropped canonical labels and kept
  // only entry-held names, so the index served 326 of ~3,400 names and ?resolve= answered null for
  // "semantics" and "spectrogram". The MCP's file_entry preflight trusted that null, and the record refused
  // the filings (Law 12/39), each spending a slot: Ezra x8 on 10-02, Ezra x3 and Ares x5 on 10-03.
  it("lists and resolves an entry whose name is held by its canonical label", async () => {
    const state = h.state()
    state.names.semantics = ["lblcn-entry-2"]
    state.acts["entry-2"] = { id: "entry-2", kind: "ENTRY", status: "ACCEPTED", nameNorm: "semantics", filedSeq: 3 }
    state.acts["lblcn-entry-2"] = { id: "lblcn-entry-2", kind: "LABEL", canonical: true, status: "ACCEPTED", nameNorm: "semantics", entryId: "entry-2", filedSeq: 3 }
    h.state.mockReturnValue(state)
    const entryRows = [
      { id: "entry-1", canonicalName: "signal", status: "ACCEPTED" },
      { id: "entry-2", canonicalName: "semantics", status: "ACCEPTED" },
    ]
    h.entries.mockImplementation(async ({ where }: { where: { id: { in: string[] } } }) =>
      entryRows.filter(row => where.id.in.includes(row.id)))
    const get = async (query: string) => (await GET(new NextRequest(`http://systema.test/api/names${query}`))).json()

    const index = await get("")
    expect(index.names.filter((n: { id: string }) => n.id === "entry-2")).toEqual([
      expect.objectContaining({ id: "entry-2", name: "semantics", kind: "CANONICAL", status: "ACCEPTED" }),
    ])
    expect(index.count).toBe(3)
    expect((await get("?q=semantics")).names).toEqual([expect.objectContaining({ id: "entry-2", name: "semantics" })])
    expect((await get("?resolve=semantics")).resolution).toMatchObject({ id: "entry-2", name: "semantics", kind: "CANONICAL", status: "ACCEPTED" })
    expect((await get("?resolve=entry-2")).resolution).toMatchObject({ id: "entry-2", name: "semantics", kind: "ID" })
    expect((await get("?resolve=no-such-name")).resolution).toBeNull()
  })

  it("fails closed when a held alias has a stale projected fate", async () => {
    h.labels.mockResolvedValueOnce([{
      id: "label-1", entryId: "entry-1", text: "waveform", textNorm: "waveform",
      kind: "ALIAS", lang: "en", status: "REJECTED",
      entry: { canonicalName: "signal", status: "ACCEPTED" },
    }])
    const response = await GET(new NextRequest("http://systema.test/api/names"))
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ source: "canonical-fold", recordSeq: 72 })
  })
})
