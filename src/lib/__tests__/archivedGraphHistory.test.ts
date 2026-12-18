import { describe, expect, it } from "vitest"
import { archivedSupersessionTarget, buildArchivedHistoryCuts } from "@/lib/archivedGraphHistory"
import { acceptedAt } from "@/lib/historicalGraph"

describe("archived graph history", () => {
  it("builds a reconstructed founding cut and replays mint and supersession receipts", () => {
    const ids = ["root", "later", "edge"]
    const cuts = buildArchivedHistoryCuts({
      blocks: [
        { idx: 0, ts: "2026-07-05T00:00:00Z", block_type: "GENESIS" },
        { idx: 1, ts: "2026-07-06T00:00:00Z", block_type: "MINT", act_type: "NEW_ENTRY", act_id: "later" },
        { idx: 2, ts: "2026-07-07T00:00:00Z", block_type: "MINT", act_type: "EDGE", act_id: "edge" },
        { idx: 3, ts: "2026-07-08T00:00:00Z", block_type: "SUPERSEDE", act_id: "supersede:EDGE:edge:deadbeef" },
      ],
      entries: [
        { id: "root", createdAt: new Date("2026-05-22T00:00:00Z"), status: "ACCEPTED" },
        { id: "later", createdAt: new Date("2026-07-05T12:00:00Z"), status: "ACCEPTED" },
      ],
      edges: [{ id: "edge", createdAt: new Date("2026-07-06T12:00:00Z"), status: "REJECTED" }],
      actIds: ids,
      foundingAt: new Date("2026-05-22T00:00:01Z"),
      seamAccepted: new Set(["root", "later"]),
      cutCount: 4,
    })

    expect(cuts[0]).toMatchObject({ era: "founding", certainty: "reconstructed" })
    expect(acceptedAt(cuts[0], 0)).toBe(true)
    expect(acceptedAt(cuts[0], 1)).toBe(false)
    expect(cuts.at(-1)).toMatchObject({ era: "archive", block: 3, certainty: "sealed" })
    expect(acceptedAt(cuts.at(-1)!, 0)).toBe(true)
    expect(acceptedAt(cuts.at(-1)!, 1)).toBe(true)
    expect(acceptedAt(cuts.at(-1)!, 2)).toBe(false)
  })

  it("extracts only entry and edge targets from old supersession receipts", () => {
    expect(archivedSupersessionTarget("supersede:ENTRY:entry-1:abc")).toBe("entry-1")
    expect(archivedSupersessionTarget("supersede:EDGE:edge-1:def")).toBe("edge-1")
    expect(archivedSupersessionTarget("something-else")).toBeNull()
  })
})
