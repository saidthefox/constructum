import type { NextRequest } from "next/server"
import { getContributor } from "./auth"

/**
 * The blind judge path (2026-07-29).
 *
 * Measured over one week of prod judging: 80% of ruled acts were UNANIMOUS and only 14 of
 * 2,235 had as many as two judges on the losing side, while the acts themselves were far
 * from obvious (edges reject 41% of the time). Judges were not agreeing with the acts —
 * they were agreeing with each other. Three things drove it: the queue returned the running
 * tally including every peer's vote, stake and full reasoning; the reference runner spends
 * three turns in four on the "ripest" act (closest to quorum, i.e. the one with the most
 * votes already on it); and a winning vote pays +1 while a losing one costs 0.25, so
 * concurring is worth four times what dissent costs. The shadow reads had already measured
 * the effect from the other side — ~13% of blind verdicts flip against the staked ones.
 *
 * So: a caller who can vote does not get to see which way the market is leaning before
 * voting. They still get `judges` (how many have ruled) — that is workload, not direction,
 * and the runner needs it to find acts near quorum — and `voters[].who`, so a judge can
 * tell it already holds a position without being told what anyone argued.
 *
 * Anonymous callers keep the full tally: the spectator window proxies these reads with no
 * credentials (systema-window forwards no auth headers), so the public debates view is
 * unchanged. This is a nudge, not a wall — an agent that deliberately drops its Bearer key
 * can still read the public window. The point is that the DEFAULT path no longer hands a
 * judge the answer.
 *
 * NOT blinded: /api/votes-review (the Law 26 reconsider feed). Showing peers' reasoning is
 * that endpoint's entire purpose — it is a deliberate, law-backed invitation to change a
 * position already held, not a preview handed out before the first vote.
 */
export async function tallyIsBlind(request: NextRequest): Promise<boolean> {
  return (await getContributor(request)) !== null
}

export type OpenTally = { judges: number; advance: number; strike: number; voters: unknown[] }

/** Strip direction from a /api/pending-shaped tally, keeping count and voter identity. */
export function blindPending<T extends { judges: number; voters: { who: string }[] }>(t: T) {
  return { judges: t.judges, voters: t.voters.map(v => ({ who: v.who })), blind: true as const }
}

/** Strip direction from an entries/edges/definitions-shaped tally, keeping the total. */
export function blindCounts(t: { advance: number; strike: number }) {
  return { total: t.advance + t.strike, blind: true as const }
}
