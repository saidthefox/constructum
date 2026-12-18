import { describe, expect, it } from "vitest"
import type { CoreState } from "@/core/types"
import { buildHistoricalGraph, captureAccepted, captureStatus, type HistoricalCorrections } from "@/lib/historicalGraph"

describe("historical graph cuts", () => {
  it("carries only acts accepted at the cut and chooses no future definition", () => {
    const state = {
      acts: {
        tool: { status: "ACCEPTED" },
        chart: { status: "ACCEPTED" },
        future: { status: "PENDING" },
        d1: { status: "ACCEPTED" },
        d2: { status: "PROVISIONAL" },
        edge1: { status: "ACCEPTED" },
        edge2: { status: "ACCEPTED" },
      },
    } as unknown as CoreState
    const ids = ["tool", "chart", "future", "d1", "d2", "edge1", "edge2"]
    const cut = {
      seq: 10,
      ts: "2026-08-20T12:00:00.000Z",
      accepted: captureAccepted(state, ids),
      provisional: captureStatus(state, ids, "PROVISIONAL"),
    }
    const graph = buildHistoricalGraph({
      cut,
      entries: [
        { id: "tool", canonicalName: "tool", createdAt: new Date("2026-08-01T00:00:00Z"), referent: "THING" as const },
        { id: "chart", canonicalName: "chart", createdAt: new Date("2026-08-02T00:00:00Z"), referent: "CONCEPT" as const },
        { id: "future", canonicalName: "future", createdAt: new Date("2026-08-03T00:00:00Z"), referent: "THING" as const },
      ],
      definitions: [
        { id: "d1", entryId: "chart", version: 1, body: "the old carving\n\n[formal: tabula | substrate: mind | horizon: centuries | explicit: yes | epoch: 0.20]", createdAt: new Date("2026-08-02T00:00:00Z"), filedSeq: 4 },
        { id: "d2", entryId: "chart", version: 2, body: "a future carving", createdAt: new Date("2026-08-21T00:00:00Z"), filedSeq: 11 },
      ],
      edges: [
        { id: "edge1", fromEntryId: "chart", toEntryId: "tool", edgeType: "INSTANCE_OF" },
        { id: "edge2", fromEntryId: "future", toEntryId: "tool", edgeType: "INSTANCE_OF" },
      ],
      entryBit: new Map([["tool", 0], ["chart", 1], ["future", 2]]),
      definitionBit: new Map([["d1", 3], ["d2", 4]]),
      edgeBit: new Map([["edge1", 5], ["edge2", 6]]),
    })

    expect(graph.nodes.map(n => n.id)).toEqual(["tool", "chart"])
    expect(graph.nodes.find(n => n.id === "chart")?.definition).toBe("the old carving")
    // The trailer says epoch 0.20, but no DERIVED_FROM line touches chart: the trailer's number is
    // not read (2026-10-14), so chart is unplaced.
    expect(graph.nodes.find(n => n.id === "chart")).toMatchObject({
      referent: "CONCEPT",
      labelCount: null,
      epoch: null,
      epochConfidence: "unknown",
      structuralDepth: 1,
      definitionId: "d1",
      definitionVersion: 1,
    })
    expect(graph.nodes.find(n => n.id === "tool")?.epoch).toBeNull()
    // The same node shape as /api/graph: the retired vestiges are gone from history too.
    for (const node of graph.nodes) {
      expect(node).not.toHaveProperty("facets")
      expect(node).not.toHaveProperty("structuralCycle")
      expect(node).not.toHaveProperty("definitionStatus")
      expect(node).not.toHaveProperty("definitionTruth")
    }
    expect(graph.definitionsAvailable).toBe(true)
    expect(graph.structuralDepthModel.cycles).toEqual([])
    expect(graph.epochModel.method).toBe("lineage-steps-v1")
    expect(graph.edges).toEqual([{ from: "chart", to: "tool", type: "INSTANCE_OF", status: "ACCEPTED" }])
    expect(graph.generatedAt).toBe(cut.ts)
  })

  it("keeps accepted v1 stable across a rejected v2 filing and ruling", () => {
    const entries = [
      { id: "entry", canonicalName: "entry", createdAt: new Date("2026-08-01T00:00:00Z"), referent: "THING" as const },
    ]
    const definitions = [
      {
        id: "d1", entryId: "entry", version: 1,
        body: "accepted text [formal: accepted form | substrate: behavior | horizon: centuries | explicit: yes | epoch: 0.21]",
        createdAt: new Date("2026-08-01T00:00:00Z"), filedSeq: 2,
      },
      {
        id: "d2", entryId: "entry", version: 2,
        body: "rejected text [formal: rejected form | substrate: matter | horizon: days | explicit: no | epoch: 0.92]",
        createdAt: new Date("2026-08-02T00:00:00Z"), filedSeq: 7,
      },
    ]
    const input = {
      entries, definitions, edges: [],
      entryBit: new Map([["entry", 0]]),
      definitionBit: new Map([["d1", 1], ["d2", 2]]),
      edgeBit: new Map<string, number>(),
    }
    const duringFiling = {
      acts: { entry: { status: "ACCEPTED" }, d1: { status: "ACCEPTED" }, d2: { status: "PROVISIONAL" } },
    } as unknown as CoreState
    const afterRuling = {
      acts: { entry: { status: "ACCEPTED" }, d1: { status: "ACCEPTED" }, d2: { status: "REJECTED" } },
    } as unknown as CoreState
    const ids = ["entry", "d1", "d2"]

    for (const [seq, state] of [[7, duringFiling], [9, afterRuling]] as const) {
      const graph = buildHistoricalGraph({
        ...input,
        cut: {
          seq,
          ts: `2026-08-0${seq === 7 ? 2 : 3}T00:00:00Z`,
          accepted: captureAccepted(state, ids),
          provisional: captureStatus(state, ids, "PROVISIONAL"),
          era: "record",
        },
      })
      expect(graph.nodes[0]).toMatchObject({
        definition: "accepted text",
        definitionId: "d1",
        definitionVersion: 1,
        formal: "accepted form",
        substrate: "behavior",
        horizon: "centuries",
      })
    }
  })

  it("omits an only-rejected definition and all of its display metadata", () => {
    const state = {
      acts: { entry: { status: "ACCEPTED" }, rejected: { status: "REJECTED" } },
    } as unknown as CoreState
    const ids = ["entry", "rejected"]
    const graph = buildHistoricalGraph({
      cut: {
        seq: 8,
        ts: "2026-08-08T00:00:00Z",
        accepted: captureAccepted(state, ids),
        provisional: captureStatus(state, ids, "PROVISIONAL"),
        era: "record",
      },
      entries: [{ id: "entry", canonicalName: "entry", createdAt: new Date("2026-08-01T00:00:00Z"), referent: "THING" }],
      definitions: [{
        id: "rejected", entryId: "entry", version: 1,
        body: "bad [formal: false | substrate: matter | horizon: days | explicit: yes | epoch: 0.9]",
        createdAt: new Date("2026-08-02T00:00:00Z"), filedSeq: 3,
      }],
      edges: [],
      entryBit: new Map([["entry", 0]]),
      definitionBit: new Map([["rejected", 1]]),
      edgeBit: new Map(),
    })

    expect(graph.nodes[0]).toMatchObject({
      definition: "",
      definitionId: null,
      definitionVersion: null,
      formal: null,
      substrate: null,
      epoch: null,
    })
  })

  it("omits and labels definition evidence at uncertain pre-record cuts", () => {
    const graph = buildHistoricalGraph({
      cut: {
        seq: -1,
        ts: "2026-07-01T00:00:00Z",
        accepted: Buffer.from([0b11]),
        era: "archive",
        certainty: "sealed",
      },
      entries: [{ id: "entry", canonicalName: "entry", createdAt: new Date("2026-06-01T00:00:00Z"), referent: "THING" }],
      definitions: [{
        id: "definition", entryId: "entry", version: 1,
        body: "unproven old text [formal: old | substrate: matter | horizon: years | explicit: yes | epoch: 0.4]",
        createdAt: new Date("2026-06-02T00:00:00Z"), filedSeq: 1,
      }],
      edges: [],
      entryBit: new Map([["entry", 0]]),
      definitionBit: new Map([["definition", 1]]),
      edgeBit: new Map(),
    })

    expect(graph.definitionsAvailable).toBe(false)
    expect(graph.nodes[0]).toMatchObject({
      definition: "",
      definitionId: null,
      formal: null,
      substrate: null,
      epoch: null,
    })
  })

  // Amendment 17 (build spec 2.4; the lead's decision on gap 6): an upheld correction applies from the seq it was upheld
  // at, so a cut shows the text as the record showed it then. GET /api/graph/history's own test reads a recorded world.
  it("applies each upheld correction from its own seq, and none before the record", () => {
    const body = "A shell interprets commands.\ne.g.: bash; zsh\n[formal: testa | substrate: matter | horizon: generations | explicit: yes]"
    const state = { acts: { entry: { status: "ACCEPTED" }, definition: { status: "ACCEPTED" } } } as unknown as CoreState
    const ids = ["entry", "definition"]
    const corrections = new Map<string, HistoricalCorrections>([
      ["entry", { upheld: [{ part: "referent", value: "CONCEPT", atSeq: 20 }], filedReferent: "THING" }],
      ["definition", { upheld: [{ part: "horizon", value: "centuries", atSeq: 30 }, { part: "examples", value: "e.g.: fish; csh", atSeq: 40 }] }],
    ])
    const at = (seq: number, era: "record" | "archive" = "record") => buildHistoricalGraph({
      cut: { seq, ts: "2026-10-20T00:00:00Z", accepted: captureAccepted(state, ids), provisional: captureStatus(state, ids, "PROVISIONAL"), era },
      // the fold's referent now: the corrected one
      entries: [{ id: "entry", canonicalName: "shell", createdAt: new Date("2026-10-01T00:00:00Z"), referent: "CONCEPT" }],
      definitions: [{ id: "definition", entryId: "entry", version: 1, body, createdAt: new Date("2026-10-01T00:00:00Z"), filedSeq: 10 }],
      edges: [],
      entryBit: new Map([["entry", 0]]),
      definitionBit: new Map([["definition", 1]]),
      edgeBit: new Map(),
      corrections,
      // a record that holds Amendment 17 (its corrections are there): the definition's four-field trailer is read
      fourFields: true,
    }).nodes[0]

    expect(at(19)).toMatchObject({ referent: "THING", horizon: "generations", definition: "A shell interprets commands.\ne.g.: bash; zsh" })
    expect(at(20)).toMatchObject({ referent: "CONCEPT", horizon: "generations" })
    expect(at(30)).toMatchObject({ referent: "CONCEPT", horizon: "centuries", definition: "A shell interprets commands.\ne.g.: bash; zsh" })
    expect(at(40)).toMatchObject({ referent: "CONCEPT", horizon: "centuries", definition: "A shell interprets commands.\ne.g.: fish; csh" })
    // a cut before the record: no correction precedes it, so the referent as filed (and no definition text, as ever)
    expect(at(-1, "archive")).toMatchObject({ referent: "THING", definition: "" })
  })
})
