import { describe, expect, it } from "vitest"
import { validate } from "../reducer"
import { CONTEST_VOID_REFUND } from "../effects"
import { quorumMinJudges, activeJudges } from "../math"
import { dialNum } from "../dials"
import { AMENDMENT_17, COIN, GOOD, KEYS, T0, cand, coinsConserved, inForce, world, type World } from "./a17world"

/**
 * Amendment 17 Part P rider 1 (Laws 15 and 30; keeper's decisions 47 and 49; core batch item 10): a contest filed under
 * the amendment and live on an act that falls with its entry — orphaned by the cascade of a struck entry, or orphaned or
 * removed by a replaced entry's teardown — concludes VOID in the same ruling: a challenge's or a correction's burn
 * refunded by compensation, every judge's stake returned untouched, a raid's coins back to the raiders, no award, nothing
 * clawed back. An act the succession carries over keeps its contest; a contest filed before activation runs on.
 */

const STAKE = 2n * COIN
const id = (r: { event?: { payload: unknown } }) => (r.event!.payload as { actId: string }).actId

/** An author's entry E (its definition E-def) and F, an accepted edge E→F, and a rich user to contest with. */
function realm(w: World) {
  const author = w.spawnAgent()
  const player = w.spawnUser()
  for (let i = 0; i < 6; i++) w.accept(player)
  const E = w.accept(author)
  const F = w.accept(author)
  const edge = w.edge(author, E, F, "DEPENDS_ON")
  w.courtRule(id(edge), "ACCEPTED")
  return { author, player, E, F, def: `${E}-def`, G: id(edge) }
}
/** Judges with standing: two agents and a seated human. */
const judges = (w: World) => {
  const js = [w.spawnAgent(), w.spawnAgent(), w.spawnUser()]
  for (const j of js) w.accept(j)
  return js
}
/** The court strikes an entry by a challenge it files itself (no burn, no award): Law 30's cascade follows. */
const courtStrike = (w: World, entry: string) => {
  w.must(cand("CONTEST_FILED", KEYS.court, { targetType: "ENTRY", targetId: entry, mode: "STRIKE", reasoning: "not made" }))
  const c = Object.values(w.sim.state.challenges).find(x => x.targetId === entry && x.status === "PENDING")!
  return w.courtRule(c.id, "ACCEPTED", "CHALLENGE")
}
const pendingOn = (w: World, target: string) => Object.values(w.sim.state.challenges).find(c => c.targetId === target && c.status === "PENDING")!
const snapshotOf = (w: World, fps: string[]) => ({
  balance: fps.map(fp => w.sim.state.actors[fp].balanceBase),
  rep: fps.map(fp => w.sim.state.actors[fp].repMilli),
  open: fps.map(fp => w.sim.state.actors[fp].openStakeMilli),
  minted: w.sim.state.supply.coinMintedBase, burned: w.sim.state.supply.coinBurnedBase, escrow: w.sim.state.supply.escrowPoolBase,
})

describe("Part P rider 1 — a challenge or a correction on an act that falls with its entry concludes VOID", () => {
  for (const kind of ["a STRIKE challenge", "a REPLACE challenge", "a correction"] as const) {
    it(`${kind} on the definition a struck entry orphans: burn refunded, judges' stakes returned, no award, no clawback`, () => {
      const w = world(); inForce(w, 17)
      const { author, player, E, def } = realm(w)
      const payload = kind === "a correction"
        ? { mode: "CORRECT", correction: { part: "horizon", value: "centuries" } }
        : kind === "a REPLACE challenge"
          ? { mode: "REPLACE", replacementSpec: { body: GOOD.replace(" | epoch: 0.88]", "]").replace("privileged program", "privileged, always-resident program") } }
          : { mode: "STRIKE" }
      const filed = w.submit(cand("CONTEST_FILED", player, { targetType: "DEFINITION", targetId: def, reasoning: "[5 carving]", ...payload }))
      expect(filed.accepted, filed.reason).toBe(true)
      const c = pendingOn(w, def)
      expect(c.voidsWithTarget).toBe(true)
      const [j1] = judges(w)
      w.must(cand("VOTE_CAST", j1, { targetType: "CHALLENGE", targetId: c.id, vote: "ADVANCE", stakeMilli: "1500" }))
      const before = snapshotOf(w, [player, author, j1])
      expect(before.open[2]).toBe(1500n)
      const r = courtStrike(w, E)
      expect(w.sim.state.acts[def]).toMatchObject({ status: "REJECTED", orphaned: true })
      expect(w.sim.state.challenges[c.id].status).toBe("VOID")
      const after = snapshotOf(w, [player, author, j1])
      expect(after.balance).toEqual([before.balance[0] + STAKE, before.balance[1], before.balance[2]])
      expect(after.minted - before.minted).toBe(STAKE) // the refund only: no award
      expect(after.rep[0]).toBe(before.rep[0])
      expect(after.rep[1]).toBe(before.rep[1] - 2000n) // the struck ENTRY's own award, clawed by its strike — never the orphan's
      expect(after.rep[2]).toBe(before.rep[2]) // the judge's stake returned untouched
      expect(after.open[2]).toBe(0n)
      expect(w.sim.state.burns[String(c.filedSeq)].compensated).toBe(true)
      expect(r.outcome!.fx!.filter(f => f.t === "coin-credit" && (f as { reason: string }).reason === CONTEST_VOID_REFUND))
        .toEqual([{ t: "coin-credit", fp: player, amountBase: STAKE, reason: CONTEST_VOID_REFUND, ref: c.id }])
      expect(r.outcome!.fx!.some(f => f.t === "screen-status" && f.id === c.id && f.status === "VOID")).toBe(true)
      expect(r.outcome!.notes.join("\n")).toContain(`challenge ${c.id} VOID`)
      // a void contest is concluded: the court cannot rule it, no judge can vote on it
      expect(w.submit(cand("COURT_RULING", KEYS.court, { targetType: "CHALLENGE", targetId: c.id, ruling: "ACCEPTED" })).reason).toBe("already resolved: VOID")
      expect(w.submit(cand("VOTE_CAST", j1, { targetType: "CHALLENGE", targetId: c.id, vote: "STRIKE", stakeMilli: "1000" })).reason).toBe("this contest is already resolved (VOID)")
      expect(coinsConserved(w.sim.state)).toBe(true)
    })
  }
})

