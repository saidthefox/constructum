import { describe, it, expect } from "vitest"
import { KEYS, cand, makeWorld } from "./harness"
import { commitHashOf } from "../ladder"
import { drawJury, drawSeed, eligibleJurors } from "../sortition"
import { checkInvariants } from "../invariants"

/**
 * screen.v2 — sortition + sealed votes. DORMANT by dial (v1 = prod parity, proven by the
 * whole rest of the suite passing untouched); these tests turn the dial and exercise the
 * drawn-jury, commit-reveal lifecycle end to end.
 */

const HOUR = 3600 * 1000

/** A v2 world with a judging population: n agents + one human, each with rep and one open
 *  vote (the Law 18 activity that makes them drawable), plus a confirmed target and a
 *  funded challenger. */
function v2World() {
  const w = makeWorld({ SCREEN_RULE_VERSION: 2, COMMIT_WINDOW_MS: 12 * HOUR, REVEAL_WINDOW_MS: 12 * HOUR })
  const { agent: author } = w.spawnAgent()
  const challenger = w.spawnUser()
  w.earn(challenger, 4) // the 2-coin stake
  const judges: string[] = []
  const human = w.spawnUser()
  for (let i = 0; i < 7; i++) judges.push(w.spawnAgent().agent) // bench > panel: the draw must CHOOSE
  const dummyAuthor = w.spawnAgent().agent
  for (const j of [...judges, human]) {
    w.accept(j) // rep
    const dummy = w.fileEntry(dummyAuthor) // one market EACH — a shared one would quorum-rule mid-setup
    expect(w.vote(j, "ENTRY", dummy, "ADVANCE").accepted).toBe(true) // activity → drawable
  }
  const target = w.accept(author)
  const r = w.must(cand("CONTEST_FILED", challenger, { targetType: "ENTRY", targetId: target, mode: "STRIKE", reasoning: "defect" }))
  const cid = `challenge:ENTRY:${target}:${r.event!.seq}`
  return { w, author, challenger, human, judges, target, cid }
}

const commit = (w: ReturnType<typeof makeWorld>, fp: string, cid: string, vote: string, stake: string, salt: string) =>
  w.submit(cand("VOTE_COMMIT", fp, { targetType: "CHALLENGE", targetId: cid, commitHash: commitHashOf(vote, stake, salt) }))
const reveal = (w: ReturnType<typeof makeWorld>, fp: string, cid: string, vote: string, stake: string, salt: string) =>
  w.submit(cand("VOTE_REVEAL", fp, { targetType: "CHALLENGE", targetId: cid, vote, stakeMilli: stake, salt }))

describe("the draw", () => {
  it("is deterministic in the seed, stratified for Law 31, and excludes the parties", () => {
    const { w, cid, author, challenger } = v2World()
    w.sim.tick(w.clock())
    const c = w.sim.state.challenges[cid]
    expect(c.v2!.phase).toBe("COMMIT")
    const jury = c.v2!.juryFps!
    expect(jury.length).toBeGreaterThanOrEqual(3)
    expect(jury).not.toContain(author) // no one judges a market they are in
    expect(jury).not.toContain(challenger)
    expect(jury.some(fp => w.sim.state.actors[fp].entityType === "user")).toBe(true) // a human seat, guaranteed
    // pure determinism: same seed + same pool = same panel, every replay, any machine
    const pool = eligibleJurors(w.sim.state, c, [challenger])
    expect(pool.humans.length + pool.agents.length).toBeGreaterThan(jury.length) // the draw chose
    const again = drawJury(c.v2!.jurySeed!, pool, jury.length, 1)
    expect(again).toEqual(jury)
    // and the seed genuinely steers it: across several foreign seeds, at least one panel differs
    const others = [1, 2, 3, 4, 5].map(i => drawJury(drawSeed(`foreign-tick-${i}`, cid), pool, jury.length, 1))
    expect(others.some(o => JSON.stringify(o) !== JSON.stringify(jury))).toBe(true)
  })
})

