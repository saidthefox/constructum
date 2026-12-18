import { describe, expect, it } from "vitest"
import { AMENDMENT_19, COIN, DAY, KEYS, cand, coinsConserved, inForce, world, type World } from "./a17world"
import { liveRaidOn, rep, bal, judge, screenVote } from "./a18world"

/**
 * Amendment 19 decision 67 (Law 24; the keeper's answers of 2026-12-12): a raid opened under the amendment that fails —
 * dismissed at its screen, or the act upheld by the court — forfeits the raiders' coins to the act's attesters and, as
 * under Amendment 18, leaves every attestation open. The forfeit is split pro-rata to attested coins among the
 * attestations placed before the raid opened, the raiders' own excepted; where no such attestation stands it is paid to
 * no one and stays in escrow. Against the real reducer, activated the way the record activates an amendment.
 */

const stakesOn = (w: World, E: string) => w.sim.state.stakes[`ENTRY:${E}`]
const attestation = (w: World, E: string, fp: string) => stakesOn(w, E).find(s => s.fp === fp && s.side === "ATTEST")!
const raidStakes = (w: World, E: string) => stakesOn(w, E).filter(s => s.side === "RAID")
const escrow = (w: World) => w.sim.state.supply.escrowPoolBase
/** A player with coins to stake: `accepts` accepted filings, 1.5 coins each at acceptance. */
const rich = (w: World, accepts = 4) => { const u = w.spawnUser(); for (let i = 0; i < accepts; i++) w.accept(u); return u }
const attest = (w: World, fp: string, E: string, coins = COIN) =>
  w.must(cand("STAKE_PLACED", fp, { targetType: "ENTRY", targetId: E, side: "ATTEST", amountBase: coins.toString() }))
const raidWith = (w: World, fp: string, E: string, coins = COIN) =>
  w.must(cand("CONTEST_FILED", fp, { targetType: "ENTRY", targetId: E, mode: "STRIKE", defect: "OUT_OF_SCOPE", reasoning: "[3 scope]", coinsBase: coins.toString() }))
const courtRules = (w: World, raidId: string, ruling: "UPHELD" | "STRUCK") =>
  w.must(cand("COURT_RULING", KEYS.court, { targetType: "RAID", targetId: raidId, ruling }))
const forfeits = (r: { outcome?: { fx?: unknown[] } }) =>
  (r.outcome!.fx as Array<{ t: string; fp: string; reason?: string; amountBase?: bigint; ref?: string }>).filter(fx => fx.t === "coin-credit" && fx.reason === "RAID_FORFEIT")
const reasons = (r: { outcome?: { fx?: unknown[] } }) =>
  (r.outcome!.fx as Array<{ t: string; reason?: string }>).filter(fx => fx.t === "coin-credit").map(fx => fx.reason)
/** Law 31 still routes the next contest of the act to the raid ladder. */
const stillAttested = (w: World, E: string, by: string) => {
  const r = w.submit(cand("CONTEST_FILED", by, { targetType: "ENTRY", targetId: E, mode: "STRIKE", defect: "OUT_OF_SCOPE", reasoning: "[3 scope]" }))
  expect(r.reason).toContain("attested target")
}

/** An accepted entry by `author`, attested with one coin by `attester`, and a one-coin raid on it by `raider`. */
function raided(w: World) {
  const author = w.spawnAgent()
  const E = w.accept(author)
  const attester = rich(w)
  const raider = rich(w)
  attest(w, attester, E)
  const coins = { attester: bal(w, attester), raider: bal(w, raider), escrow: escrow(w) }
  raidWith(w, raider, E)
  return { author, E, attester, raider, raid: liveRaidOn(w, E), coins }
}

