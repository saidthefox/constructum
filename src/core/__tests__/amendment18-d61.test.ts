import { describe, expect, it } from "vitest"
import { AMENDMENT_18, DAY, inForce, world } from "./a17world"
import { rep, judge, commit, reveal, stalledMarket } from "./a18world"

describe("Decision 61 (Law 18a) — a round after the first opens its reveal on fresh commitments only", () => {
  it("one re-commitment no longer opens the reveal against standing positions; the bar is met on this round's commitments", () => {
    const w = world(); inForce(w, 18)
    const { a, b, c, target, key } = stalledMarket(w)
    expect(w.sim.state.sealed![key].freshReveal).toBe(true) // the round opened under the amendment
    const d = judge(w)
    const lone = commit(w, d, target, "STRIKE", 4000)
    expect(lone.accepted, lone.reason).toBe(true)
    // before the amendment this one commitment met the bar with the three standing positions and revealed at once
    expect(w.sim.state.sealed![key].phase).toBe("COMMIT")
    expect(reveal(w, d, target, "STRIKE", 4000).reason).toContain("the reveal has not opened")
    expect(commit(w, a, target, "ADVANCE", 1500).accepted).toBe(true)
    expect(w.sim.state.sealed![key].phase).toBe("COMMIT")
    const bar = commit(w, b, target, "STRIKE", 1500)
    expect(bar.outcome!.notes.join()).toContain("the bar of 3 judges is met on this round's commitments")
    expect(w.sim.state.sealed![key].phase).toBe("REVEAL")
    const cBefore = rep(w, c)
    expect(reveal(w, d, target, "STRIKE", 4000).accepted).toBe(true)
    expect(reveal(w, a, target, "ADVANCE", 1500).accepted).toBe(true)
    const last = reveal(w, b, target, "STRIKE", 1500)
    // judged on every revealed stake: c's standing ADVANCE counted (and lost), b and d carry STRIKE
    expect(last.outcome!.notes.join()).toContain("quorum REJECTED on revealed stakes (round 2)")
    expect(w.sim.state.acts[target].status).toBe("REJECTED")
    expect(rep(w, c)).toBeLessThan(cBefore)
    expect(w.sim.state.sealed![key]).toBeUndefined()
  })

  it("a standing judge who has not re-committed within REVEAL_WINDOW_MS of the round's opening has passed, and the reveal opens", () => {
    const w = world(); inForce(w, 18)
    const { target, key } = stalledMarket(w)
    const d = judge(w)
    expect(commit(w, d, target, "STRIKE", 4000).accepted).toBe(true)
    expect(w.sim.state.sealed![key].phase).toBe("COMMIT")
    const opened = w.sim.state.sealed![key].phaseTs
    w.tick(DAY / 2)
    expect(w.sim.state.sealed![key].phase).toBe("COMMIT") // half the window: nobody has passed yet
    const t = w.tick(DAY / 2)
    expect(t.outcome!.notes.join()).toContain("every standing judge has re-committed or passed — the reveal opens")
    expect(w.sim.state.sealed![key]).toMatchObject({ phase: "REVEAL", round: 2 })
    expect(Date.parse(w.sim.state.sealed![key].phaseTs) - Date.parse(opened)).toBeGreaterThanOrEqual(DAY)
    const last = reveal(w, d, target, "STRIKE", 4000)
    expect(last.outcome!.notes.join()).toContain("quorum REJECTED on revealed stakes (round 2)")
    expect(w.sim.state.acts[target].status).toBe("REJECTED")
  })

  it("a judge who commits after every standing judge has passed opens the reveal with that commitment", () => {
    const w = world(); inForce(w, 18)
    const { target, key } = stalledMarket(w)
    const d = judge(w)
    const late = commit(w, d, target, "STRIKE", 4000, DAY)
    expect(late.outcome!.notes.join()).toContain("every standing judge has re-committed or passed — the reveal opens")
    expect(w.sim.state.sealed![key].phase).toBe("REVEAL")
  })

  it("a market open at activation finishes its current round as Law 18a read before, and takes the rule from its next", () => {
    const w = world(); inForce(w, 17)
    const { a, b, target, key } = stalledMarket(w) // round 2 opened under Amendment 17: no stamp
    w.activate("amendment-18", AMENDMENT_18)
    expect(w.sim.state.sealed![key].freshReveal).toBeUndefined()
    const d = judge(w)
    const lone = commit(w, d, target, "STRIKE", 1000)
    expect(lone.outcome!.notes.join()).toContain("the bar of 3 judges is met — the reveal opens") // the old opening rule
    expect(reveal(w, d, target, "STRIKE", 1000).accepted).toBe(true) // A 2500 : S 2500 — no crossing, round 3 opens
    expect(w.sim.state.sealed![key]).toMatchObject({ phase: "COMMIT", round: 3, freshReveal: true })
    expect(commit(w, a, target, "ADVANCE", 1500).accepted).toBe(true)
    expect(w.sim.state.sealed![key].phase).toBe("COMMIT") // round 3 opens its reveal on fresh commitments only
    expect(commit(w, b, target, "STRIKE", 1500).accepted).toBe(true)
    expect(w.sim.state.sealed![key].phase).toBe("COMMIT")
  })
})
