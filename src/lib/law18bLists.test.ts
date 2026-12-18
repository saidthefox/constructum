import { describe, expect, it } from "vitest"
import type { Challenge } from "@/core/types"
import { PART_HOW_A17 } from "./contestHowTo"
import { screenJudgedOn } from "./law18bLists"

/**
 * Which of Law 18b's lists a contest screen tests (the canon's law18b.whichList): a REPLACE successor's, a correction's
 * part item, a STRIKE's target. A REPLACE of an entry by { existingEntryId } drafts no successor: the entry it names
 * already stands, so the screen tests the target on item 4, the duplicate it alleges (as the how-to names it), never a
 * filing of all seven.
 */
type Screen = Pick<Challenge, "targetType" | "mode" | "correction" | "replacementSpec">
const screen = (over: Partial<Screen>): Screen => ({ targetType: "ENTRY", mode: "STRIKE", ...over })

describe("screenJudgedOn", () => {
  it("a REPLACE of an entry by a drafted successor: the filing list, all seven", () => {
    const drafted = screen({ mode: "REPLACE", replacementSpec: { canonicalName: "n", scopeJustification: "s", definitionBody: "b" } })
    expect(screenJudgedOn(drafted)).toEqual({ list: "18b-i", listItems: [1, 2, 3, 4, 5, 6, 7] })
  })
  it("a REPLACE of an entry by { existingEntryId }: the target's list, item 4, as the how-to names it", () => {
    const existing = screen({ mode: "REPLACE", replacementSpec: { existingEntryId: "entry-standing" } })
    expect(screenJudgedOn(existing)).toEqual({ list: "18b-i", listItems: [4] })
    expect(PART_HOW_A17.name).toContain("REPLACE with { existingEntryId } (SUPERSEDED_BY, [4 duplicate])")
    expect(screenJudgedOn(screen({ mode: "STRIKE" }))).toEqual({ list: "18b-i" })
    // a blank id is no existing entry, as the core reads it (core/ladder.ts replaceSpecError)
    const blank = screen({ mode: "REPLACE", replacementSpec: { existingEntryId: " ", canonicalName: "n", scopeJustification: "s", definitionBody: "b" } })
    expect(screenJudgedOn(blank)).toEqual({ list: "18b-i", listItems: [1, 2, 3, 4, 5, 6, 7] })
  })
  it("a REPLACE of a definition: items 5 to 7; a correction: its part's item; an edge: its own list", () => {
    expect(screenJudgedOn(screen({ targetType: "DEFINITION", mode: "REPLACE", replacementSpec: { body: "b" } }))).toEqual({ list: "18b-i", listItems: [5, 6, 7] })
    expect(screenJudgedOn(screen({ mode: "CORRECT", correction: { part: "referent", value: "WORD" } } as Partial<Screen>))).toEqual({ list: "18b-i", listItems: [2] })
    expect(screenJudgedOn(screen({ targetType: "EDGE", mode: "REPLACE", replacementSpec: { fromEntryId: "a", toEntryId: "b", edgeType: "SERVES" } }))).toEqual({ list: "18b-ii" })
  })
})
