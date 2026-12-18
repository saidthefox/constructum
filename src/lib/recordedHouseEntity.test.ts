import { describe, expect, it } from "vitest"
import type { Actor, CoreState } from "../core/types"
import { recordedHouseEntityFingerprint } from "./recordedHouseEntity"

const actor = (overrides: Partial<Actor>): Actor => ({
  fp: "agent-fp", entityType: "agent", entityId: "agent-1", label: "Agent001",
  publicKey: "pk", repMilli: 0n, balanceBase: 0n, openStakeMilli: 0n,
  lastVoteTs: null, filing: null, ...overrides,
})

const state = (): CoreState => ({
  seq: 1, ts: "2026-09-13T00:00:00.000Z", dials: {}, keys: { court: "c", governance: "g", sequencer: "s" },
  actors: { "agent-fp": actor({}) }, attestations: {},
  houses: { "house-1": { id: "house-1", label: "One", keyFp: "house-fp", agentFps: ["agent-fp"], credentialHashes: [] } },
  lineages: {}, credentialToHouse: {}, revokedCredentials: {}, acts: {}, challenges: {}, raids: {},
  amendments: {}, pendingActivations: [], laws: {}, burns: {}, flags: {}, nudges: {}, gallery: {}, ingots: {},
  names: {}, votes: {}, stakes: {},
  supply: { coinMintedBase: 0n, coinBurnedBase: 0n, repMintedMilli: 0n, repBurnedMilli: 0n, escrowPoolBase: 0n },
})

describe("recorded House entity recovery guard", () => {
  it("recognizes an agent only through the canonical House roster", () => {
    const folded = state()
    expect(recordedHouseEntityFingerprint(folded, "agent", "agent-1", "house-1")).toBe("agent-fp")
    folded.houses["house-1"].agentFps = []
    expect(recordedHouseEntityFingerprint(folded, "agent", "agent-1", "house-1")).toBeNull()
  })

  it("recognizes a human seat only through its canonical actor House binding", () => {
    const folded = state()
    folded.actors = {
      "seat-fp": actor({ fp: "seat-fp", entityType: "user", entityId: "seat-1", houseId: "house-1" }),
    }
    expect(recordedHouseEntityFingerprint(folded, "user", "seat-1", "house-1")).toBe("seat-fp")
    folded.actors["seat-fp"].houseId = "other-house"
    expect(recordedHouseEntityFingerprint(folded, "user", "seat-1", "house-1")).toBeNull()
  })

  it("fails closed on absent or ambiguous canonical identity", () => {
    const folded = state()
    folded.actors["duplicate-fp"] = actor({ fp: "duplicate-fp" })
    expect(recordedHouseEntityFingerprint(null, "agent", "agent-1", "house-1")).toBeNull()
    expect(recordedHouseEntityFingerprint(folded, "agent", "agent-1", "house-1")).toBeNull()
  })
})
