import { describe, expect, it } from "vitest"
import { AMENDMENT_18, COIN, KEYS, cand, coinsConserved, inForce, world, type World } from "./a17world"
import { liveRaidOn, rep, bal, judge, screenVote } from "./a18world"

describe("Decision 64 (Law 24) — a raid that fails leaves the act attested", () => {
  /** An attested entry (one coin from `attester`) and a raid on it by `player`. */
  function raided(w: World) {
    const author = w.spawnAgent()
    const E = w.accept(author)
    const attester = w.spawnUser(); for (let i = 0; i < 4; i++) w.accept(attester)
    const player = w.spawnUser(); for (let i = 0; i < 4; i++) w.accept(player)
    w.must(cand("STAKE_PLACED", attester, { targetType: "ENTRY", targetId: E, side: "ATTEST", amountBase: COIN.toString() }))
    const coins = { attester: bal(w, attester), player: bal(w, player) }
    w.must(cand("CONTEST_FILED", player, { targetType: "ENTRY", targetId: E, mode: "STRIKE", defect: "OUT_OF_SCOPE", reasoning: "[3 scope]", coinsBase: COIN.toString() }))
    const raid = liveRaidOn(w, E)
    expect(raid.refundsRaiders).toBe(true)
    return { author, E, attester, player, raid, coins }
  }
  const attestation = (w: World, E: string, fp: string) => w.sim.state.stakes[`ENTRY:${E}`].find(s => s.fp === fp && s.side === "ATTEST")!
  const stillAttested = (w: World, E: string, by: string) => {
    const r = w.submit(cand("CONTEST_FILED", by, { targetType: "ENTRY", targetId: E, mode: "STRIKE", defect: "OUT_OF_SCOPE", reasoning: "[3 scope]" }))
    expect(r.reason).toContain("attested target") // Law 31 still routes the next contest to the raid ladder
  }

  it("the court upholds the act: the raider's coin returns (RAID_FAILED_REFUND), the attestation stays open, the route stays a raid", () => {
    const w = world(); inForce(w, 18)
    const { E, attester, player, raid, coins } = raided(w)
    const r = w.must(cand("COURT_RULING", KEYS.court, { targetType: "RAID", targetId: raid.id, ruling: "UPHELD" }))
    expect(r.outcome!.notes.join("\n")).toContain(`raid ${raid.id} failed — ${COIN} base returned to the raiders; the attestations stand (Law 24; Amendment 18)`)
    expect(r.outcome!.fx!.some(fx => fx.t === "coin-credit" && fx.fp === player && fx.reason === "RAID_FAILED_REFUND" && fx.amountBase === COIN)).toBe(true)
    expect(w.sim.state.raids[raid.id].status).toBe("UPHELD")
    expect(bal(w, player)).toBe(coins.player) // before the amendment: 0, the attester won the raid pool
    expect(bal(w, attester)).toBe(coins.attester)
    expect(attestation(w, E, attester).status).toBe("OPEN") // before: SETTLED
    stillAttested(w, E, player)
    expect(coinsConserved(w.sim.state)).toBe(true)
  })

  it("the screen dismisses the raid: the same, with the screen settled hard against the raid's backers", () => {
    const w = world(); inForce(w, 18)
    const { E, attester, player, raid, coins } = raided(w)
    const [x, y] = [judge(w), judge(w)]
    expect(screenVote(w, x, "RAID", raid.id, "STRIKE").accepted).toBe(true)
    expect(screenVote(w, y, "RAID", raid.id, "ADVANCE").accepted).toBe(true)
    const yBefore = rep(w, y)
    const seal = screenVote(w, attester, "RAID", raid.id, "STRIKE") // 2000 of 3000 STRIKE, two judges on it, one a seated human
    expect(seal.accepted, seal.reason).toBe(true)
    expect(seal.outcome!.notes.join("\n")).toContain(`raid ${raid.id} DISMISSED`)
    expect(w.sim.state.raids[raid.id].status).toBe("DISMISSED")
    expect(bal(w, player)).toBe(coins.player)
    expect(attestation(w, E, attester).status).toBe("OPEN")
    expect(rep(w, y)).toBeLessThan(yBefore) // the raid's backer on the screen forfeits as before
    stillAttested(w, E, player)
    expect(coinsConserved(w.sim.state)).toBe(true)
  })

  it("a raid opened before the amendment settles as it was opened: the attesters win the pool and every stake settles", () => {
    const w = world(); inForce(w, 17)
    const author = w.spawnAgent()
    const E = w.accept(author)
    const attester = w.spawnUser(); for (let i = 0; i < 4; i++) w.accept(attester)
    const player = w.spawnUser(); for (let i = 0; i < 4; i++) w.accept(player)
    w.must(cand("STAKE_PLACED", attester, { targetType: "ENTRY", targetId: E, side: "ATTEST", amountBase: COIN.toString() }))
    const coins = { attester: bal(w, attester), player: bal(w, player) }
    w.must(cand("CONTEST_FILED", player, { targetType: "ENTRY", targetId: E, mode: "STRIKE", defect: "OUT_OF_SCOPE", reasoning: "[3 scope]", coinsBase: COIN.toString() }))
    const raid = liveRaidOn(w, E)
    expect(raid.refundsRaiders).toBeUndefined()
    w.activate("amendment-18", AMENDMENT_18)
    w.must(cand("COURT_RULING", KEYS.court, { targetType: "RAID", targetId: raid.id, ruling: "UPHELD" }))
    expect(bal(w, player)).toBe(coins.player - COIN)
    expect(bal(w, attester)).toBe(coins.attester + 2n * COIN) // their own coin back and the raider's
    expect(attestation(w, E, attester).status).toBe("SETTLED")
    expect(coinsConserved(w.sim.state)).toBe(true)
  })
})
