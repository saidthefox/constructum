import { describe, expect, it } from "vitest"
import { validate } from "../reducer"
import { AMENDMENT_18, COIN, KEYS, cand, coinsConserved, inForce, world, type World } from "./a17world"
import { id, pendingOn, liveRaidOn, rep, bal, open, judge, screenVote } from "./a18world"

describe("Decision 60 (Law 30) — a contest voids when its target stops standing by any path", () => {
  /** An author's entries A, B, C and an accepted leap A INSTANCE_OF C; a rich user to contest with. */
  function leapRealm(w: World) {
    const author = w.spawnAgent()
    const player = w.spawnUser()
    for (let i = 0; i < 6; i++) w.accept(player)
    const [A, B, C] = [w.accept(author), w.accept(author), w.accept(author)]
    const leap = id(w.edge(author, A, C, "INSTANCE_OF"))
    w.courtRule(leap, "ACCEPTED")
    return { author, player, A, B, C, leap, awarded: w.sim.state.acts[leap].awardedRepMilli! }
  }
  /** The ladder A→B→C completed by the author: the leap becomes derivable and Law 11e eats it (award kept, no penalty). */
  const eat = (w: World, author: string, A: string, B: string, C: string) => {
    const ab = id(w.edge(author, A, B, "INSTANCE_OF"))
    w.courtRule(ab, "ACCEPTED")
    const bc = id(w.edge(author, B, C, "INSTANCE_OF"))
    const r = w.courtRule(bc, "ACCEPTED")
    return { r, rungs: w.sim.state.acts[ab].awardedRepMilli! + w.sim.state.acts[bc].awardedRepMilli! }
  }

  it("a challenge filed under the amendment on a leap Law 11e eats concludes VOID in the eating: burn refunded, judge refunded, no clawback, no award", () => {
    const w = world(); inForce(w, 18)
    const { author, player, A, B, C, leap, awarded } = leapRealm(w)
    const j = judge(w)
    const coins = bal(w, player)
    w.must(cand("CONTEST_FILED", player, { targetType: "EDGE", targetId: leap, mode: "STRIKE", defect: "MISCLASSIFICATION", reasoning: "[11 ladder]" }))
    const c = pendingOn(w, leap)
    expect(c).toMatchObject({ voidsWithTarget: true, voidsOnAnyFall: true })
    expect(bal(w, player)).toBe(coins - 2n * COIN)
    expect(screenVote(w, j, "CHALLENGE", c.id, "ADVANCE").accepted).toBe(true)
    const repBefore = { author: rep(w, author), j: rep(w, j), player: rep(w, player) }
    const { r, rungs } = eat(w, author, A, B, C)
    expect(w.sim.state.acts[leap]).toMatchObject({ status: "REJECTED", orphaned: true })
    expect(r.outcome!.notes.join("\n")).toContain(`challenge ${c.id} VOID — its target EDGE ${leap} was subsumed (Law 11e) (Law 30; Amendment 18), filing stake refunded; market refunded`)
    expect(w.sim.state.challenges[c.id].status).toBe("VOID")
    expect(bal(w, player)).toBe(coins)
    expect(open(w, j)).toBe(0n)
    // the author keeps the leap's award (paid the two rungs, clawed back nothing); the judge and the challenger are whole
    expect([rep(w, author), rep(w, j), rep(w, player)]).toEqual([repBefore.author + rungs, repBefore.j, repBefore.player])
    expect(awarded > 0n).toBe(true)
    expect(w.submit(cand("COURT_RULING", KEYS.court, { targetType: "CHALLENGE", targetId: c.id, ruling: "ACCEPTED" })).reason).toBe("already resolved: VOID")
    expect(coinsConserved(w.sim.state)).toBe(true)
  })

  it("a challenge filed before the amendment runs on when its target is eaten after activation, but the court does not uphold it and no vote lands", () => {
    const w = world(); inForce(w, 17)
    const { author, player, A, B, C, leap, awarded } = leapRealm(w)
    const j = judge(w)
    w.must(cand("CONTEST_FILED", player, { targetType: "EDGE", targetId: leap, mode: "STRIKE", defect: "MISCLASSIFICATION", reasoning: "[11 ladder]" }))
    const c = pendingOn(w, leap)
    expect(c.voidsOnAnyFall).toBeUndefined()
    w.activate("amendment-18", AMENDMENT_18)
    eat(w, author, A, B, C)
    expect(w.sim.state.acts[leap]).toMatchObject({ status: "REJECTED", orphaned: true })
    expect(w.sim.state.challenges[c.id].status).toBe("PENDING") // the rule it was filed under: Part P rider 1 does not reach the eating
    const repBefore = rep(w, author)
    const coinsBefore = bal(w, player)
    // before the amendment the court could uphold this and strike the dead leap again, clawing back the kept award
    const ruling = cand("COURT_RULING", KEYS.court, { targetType: "CHALLENGE", targetId: c.id, ruling: "ACCEPTED" })
    expect(validate(w.sim.state, { ...ruling, ts: w.sim.state.ts })).toBe("the contest its target no longer stands (REJECTED) — the court does not uphold it (Law 30; Amendment 18)")
    expect(w.submit(ruling).accepted).toBe(false)
    expect(screenVote(w, j, "CHALLENGE", c.id, "ADVANCE").reason).toContain("its target no longer stands (REJECTED) — nothing is left to judge (Law 30; Amendment 18)")
    expect(rep(w, author)).toBe(repBefore)
    expect(bal(w, player)).toBe(coinsBefore)
    expect(awarded > 0n).toBe(true)
    // the court may still dismiss it
    expect(w.submit(cand("COURT_RULING", KEYS.court, { targetType: "CHALLENGE", targetId: c.id, ruling: "REJECTED" })).accepted).toBe(true)
    expect(w.sim.state.challenges[c.id].status).toBe("REJECTED")
  })

  it("a raid opened under the amendment on a leap that is eaten concludes VOID in the eating; the court does not strike a fallen target again", () => {
    const w = world(); inForce(w, 18)
    const { author, player, A, B, C, leap } = leapRealm(w)
    const attester = w.spawnUser(); for (let i = 0; i < 4; i++) w.accept(attester)
    w.must(cand("STAKE_PLACED", attester, { targetType: "EDGE", targetId: leap, side: "ATTEST", amountBase: COIN.toString() }))
    const coins = bal(w, player)
    w.must(cand("CONTEST_FILED", player, { targetType: "EDGE", targetId: leap, mode: "STRIKE", defect: "MISCLASSIFICATION", reasoning: "[11 ladder]", coinsBase: COIN.toString() }))
    const raid = liveRaidOn(w, leap)
    expect(raid).toMatchObject({ status: "SCREEN", voidsWithTarget: true, voidsOnAnyFall: true, refundsRaiders: true })
    const { r } = eat(w, author, A, B, C)
    expect(r.outcome!.notes.join("\n")).toContain(`raid ${raid.id} VOID — its target EDGE ${leap} was subsumed (Law 11e) (Law 30; Amendment 18)`)
    expect(w.sim.state.raids[raid.id].status).toBe("VOID")
    expect(bal(w, player)).toBe(coins) // the raider's coin back with the fall's own refund
    expect(w.submit(cand("COURT_RULING", KEYS.court, { targetType: "RAID", targetId: raid.id, ruling: "STRUCK" })).reason).toBe("raid already finished: VOID")
    expect(coinsConserved(w.sim.state)).toBe(true)
  })

  it("the court's door for a raid: STRUCK is refused on a fallen target under the amendment", () => {
    const w = world(); inForce(w, 17)
    const { author, player, A, B, C, leap } = leapRealm(w)
    const attester = w.spawnUser(); for (let i = 0; i < 4; i++) w.accept(attester)
    w.must(cand("STAKE_PLACED", attester, { targetType: "EDGE", targetId: leap, side: "ATTEST", amountBase: COIN.toString() }))
    w.must(cand("CONTEST_FILED", player, { targetType: "EDGE", targetId: leap, mode: "STRIKE", defect: "MISCLASSIFICATION", reasoning: "[11 ladder]", coinsBase: COIN.toString() }))
    const raid = liveRaidOn(w, leap)
    w.activate("amendment-18", AMENDMENT_18)
    eat(w, author, A, B, C)
    expect(w.sim.state.raids[raid.id].status).toBe("SCREEN")
    const struck = cand("COURT_RULING", KEYS.court, { targetType: "RAID", targetId: raid.id, ruling: "STRUCK" })
    expect(validate(w.sim.state, { ...struck, ts: w.sim.state.ts })).toBe("the raid its target no longer stands (REJECTED) — the court does not strike it again (Law 30; Amendment 18)")
  })
})
