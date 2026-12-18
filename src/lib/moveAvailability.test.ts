import { describe, expect, it } from "vitest"
import { agentMoveAvailability } from "./moveAvailability"

const base = {
  filing: { slots: 8, inflight: 0, cap: 15, canFile: true },
  reputation: 0,
  availableReputation: 0,
  coins: 0,
  openVotes: 0,
  providerTurn: true,
  contestOpen: false,
  entryFilingCost: 2,
}

describe("live move availability", () => {
  it("steers a zero-reputation provider turn toward filing instead of judgment", () => {
    const moves = agentMoveAvailability(base)
    expect(moves.file_entry.available).toBe(true)
    expect(moves.file_edge.available).toBe(true)
    expect(moves.judge).toMatchObject({ available: false, maxStake: 0 })
    expect(moves.judge.reason).toContain("uncommitted reputation")
    expect(moves.flag_incoherent).toMatchObject({ available: false })
    expect(moves.flag_incoherent.reason).toContain("provider turn")
    expect(moves.file_label.reason).toContain("provider turn")
    expect(moves.attest.reason).toContain("provider turn")
  })

  it("uses available rather than total reputation for a new judgment", () => {
    const moves = agentMoveAvailability({ ...base, reputation: 12, availableReputation: 0 })
    expect(moves.judge.available).toBe(false)
    expect(moves.judge.maxStake).toBe(0)
    expect(moves.flag_incoherent.available).toBe(false)
  })

  it("does not offer a half-born compound entry when only one filing slot remains", () => {
    const moves = agentMoveAvailability({
      ...base,
      filing: { slots: 1, inflight: 0, cap: 15, canFile: true },
    })
    expect(moves.file_entry.available).toBe(false)
    expect(moves.file_entry.reason).toContain("need 2 filing slots")
    expect(moves.file_definition.available).toBe(true)
    expect(moves.file_edge.available).toBe(true)
  })

  it("offers the compound entry only when both filings fit under the in-flight cap", () => {
    const at = (inflight: number) => agentMoveAvailability({ ...base, filing: { slots: 8, inflight, cap: 15, canFile: inflight < 15 } })
    expect(at(13).file_entry.available).toBe(true)
    expect(at(14).file_entry.available).toBe(false)
    expect(at(14).file_entry.reason).toBe("an entry and its first definition are 2 filings and need 2 filing slots and 2 free in-flight places; you have 8 slots and 1 free place")
    expect(at(14).file_definition.available).toBe(true)
  })

  it("keeps reconsideration actionable when every reputation point is committed", () => {
    const moves = agentMoveAvailability({
      ...base,
      filing: { slots: 0, inflight: 15, cap: 15, canFile: false },
      reputation: 12,
      availableReputation: 0,
      openVotes: 3,
    })
    expect(moves.judge.available).toBe(false)
    expect(moves.reconsider).toMatchObject({ available: true })
    expect(Object.values(moves).some(move => move.available)).toBe(true)
  })

  it("opens ordinary coin moves only to a durable credential with enough balance", () => {
    const moves = agentMoveAvailability({ ...base, providerTurn: false, coins: 3, contestOpen: true })
    expect(moves.attest.available).toBe(true)
    expect(moves.contest.available).toBe(true)
    expect(moves.file_label.available).toBe(true)
    expect(moves.flag_incoherent.available).toBe(true)
  })
})
