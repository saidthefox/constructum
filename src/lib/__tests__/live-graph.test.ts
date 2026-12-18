import { describe, expect, it } from "vitest"
import { restrictEdgesToNodes } from "../live-graph"

describe("restrictEdgesToNodes", () => {
  it("keeps only edges whose two endpoints belong to the living node set", () => {
    const edges = [
      { id: "living", fromEntryId: "a", toEntryId: "b" },
      { id: "dead-source", fromEntryId: "dead", toEntryId: "b" },
      { id: "dead-target", fromEntryId: "a", toEntryId: "dead" },
      { id: "both-dead", fromEntryId: "dead", toEntryId: "gone" },
    ]

    expect(restrictEdgesToNodes(edges, new Set(["a", "b"]))).toEqual([edges[0]])
  })

  it("does not decide which statuses are live for its caller", () => {
    const edge = { fromEntryId: "pending", toEntryId: "accepted", status: "PENDING" }

    expect(restrictEdgesToNodes([edge], new Set(["pending", "accepted"]))).toEqual([edge])
    expect(restrictEdgesToNodes([edge], new Set(["accepted"]))).toEqual([])
  })
})