describe("Part P rider 1 — a raid on an act that falls with its entry concludes VOID, at SCREEN, COALITION and COURT", () => {
  /** A raid on the edge E→F: another player attests it, raiders strike with a coin each. */
  const raided = (stage: "SCREEN" | "COALITION" | "COURT") => {
    const w = world(); inForce(w, 17)
    const r = realm(w)
    const attester = w.spawnAgent(); w.accept(attester)
    w.must(cand("STAKE_PLACED", attester, { targetType: "EDGE", targetId: r.G, side: "ATTEST", amountBase: COIN.toString() }))
    const raider = w.spawnAgent(); w.accept(raider)
    w.must(cand("CONTEST_FILED", raider, { targetType: "EDGE", targetId: r.G, mode: "STRIKE", reasoning: "[2 direction]", coinsBase: COIN.toString() }))
    const raid = Object.values(w.sim.state.raids)[0]
    expect(raid.voidsWithTarget).toBe(true)
    const js = judges(w)
    const raiders = [raider]
    if (stage === "SCREEN") {
      w.must(cand("VOTE_CAST", js[0], { targetType: "RAID", targetId: raid.id, vote: "ADVANCE", stakeMilli: "1000" }))
    } else {
      for (const j of js) w.must(cand("VOTE_CAST", j, { targetType: "RAID", targetId: raid.id, vote: "ADVANCE", stakeMilli: "1000" }))
      expect(w.sim.state.raids[raid.id].status).toBe("COALITION")
      if (stage === "COURT") {
        const K = quorumMinJudges(activeJudges(w.sim.state, w.sim.state.ts), dialNum(w.sim.state.dials, "QUORUM_FLOOR"), dialNum(w.sim.state.dials, "QUORUM_CEILING"))
        while (raiders.length < K) {
          const co = w.spawnAgent(); w.accept(co)
          w.must(cand("CONTEST_FILED", co, { targetType: "EDGE", targetId: r.G, mode: "STRIKE", reasoning: "joins", coinsBase: COIN.toString() }))
          raiders.push(co)
        }
        expect(w.sim.state.raids[raid.id].status).toBe("COURT")
      }
    }
    return { w, ...r, attester, raiders, raid: w.sim.state.raids[raid.id], js }
  }
  for (const stage of ["SCREEN", "COALITION", "COURT"] as const) {
    it(`at ${stage}: the raiders' and the attester's coins back, the screen's stakes returned, nothing awarded or clawed`, () => {
      const { w, E, author, attester, raiders, raid, js } = raided(stage)
      const fps = [...raiders, attester, author, ...js]
      const before = snapshotOf(w, fps)
      courtStrike(w, E)
      expect(w.sim.state.raids[raid.id].status).toBe("VOID")
      const after = snapshotOf(w, fps)
      const nR = raiders.length
      expect(after.balance.slice(0, nR)).toEqual(before.balance.slice(0, nR).map(b => b + COIN))
      expect(after.balance[nR]).toBe(before.balance[nR] + COIN) // the attester's coin returned
      expect(after.escrow).toBe(before.escrow - BigInt(nR + 1) * COIN)
      expect(after.minted).toBe(before.minted)
      expect(after.rep.slice(nR + 2)).toEqual(before.rep.slice(nR + 2)) // judges: untouched (a SCREEN market refunded, a settled one stands)
      expect(after.open.slice(nR + 2)).toEqual(js.map(() => 0n))
      expect(w.submit(cand("COURT_RULING", KEYS.court, { targetType: "RAID", targetId: raid.id, ruling: "STRUCK" })).reason).toBe("raid already finished: VOID")
      expect(coinsConserved(w.sim.state)).toBe(true)
    })
  }
})

