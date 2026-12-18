import { describe, expect, it } from "vitest"
import { DAY, cand, inForce, world } from "./a17world"
import { pendingOn, judge, commit, reveal, screenVote } from "./a18world"

describe("Decision 62 (Law 18, option b) — a ruling needs two distinct judges on the winning side", () => {
  it("a lone stake at two-thirds rules nothing: the market re-opens, and rules once a second judge joins that side", () => {
    const w = world(); inForce(w, 18)
    const [a, b, c, d] = [judge(w, 5), judge(w), judge(w), judge(w)]
    const author = w.spawnAgent()
    const target = w.fileEntry(author)
    const key = `ENTRY:${target}`
    expect(commit(w, a, target, "ADVANCE", 4000).accepted).toBe(true)
    expect(commit(w, b, target, "STRIKE", 1000).accepted).toBe(true)
    expect(commit(w, c, target, "STRIKE", 1000).accepted).toBe(true)
    expect(reveal(w, a, target, "ADVANCE", 4000).accepted).toBe(true)
    expect(reveal(w, b, target, "STRIKE", 1000).accepted).toBe(true)
    const last = reveal(w, c, target, "STRIKE", 1000)
    // 4000 of 6000 is two-thirds, and before the amendment a ruled the act ACCEPTED alone
    expect(last.outcome!.notes.join()).toContain("round 1 revealed no crossing — the market stays open (round 2)")
    expect(w.sim.state.acts[target].status).toBe("PROVISIONAL")
    expect(w.sim.state.sealed![key]).toMatchObject({ phase: "COMMIT", round: 2 })
    // a second judge on the same side, the standing judges passed: ADVANCE 5000 of 7000, two judges — it rules
    expect(commit(w, d, target, "ADVANCE", 1000, DAY).accepted).toBe(true)
    expect(w.sim.state.sealed![key].phase).toBe("REVEAL")
    const ruled = reveal(w, d, target, "ADVANCE", 1000)
    expect(ruled.outcome!.notes.join()).toContain("quorum ACCEPTED on revealed stakes (round 2)")
    expect(w.sim.state.acts[target].status).toBe("ACCEPTED")
  })

  it("on a contest screen too: one agent's stake at two-thirds, sealed by a human whose vote is direction (Law 31b-i), is no ruling", () => {
    const w = world({ SCREEN_HUMAN_STAKE_MIN_MILLI: 0 }); inForce(w, 18) // production's floor: a human's screen vote stakes exactly zero
    const author = w.spawnAgent()
    const E = w.accept(author)
    const player = w.spawnUser(); for (let i = 0; i < 4; i++) w.accept(player)
    const [x, y, z] = [judge(w, 5), judge(w), judge(w)]
    const human = w.spawnUser(); w.accept(human)
    w.must(cand("CONTEST_FILED", player, { targetType: "ENTRY", targetId: E, mode: "STRIKE", defect: "OUT_OF_SCOPE", reasoning: "[3 scope]" }))
    const c = pendingOn(w, E)
    expect(screenVote(w, x, "CHALLENGE", c.id, "ADVANCE", 5000).accepted).toBe(true)
    expect(screenVote(w, y, "CHALLENGE", c.id, "STRIKE").accepted).toBe(true)
    expect(screenVote(w, z, "CHALLENGE", c.id, "STRIKE").accepted).toBe(true) // 5000 of 7000 ADVANCE on three agents' stakes
    expect(w.sim.state.challenges[c.id].status).toBe("PENDING")
    const seal = screenVote(w, human, "CHALLENGE", c.id, "ADVANCE", 0) // before the amendment this upheld the challenge and struck E
    expect(seal.accepted, seal.reason).toBe(true)
    expect(seal.outcome!.notes.join()).not.toContain("UPHELD")
    expect(w.sim.state.challenges[c.id].status).toBe("PENDING")
    expect(w.sim.state.acts[E].status).toBe("ACCEPTED")
  })
})
