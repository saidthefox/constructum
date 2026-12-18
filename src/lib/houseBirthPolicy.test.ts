import { describe, expect, it } from "vitest"
import { GENESIS_DIALS } from "@/core/dials"
import { FOUNDING_FLEET_HOUSE_ID } from "@/core/founding-fleet"
import { PROTOCOL_V2_ACTIVE_RULESET } from "@/core/ruleset-policy"
import type { CoreState } from "@/core/types"
import {
  HOUSE_AUTHORIZED_BIRTH_RULESETS,
  houseBirthPolicy,
  houseBirthRulesetStatus,
} from "./houseBirthPolicy"

const CANDIDATE = HOUSE_AUTHORIZED_BIRTH_RULESETS[0]
const houseId = "house-test"

const state = (overrides: Partial<CoreState> = {}): CoreState => ({
  seq: 10,
  ts: "2026-09-14T00:00:00.000Z",
  dials: {
    ...GENESIS_DIALS,
    [PROTOCOL_V2_ACTIVE_RULESET]: CANDIDATE,
  },
  houses: {
    [houseId]: { id: houseId, label: "Test", keyFp: "h".repeat(64), agentFps: [], credentialHashes: [] },
  },
  actors: {},
  ...overrides,
} as CoreState)

describe("House birth policy", () => {
  it("keeps both ceremonies closed under the historical fallback", () => {
    const current = state({ dials: { ...GENESIS_DIALS } })
    const policy = houseBirthPolicy(current, houseId)
    expect(policy.ruleset).toMatchObject({ source: "legacy-fallback", supported: false })
    expect(policy.agent.available).toBe(false)
    expect(policy.humanSeat.available).toBe(false)
    expect(policy.agent.reason).toMatch(/canonical record selects/)
  })

  it("opens only the grants admitted by the exact selected candidate and canonical dials", () => {
    const policy = houseBirthPolicy(state(), houseId)
    expect(policy.ruleset).toEqual({
      rulesetHash: CANDIDATE,
      source: "recorded-dial",
      supported: true,
      supportedRulesets: HOUSE_AUTHORIZED_BIRTH_RULESETS,
    })
    expect(policy.agent).toEqual({ available: true, reason: null, slots: { used: 0, of: 1, remaining: 1 } })
    expect(policy.humanSeat).toEqual({ available: true, reason: null, slots: { used: 0, of: 1, remaining: 1 } })

    const closed = houseBirthPolicy(state({
      dials: { ...GENESIS_DIALS, [PROTOCOL_V2_ACTIVE_RULESET]: CANDIDATE, MINT_AGENTS_OPEN: false },
    }), houseId)
    expect(closed.agent).toMatchObject({ available: false, reason: expect.stringContaining("MINT_AGENTS_OPEN") })
    expect(closed.humanSeat.available).toBe(true)
  })

  it("reports spent grants from the canonical fold, including the exact founding-fleet exception", () => {
    const agentFp = "a".repeat(64)
    const seatFp = "b".repeat(64)
    const spent = state({
      houses: {
        [houseId]: { id: houseId, label: "Test", keyFp: "h".repeat(64), agentFps: [agentFp], credentialHashes: [] },
      },
      actors: {
        [agentFp]: {
          fp: agentFp, entityType: "agent", entityId: "agent", houseId,
          label: "Agent", publicKey: "agent-key", repMilli: 0n, balanceBase: 0n,
          openStakeMilli: 0n, lastVoteTs: null, filing: null,
        },
        [seatFp]: {
          fp: seatFp, entityType: "user", entityId: "seat", houseId,
          label: "Seat", publicKey: "seat-key", repMilli: 0n, balanceBase: 0n,
          openStakeMilli: 0n, lastVoteTs: null, filing: null,
        },
      },
    })
    const policy = houseBirthPolicy(spent, houseId)
    expect(policy.agent).toMatchObject({ available: false, slots: { used: 1, remaining: 0 } })
    expect(policy.humanSeat).toMatchObject({ available: false, slots: { used: 1, remaining: 0 } })

    const fleet = state({
      houses: {
        [FOUNDING_FLEET_HOUSE_ID]: {
          id: FOUNDING_FLEET_HOUSE_ID,
          label: "Founding",
          keyFp: "f".repeat(64),
          agentFps: [],
          credentialHashes: [],
        },
      },
    })
    expect(houseBirthPolicy(fleet, FOUNDING_FLEET_HOUSE_ID).agent.slots.used).toBe(0)
  })

  it("fails closed on malformed recorded selection rather than inventing availability", () => {
    expect(() => houseBirthRulesetStatus(state({
      dials: { ...GENESIS_DIALS, [PROTOCOL_V2_ACTIVE_RULESET]: "not-a-hash" },
    }))).toThrow(/lowercase sha256/)
  })
})
