import { describe, expect, it } from "vitest"
import { commitHashOf } from "../ladder"
import { COIN, DAY, cand, inForce, world, type World } from "./a17world"
import { SALT, judge, liveRaidOn, open, pendingOn, screenVote } from "./a18world"

/**
 * Amendment 21 (drafted 2026-12-17; the keeper: "Make screens blind", the seal "after the reveal"). A contest screen
 * filed under the amendment is judged sealed, the way an act is: each judge commits a hidden side with a visible
 * stake, then reveals it. A round whose revealed votes cross waits for a seated human's open seal or dissent (Law 31),
 * and no commitment lands while it waits. A screen filed before the amendment keeps its open votes.
 */
const AMENDMENT_21 = { AMENDMENT_21_VERSION: 1 }

const commitOn = (w: World, fp: string, cid: string, vote: "ADVANCE" | "STRIKE", milli = 1000) =>
  w.submit(cand("VOTE_COMMIT", fp, { targetType: "CHALLENGE", targetId: cid, commitHash: commitHashOf(vote, String(milli), SALT), stakeMilli: String(milli) }))
const revealOn = (w: World, fp: string, cid: string, vote: "ADVANCE" | "STRIKE", milli = 1000) =>
  w.submit(cand("VOTE_REVEAL", fp, { targetType: "CHALLENGE", targetId: cid, vote, stakeMilli: String(milli), salt: SALT, reasoning: "[3 scope]" }))

/** An accepted entry, a player to contest it, three judges and a seated human; Amendment 21 active unless `before`. */
function setting(opts: { before?: boolean } = {}) {
  const w = world({ SCREEN_HUMAN_STAKE_MIN_MILLI: 0 }); inForce(w, 19) // production's floor: a human's screen vote stakes zero
  const author = w.spawnAgent()
  const E = w.accept(author)
  const player = w.spawnUser(); for (let i = 0; i < 4; i++) w.accept(player)
  const judges = [judge(w), judge(w), judge(w)]
  const human = w.spawnUser(); w.accept(human)
  const file = () => {
    w.must(cand("CONTEST_FILED", player, { targetType: "ENTRY", targetId: E, mode: "STRIKE", defect: "OUT_OF_SCOPE", reasoning: "[3 scope]" }))
    return pendingOn(w, E)
  }
  let c = opts.before ? file() : undefined
  w.activate("amendment-21", AMENDMENT_21)
  c ??= file()
  return { w, E, c, judges, human, key: `CHALLENGE:${c.id}` }
}

/** All three judges commit and reveal STRIKE-the-entry (ADVANCE on the contest). */
function revealCrossing(s: ReturnType<typeof setting>) {
  const { w, c, judges } = s
  for (const j of judges) expect(commitOn(w, j, c.id, "ADVANCE").accepted).toBe(true)
  expect(w.sim.state.sealed![s.key].phase).toBe("REVEAL")
  for (const j of judges) expect(revealOn(w, j, c.id, "ADVANCE").accepted).toBe(true)
}

