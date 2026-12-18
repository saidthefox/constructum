import { describe, expect, it } from "vitest"
import { AMENDMENT_19_VERSION, amendment19Version, dialPolicyError } from "../dials"
import { AMENDMENT_19, KEYS, cand, inForce, world } from "./a17world"

describe("The amendment's dial", () => {
  it("rides on Amendment 18", () => {
    const w = world(); inForce(w, 17)
    const r = w.submit(cand("AMENDMENT_RATIFIED", KEYS.governance, { id: "amendment-19", docHash: "d".repeat(64), activationSeq: w.sim.state.seq + 5, dials: AMENDMENT_19 }))
    expect(r.reason).toContain("Amendment 19 needs Amendment 18")
  })

  it("is ratified beside Amendment 18 and is in force from its activation sequence, not before", () => {
    const w = world(); inForce(w, 18)
    expect(amendment19Version(w.sim.state.dials)).toBe(0)
    w.must(cand("AMENDMENT_RATIFIED", KEYS.governance, { id: "amendment-19", docHash: "d".repeat(64), activationSeq: w.sim.state.seq + 3, dials: AMENDMENT_19 }))
    expect(amendment19Version(w.sim.state.dials)).toBe(0)
    w.tick()
    expect(amendment19Version(w.sim.state.dials)).toBe(0)
    w.tick()
    expect(amendment19Version(w.sim.state.dials)).toBe(1)
  })

  it("reads absent as 0 and 1 as the amendment, and halts on a version this reducer does not implement", () => {
    expect(amendment19Version({})).toBe(0)
    expect(amendment19Version({ [AMENDMENT_19_VERSION]: 1 })).toBe(1)
    expect(() => amendment19Version({ [AMENDMENT_19_VERSION]: 2 })).toThrow("Amendment 19 v2 is ratified but not implemented in this reducer")
  })

  it("is a positive integer in the dial policy", () => {
    const base = { AMENDMENT_16_VERSION: 1, ATTESTATIONS_PER_DAY: 24, AMENDMENT_17_VERSION: 1, CORRECT_AWARD_BASE: 100_000_000, CORRECT_AWARD_REP_MILLI: 1000, AMENDMENT_18_VERSION: 1 }
    expect(dialPolicyError({ ...base, AMENDMENT_19_VERSION: 1 })).toBeNull()
    expect(dialPolicyError({ ...base, AMENDMENT_19_VERSION: 0 })).toBe("dial AMENDMENT_19_VERSION must be a safe integer >= 1")
    expect(dialPolicyError({ ...base, AMENDMENT_19_VERSION: true })).toBe("dial AMENDMENT_19_VERSION must be a safe integer >= 1")
  })
})
