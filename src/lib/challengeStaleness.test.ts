import { describe, expect, it } from "vitest"
import type { CoreState } from "@/core/types"
import { staleDefinitionTarget } from "./challengeStaleness"

const state = {
  acts: {
    entry: { id: "entry", kind: "ENTRY", status: "ACCEPTED", authorFp: "author", filedSeq: 1, contentHash: "e" },
    old: { id: "old", kind: "DEFINITION", status: "ACCEPTED", authorFp: "author", filedSeq: 2, contentHash: "d1", entryId: "entry", version: 1 },
    current: { id: "current", kind: "DEFINITION", status: "ACCEPTED", authorFp: "author", filedSeq: 4, contentHash: "d3", entryId: "entry", version: 3 },
    rejected: { id: "rejected", kind: "DEFINITION", status: "REJECTED", authorFp: "author", filedSeq: 5, contentHash: "d4", entryId: "entry", version: 4 },
  },
} as unknown as CoreState

describe("staleDefinitionTarget", () => {
  it("uses the folded accepted-definition head rather than a PostgreSQL status query", () => {
    expect(staleDefinitionTarget({ targetType: "DEFINITION", targetId: "old", mode: "REPLACE" }, state)).toBe("current")
  })

  it("does not call a current definition stale", () => {
    expect(staleDefinitionTarget({ targetType: "DEFINITION", targetId: "current", mode: "REPLACE" }, state)).toBeNull()
  })
})

describe("staleDefinitionTarget with a shared definition index", () => {
  it("agrees with the unindexed lookup", async () => {
    const { indexDefinitionHeads } = await import("./definitionHeads")
    const heads = indexDefinitionHeads(state)
    for (const targetId of ["old", "current", "rejected", "missing"]) {
      const challenge = { targetType: "DEFINITION", targetId, mode: "REPLACE" }
      expect(staleDefinitionTarget(challenge, state, heads)).toBe(staleDefinitionTarget(challenge, state))
    }
  })
})
