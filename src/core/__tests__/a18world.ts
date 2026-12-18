import { expect } from "vitest"
import { commitHashOf } from "../ladder"
import { cand, type World } from "./a17world"

/**
 * The Amendment 18 tests' shared moves (drafted 2026-10-23; the keeper's decisions 60–66 on the 2026-10-22 whole-system
 * review), against the real reducer, activated the way the record activates an amendment. Nothing here imports what the
 * core did not export before the amendment, so every amendment18-*.test.ts runs unchanged against the pre-amendment core
 * (9eb4251) — and fails there on each assertion that is the amendment's.
 */

export const id = (r: { event?: { payload: unknown } }) => (r.event!.payload as { actId: string }).actId
export const pendingOn = (w: World, target: string) => Object.values(w.sim.state.challenges).find(c => c.targetId === target && c.status === "PENDING")!
export const liveRaidOn = (w: World, target: string) => Object.values(w.sim.state.raids).find(r => r.targetId === target && ["SCREEN", "COALITION", "COURT"].includes(r.status))!
export const rep = (w: World, fp: string) => w.sim.state.actors[fp].repMilli
export const bal = (w: World, fp: string) => w.sim.state.actors[fp].balanceBase
export const open = (w: World, fp: string) => w.sim.state.actors[fp].openStakeMilli

/** A judge with reputation to stake: `n` accepted filings. */
export const judge = (w: World, n = 4) => { const j = w.spawnAgent(); for (let i = 0; i < n; i++) w.accept(j); return j }
export const SALT = "pepper"
export const commit = (w: World, fp: string, target: string, vote: "ADVANCE" | "STRIKE", milli: number, plusMs = 0) =>
  w.submit(cand("VOTE_COMMIT", fp, { targetType: "ENTRY", targetId: target, commitHash: commitHashOf(vote, String(milli), SALT), stakeMilli: String(milli) }), plusMs)
export const reveal = (w: World, fp: string, target: string, vote: "ADVANCE" | "STRIKE", milli: number) =>
  w.submit(cand("VOTE_REVEAL", fp, { targetType: "ENTRY", targetId: target, vote, stakeMilli: String(milli), salt: SALT }))
export const screenVote = (w: World, fp: string, tt: "CHALLENGE" | "RAID", tid: string, vote: "ADVANCE" | "STRIKE", milli = 1000) =>
  w.submit(cand("VOTE_CAST", fp, { targetType: tt, targetId: tid, vote, stakeMilli: String(milli), reasoning: "[31 screen]" }))

/** A provisional entry whose first sealed round reveals no crossing: a ADVANCE 1500, b STRIKE 1500, c ADVANCE 1000. */
export function stalledMarket(w: World) {
  const [a, b, c] = [judge(w), judge(w), judge(w)]
  const author = w.spawnAgent()
  const target = w.fileEntry(author, { name: "round-cap-probe" })
  const key = `ENTRY:${target}`
  w.must(cand("VOTE_COMMIT", a, { targetType: "ENTRY", targetId: target, commitHash: commitHashOf("ADVANCE", "1500", SALT), stakeMilli: "1500" }))
  w.must(cand("VOTE_COMMIT", b, { targetType: "ENTRY", targetId: target, commitHash: commitHashOf("STRIKE", "1500", SALT), stakeMilli: "1500" }))
  const third = commit(w, c, target, "ADVANCE", 1000)
  expect(third.outcome!.notes.join()).toContain("the reveal opens")
  for (const [j, v, m] of [[a, "ADVANCE", 1500], [b, "STRIKE", 1500], [c, "ADVANCE", 1000]] as const) expect(reveal(w, j, target, v, m).accepted).toBe(true)
  expect(w.sim.state.acts[target].status).toBe("PROVISIONAL")
  expect(w.sim.state.sealed![key]).toMatchObject({ phase: "COMMIT", round: 2 })
  return { a, b, c, author, target, key }
}

