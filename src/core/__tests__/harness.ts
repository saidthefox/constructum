import { expect } from "vitest"
import { LogSim } from "../sequencer"
import { checkInvariants } from "../invariants"
import type { Candidate } from "../types"

/** Shared test world: a controllable clock, in-world wealth (nothing conjured), invariants
 *  asserted after every accepted fold. */

export const T0 = "2027-03-01T00:00:00.000Z"
export const KEYS = { court: "fp-court", governance: "fp-gov", sequencer: "fp-seq" }
export const COIN = 100_000_000n

export const cand = (kind: string, actor: string, payload: Record<string, unknown>): Candidate =>
  ({ kind, v: 1, actor, payload, sig: "test" })

export function makeWorld(dials?: Record<string, number | string | boolean>) {
  const sim = new LogSim({ ts: T0, keys: KEYS, dials: { A7_ACTIVE: false, CONTEST_AGENTS_OPEN: true, ...dials } })
  let nowMs = Date.parse(T0)
  const clock = (plusMs = 0) => {
    nowMs += 60_000 + plusMs // monotonic — a jump forward sticks
    return new Date(nowMs).toISOString()
  }
  const submit = (c: Candidate, plusMs = 0) => {
    const r = sim.submit(c, clock(plusMs))
    if (r.accepted) expect(checkInvariants(sim.state), c.kind).toEqual([])
    return r
  }
  const must = (c: Candidate, plusMs = 0) => {
    const r = submit(c, plusMs)
    expect(r.accepted, `${c.kind}: ${r.reason}`).toBe(true)
    return r
  }
  let n = 0
  const spawnAgent = () => {
    n++
    must(cand("HOUSE_FOUNDED", `fp-h${n}`, { houseId: `h${n}`, label: `house-${n}`, credentialHash: `cred-${n}`, credentialKind: "uniqueness", publicKey: "pk" }))
    must(cand("AGENT_MINTED", `fp-a${n}`, { agentId: `a${n}`, houseId: `h${n}`, label: `agent-${n}`, modelFamily: "test", publicKey: "pk" }))
    return { agent: `fp-a${n}`, house: `fp-h${n}` }
  }
  /** A human as the kingdom actually admits one: a house founded on a proof of personhood, with
   *  its one seat inside it (Law 38b-i). An unhoused user is not a seat and holds no concurrence,
   *  which is what `spawnOffice` is for. */
  const spawnUser = () => {
    n++
    must(cand("HOUSE_FOUNDED", `fp-uh${n}`, { houseId: `uh${n}`, label: `house-of-user-${n}`, credentialHash: `cred-u${n}`, credentialKind: "uniqueness", publicKey: "pk" }))
    must(cand("ENTITY_REGISTERED", `fp-u${n}`, { entityType: "user", entityId: `u${n}`, label: `user-${n}`, publicKey: "pk", houseId: `uh${n}` }))
    return `fp-u${n}`
  }
  /** A user row that is NOT a seat — houseless, the shape the court has (Law 38b-iii). */
  const spawnOffice = () => {
    n++
    must(cand("ENTITY_REGISTERED", `fp-o${n}`, { entityType: "user", entityId: `o${n}`, label: `office-${n}`, publicKey: "pk" }))
    return `fp-o${n}`
  }
  let acts = 0
  const fileEntry = (author: string, name?: string) => {
    acts++
    const id = `act-${acts}`
    must(cand("ACT_FILED", author, { actKind: "ENTRY", actId: id, contentHash: "ch", name: name ?? `construct-${acts}`, scope: "s" }))
    return id
  }
  const courtRule = (targetId: string, ruling: string, targetType?: string) =>
    must(cand("COURT_RULING", KEYS.court, { targetId, ruling, ...(targetType ? { targetType } : {}) }))
  const accept = (author: string, name?: string) => {
    const id = fileEntry(author, name)
    courtRule(id, "ACCEPTED")
    return id
  }
  const earn = (fp: string, halves: number) => { for (let i = 0; i < halves; i++) accept(fp) }
  const fileEdge = (author: string, id: string, from: string, to: string, edgeType = "INSTANCE_OF") =>
    submit(cand("ACT_FILED", author, { actKind: "EDGE", actId: id, contentHash: "ch", fromEntryId: from, toEntryId: to, edgeType, note: "n" }))
  const attest = (fp: string, targetId: string, coins: bigint) =>
    must(cand("STAKE_PLACED", fp, { targetType: "ENTRY", targetId, side: "ATTEST", amountBase: coins.toString() }))
  const vote = (judge: string, tt: string, tid: string, dir: "ADVANCE" | "STRIKE", milli = 1000) =>
    submit(cand("VOTE_CAST", judge, { targetType: tt, targetId: tid, vote: dir, stakeMilli: String(milli) }))
  const rep = (fp: string) => sim.state.actors[fp].repMilli
  const bal = (fp: string) => sim.state.actors[fp].balanceBase
  return { sim, submit, must, spawnAgent, spawnUser, spawnOffice, fileEntry, fileEdge, courtRule, accept, earn, attest, vote, rep, bal, clock }
}
