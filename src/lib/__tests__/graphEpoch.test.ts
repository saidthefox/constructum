import { describe, expect, it } from "vitest"
import { EPOCH_MODEL, STRUCTURAL_DEPTH_MODEL, deriveGraphEpochs, type EpochEdgeInput } from "@/lib/graphEpoch"

// `X DERIVED_FROM Y`: Y came first (Law 7), so the line runs from the newer entry to the older.
const derived = (from: string, to: string, status = "ACCEPTED"): EpochEdgeInput =>
  ({ fromEntryId: from, toEntryId: to, edgeType: "DERIVED_FROM", status })

describe("graph epoch: lineage steps", () => {
  it("places a chain by its steps over the longest chain on the map", () => {
    const result = deriveGraphEpochs(
      ["a", "b", "c", "d"].map(id => ({ id })),
      [derived("a", "b"), derived("b", "c"), derived("c", "d")],
    )

    expect(EPOCH_MODEL).toBe("lineage-steps-v1")
    expect(STRUCTURAL_DEPTH_MODEL).toBe("accepted-rests-on-longest-path-v1")
    expect(["d", "c", "b", "a"].map(id => result.byId.get(id)?.epoch)).toEqual([0, 0.33, 0.67, 1])
    // On the longest chain there is no room to drift: the range closes on the point.
    expect(result.byId.get("c")).toMatchObject({
      epochRange: { min: 0.33, max: 0.33, consistent: true },
      epochConfidence: "lineage",
      epochBasis: { method: "lineage-steps-v1", steps: 1, longest: 3, above: 2, derivedFromEdges: 2, cycle: false },
    })
    expect(result.byId.get("d")?.epochBasis).toMatchObject({ steps: 0, above: 3, derivedFromEdges: 1 })
    expect(result.epochCycles).toEqual([])
  })

  it("takes the longest chain beneath a branching entry and lets a short branch drift", () => {
    const result = deriveGraphEpochs(
      ["root", "a", "b", "c", "x", "y", "p", "q"].map(id => ({ id })),
      [
        derived("a", "root"), derived("b", "a"), derived("c", "b"),
        derived("x", "root"),
        // y is derived from both the root and b; the longer chain beneath it is the one that counts.
        derived("y", "root"), derived("y", "b"),
        // A separate two-entry lineage is read against the longest chain on the whole map.
        derived("p", "q"),
      ],
    )
    const at = (id: string) => result.byId.get(id)!

    expect(at("y")).toMatchObject({ epoch: 1, epochBasis: { steps: 3, longest: 3, above: 0, derivedFromEdges: 2 } })
    expect(at("root")).toMatchObject({ epoch: 0, epochRange: { min: 0, max: 0 }, epochBasis: { steps: 0, above: 3 } })
    // x stands one step above the root and nothing is derived from it: it could sit anywhere above.
    expect(at("x")).toMatchObject({ epoch: 0.33, epochRange: { min: 0.33, max: 1, consistent: true } })
    expect(at("p")).toMatchObject({ epoch: 0.33, epochRange: { min: 0.33, max: 1 } })
    expect(at("q")).toMatchObject({ epoch: 0, epochRange: { min: 0, max: 0.67 }, epochBasis: { steps: 0, above: 1 } })
  })

  it("collapses a DERIVED_FROM cycle: its members share one value and the basis flags it", () => {
    const result = deriveGraphEpochs(
      ["a", "b", "c", "d"].map(id => ({ id })),
      [derived("a", "b"), derived("b", "a"), derived("a", "c"), derived("d", "a")],
    )

    expect(result.epochCycles).toHaveLength(1)
    expect(new Set(result.epochCycles[0])).toEqual(new Set(["a", "b"]))
    for (const id of ["a", "b"]) {
      expect(result.byId.get(id)).toMatchObject({
        epoch: 0.5,
        epochRange: { min: 0.5, max: 0.5, consistent: false },
        epochConfidence: "lineage",
        epochBasis: { steps: 1, longest: 2, above: 1, cycle: true },
      })
    }
    expect(result.byId.get("a")?.epochBasis.derivedFromEdges).toBe(4)
    expect(result.byId.get("c")).toMatchObject({ epoch: 0, epochBasis: { cycle: false } })
    expect(result.byId.get("d")).toMatchObject({ epoch: 1, epochBasis: { cycle: false } })
  })

  it("leaves an entry unplaced when no accepted line between accepted entries touches it", () => {
    const result = deriveGraphEpochs([
      { id: "old" }, { id: "new" }, { id: "kind" }, { id: "isolated" },
      { id: "pendingLine" }, { id: "draft", status: "PROVISIONAL" }, { id: "drafted" },
    ], [
      derived("new", "old"),
      { fromEntryId: "kind", toEntryId: "old", edgeType: "INSTANCE_OF", status: "ACCEPTED" },
      { fromEntryId: "kind", toEntryId: "new", edgeType: "DEPENDS_ON", status: "ACCEPTED" },
      { fromEntryId: "kind", toEntryId: "old", edgeType: "SERVES", status: "ACCEPTED" },
      { fromEntryId: "old", toEntryId: "kind", edgeType: "CONTAINS", status: "ACCEPTED" },
      derived("pendingLine", "old", "PENDING"),
      // An accepted claim whose other end is not an accepted entry draws no line.
      derived("drafted", "draft"),
    ])
    const unplaced = {
      epoch: null,
      epochRange: null,
      epochConfidence: "unknown",
      epochBasis: { method: "lineage-steps-v1", steps: null, longest: 1, above: null, derivedFromEdges: 0, cycle: false },
    }

    for (const id of ["kind", "isolated", "pendingLine", "draft", "drafted"]) {
      expect(result.byId.get(id)).toMatchObject(unplaced)
    }
    expect(result.byId.get("new")).toMatchObject({ epoch: 1, epochBasis: { derivedFromEdges: 1 } })
    expect(result.byId.get("old")?.epochBasis.derivedFromEdges).toBe(1)
    // The structural coordinate is untouched: it still runs over DERIVED_FROM, DEPENDS_ON and
    // INSTANCE_OF, and still ignores SERVES and CONTAINS.
    expect(result.byId.get("new")?.structuralDepth).toBe(0.5)
    expect(result.byId.get("kind")?.structuralDepth).toBe(1)
    expect(result.byId.get("old")?.structuralDepth).toBe(0)
    expect(result.byId.get("isolated")?.structuralDepth).toBeNull()
  })

  it("puts every placed entry at 0 when the map has no chain longer than a cycle", () => {
    const result = deriveGraphEpochs(
      [{ id: "a" }, { id: "b" }, { id: "alone" }],
      [derived("a", "b"), derived("b", "a")],
    )

    expect(result.byId.get("a")).toMatchObject({
      epoch: 0,
      epochRange: { min: 0, max: 0, consistent: false },
      epochBasis: { steps: 0, longest: 0, above: 0, derivedFromEdges: 2, cycle: true },
    })
    expect(result.byId.get("b")?.epoch).toBe(0)
    expect(result.byId.get("alone")?.epoch).toBeNull()
  })

  it("reads no authored epoch, even when a caller still hands one over", () => {
    // Shaped like the former input, whose Law 6 trailer numbers were fitted to the lineage.
    const nodes = [
      { id: "new", authoredEpoch: 0.1 },
      { id: "old", authoredEpoch: 0.9 },
      { id: "dated", authoredEpoch: 0.42 },
    ]
    const result = deriveGraphEpochs(nodes, [derived("new", "old")])

    expect(result.byId.get("new")?.epoch).toBe(1)
    expect(result.byId.get("old")?.epoch).toBe(0)
    expect(result.byId.get("dated")?.epoch).toBeNull()
    expect(result.byId.get("new")?.epochBasis).not.toHaveProperty("authored")
  })
})
