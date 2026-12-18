import { describe, expect, it } from "vitest"
import type { CoreState } from "@/core/types"
import { contestReference } from "../contestResult"

const screens = (
  challenges: Record<string, unknown> = {},
  raids: Record<string, unknown> = {},
) => ({ challenges, raids }) as Pick<CoreState, "challenges" | "raids">

describe("contestReference", () => {
  it("keeps the v1 reducer-note response", () => {
    expect(contestReference(null, "d1", ["challenge opened challenge:DEFINITION:d1:12"]))
      .toEqual({ kind: "CHALLENGE", id: "challenge:DEFINITION:d1:12" })
  })

  it("resolves a v2 challenge from the post-command fold when notes are absent", () => {
    const id = "challenge:DEFINITION:d1:12"
    const state = screens({
      [id]: { id, targetType: "DEFINITION", targetId: "d1", status: "PENDING" },
    })
    expect(contestReference(state, "d1", [])).toEqual({ kind: "CHALLENGE", id })
  })

  it("resolves an existing live raid joined by a v2 contest", () => {
    const state = screens({}, {
      "raid:ENTRY:e1:9": { id: "raid:ENTRY:e1:9", targetType: "ENTRY", targetId: "e1", status: "COALITION" },
    })
    expect(contestReference(state, "e1", [])).toEqual({ kind: "RAID", id: "raid:ENTRY:e1:9" })
  })

  it("does not return resolved screens", () => {
    const id = "challenge:DEFINITION:d1:12"
    const state = screens({ [id]: { id, targetType: "DEFINITION", targetId: "d1", status: "REJECTED" } })
    expect(contestReference(state, "d1", [])).toBeNull()
  })
})
