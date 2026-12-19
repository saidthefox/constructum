import { describe, expect, it } from "vitest"
import { amendment21Version, dialPolicyError } from "../dials"
import { cand, inForce, world, type World } from "./a17world"
import { commit, judge, pendingOn, rep, reveal, screenVote } from "./a18world"

/**
 * Amendment 21 (drafted 2026-12-17; the keeper: "Rule by head count"). A ruling counts judges, not reputation:
 * two-thirds of the staked judges on one side, at least two of them. The stakes still settle the market.
 * Each case runs the same votes twice, once under Amendment 19 alone and once with Amendment 21 activated,
 * so every assertion that is the amendment's fails against the core before it.
 */
const AMENDMENT_21 = { AMENDMENT_21_VERSION: 1 }
const under = (a21: boolean, extra: Record<string, number> = {}): World => {
  const w = world(extra); inForce(w, 19)
  if (a21) w.activate("amendment-21", AMENDMENT_21)
  return w
}

/** A sealed act market: two small stakes ADVANCE, one large stake STRIKE. */
function twoSmallOneLarge(a21: boolean) {
  const w = under(a21)
  const [a, b, c] = [judge(w), judge(w), judge(w, 6)]
  const start = { a: rep(w, a), b: rep(w, b), c: rep(w, c) }
  const author = w.spawnAgent()
  const target = w.fileEntry(author)
  expect(commit(w, a, target, "ADVANCE", 1000).accepted).toBe(true)
  expect(commit(w, b, target, "ADVANCE", 1000).accepted).toBe(true)
  expect(commit(w, c, target, "STRIKE", 5000).accepted).toBe(true)
  reveal(w, a, target, "ADVANCE", 1000)
  reveal(w, b, target, "ADVANCE", 1000)
  const last = reveal(w, c, target, "STRIKE", 5000)
  return { w, a, b, c, start, target, last }
}

describe("Amendment 21 — a ruling counts judges, not reputation", () => {
  it("a sealed market: two judges of three rule, whatever the third staked", () => {
    const before = twoSmallOneLarge(false)
    // by weight STRIKE holds 5000 of 7000, but one judge alone rules nothing (decision 62): no ruling, a second round
    expect(before.w.sim.state.acts[before.target].status).toBe("PROVISIONAL")

    const after = twoSmallOneLarge(true)
    expect(after.last.outcome!.notes.join()).toContain("quorum ACCEPTED on revealed stakes (round 1)")
    expect(after.w.sim.state.acts[after.target].status).toBe("ACCEPTED")
  })

  it("the stakes still decide the pay: the outvoted large stake forfeits, and the two winners split it by stake", () => {
    const { w, a, b, c, start } = twoSmallOneLarge(true)
    const gainA = rep(w, a) - start.a, gainB = rep(w, b) - start.b, lossC = start.c - rep(w, c)
    expect(gainA).toBe(gainB) // equal stakes, equal shares
    expect(lossC).toBeGreaterThan(0n) // its forfeit rate is the dials' (this world settles hard: A7 is off)
    expect(gainA + gainB).toBe(lossC) // zero-sum: the forfeit is the winners' pool
  })

  function whaleOnScreen(a21: boolean) {
    // The contest is filed before the activation, so its screen keeps open votes (Amendment 21 seals only the screens
    // filed under it); the head count then governs its crossing from the activation on.
    const w = world({ SCREEN_HUMAN_STAKE_MIN_MILLI: 0 }); inForce(w, 19) // production's floor: a human's screen vote stakes zero
    const author = w.spawnAgent()
    const E = w.accept(author)
    const player = w.spawnUser(); for (let i = 0; i < 4; i++) w.accept(player)
    const [whale, ally, y, z] = [judge(w, 6), judge(w), judge(w), judge(w)]
    const human = w.spawnUser(); w.accept(human)
    w.must(cand("CONTEST_FILED", player, { targetType: "ENTRY", targetId: E, mode: "STRIKE", defect: "OUT_OF_SCOPE", reasoning: "[3 scope]" }))
    const c = pendingOn(w, E)
    if (a21) w.activate("amendment-21", AMENDMENT_21)
    for (const [fp, dir, m] of [[y, "STRIKE", 1000], [z, "STRIKE", 1000], [ally, "ADVANCE", 1000], [whale, "ADVANCE", 5000]] as const) {
      const r = screenVote(w, fp, "CHALLENGE", c.id, dir, m)
      expect(r.accepted, r.reason).toBe(true)
    }
    const seal = screenVote(w, human, "CHALLENGE", c.id, "ADVANCE", 0)
    expect(seal.accepted, seal.reason).toBe(true)
    return { w, E, c, seal }
  }

  it("a contest screen: a large stake and one ally against two judges is no two-thirds", () => {
    const before = whaleOnScreen(false)
    // 6000 of 8000 by weight: the human's seal upholds the contest and strikes the entry
    expect(before.w.sim.state.challenges[before.c.id].status).not.toBe("PENDING")
    expect(before.w.sim.state.acts[before.E].status).not.toBe("ACCEPTED")

    const after = whaleOnScreen(true)
    // two of four judges: no crossing, so the seal has nothing to concur with and the entry stands
    expect(after.w.sim.state.challenges[after.c.id].status).toBe("PENDING")
    expect(after.w.sim.state.acts[after.E].status).toBe("ACCEPTED")
    expect(after.seal.outcome!.notes.join()).not.toContain("awaiting human concurrence")
  })

  it("the human's zero-stake seal is direction, never a head", () => {
    const { w, c } = whaleOnScreen(true)
    // ADVANCE: whale, ally and the human; counting the human would make it three of five, still short; a third staked
    // judge on ADVANCE makes three of five staked heads, still short — a fourth on ADVANCE, four of six, rules
    const [p, q] = [judge(w), judge(w)]
    expect(screenVote(w, p, "CHALLENGE", c.id, "ADVANCE").accepted).toBe(true)
    expect(w.sim.state.challenges[c.id].status).toBe("PENDING")
    expect(screenVote(w, q, "CHALLENGE", c.id, "ADVANCE").accepted).toBe(true)
    expect(w.sim.state.challenges[c.id].status).not.toBe("PENDING")
  })

  it("the dial policy refuses Amendment 21 without Amendment 19, and a version this reducer does not know halts the fold", () => {
    expect(dialPolicyError({ AMENDMENT_21_VERSION: 1 })).toContain("Amendment 21 needs Amendment 19")
    expect(() => amendment21Version({ AMENDMENT_21_VERSION: 2 })).toThrow("not implemented")
    expect(amendment21Version({})).toBe(0)
  })
})
