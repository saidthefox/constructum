import { beforeEach, describe, expect, it, vi } from "vitest"

const harness = vi.hoisted(() => ({
  entries: vi.fn(),
  edges: vi.fn(),
  state: vi.fn(),
  events: vi.fn(),
}))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    entry: { findMany: (...args: unknown[]) => harness.entries(...args) },
    edge: { findMany: (...args: unknown[]) => harness.edges(...args) },
  },
}))
vi.mock("@/lib/recordRuntime", () => ({
  commandState: () => harness.state(),
  commandEvents: () => harness.events(),
}))

import { GET } from "./route"

const accepted = {
  id: "d1", version: 1, status: "ACCEPTED", createdAt: new Date("2026-08-01T00:00:00Z"),
  body: "accepted carving [formal: forma vera | substrate: behavior | horizon: centuries | explicit: yes | epoch: 0.20]",
}
const rejected = {
  id: "d2", version: 2, status: "REJECTED", createdAt: new Date("2026-08-02T00:00:00Z"),
  body: "rejected carving [formal: forma falsa | substrate: matter | horizon: days | explicit: no | epoch: 0.9]",
}
const NODE_KEYS = [
  "id", "name", "status", "referent", "labelCount", "formal", "substrate", "horizon", "explicit",
  "epoch", "epochRange", "epochConfidence", "epochBasis", "structuralDepth",
  "definition", "definitionId", "definitionVersion", "activity", "ageDays",
]

describe("GET /api/graph definition truth", () => {
  beforeEach(() => {
    harness.entries.mockReset().mockResolvedValue([{
      id: "entry", canonicalName: "entry", status: "ACCEPTED", createdAt: new Date("2026-08-01T00:00:00Z"),
      definitions: [accepted],
    }])
    harness.edges.mockReset().mockResolvedValue([])
    harness.state.mockReset().mockReturnValue({
      seq: 8, ts: "2026-08-03T00:00:00.000Z",
      acts: {
        entry: { id: "entry", kind: "ENTRY", status: "ACCEPTED", authorFp: "author", filedSeq: 1, contentHash: "e" },
        d1: { id: "d1", kind: "DEFINITION", entryId: "entry", status: "ACCEPTED", authorFp: "author", filedSeq: 2, contentHash: "d1" },
        d2: { id: "d2", kind: "DEFINITION", entryId: "entry", status: "REJECTED", authorFp: "author", filedSeq: 3, contentHash: "d2" },
      },
      names: { entry: ["entry"] },
    })
    harness.events.mockReset().mockReturnValue([
      { seq: 1, ts: "2026-08-01T00:00:00.000Z", kind: "ACT_FILED", payload: { actId: "entry" } },
      { seq: 2, ts: "2026-08-01T01:00:00.000Z", kind: "ACT_FILED", payload: { actId: "d1" } },
    ])
  })

  it("renders accepted metadata rather than a later rejected definition", async () => {
    const response = await GET(new Request("http://systema.test/api/graph"))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(Object.keys(body.nodes[0]).sort()).toEqual([...NODE_KEYS].sort())
    expect(body.nodes[0]).toMatchObject({
      definition: "accepted carving",
      definitionId: "d1",
      definitionVersion: 1,
      formal: "forma vera",
      substrate: "behavior",
      horizon: "centuries",
      explicit: true,
      // The trailer's epoch (0.20) is no longer read; no lineage line touches the entry.
      epoch: null,
      referent: "THING",
      labelCount: 1,
    })
    expect(JSON.stringify(body.nodes[0])).not.toContain("rejected carving")
    expect(JSON.stringify(body.nodes[0])).not.toContain("forma falsa")
    expect(body.source).toEqual({ record: "canonical-fold", atSeq: 8, asOf: "2026-08-03T00:00:00.000Z" })
  })

  it("emits no definition-derived truth when every version is rejected", async () => {
    harness.state.mockReturnValue({
      seq: 8, ts: "2026-08-03T00:00:00.000Z",
      acts: { entry: { id: "entry", kind: "ENTRY", status: "ACCEPTED", authorFp: "author", filedSeq: 1, contentHash: "e" } },
      names: { entry: ["entry"] },
    })
    harness.entries.mockResolvedValue([{
      id: "entry", canonicalName: "entry", status: "ACCEPTED", createdAt: new Date("2026-08-01T00:00:00Z"),
      definitions: [],
    }])

    const body = await (await GET(new Request("http://systema.test/api/graph"))).json()
    // No trailer, no trailer fields: substrate is not invented ("mind") or borrowed from facets.
    expect(body.nodes[0]).toMatchObject({
      definition: "",
      definitionId: null,
      definitionVersion: null,
      formal: null,
      substrate: null,
      epoch: null,
    })
  })

  it("fails closed when the projection supplies a definition the fold does not call live", async () => {
    harness.entries.mockResolvedValue([{
      id: "entry", canonicalName: "entry", status: "ACCEPTED", createdAt: new Date("2026-08-01T00:00:00Z"),
      definitions: [accepted, rejected],
    }])
    const response = await GET(new Request("http://systema.test/api/graph"))
    expect(response.status).toBe(503)
    expect((await response.json()).error).toContain("projection disagrees with canonical fold")
  })

  it("reads a trailer the door accepts in any case, at the end of the body only", async () => {
    harness.entries.mockResolvedValue([{
      id: "entry", canonicalName: "entry", status: "ACCEPTED", createdAt: new Date("2026-08-01T00:00:00Z"),
      definitions: [{ ...accepted, body: "quotes [formal: alia | substrate: matter | horizon: hours | explicit: no | epoch: 0.90] first\n[Formal: Res | Substrate: Mind | Horizon: A Life | Explicit: Yes | Epoch: 0.12]" }],
    }])
    const body = await (await GET(new Request("http://systema.test/api/graph"))).json()
    expect(body.nodes[0]).toMatchObject({
      definition: "quotes [formal: alia | substrate: matter | horizon: hours | explicit: no | epoch: 0.90] first",
      formal: "Res", substrate: "mind", horizon: "a life", explicit: true,
    })
  })
})