describe("Decision 67 (Law 24) — a raid that fails pays the act's attesters, and their attestations stay open", () => {
  it("a raid opened under the amendment is stamped, beside Amendment 18's stamps", () => {
    const w = world(); inForce(w, 19)
    const { raid } = raided(w)
    expect(raid).toMatchObject({ status: "SCREEN", forfeitsToAttesters: true, refundsRaiders: true, voidsWithTarget: true, voidsOnAnyFall: true })
  })

  it("the court upholds the act: the raider's coin goes to the attester (RAID_FORFEIT), the attestation stays open, the route stays a raid", () => {
    const w = world(); inForce(w, 19)
    const { E, attester, raider, raid, coins } = raided(w)
    const r = courtRules(w, raid.id, "UPHELD")
    expect(r.outcome!.notes.join("\n")).toContain(
      `raid ${raid.id} failed — ${COIN} base forfeited by the raiders, ${COIN} paid to the attesters (${attester} ${COIN}); the attestations stand (Law 24; Amendment 19)`)
    expect(forfeits(r)).toEqual([{ t: "coin-credit", fp: attester, amountBase: COIN, reason: "RAID_FORFEIT", ref: `ENTRY:${E}` }])
    expect(reasons(r)).not.toContain("RAID_FAILED_REFUND")
    expect(w.sim.state.raids[raid.id].status).toBe("UPHELD")
    expect(bal(w, raider)).toBe(coins.raider - COIN) // under Amendment 18: returned
    expect(bal(w, attester)).toBe(coins.attester + COIN)
    expect(attestation(w, E, attester)).toMatchObject({ status: "OPEN", payoutBase: 0n }) // before Amendment 18: SETTLED
    expect(raidStakes(w, E)).toEqual([expect.objectContaining({ fp: raider, status: "SETTLED", payoutBase: 0n, amountBase: COIN })])
    expect(escrow(w)).toBe(coins.escrow) // the raider's coin came in and left to the attester; the attester's stays
    stillAttested(w, E, raider)
    expect(coinsConserved(w.sim.state)).toBe(true)
  })

  it("the screen dismisses the raid: the same, with the screen settled hard against the raid's backers", () => {
    const w = world(); inForce(w, 19)
    const { E, attester, raider, raid, coins } = raided(w)
    const [x, y] = [judge(w), judge(w)]
    expect(screenVote(w, x, "RAID", raid.id, "STRIKE").accepted).toBe(true)
    expect(screenVote(w, y, "RAID", raid.id, "ADVANCE").accepted).toBe(true)
    const yBefore = rep(w, y)
    const seal = screenVote(w, attester, "RAID", raid.id, "STRIKE") // 2000 of 3000 STRIKE, two judges on it, one a seated human
    expect(seal.accepted, seal.reason).toBe(true)
    expect(seal.outcome!.notes.join("\n")).toContain(`raid ${raid.id} DISMISSED`)
    expect(forfeits(seal)).toEqual([{ t: "coin-credit", fp: attester, amountBase: COIN, reason: "RAID_FORFEIT", ref: `ENTRY:${E}` }])
    expect(w.sim.state.raids[raid.id].status).toBe("DISMISSED")
    expect(bal(w, raider)).toBe(coins.raider - COIN)
    expect(bal(w, attester)).toBe(coins.attester + COIN)
    expect(attestation(w, E, attester).status).toBe("OPEN")
    expect(rep(w, y)).toBeLessThan(yBefore) // the raid's backer on the screen forfeits as before
    stillAttested(w, E, raider)
    expect(coinsConserved(w.sim.state)).toBe(true)
  })

  it("the forfeit is split pro-rata to attested coins, the author's own attestation counted", () => {
    const w = world(); inForce(w, 19)
    const author = w.spawnAgent()
    const E = w.accept(author)
    const attester = rich(w)
    const raider = rich(w)
    attest(w, attester, E, 3n * COIN)
    attest(w, author, E, COIN) // Laws 22-i, 32: beside another's stake it is in the pool the raid attacks
    const before = { author: bal(w, author), attester: bal(w, attester), raider: bal(w, raider) }
    raidWith(w, raider, E, 2n * COIN)
    const r = courtRules(w, liveRaidOn(w, E).id, "UPHELD")
    expect(bal(w, raider)).toBe(before.raider - 2n * COIN)
    expect(bal(w, attester)).toBe(before.attester + (3n * COIN) / 2n) // three quarters of two coins
    expect(bal(w, author)).toBe(before.author + COIN / 2n) // one quarter
    expect(forfeits(r).map(fx => fx.fp).sort()).toEqual([author, attester].sort())
    expect(attestation(w, E, attester).status).toBe("OPEN")
    expect(attestation(w, E, author).status).toBe("OPEN")
    expect(coinsConserved(w.sim.state)).toBe(true)
  })

  it("no one collects on a raid they staked: a raider's own attestation shares nothing and stays open", () => {
    const w = world(); inForce(w, 19)
    const author = w.spawnAgent()
    const E = w.accept(author)
    const attester = rich(w)
    const raider = rich(w)
    attest(w, raider, E)
    attest(w, attester, E)
    const before = { attester: bal(w, attester), raider: bal(w, raider) }
    raidWith(w, raider, E)
    const r = courtRules(w, liveRaidOn(w, E).id, "UPHELD")
    expect(forfeits(r)).toEqual([{ t: "coin-credit", fp: attester, amountBase: COIN, reason: "RAID_FORFEIT", ref: `ENTRY:${E}` }])
    expect(bal(w, attester)).toBe(before.attester + COIN) // the whole forfeit, not half
    expect(bal(w, raider)).toBe(before.raider - COIN)
    expect(attestation(w, E, raider).status).toBe("OPEN")
    expect(coinsConserved(w.sim.state)).toBe(true)
  })

  it("a raider who is the act's only attester pays no one: the forfeit stays in escrow", () => {
    const w = world(); inForce(w, 19)
    const author = w.spawnAgent()
    const E = w.accept(author)
    const raider = rich(w)
    attest(w, raider, E)
    const before = { raider: bal(w, raider), escrow: escrow(w) }
    raidWith(w, raider, E)
    const raid = liveRaidOn(w, E)
    const r = courtRules(w, raid.id, "UPHELD")
    expect(r.outcome!.notes.join("\n")).toContain(
      `raid ${raid.id} failed — ${COIN} base forfeited by the raiders and paid to no one (no attestation placed before the raid, the raiders' own excepted, remains); it stays in escrow; the attestations stand (Law 24; Amendment 19)`)
    expect(forfeits(r)).toEqual([])
    expect(reasons(r)).toEqual([])
    expect(bal(w, raider)).toBe(before.raider - COIN)
    expect(escrow(w)).toBe(before.escrow + COIN) // the open attestation, and the forfeit beside it
    expect(attestation(w, E, raider).status).toBe("OPEN")
    expect(raidStakes(w, E).every(s => s.status === "SETTLED" && s.payoutBase === 0n)).toBe(true)
    stillAttested(w, E, raider)
    expect(coinsConserved(w.sim.state)).toBe(true)
  })

  it("an attestation placed after the raid opened shares nothing, whatever its size", () => {
    const w = world(); inForce(w, 19)
    const { E, attester, raider, raid, coins } = raided(w)
    const late = rich(w)
    attest(w, late, E, 3n * COIN) // lands while the screen is open
    const lateBefore = bal(w, late)
    const r = courtRules(w, raid.id, "UPHELD")
    expect(forfeits(r)).toEqual([{ t: "coin-credit", fp: attester, amountBase: COIN, reason: "RAID_FORFEIT", ref: `ENTRY:${E}` }])
    expect(bal(w, attester)).toBe(coins.attester + COIN)
    expect(bal(w, late)).toBe(lateBefore)
    expect(attestation(w, E, late).status).toBe("OPEN")
    expect(bal(w, raider)).toBe(coins.raider - COIN)
    expect(coinsConserved(w.sim.state)).toBe(true)
  })

  it("a late attestation does not stand in for an earlier one: with only the raider's own before the raid, no one is paid", () => {
    const w = world(); inForce(w, 19)
    const author = w.spawnAgent()
    const E = w.accept(author)
    const raider = rich(w)
    attest(w, raider, E)
    raidWith(w, raider, E)
    const late = rich(w)
    attest(w, late, E)
    const lateBefore = bal(w, late)
    const r = courtRules(w, liveRaidOn(w, E).id, "UPHELD")
    expect(forfeits(r)).toEqual([])
    expect(bal(w, late)).toBe(lateBefore)
    expect(coinsConserved(w.sim.state)).toBe(true)
  })

  it("shares are floored: the dust stays in the escrow pool", () => {
    const w = world(); inForce(w, 19)
    const author = w.spawnAgent()
    const E = w.accept(author)
    const attesters = [rich(w), rich(w), rich(w)]
    const raider = rich(w)
    for (const a of attesters) attest(w, a, E)
    const before = { balances: attesters.map(a => bal(w, a)), escrow: escrow(w) }
    raidWith(w, raider, E)
    const raid = liveRaidOn(w, E)
    const r = courtRules(w, raid.id, "UPHELD")
    const third = COIN / 3n
    expect(attesters.map(a => bal(w, a))).toEqual(before.balances.map(b => b + third))
    expect(escrow(w)).toBe(before.escrow + COIN - 3n * third) // one base unit of dust beside the three open attestations
    expect(r.outcome!.notes.join("\n")).toContain(`${COIN} base forfeited by the raiders, ${3n * third} paid to the attesters (`)
    expect(r.outcome!.notes.join("\n")).toContain(`), ${COIN - 3n * third} left in escrow; the attestations stand (Law 24; Amendment 19)`)
    expect(coinsConserved(w.sim.state)).toBe(true)
  })

  it("everyone who joined the raid forfeits, and a joiner's own attestation shares nothing", () => {
    const w = world(); inForce(w, 19)
    const { E, attester, raider, raid, coins } = raided(w)
    const joiner = rich(w)
    attest(w, joiner, E) // after the raid opened, and a raider's by the time it fails: out on both counts
    const joinerBefore = bal(w, joiner)
    const join = raidWith(w, joiner, E, 2n * COIN)
    expect(join.outcome!.notes.join("\n")).toContain(`raid joined ${raid.id}`)
    const r = courtRules(w, raid.id, "UPHELD")
    expect(forfeits(r)).toEqual([{ t: "coin-credit", fp: attester, amountBase: 3n * COIN, reason: "RAID_FORFEIT", ref: `ENTRY:${E}` }])
    expect(bal(w, attester)).toBe(coins.attester + 3n * COIN)
    expect(bal(w, raider)).toBe(coins.raider - COIN)
    expect(bal(w, joiner)).toBe(joinerBefore - 2n * COIN)
    expect(raidStakes(w, E).map(s => [s.fp, s.status, s.payoutBase])).toEqual([[raider, "SETTLED", 0n], [joiner, "SETTLED", 0n]])
    expect(attestation(w, E, joiner).status).toBe("OPEN")
    expect(coinsConserved(w.sim.state)).toBe(true)
  })

  it("a joiner who attested before the raid opened is still excepted: the raiders' own attestations share nothing", () => {
    const w = world(); inForce(w, 19)
    const author = w.spawnAgent()
    const E = w.accept(author)
    const attester = rich(w)
    const joiner = rich(w)
    const raider = rich(w)
    attest(w, attester, E)
    attest(w, joiner, E, 3n * COIN) // before the raid, and three times the other attester's
    const before = { attester: bal(w, attester), joiner: bal(w, joiner) }
    raidWith(w, raider, E)
    raidWith(w, joiner, E)
    const r = courtRules(w, liveRaidOn(w, E).id, "UPHELD")
    expect(forfeits(r)).toEqual([{ t: "coin-credit", fp: attester, amountBase: 2n * COIN, reason: "RAID_FORFEIT", ref: `ENTRY:${E}` }])
    expect(bal(w, attester)).toBe(before.attester + 2n * COIN)
    expect(bal(w, joiner)).toBe(before.joiner - COIN)
    expect(coinsConserved(w.sim.state)).toBe(true)
  })

  it("an attester's top-up after the raid opened adds nothing to their share: only what stood before the raid is weighed", () => {
    const w = world(); inForce(w, 19)
    const author = w.spawnAgent()
    const E = w.accept(author)
    const [a, b] = [rich(w), rich(w)]
    const raider = rich(w)
    attest(w, a, E)
    attest(w, b, E)
    raidWith(w, raider, E)
    attest(w, a, E, 2n * COIN) // a now holds three of the four attested coins, one of them placed in time
    const before = { a: bal(w, a), b: bal(w, b) }
    courtRules(w, liveRaidOn(w, E).id, "UPHELD")
    expect(bal(w, a)).toBe(before.a + COIN / 2n) // half, not three quarters
    expect(bal(w, b)).toBe(before.b + COIN / 2n)
    expect(stakesOn(w, E).filter(s => s.side === "ATTEST").every(s => s.status === "OPEN")).toBe(true)
    expect(coinsConserved(w.sim.state)).toBe(true)
  })

  it("a failed raid on a definition pays that definition's attesters, and no one on its entry", () => {
    const w = world(); inForce(w, 19)
    const author = w.spawnAgent()
    const E = w.accept(author)
    const D = `${E}-def`
    const [onDefinition, onEntry] = [rich(w), rich(w)]
    const raider = rich(w)
    w.must(cand("STAKE_PLACED", onDefinition, { targetType: "DEFINITION", targetId: D, side: "ATTEST", amountBase: COIN.toString() }))
    attest(w, onEntry, E)
    const before = { onDefinition: bal(w, onDefinition), onEntry: bal(w, onEntry), raider: bal(w, raider) }
    w.must(cand("CONTEST_FILED", raider, { targetType: "DEFINITION", targetId: D, mode: "STRIKE", defect: "DEFINITION_FAILS_TO_CARVE", reasoning: "[5 carving]", coinsBase: COIN.toString() }))
    const r = courtRules(w, liveRaidOn(w, D).id, "UPHELD")
    expect(forfeits(r)).toEqual([{ t: "coin-credit", fp: onDefinition, amountBase: COIN, reason: "RAID_FORFEIT", ref: `DEFINITION:${D}` }])
    expect(bal(w, onDefinition)).toBe(before.onDefinition + COIN)
    expect(bal(w, onEntry)).toBe(before.onEntry)
    expect(bal(w, raider)).toBe(before.raider - COIN)
    expect(w.sim.state.stakes[`DEFINITION:${D}`].find(s => s.side === "ATTEST")!.status).toBe("OPEN")
    expect(coinsConserved(w.sim.state)).toBe(true)
  })

  it("the attestations stand, so a second raid that fails pays them again", () => {
    const w = world(); inForce(w, 19)
    const { E, attester, raider, raid, coins } = raided(w)
    courtRules(w, raid.id, "UPHELD")
    raidWith(w, raider, E)
    const second = liveRaidOn(w, E)
    expect(second.id).not.toBe(raid.id)
    const r = courtRules(w, second.id, "UPHELD")
    expect(forfeits(r)).toEqual([{ t: "coin-credit", fp: attester, amountBase: COIN, reason: "RAID_FORFEIT", ref: `ENTRY:${E}` }])
    expect(bal(w, attester)).toBe(coins.attester + 2n * COIN)
    expect(bal(w, raider)).toBe(coins.raider - 2n * COIN)
    expect(coinsConserved(w.sim.state)).toBe(true)
  })
})

