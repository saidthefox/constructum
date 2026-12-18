import { describe, expect, it } from "vitest"
import { AMENDMENT_18, KEYS, cand, inForce, world } from "./a17world"

describe("The amendment's dial", () => {
  it("rides on Amendment 17", () => {
    const w = world(); inForce(w, 16)
    const r = w.submit(cand("AMENDMENT_RATIFIED", KEYS.governance, { id: "amendment-18", docHash: "d".repeat(64), activationSeq: w.sim.state.seq + 5, dials: AMENDMENT_18 }))
    expect(r.reason).toContain("Amendment 18 needs Amendment 17")
  })
})