describe("GET /api/graph referent, names and activity", () => {
  const at = (hours: number) => new Date(Date.parse("2026-08-02T00:00:00.000Z") + hours * 3_600_000).toISOString()
  beforeEach(() => {
    harness.entries.mockReset().mockResolvedValue([
      { id: "e", canonicalName: "e", status: "ACCEPTED", createdAt: new Date("2026-08-01T00:00:00Z"), definitions: [{ ...accepted, id: "d" }] },
      { id: "f", canonicalName: "f", status: "PROVISIONAL", createdAt: new Date("2026-08-01T00:00:00Z"), definitions: [] },
    ])
    harness.edges.mockReset().mockResolvedValue([{ id: "x", fromEntryId: "e", toEntryId: "f", edgeType: "DEPENDS_ON", status: "ACCEPTED" }])
    harness.state.mockReset().mockReturnValue({
      seq: 30, ts: "2026-08-03T00:00:00.000Z",
      acts: {
        e: { id: "e", kind: "ENTRY", status: "ACCEPTED", authorFp: "a", filedSeq: 1, contentHash: "e", referent: "CONCEPT" },
        f: { id: "f", kind: "ENTRY", status: "PROVISIONAL", authorFp: "a", filedSeq: 2, contentHash: "f" },
        d: { id: "d", kind: "DEFINITION", entryId: "e", status: "ACCEPTED", authorFp: "a", filedSeq: 3, contentHash: "d" },
        dx: { id: "dx", kind: "DEFINITION", entryId: "e", status: "REJECTED", authorFp: "a", filedSeq: 4, contentHash: "dx" },
        x: { id: "x", kind: "EDGE", status: "ACCEPTED", authorFp: "a", filedSeq: 5, contentHash: "x", fromEntryId: "e", toEntryId: "f", edgeType: "DEPENDS_ON" },
        l1: { id: "l1", kind: "LABEL", entryId: "e", status: "ACCEPTED", authorFp: "a", filedSeq: 6, contentHash: "l1" },
        l2: { id: "l2", kind: "LABEL", entryId: "e", status: "PROVISIONAL", authorFp: "a", filedSeq: 7, contentHash: "l2" },
      },
      // Accepted aliases join the registry; a pending label does not (l2 is absent).
      names: { e: ["e"], "e-alias": ["l1"], "e-tongue": ["l1"], f: ["f"] },
    })
    harness.events.mockReset().mockReturnValue([
      { seq: 1, ts: at(0), kind: "ACT_FILED", payload: { actId: "e" } },
      { seq: 2, ts: at(1), kind: "ACT_FILED", payload: { actId: "f" } },
      { seq: 3, ts: at(2), kind: "ACT_FILED", payload: { actId: "d" } },
      { seq: 4, ts: at(3), kind: "ACT_FILED", payload: { actId: "dx" } },
      { seq: 5, ts: at(4), kind: "ACT_FILED", payload: { actId: "x" } },
      { seq: 6, ts: at(5), kind: "VOTE_COMMIT", payload: { targetType: "ENTRY", targetId: "e", commitHash: "h" } },
      { seq: 7, ts: at(6), kind: "VOTE_REVEAL", payload: { targetType: "ENTRY", targetId: "e", vote: "ADVANCE" } },
      { seq: 8, ts: at(7), kind: "VOTE_CAST", payload: { targetType: "DEFINITION", targetId: "d", vote: "ADVANCE" } },
      { seq: 9, ts: at(8), kind: "VOTE_COMMIT", payload: { targetType: "DEFINITION", targetId: "dx", commitHash: "h" } },
      { seq: 10, ts: at(9), kind: "CONTEST_FILED", payload: { targetType: "DEFINITION", targetId: "d" } },
      { seq: 11, ts: at(10), kind: "VOTE_CAST", payload: { targetType: "ENTRY", targetId: "f", vote: "STRIKE" } },
      { seq: 12, ts: at(11), kind: "VOTE_COMMIT", payload: { targetType: "CHALLENGE", targetId: "e", commitHash: "h" } },
    ])
  })

  it("carries the referent and the count of words each concept answers to", async () => {
    const body = await (await GET(new Request("http://systema.test/api/graph"))).json()
    const node = (id: string) => body.nodes.find((n: { id: string }) => n.id === id)
    expect(node("e")).toMatchObject({ referent: "CONCEPT", labelCount: 3 })
    expect(node("f")).toMatchObject({ referent: "THING", labelCount: 1 })
  })

  it("counts sealed judgments, the entry's own filing, and its definitions' judgments and contests", async () => {
    const body = await (await GET(new Request("http://systema.test/api/graph"))).json()
    const node = (id: string) => body.nodes.find((n: { id: string }) => n.id === id)
    // e: its filing, its live definition d (the rejected dx does not count), the edge, the sealed
    // commit (its reveal is the same judgment), the open vote on d, the commit on dx, the contest on d.
    expect(node("e").activity).toBe(7)
    // f: its filing, the edge, the open vote on it.
    expect(node("f").activity).toBe(3)
  })

  it("lists structural cycles once, at the top level", async () => {
    const body = await (await GET(new Request("http://systema.test/api/graph"))).json()
    expect(body.structuralDepthModel.cycles).toEqual([])
    expect(body.nodes[0]).not.toHaveProperty("structuralCycle")
  })
})