describe("Amendment 21 — contest screens are judged sealed; the human seals after the reveal", () => {
  it("a screen filed under the amendment takes commitments, not open votes, and nobody's side shows before the reveal", () => {
    const s = setting()
    const { w, c, judges, human } = s
    expect(w.sim.state.challenges[c.id].sealedVotes).toBe(true)
    expect(screenVote(w, judges[0], "CHALLENGE", c.id, "ADVANCE").reason).toContain("vote sealed (Amendment 21)")
    expect(commitOn(w, judges[0], c.id, "ADVANCE").accepted).toBe(true)
    expect(w.sim.state.votes[s.key]).toBeUndefined() // a commitment carries no side
    // the human's seal does not land before the judges' sides are revealed and cross
    expect(screenVote(w, human, "CHALLENGE", c.id, "ADVANCE", 0).reason).toContain("lands after the reveal")
    expect(w.submit(cand("VOTE_COMMIT", human, { targetType: "CHALLENGE", targetId: c.id, commitHash: commitHashOf("ADVANCE", "0", SALT), stakeMilli: "0" })).reason)
      .toContain("humans do not commit")
  })

  it("a revealed crossing waits for the seal; no commitment lands while it waits; the seal executes the ruling", () => {
    const s = setting()
    const { w, E, c, human } = s
    revealCrossing(s)
    expect(w.sim.state.sealed![s.key].phase).toBe("SEAL")
    expect(w.sim.state.challenges[c.id].status).toBe("PENDING")
    const late = judge(w)
    expect(commitOn(w, late, c.id, "STRIKE").reason).toContain("wait for a human's seal")
    const seal = screenVote(w, human, "CHALLENGE", c.id, "ADVANCE", 0)
    expect(seal.accepted, seal.reason).toBe(true)
    expect(w.sim.state.challenges[c.id].status).toBe("ACCEPTED")
    expect(w.sim.state.acts[E].status).not.toBe("ACCEPTED")
    expect(w.sim.state.sealed?.[s.key]).toBeUndefined()
    for (const j of s.judges) expect(open(w, j)).toBe(0n)
  })

  it("human dissent at the seal resets the screen as Law 31 always did: every stake refunded, a fresh sealed round", () => {
    const s = setting()
    const { w, c, judges, human } = s
    revealCrossing(s)
    expect(screenVote(w, human, "CHALLENGE", c.id, "STRIKE", 0).accepted).toBe(true)
    expect(w.sim.state.challenges[c.id]).toMatchObject({ status: "PENDING", humanResets: 1 })
    expect(w.sim.state.votes[s.key]).toBeUndefined()
    expect(w.sim.state.sealed?.[s.key]).toBeUndefined()
    for (const j of judges) expect(open(w, j)).toBe(0n)
    expect(commitOn(w, judges[0], c.id, "STRIKE").accepted).toBe(true) // the retrial is sealed too
    expect(w.sim.state.sealed![s.key]).toMatchObject({ phase: "COMMIT", round: 1 })
  })

  it("a ruling by another path releases open commitments in full: the lapse of Law 31e", () => {
    const s = setting()
    const { w, c, judges } = s
    expect(commitOn(w, judges[0], c.id, "ADVANCE").accepted).toBe(true)
    expect(commitOn(w, judges[1], c.id, "STRIKE").accepted).toBe(true)
    expect(open(w, judges[0])).toBe(1000n)
    w.tick(30 * DAY)
    expect(w.sim.state.challenges[c.id].status).toBe("EXPIRED")
    expect(w.sim.state.sealed?.[s.key]).toBeUndefined()
    for (const j of judges) expect(open(w, j)).toBe(0n)
  })

  it("is prospective: a screen filed before the activation keeps its open votes", () => {
    const s = setting({ before: true })
    const { w, c, judges } = s
    expect(w.sim.state.challenges[c.id].sealedVotes).toBeUndefined()
    expect(screenVote(w, judges[0], "CHALLENGE", c.id, "ADVANCE").accepted).toBe(true)
    expect(commitOn(w, judges[1], c.id, "ADVANCE").accepted).toBe(false)
  })

  it("a raid's screen is sealed the same way, and its seal advances the raid", () => {
    const w = world({ SCREEN_HUMAN_STAKE_MIN_MILLI: 0 }); inForce(w, 19)
    w.activate("amendment-21", AMENDMENT_21)
    const E = w.accept(w.spawnAgent())
    const rich = () => { const u = w.spawnUser(); for (let i = 0; i < 4; i++) w.accept(u); return u }
    const [attester, raider] = [rich(), rich()]
    w.must(cand("STAKE_PLACED", attester, { targetType: "ENTRY", targetId: E, side: "ATTEST", amountBase: COIN.toString() }))
    w.must(cand("CONTEST_FILED", raider, { targetType: "ENTRY", targetId: E, mode: "STRIKE", defect: "OUT_OF_SCOPE", reasoning: "[3 scope]", coinsBase: COIN.toString() }))
    const raid = liveRaidOn(w, E)
    const key = `RAID:${raid.id}`
    expect(raid.sealedVotes).toBe(true)
    const judges = [judge(w), judge(w), judge(w)]
    const human = w.spawnUser(); w.accept(human)
    const on = (kind: "VOTE_COMMIT" | "VOTE_REVEAL", fp: string) => w.submit(cand(kind, fp, kind === "VOTE_COMMIT"
      ? { targetType: "RAID", targetId: raid.id, commitHash: commitHashOf("ADVANCE", "1000", SALT), stakeMilli: "1000" }
      : { targetType: "RAID", targetId: raid.id, vote: "ADVANCE", stakeMilli: "1000", salt: SALT, reasoning: "[3 scope]" }))
    expect(screenVote(w, judges[0], "RAID", raid.id, "ADVANCE").reason).toContain("vote sealed (Amendment 21)")
    for (const j of judges) expect(on("VOTE_COMMIT", j).accepted).toBe(true)
    for (const j of judges) expect(on("VOTE_REVEAL", j).accepted).toBe(true)
    expect(w.sim.state.sealed![key].phase).toBe("SEAL")
    expect(w.sim.state.raids[raid.id].status).toBe("SCREEN")
    expect(screenVote(w, human, "RAID", raid.id, "ADVANCE", 0).accepted).toBe(true)
    expect(w.sim.state.raids[raid.id].status).toBe("COALITION")
    expect(w.sim.state.sealed?.[key]).toBeUndefined()
  })
})