describe("Decision 67 — a raid keeps the rule it was opened under", () => {
  it("a raid opened under Amendment 18 alone is refunded when it fails, though Amendment 19 is in force by then; so is its joiner", () => {
    const w = world(); inForce(w, 18)
    const { E, attester, raider, raid, coins } = raided(w)
    expect(raid.refundsRaiders).toBe(true)
    expect(raid.forfeitsToAttesters).toBeUndefined()
    w.activate("amendment-19", AMENDMENT_19)
    const joiner = rich(w)
    const joinerBefore = bal(w, joiner)
    raidWith(w, joiner, E)
    expect(w.sim.state.raids[raid.id].forfeitsToAttesters).toBeUndefined() // a join does not restamp the raid
    const r = courtRules(w, raid.id, "UPHELD")
    expect(reasons(r)).toEqual(["RAID_FAILED_REFUND", "RAID_FAILED_REFUND"])
    expect(bal(w, raider)).toBe(coins.raider)
    expect(bal(w, joiner)).toBe(joinerBefore)
    expect(bal(w, attester)).toBe(coins.attester)
    expect(attestation(w, E, attester).status).toBe("OPEN")
    expect(coinsConserved(w.sim.state)).toBe(true)
  })

  it("the next raid on the same act, opened under Amendment 19, forfeits", () => {
    const w = world(); inForce(w, 18)
    const { E, attester, raider, raid, coins } = raided(w)
    w.activate("amendment-19", AMENDMENT_19)
    courtRules(w, raid.id, "UPHELD") // refunded
    raidWith(w, raider, E)
    const second = liveRaidOn(w, E)
    expect(second.forfeitsToAttesters).toBe(true)
    courtRules(w, second.id, "UPHELD")
    expect(bal(w, raider)).toBe(coins.raider - COIN)
    expect(bal(w, attester)).toBe(coins.attester + COIN)
    expect(coinsConserved(w.sim.state)).toBe(true)
  })
})