describe("GET /api/graph epoch", () => {
  const created = new Date("2026-08-01T00:00:00Z")
  const carving = (id: string, epoch: string) => ({
    id, version: 1, status: "ACCEPTED", createdAt: created,
    body: `carving [formal: forma | substrate: mind | horizon: centuries | explicit: yes | epoch: ${epoch}]`,
  })
  const act = (id: string, kind: string, status: string, filedSeq: number, extra: object = {}) =>
    ({ id, kind, status, authorFp: "a", filedSeq, contentHash: id, ...extra })
  beforeEach(() => {
    // The trailers point backwards: the entry the lineage says came first claims the later epoch.
    harness.entries.mockReset().mockResolvedValue([
      { id: "older", canonicalName: "older", status: "ACCEPTED", createdAt: created, definitions: [carving("d-older", "0.90")] },
      { id: "newer", canonicalName: "newer", status: "ACCEPTED", createdAt: created, definitions: [carving("d-newer", "0.10")] },
      { id: "draft", canonicalName: "draft", status: "PROVISIONAL", createdAt: created, definitions: [] },
    ])
    harness.edges.mockReset().mockResolvedValue([
      { id: "line", fromEntryId: "newer", toEntryId: "older", edgeType: "DERIVED_FROM", status: "ACCEPTED" },
      { id: "to-draft", fromEntryId: "older", toEntryId: "draft", edgeType: "DERIVED_FROM", status: "ACCEPTED" },
    ])
    harness.state.mockReset().mockReturnValue({
      seq: 9, ts: "2026-08-03T00:00:00.000Z",
      acts: {
        older: act("older", "ENTRY", "ACCEPTED", 1),
        newer: act("newer", "ENTRY", "ACCEPTED", 2),
        draft: act("draft", "ENTRY", "PROVISIONAL", 3),
        "d-older": act("d-older", "DEFINITION", "ACCEPTED", 4, { entryId: "older" }),
        "d-newer": act("d-newer", "DEFINITION", "ACCEPTED", 5, { entryId: "newer" }),
        line: act("line", "EDGE", "ACCEPTED", 6, { fromEntryId: "newer", toEntryId: "older", edgeType: "DERIVED_FROM" }),
        "to-draft": act("to-draft", "EDGE", "ACCEPTED", 7, { fromEntryId: "older", toEntryId: "draft", edgeType: "DERIVED_FROM" }),
      },
      names: { older: ["older"], newer: ["newer"], draft: ["draft"] },
    })
    harness.events.mockReset().mockReturnValue([])
  })

  it("places epoch by accepted lineage between accepted entries, never by the trailer's number", async () => {
    const body = await (await GET(new Request("http://systema.test/api/graph"))).json()
    const node = (id: string) => body.nodes.find((n: { id: string }) => n.id === id)

    expect(body.epochModel.method).toBe("lineage-steps-v1")
    expect(node("older")).toMatchObject({
      epoch: 0,
      epochRange: { min: 0, max: 0, consistent: true },
      epochConfidence: "lineage",
      // The accepted claim onto the provisional entry is not a line yet.
      epochBasis: { method: "lineage-steps-v1", steps: 0, longest: 1, above: 1, derivedFromEdges: 1, cycle: false },
    })
    expect(node("newer")).toMatchObject({ epoch: 1, epochBasis: { steps: 1, above: 0 } })
    expect(node("draft")).toMatchObject({ epoch: null, epochRange: null, epochConfidence: "unknown" })
  })
})
