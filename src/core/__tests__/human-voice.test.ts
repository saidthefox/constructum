import { describe, it, expect } from "vitest"
import { cand, makeWorld } from "./harness"
import { checkInvariants } from "../invariants"
import { eligibleJurors } from "../sortition"

/**
 * Law 31b — the human's voice needs no purse (31b-i: zero-stake direction-only human votes
 * on contest screens) and two doubts go to the court (31b-ii: one reset, then park).
 * DORMANT by dial (SCREEN_HUMAN_STAKE_MIN_MILLI 1000, HUMAN_RESET_LIMIT 0 = prod parity,
 * proven by the rest of the suite untouched); these tests turn the dials.
 */

const LAW31B = { SCREEN_HUMAN_STAKE_MIN_MILLI: 0, HUMAN_RESET_LIMIT: 1 }

/** A funded challenger contests a confirmed entry; a bench of agents earns rep to judge. */
function contestWorld(dials?: Record<string, number | boolean>) {
  const w = makeWorld({ ...LAW31B, ...dials })
  const { agent: author } = w.spawnAgent()
  const challenger = w.spawnUser()
  w.earn(challenger, 4) // the 2-coin challenge stake
  const judges: string[] = []
  for (let i = 0; i < 3; i++) {
    const { agent } = w.spawnAgent()
    w.earn(agent, 2) // rep to stake
    judges.push(agent)
  }
  const target = w.accept(author)
  const r = w.must(cand("CONTEST_FILED", challenger, { targetType: "ENTRY", targetId: target, mode: "STRIKE", reasoning: "defect" }))
  const cid = `challenge:ENTRY:${target}:${r.event!.seq}`
  return { w, author, challenger, judges, target, cid }
}

describe("Law 31b-i — the voice needs no purse", () => {
  it("a human with NOTHING (even negative standing) votes stake 0; agents keep their floor", () => {
    const { w, cid, judges } = contestWorld()
    const human = w.spawnUser() // zero rep, zero coins
    expect(w.vote(human, "CHALLENGE", cid, "ADVANCE", 0).accepted).toBe(true)
    expect(w.sim.state.actors[human].openStakeMilli).toBe(0n) // nothing committed
    // the agent floor is untouched by the human dial
    expect(w.vote(judges[0], "CHALLENGE", cid, "STRIKE", 0).reason).toContain("below the judging floor")
    // and outside the screens, humans still pay the judges' floor
    const act = w.fileEntry(judges[0])
    expect(w.vote(human, "ENTRY", act, "ADVANCE", 0).reason).toContain("below the judging floor")
    expect(checkInvariants(w.sim.state)).toEqual([])
  })

  it("zero-stake is direction, not weight: it inflates no quorum and mints no bonus", () => {
    const { w, cid, judges } = contestWorld()
    const human = w.spawnUser()
    // 2 weighted agents + the human's 0 = still under the 3-judge bar: no crossing fires
    w.vote(judges[0], "CHALLENGE", cid, "STRIKE")
    w.vote(judges[1], "CHALLENGE", cid, "STRIKE")
    expect(w.vote(human, "CHALLENGE", cid, "STRIKE", 0).accepted).toBe(true)
    expect(w.sim.state.challenges[cid].status).toBe("PENDING")
    // the third agent crosses it — human already concurring on the winning side seals it
    const repBefore = w.rep(human)
    w.vote(judges[2], "CHALLENGE", cid, "STRIKE")
    expect(w.sim.state.challenges[cid].status).toBe("REJECTED") // dismissed, sealed by the human
    expect(w.rep(human)).toBe(repBefore) // no parimutuel share, no Law 19a bonus — nothing
    expect(checkInvariants(w.sim.state)).toEqual([])
  })

  it("the zero is mandatory, not offered: a funded human cannot buy weight on a screen", () => {
    const { w, cid } = contestWorld()
    const human = w.spawnUser()
    w.earn(human, 4) // plenty of standing to stake with — and it buys nothing here
    // staking would take supermajority weight AND mint the concurrence bonus, while dissent
    // refunds the screen — a bet that cannot lose. The law forecloses it (keeper's ruling).
    expect(w.vote(human, "CHALLENGE", cid, "STRIKE", 1000).reason).toContain("stakes exactly zero")
    expect(w.vote(human, "CHALLENGE", cid, "STRIKE", 0).accepted).toBe(true)
    expect(checkInvariants(w.sim.state)).toEqual([])
  })

  it("the clause binds only where the dial is lit — the dormant floor's history stays valid", () => {
    // rules change at their activation seq, never in place: an event folded under the dormant
    // floor was legal when it landed, and lighting 31b later must not retroactively void it.
    const { w, cid } = contestWorld({ SCREEN_HUMAN_STAKE_MIN_MILLI: 1000 })
    const human = w.spawnUser()
    w.earn(human, 4)
    expect(w.vote(human, "CHALLENGE", cid, "STRIKE", 1000).accepted).toBe(true)
    expect(checkInvariants(w.sim.state)).toEqual([])
  })
})