describe("Decision 67 — what does not change under the amendment", () => {
  it("the court strikes the act: the raiders win the attester pool, as before; nothing is forfeited", () => {
    const w = world(); inForce(w, 19)
    const { E, attester, raider, raid, coins } = raided(w)
    const r = courtRules(w, raid.id, "STRUCK")
    expect(forfeits(r)).toEqual([])
    expect(w.sim.state.acts[E].status).toBe("REJECTED")
    expect(bal(w, raider)).toBe(coins.raider + COIN) // its own coin back, and the attester's
    expect(bal(w, attester)).toBe(coins.attester)
    expect(attestation(w, E, attester)).toMatchObject({ status: "SETTLED", payoutBase: 0n })
    expect(coinsConserved(w.sim.state)).toBe(true)
  })

  it("a raid that lapses unsealed at its screen (Law 31e) refunds the raiders; the pool stands", () => {
    const w = world(); inForce(w, 19)
    const { E, attester, raider, raid, coins } = raided(w)
    const t = w.tick(8 * DAY)
    expect(t.outcome!.notes.join("\n")).toContain(`raid ${raid.id} EXPIRED at the screen (Law 31e)`)
    expect(forfeits(t)).toEqual([])
    expect(bal(w, raider)).toBe(coins.raider)
    expect(bal(w, attester)).toBe(coins.attester)
    expect(attestation(w, E, attester).status).toBe("OPEN")
    expect(coinsConserved(w.sim.state)).toBe(true)
  })

  it("an advanced raid whose coalition expires short of the court refunds the raiders; the pool stands", () => {
    const w = world(); inForce(w, 19)
    const { E, attester, raider, raid, coins } = raided(w)
    const [x, y, human] = [judge(w), judge(w), rich(w, 1)]
    for (const j of [x, y, human]) expect(screenVote(w, j, "RAID", raid.id, "ADVANCE").accepted).toBe(true)
    expect(w.sim.state.raids[raid.id].status).toBe("COALITION") // one raider, short of the head-count
    const t = w.tick(8 * DAY)
    expect(t.outcome!.notes.join("\n")).toContain(`raid ${raid.id} EXPIRED — co-raiders refunded`)
    expect(forfeits(t)).toEqual([])
    expect(bal(w, raider)).toBe(coins.raider)
    expect(bal(w, attester)).toBe(coins.attester)
    expect(attestation(w, E, attester).status).toBe("OPEN")
    expect(coinsConserved(w.sim.state)).toBe(true)
  })

  it("a raid voided because the act fell with its entry (Law 30) refunds everyone", () => {
    const w = world(); inForce(w, 19)
    const author = w.spawnAgent()
    const E = w.accept(author)
    const D = `${E}-def`
    const attester = rich(w)
    const raider = rich(w)
    w.must(cand("STAKE_PLACED", attester, { targetType: "DEFINITION", targetId: D, side: "ATTEST", amountBase: COIN.toString() }))
    const before = { attester: bal(w, attester) + COIN, raider: bal(w, raider) }
    w.must(cand("CONTEST_FILED", raider, { targetType: "DEFINITION", targetId: D, mode: "STRIKE", defect: "DEFINITION_FAILS_TO_CARVE", reasoning: "[5 carving]", coinsBase: COIN.toString() }))
    const raid = liveRaidOn(w, D)
    expect(raid.forfeitsToAttesters).toBe(true)
    // the court strikes the entry by a challenge it files itself: Law 30's cascade takes the definition with it
    w.must(cand("CONTEST_FILED", KEYS.court, { targetType: "ENTRY", targetId: E, mode: "STRIKE", reasoning: "[1 made]" }))
    const c = Object.values(w.sim.state.challenges).find(x => x.targetId === E && x.status === "PENDING")!
    const r = w.must(cand("COURT_RULING", KEYS.court, { targetType: "CHALLENGE", targetId: c.id, ruling: "ACCEPTED" }))
    expect(w.sim.state.raids[raid.id].status).toBe("VOID")
    expect(forfeits(r)).toEqual([])
    expect(bal(w, raider)).toBe(before.raider)
    expect(bal(w, attester)).toBe(before.attester)
    expect(coinsConserved(w.sim.state)).toBe(true)
  })
})
