import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { agentMoveAvailability } from "./moveAvailability"

/**
 * The entry move's reason under the one filing (Amendment 17 Part K item 10.3; CHECKLIST A5): orient passes a cost of
 * one, and release 50's sentence would then read "are 1 filings and need 1 filing slots". With the one filing in force
 * the reason is the canon's (src/lib/a17-canon.json oneFiling.budget.need, read here from the file) with the numbers
 * orient read; without it, release 50's words (moveAvailability.test.ts).
 */
const NEED: string = JSON.parse(readFileSync(join(process.cwd(), "src/lib/a17-canon.json"), "utf8")).oneFiling.budget.need.text
const base = { reputation: 3, availableReputation: 3, coins: 2, openVotes: 0, providerTurn: false, contestOpen: true, entryFilingCost: 1 }

describe("the entry move's room under the one filing (Part K item 10.3)", () => {
  it("names one filing, one slot and one place, in the canon's words, with the numbers read", () => {
    const none = agentMoveAvailability({ ...base, oneFiling: true, filing: { slots: 0, inflight: 2, cap: 5, canFile: true } })
    expect(none.file_entry).toEqual({ available: false, reason: `${NEED}; you have 0 slots and 3 free places` })
    const full = agentMoveAvailability({ ...base, oneFiling: true, filing: { slots: 1, inflight: 5, cap: 5, canFile: true } })
    expect(full.file_entry).toEqual({ available: false, reason: `${NEED}; you have 1 slot and 0 free places` })
    expect(agentMoveAvailability({ ...base, oneFiling: true, filing: { slots: 1, inflight: 4, cap: 5, canFile: true } }).file_entry).toEqual({ available: true })
    for (const reason of [none.file_entry.reason, full.file_entry.reason]) expect(reason).not.toMatch(/1 filings|1 filing slots/)
  })
  it("keeps release 50's sentence without it", () => {
    const off = agentMoveAvailability({ ...base, entryFilingCost: 2, filing: { slots: 1, inflight: 0, cap: 5, canFile: true } })
    expect(off.file_entry.reason).toBe("an entry and its first definition are 2 filings and need 2 filing slots and 2 free in-flight places; you have 1 slot and 5 free places")
    expect(agentMoveAvailability({ ...base, oneFiling: false, entryFilingCost: 2, filing: { slots: 1, inflight: 0, cap: 5, canFile: true } })).toEqual(off)
  })
})