describe("Part P rider 1 — the teardown of a replaced entry", () => {
  it("voids the contests on what it orphans or removes, and leaves a contest on a re-pointed edge running", () => {
    const w = world(); inForce(w, 17)
    const { author, player, E, F, def, G } = realm(w)
    const X = w.accept(author)
    // X→F DEPENDS_ON already stands, so G (E→F DEPENDS_ON) collides when re-pointed to X and is removed; H (E→F SERVES) re-points
    const xf = w.edge(author, X, F, "DEPENDS_ON"); w.courtRule(id(xf), "ACCEPTED")
    const h = w.edge(author, E, F, "SERVES"); const H = id(h); w.courtRule(H, "ACCEPTED")
    const second = w.spawnUser(); for (let i = 0; i < 4; i++) w.accept(second)
    const third = w.spawnUser(); for (let i = 0; i < 4; i++) w.accept(third)
    w.must(cand("CONTEST_FILED", player, { targetType: "DEFINITION", targetId: def, mode: "STRIKE", reasoning: "r" }))
    w.must(cand("CONTEST_FILED", second, { targetType: "EDGE", targetId: G, mode: "STRIKE", reasoning: "r" }))
    w.must(cand("CONTEST_FILED", third, { targetType: "EDGE", targetId: H, mode: "STRIKE", reasoning: "r" }))
    const [cDef, cG, cH] = [pendingOn(w, def), pendingOn(w, G), pendingOn(w, H)]
    const before = snapshotOf(w, [player, second, third])
    w.must(cand("CONTEST_FILED", KEYS.court, { targetType: "ENTRY", targetId: E, mode: "REPLACE", reasoning: "merged", replacementSpec: { existingEntryId: X } }))
    w.courtRule(pendingOn(w, E).id, "ACCEPTED", "CHALLENGE")
    expect(w.sim.state.acts[E].status).toBe("SUPERSEDED")
    expect(w.sim.state.acts[def]).toMatchObject({ status: "REJECTED", orphaned: true })
    expect(w.sim.state.acts[G]).toMatchObject({ status: "REJECTED", orphaned: true })
    expect(w.sim.state.acts[H]).toMatchObject({ status: "ACCEPTED", fromEntryId: X })
    expect([cDef, cG, cH].map(c => w.sim.state.challenges[c.id].status)).toEqual(["VOID", "VOID", "PENDING"])
    const after = snapshotOf(w, [player, second, third])
    expect(after.balance).toEqual([before.balance[0] + STAKE, before.balance[1] + STAKE, before.balance[2]])
    // the carried-over edge's contest runs on, and can be upheld as any other
    w.courtRule(cH.id, "ACCEPTED", "CHALLENGE")
    expect(w.sim.state.acts[H].status).toBe("REJECTED")
    expect(coinsConserved(w.sim.state)).toBe(true)
  })
})

describe("Part P rider 1 — prospective: a contest filed before activation runs on as filed", () => {
  it("(old rule) a challenge filed under Amendment 16 stays PENDING when its target falls after activation; with the dial absent likewise", () => {
    for (const activateFirst of [true, false]) {
      const w = world(); inForce(w, 16)
      const author = w.spawnAgent()
      const player = w.spawnUser()
      for (let i = 0; i < 6; i++) w.accept(player)
      const E = w.accept(author)
      const d = w.define(author, E, GOOD); w.courtRule(id(d), "ACCEPTED")
      w.must(cand("CONTEST_FILED", player, { targetType: "DEFINITION", targetId: id(d), mode: "STRIKE", reasoning: "r" }))
      const c = pendingOn(w, id(d))
      expect(c.voidsWithTarget).toBeUndefined()
      if (activateFirst) w.activate("amendment-17", AMENDMENT_17)
      const before = w.sim.state.actors[player].balanceBase
      courtStrike(w, E)
      expect(w.sim.state.acts[id(d)].status).toBe("REJECTED")
      expect(w.sim.state.challenges[c.id].status).toBe("PENDING") // the old rule: nothing voided, nothing refunded
      expect(w.sim.state.actors[player].balanceBase).toBe(before)
    }
  })
  it("the void needs no court: validate reads the void status as resolved", () => {
    const w = world(); inForce(w, 17)
    const { player, E, def } = realm(w)
    w.must(cand("CONTEST_FILED", player, { targetType: "DEFINITION", targetId: def, mode: "STRIKE", reasoning: "r" }))
    const c = pendingOn(w, def)
    courtStrike(w, E)
    expect(validate(w.sim.state, { kind: "COURT_RULING", v: 1, actor: KEYS.court, ts: T0, payload: { targetType: "CHALLENGE", targetId: c.id, ruling: "REJECTED" } })).toBe("already resolved: VOID")
  })
})
