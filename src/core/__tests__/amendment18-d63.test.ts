import { describe, expect, it } from "vitest"
import { COIN, cand, inForce, world } from "./a17world"
import { pendingOn, liveRaidOn, judge, screenVote } from "./a18world"

describe("Decision 63 (Law 15) — the target's author does not vote on the screen that contests their own act", () => {
  it("the author is refused on a challenge screen; on a raid screen the author is refused and an attester is not", () => {
    const w = world(); inForce(w, 18)
    const author = judge(w, 3)
    const E = w.accept(author)
    const player = w.spawnUser(); for (let i = 0; i < 4; i++) w.accept(player)
    const other = judge(w)
    w.must(cand("CONTEST_FILED", player, { targetType: "ENTRY", targetId: E, mode: "STRIKE", defect: "OUT_OF_SCOPE", reasoning: "[3 scope]" }))
    const c = pendingOn(w, E)
    // before the amendment this landed (146 times on the record)
    expect(screenVote(w, author, "CHALLENGE", c.id, "ADVANCE").reason).toBe("you cannot judge the contest of your own act (Law 15; Amendment 18)")
    expect(screenVote(w, player, "CHALLENGE", c.id, "STRIKE").reason).toBe("you cannot judge your own contest (Law 15)")
    expect(screenVote(w, other, "CHALLENGE", c.id, "ADVANCE").accepted).toBe(true)
    w.courtRule(c.id, "REJECTED", "CHALLENGE")

    const attester = w.spawnUser(); for (let i = 0; i < 4; i++) w.accept(attester)
    w.must(cand("STAKE_PLACED", attester, { targetType: "ENTRY", targetId: E, side: "ATTEST", amountBase: COIN.toString() }))
    w.must(cand("CONTEST_FILED", player, { targetType: "ENTRY", targetId: E, mode: "STRIKE", defect: "OUT_OF_SCOPE", reasoning: "[3 scope]", coinsBase: COIN.toString() }))
    const raid = liveRaidOn(w, E)
    expect(screenVote(w, author, "RAID", raid.id, "STRIKE").reason).toBe("you cannot judge the raid on your own act (Law 15; Amendment 18)")
    expect(screenVote(w, attester, "RAID", raid.id, "STRIKE").accepted).toBe(true) // attesters are not barred: their coins are what the raid attacks
  })
})
