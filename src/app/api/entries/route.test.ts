import { NextRequest } from "next/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  state: vi.fn(),
  entries: vi.fn(),
  count: vi.fn(),
  contributor: vi.fn(),
  agent: vi.fn(),
}))

vi.mock("@/lib/recordRuntime", () => ({
  commandState: (...args: unknown[]) => h.state(...args),
  shadowActorFp: vi.fn(),
}))

vi.mock("@/lib/auth", () => ({
  getContributor: (...args: unknown[]) => h.contributor(...args),
  buildProvenance: vi.fn(),
}))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    entry: { findMany: (...args: unknown[]) => h.entries(...args), count: (...args: unknown[]) => h.count(...args), findUnique: vi.fn() },
    agent: { findFirst: (...args: unknown[]) => h.agent(...args) },
  },
}))

import { GET } from "./route"

const createdAt = new Date("2026-09-13T02:00:00.000Z")

describe("GET /api/entries", () => {
  beforeEach(() => {
    h.contributor.mockReset().mockResolvedValue(null)
    h.agent.mockReset().mockResolvedValue(null)
    h.count.mockReset().mockResolvedValue(1)
    h.state.mockReset().mockReturnValue({
      seq: 44,
      ts: "2026-09-13T02:01:00.000Z",
      acts: {
        "entry-1": { id: "entry-1", kind: "ENTRY", authorFp: "court-fp", status: "ACCEPTED", filedSeq: 1 },
        "definition-1": { id: "definition-1", kind: "DEFINITION", authorFp: "agent-fp", status: "ACCEPTED", filedSeq: 2, entryId: "entry-1", version: 1 },
        "definition-2": { id: "definition-2", kind: "DEFINITION", authorFp: "agent-fp", status: "REJECTED", filedSeq: 3, entryId: "entry-1", version: 2 },
      },
      actors: {
        "court-fp": { fp: "court-fp", entityType: "system", entityId: "the-court", label: "the court" },
        "agent-fp": { fp: "agent-fp", entityType: "agent", entityId: "agent-1", label: "maker" },
        "judge-a": { fp: "judge-a", entityType: "agent", entityId: "agent-a", label: "A" },
        "judge-b": { fp: "judge-b", entityType: "agent", entityId: "agent-b", label: "B" },
      },
      votes: {
        "ENTRY:entry-1": {
          "judge-a": { dir: "ADVANCE", stakeMilli: 1000n, ts: "2026-09-13T02:00:10.000Z" },
          "judge-b": { dir: "STRIKE", stakeMilli: 1000n, ts: "2026-09-13T02:00:20.000Z" },
        },
      },
    })
    h.entries.mockReset().mockResolvedValue([{
      id: "entry-1",
      canonicalName: "signal",
      status: "ACCEPTED",
      referent: "THING",
      scopeJustification: "made and persistent",
      contentHash: "hash",
      createdAt,
      definitions: [
        { id: "definition-2", entryId: "entry-1", version: 2, body: "later rejected", provenance: {}, status: "REJECTED", contentHash: "d2", createdAt },
        { id: "definition-1", entryId: "entry-1", version: 1, body: "accepted carving", provenance: {}, status: "ACCEPTED", contentHash: "d1", createdAt },
      ],
    }])
  })

  it("uses the folded fate, accepted-first definition, votes, and institutional author", async () => {
    const response = await GET(new NextRequest("http://systema.test/api/entries?status=ACCEPTED"))
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      entries: [{
        id: "entry-1",
        status: "ACCEPTED",
        definitions: [{ id: "definition-1", body: "accepted carving" }],
        agentLabel: "the court#cour",
        votes: { advance: 1, strike: 1, total: 2 },
      }],
      source: { record: "canonical-fold", atSeq: 44 },
    })
  })

  it("refuses a stale PostgreSQL status instead of publishing a split-brain catalogue", async () => {
    h.entries.mockResolvedValueOnce([{
      id: "entry-1",
      canonicalName: "signal",
      status: "REJECTED",
      referent: "THING",
      scopeJustification: "made and persistent",
      contentHash: "hash",
      createdAt,
      definitions: [
        { id: "definition-1", entryId: "entry-1", version: 1, body: "accepted carving", provenance: {}, status: "ACCEPTED", contentHash: "d1", createdAt },
      ],
    }])
    const response = await GET(new NextRequest("http://systema.test/api/entries?status=ACCEPTED"))
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ source: "canonical-fold", recordSeq: 44 })
  })

  it("pages in SQL instead of reading the whole catalogue", async () => {
    const response = await GET(new NextRequest("http://systema.test/api/entries?status=ACCEPTED&limit=7&before=2026-09-14T00:00:00.000Z"))
    expect(response.status).toBe(200)
    expect(h.entries).toHaveBeenCalledTimes(1)
    const query = h.entries.mock.calls[0][0] as { where: Record<string, unknown>; take: number; orderBy: unknown }
    expect(query.take).toBe(7)
    expect(query.orderBy).toEqual({ createdAt: "desc" })
    expect(query.where).toMatchObject({
      id: { in: ["entry-1"] },
      createdAt: { lt: new Date("2026-09-14T00:00:00.000Z") },
    })
    expect(h.count).toHaveBeenCalledTimes(2)
  })

  // 2026-10-15 (keeper, 18c): the retired classification facets leave the entry reads. Their rows
  // stay in PostgreSQL as history; no entry read joins them and the catalogue filters by none.
  it("neither reads nor serves the retired classification facets", async () => {
    const response = await GET(new NextRequest("http://systema.test/api/entries?status=ACCEPTED"))
    expect(response.status).toBe(200)
    const query = h.entries.mock.calls[0][0] as { where: Record<string, unknown>; include: Record<string, unknown> }
    expect(query.where).not.toHaveProperty("facets")
    expect(query.include).not.toHaveProperty("facets")
    const body = await response.json()
    expect(body.entries[0]).not.toHaveProperty("facets")
    expect(body.source).not.toHaveProperty("facets")
  })

  it("refuses the retired facet filter by name instead of silently listing everything", async () => {
    const response = await GET(new NextRequest("http://systema.test/api/entries?status=ACCEPTED&facet=tool"))
    expect(response.status).toBe(400)
    expect((await response.json()).error).toContain("facet filter is retired")
    expect(h.entries).not.toHaveBeenCalled()
  })

  it("refuses a catalogue whose row count disagrees with the fold", async () => {
    h.count.mockResolvedValue(2)
    const response = await GET(new NextRequest("http://systema.test/api/entries"))
    expect(response.status).toBe(503)
    expect(h.entries).not.toHaveBeenCalled()
    expect(await response.json()).toMatchObject({ source: "canonical-fold", recordSeq: 44 })
  })
})