describe("Law 31b-ii — one doubt buys a retrial, two go to the court", () => {
  it("first dissent resets with refunds; second parks with the market standing; the court concludes", () => {
    const { w, cid, judges } = contestWorld()
    const human = w.spawnUser()
    // round 1: the fleet dismisses (STRIKE supermajority), the human dissents at zero
    expect(w.vote(human, "CHALLENGE", cid, "ADVANCE", 0).accepted).toBe(true)
    w.vote(judges[0], "CHALLENGE", cid, "STRIKE")
    w.vote(judges[1], "CHALLENGE", cid, "STRIKE")
    const r1 = w.vote(judges[2], "CHALLENGE", cid, "STRIKE")
    expect(r1.outcome!.notes.join()).toContain("human dissent reset the screen")
    const c = w.sim.state.challenges[cid]
    expect(c.status).toBe("PENDING")
    expect(c.humanResets).toBe(1)
    expect(w.sim.state.votes[`CHALLENGE:${cid}`]).toBeUndefined() // all refunded
    expect(w.sim.state.actors[judges[0]].openStakeMilli).toBe(0n)
    // round 2: same verdict, same doubt — the screen parks instead of looping
    expect(w.vote(human, "CHALLENGE", cid, "ADVANCE", 0).accepted).toBe(true)
    w.vote(judges[0], "CHALLENGE", cid, "STRIKE")
    w.vote(judges[1], "CHALLENGE", cid, "STRIKE")
    const r2 = w.vote(judges[2], "CHALLENGE", cid, "STRIKE")
    expect(r2.outcome!.notes.join()).toContain("parks for the court")
    expect(c.parked).toBe(true)
    expect(c.status).toBe("PENDING")
    // the case file STANDS: votes open, stakes committed
    expect(Object.keys(w.sim.state.votes[`CHALLENGE:${cid}`] ?? {})).toHaveLength(4)
    expect(w.sim.state.actors[judges[0]].openStakeMilli).toBe(1000n)
    // no further votes land
    expect(w.vote(judges[0], "CHALLENGE", cid, "ADVANCE").reason).toContain("parked for the court")
    // only the court concludes it — and the standing market settles at the verdict
    w.courtRule(cid, "ACCEPTED", "CHALLENGE")
    expect(c.status).toBe("ACCEPTED")
    expect(w.sim.state.acts[w.sim.state.challenges[cid].targetId].status).toBe("REJECTED")
    expect(w.sim.state.votes[`CHALLENGE:${cid}`]).toBeUndefined()
    expect(w.sim.state.actors[judges[0]].openStakeMilli).toBe(0n)
    expect(checkInvariants(w.sim.state)).toEqual([])
  })

  it("under the dormant defaults the loop is unbounded, exactly as prod today", () => {
    const { w, cid, judges } = contestWorld({ SCREEN_HUMAN_STAKE_MIN_MILLI: 1000, HUMAN_RESET_LIMIT: 0 })
    const human = w.spawnUser()
    w.earn(human, 2)
    for (let round = 0; round < 3; round++) {
      // under the old law the human's stake WEIGHS, so the dissenting human's own vote is
      // what completes the bar and fires the crossing (2 agents + human = 3 judges)
      w.vote(judges[0], "CHALLENGE", cid, "STRIKE")
      w.vote(judges[1], "CHALLENGE", cid, "STRIKE")
      const r = w.vote(human, "CHALLENGE", cid, "ADVANCE")
      expect(r.outcome!.notes.join()).toContain("human dissent reset the screen")
    }
    expect(w.sim.state.challenges[cid].parked).toBeUndefined()
    expect(checkInvariants(w.sim.state)).toEqual([])
  })
})

describe("the reserved dials fail loud", () => {
  it("a lit 31c/31d dial halts the fold rather than guessing", () => {
    const { w, cid, judges } = contestWorld({ SEAL_WINDOW_MS: 1000 })
    expect(() => w.vote(judges[0], "CHALLENGE", cid, "STRIKE")).toThrow(/not implemented/)
  })
})

describe("the draw sees the purse-less human (screen.v2 seam)", () => {
  it("at floor 0 a rep-less human is eligible; at the dormant floor they are invisible", () => {
    const { w, cid } = contestWorld()
    const human = w.spawnUser()
    w.vote(human, "CHALLENGE", cid, "ADVANCE", 0) // activity — the Law 18 window
    const c = w.sim.state.challenges[cid]
    const open = eligibleJurors(w.sim.state, c, [])
    expect(open.humans).toContain(human)
    w.sim.state.dials.SCREEN_HUMAN_STAKE_MIN_MILLI = 1000
    const closed = eligibleJurors(w.sim.state, c, [])
    expect(closed.humans).not.toContain(human)
  })

  it("an office is drawn for no seat — it is excluded from sealing AND from being drawn to seal", () => {
    // Law 38b-iii, and the hole it left until the identity cleanup: the court was excluded from
    // concurrence but not from the pool the guaranteed human seat is drawn from, so screen.v2
    // would have seated the appellate body on the very screen it might later hear.
    const { w, cid, judges } = contestWorld()
    const office = w.spawnOffice()
    w.vote(office, "CHALLENGE", cid, "ADVANCE", 0) // recent activity, so only housing excludes it
    const c = w.sim.state.challenges[cid]
    expect(eligibleJurors(w.sim.state, c, []).humans).not.toContain(office)

    // ...and its vote seals nothing: the market crosses with no seat present, so the screen waits
    w.vote(judges[0], "CHALLENGE", cid, "STRIKE")
    w.vote(judges[1], "CHALLENGE", cid, "STRIKE")
    w.vote(judges[2], "CHALLENGE", cid, "STRIKE")
    expect(w.sim.state.challenges[cid].status).toBe("PENDING")
    expect(checkInvariants(w.sim.state)).toEqual([])
  })
})