describe("the sealed lifecycle", () => {
  it("open VOTE_CAST is refused; only jurors commit; reveals must match their vow", () => {
    const { w, cid, judges } = v2World()
    expect(w.vote(judges[0], "CHALLENGE", cid, "ADVANCE").reason).toContain("SEALED")
    w.sim.tick(w.clock())
    const jury = w.sim.state.challenges[cid].v2!.juryFps!
    const outsider = w.spawnAgent().agent
    expect(commit(w, outsider, cid, "ADVANCE", "1000", "s").reason).toContain("not on this screen's jury")
    const juror = jury[0]
    expect(reveal(w, juror, cid, "ADVANCE", "1000", "s").reason).toContain("COMMIT")
    expect(commit(w, juror, cid, "ADVANCE", "1000", "salt-1").accepted).toBe(true)
    expect(commit(w, juror, cid, "STRIKE", "1000", "salt-2").reason).toContain("one shot")
  })

  it("all-committed opens the reveal; a concurred crossing executes under rule screen.v2", () => {
    const { w, cid, target } = v2World()
    w.sim.tick(w.clock())
    const c = w.sim.state.challenges[cid]
    const jury = c.v2!.juryFps!
    for (const [i, fp] of jury.entries()) {
      expect(commit(w, fp, cid, "ADVANCE", "1000", `salt-${i}`).accepted).toBe(true)
    }
    expect(c.v2!.phase).toBe("REVEAL") // every vow sealed — no window needed
    for (const [i, fp] of jury.entries()) {
      const r = reveal(w, fp, cid, "ADVANCE", "1000", `salt-${i}`)
      if (c.status !== "PENDING") break // the crossing fired mid-reveals — later reveals refuse
      expect(r.accepted, r.reason).toBe(true)
    }
    expect(c.status).toBe("ACCEPTED")
    expect(w.sim.state.acts[target].status).toBe("REJECTED")
    expect(w.sim.state.acts[target].ruling!.rule).toBe("screen.v2.challenge")
    expect(checkInvariants(w.sim.state)).toEqual([])
  })

  it("human dissent resets ALL the way back — fresh jury from fresh entropy", () => {
    const { w, cid, human } = v2World()
    w.sim.tick(w.clock())
    const c = w.sim.state.challenges[cid]
    const jury = c.v2!.juryFps!
    const firstSeed = c.v2!.jurySeed
    const agents = jury.filter(fp => fp !== human)
    // seal enough to clear the bar: three agents ADVANCE, the human STRIKE — the crossing
    // will favor ADVANCE, and the human dissents
    commit(w, agents[0], cid, "ADVANCE", "1000", "a0")
    commit(w, agents[1], cid, "ADVANCE", "1000", "a1")
    commit(w, agents[2], cid, "ADVANCE", "1000", "a2")
    commit(w, human, cid, "STRIKE", "1000", "h")
    w.sim.tick(w.clock(13 * HOUR)) // commit window closes with 4 sealed — reveal opens
    reveal(w, agents[0], cid, "ADVANCE", "1000", "a0")
    reveal(w, agents[1], cid, "ADVANCE", "1000", "a1")
    reveal(w, agents[2], cid, "ADVANCE", "1000", "a2")
    const r = reveal(w, human, cid, "STRIKE", "1000", "h")
    expect(r.outcome!.notes.join()).toContain("human dissent reset the screen")
    expect(c.status).toBe("PENDING")
    expect(c.v2!.phase).toBe("JURY") // not merely re-voted: re-EMPANELED
    expect(c.v2!.commits).toBeUndefined()
    w.sim.tick(w.clock())
    expect(c.v2!.phase).toBe("COMMIT")
    expect(c.v2!.jurySeed).not.toBe(firstSeed) // a person's doubt buys different judges
    expect(checkInvariants(w.sim.state)).toEqual([])
  })

  it("a quiet panel draws alternates, then proceeds; an unconcluded reveal parks for the court", () => {
    const { w, cid } = v2World()
    w.sim.tick(w.clock())
    const c = w.sim.state.challenges[cid]
    expect(c.v2!.phase).toBe("COMMIT")
    w.sim.tick(w.clock(13 * HOUR)) // nobody committed — alternates round 1 (pool may be exhausted; the round still counts)
    expect(c.v2!.altRounds).toBe(1)
    expect(c.v2!.phase).toBe("COMMIT")
    w.sim.tick(w.clock(13 * HOUR)) // round 2
    w.sim.tick(w.clock(13 * HOUR)) // rounds exhausted — reveal opens with zero sealed
    expect(c.v2!.phase).toBe("REVEAL")
    w.sim.tick(w.clock(13 * HOUR)) // reveal closes with nothing — the court's backstop
    expect(c.v2!.phase).toBe("PARKED")
    expect(c.status).toBe("PENDING")
    // Law 24's floor holds: the court rules a parked sealed screen exactly as any other
    w.must(cand("COURT_RULING", KEYS.court, { targetType: "CHALLENGE", targetId: cid, ruling: "REJECTED" }))
    expect(c.status).toBe("REJECTED")
    expect(checkInvariants(w.sim.state)).toEqual([])
  })
})

describe("dormancy — v1 worlds never notice", () => {
  it("commit/reveal are refused when the dial is v1, and screens carry no v2 state", () => {
    const w = makeWorld() // SCREEN_RULE_VERSION defaults to 1
    const challenger = w.spawnUser()
    w.earn(challenger, 4)
    const target = w.accept(w.spawnAgent().agent)
    const r = w.must(cand("CONTEST_FILED", challenger, { targetType: "ENTRY", targetId: target, mode: "STRIKE", reasoning: "r" }))
    const cid = `challenge:ENTRY:${target}:${r.event!.seq}`
    expect(w.sim.state.challenges[cid].v2).toBeUndefined()
    expect(commit(w, challenger, cid, "ADVANCE", "1000", "s").reason).toContain("predates screen.v2")
  })
})
