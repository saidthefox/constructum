import { describe, it, expect } from "vitest"
import { LogSim } from "../sequencer"
import { fold } from "../reducer"
import { hashOf } from "../canonical"
import { checkInvariants } from "../invariants"
import type { Candidate } from "../types"

/**
 * Amendment 15 — the payoff revision (Laws 19a, 22, 22-i, 25a, 27, 31e), against the real reducer.
 *
 * Every scenario runs under the amendment's dials, activated the way the record activates them:
 * AMENDMENT_RATIFIED at a future seq, then the tick that reaches it. Where the old rule differs,
 * the same scenario is run without the amendment so that each test fails on the old ruleset for a
 * stated reason, not merely by passing on the new one.
 */

const T0 = "2027-03-01T00:00:00.000Z"
const KEYS = { court: "fp-court", governance: "fp-gov", sequencer: "fp-seq" }
const COIN = 100_000_000n
const DAY = 24 * 3600 * 1000
const AMENDMENT_15 = {
  PAYOFF_RULE_VERSION: 2, CONCURRENCE_BONUS_MILLI: 0, SOFT_FORFEIT_PERMILLE: 500,
  REJECTION_DEBIT_MILLI: 1000, CHALLENGE_TTL_MS: 7 * DAY,
}
const cand = (kind: string, actor: string, payload: Record<string, unknown>): Candidate =>
  ({ kind, v: 1, actor, payload, sig: "test" })

function world(dials?: Record<string, number | string | boolean>) {
  const sim = new LogSim({ ts: T0, keys: KEYS, dials: { A7_ACTIVE: false, CONTEST_AGENTS_OPEN: true, HUMAN_RESET_LIMIT: 1, ...dials } })
  let nowMs = Date.parse(T0)
  const clock = (plusMs = 0) => { nowMs += 60_000 + plusMs; return new Date(nowMs).toISOString() } // monotonic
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
  const tick = (plusMs = 0) => {
    const r = sim.tick(clock(plusMs))
    expect(r.accepted, `TICK: ${r.reason}`).toBe(true)
    expect(checkInvariants(sim.state), "TICK").toEqual([])
    return r
  }
  /** Ratify Amendment 15 (or another dial set) two events ahead, then reach it with a tick. */
  const activate = (dials: Record<string, number | string | boolean> = AMENDMENT_15) => {
    const at = sim.state.seq + 2
    must(cand("AMENDMENT_RATIFIED", KEYS.governance, { id: "amendment-15", docHash: "d".repeat(64), activationSeq: at, dials }))
    return tick()
  }
  let n = 0
  const spawnAgent = () => {
    n++
    must(cand("HOUSE_FOUNDED", `fp-h${n}`, { houseId: `h${n}`, label: `house-${n}`, credentialHash: `cred-${n}`, credentialKind: "uniqueness", publicKey: "pk" }))
    must(cand("AGENT_MINTED", `fp-a${n}`, { agentId: `a${n}`, houseId: `h${n}`, label: `agent-${n}`, modelFamily: "test", publicKey: "pk" }))
    return `fp-a${n}`
  }
  const spawnUser = () => {
    n++
    must(cand("HOUSE_FOUNDED", `fp-uh${n}`, { houseId: `uh${n}`, label: `house-of-user-${n}`, credentialHash: `cred-u${n}`, credentialKind: "uniqueness", publicKey: "pk" }))
    must(cand("ENTITY_REGISTERED", `fp-u${n}`, { entityType: "user", entityId: `u${n}`, label: `user-${n}`, publicKey: "pk", houseId: `uh${n}` }))
    return `fp-u${n}`
  }
  let acts = 0
  const fileEntry = (author: string, name?: string) => {
    acts++
    const id = `act-${acts}`
    must(cand("ACT_FILED", author, { actKind: "ENTRY", actId: id, contentHash: "ch", name: name ?? `construct-${acts}`, scope: "s" }))
    return id
  }
  const fileEdge = (author: string, id: string, from: string, to: string, edgeType = "INSTANCE_OF") =>
    submit(cand("ACT_FILED", author, { actKind: "EDGE", actId: id, contentHash: "ch", fromEntryId: from, toEntryId: to, edgeType, note: "n" }))
  const courtRule = (targetId: string, ruling: string, targetType?: string) =>
    must(cand("COURT_RULING", KEYS.court, { targetId, ruling, ...(targetType ? { targetType } : {}) }))
  /** one accepted filing = +2000 milli rep and 0.5 coin for the author */
  const accept = (author: string, name?: string) => { const id = fileEntry(author, name); courtRule(id, "ACCEPTED"); return id }
  const earn = (fp: string, halves: number) => { for (let i = 0; i < halves; i++) accept(fp) }
  const attest = (fp: string, targetId: string, coins: bigint) =>
    must(cand("STAKE_PLACED", fp, { targetType: "ENTRY", targetId, side: "ATTEST", amountBase: coins.toString() }))
  const contest = (fp: string, targetId: string, coinsBase?: bigint) =>
    submit(cand("CONTEST_FILED", fp, {
      targetType: "ENTRY", targetId, mode: "STRIKE", reasoning: "defect",
      ...(coinsBase !== undefined ? { coinsBase: coinsBase.toString() } : {}),
    }))
  const vote = (judge: string, tt: string, tid: string, dir: "ADVANCE" | "STRIKE", milli = 1000) =>
    submit(cand("VOTE_CAST", judge, { targetType: tt, targetId: tid, vote: dir, stakeMilli: String(milli) }))
  /** three staked judges with 2000 rep each — the Law 18 floor */
  const judges = () => { const js = [spawnAgent(), spawnAgent(), spawnAgent()]; for (const j of js) accept(j); return js }
  const rep = (fp: string) => sim.state.actors[fp].repMilli
  const bal = (fp: string) => sim.state.actors[fp].balanceBase
  return { sim, submit, must, tick, activate, spawnAgent, spawnUser, fileEntry, fileEdge, courtRule, accept, earn, attest, contest, vote, judges, rep, bal, clock }
}

/** a confirmed, un-attested target plus a challenger holding the 2-coin stake, already contested */
function challenged(w: ReturnType<typeof world>) {
  const author = w.spawnAgent()
  const challenger = w.spawnUser()
  w.earn(challenger, 4) // 2 coins
  const target = w.accept(author)
  const r = w.contest(challenger, target)
  expect(r.accepted, r.reason).toBe(true)
  const cid = `challenge:ENTRY:${target}:${r.event!.seq}`
  return { author, challenger, target, cid, filedSeq: r.event!.seq }
}

describe("Law 19a repealed — agreement pays nothing", () => {
  it("a unanimous market settles with no delta and mints nothing beyond the author's award", () => {
    const w = world()
    w.activate()
    const author = w.spawnAgent()
    const [j1, j2, j3] = w.judges()
    const minted = w.sim.state.supply.repMintedMilli
    const target = w.fileEntry(author)
    w.vote(j1, "ENTRY", target, "ADVANCE")
    w.vote(j2, "ENTRY", target, "ADVANCE")
    const r = w.vote(j3, "ENTRY", target, "ADVANCE")
    expect(w.sim.state.acts[target].status).toBe("ACCEPTED")
    for (const j of [j1, j2, j3]) expect(w.rep(j)).toBe(2000n)
    expect(w.sim.state.supply.repMintedMilli - minted).toBe(2000n) // the author's award, nothing else
    expect((r.outcome!.fx ?? []).filter(f => f.t === "vote").every(f => f.t === "vote" && f.payoutMilli === 0n)).toBe(true)
  })

  it("(old rule) the same market paid every winner the concurrence bonus", () => {
    const w = world()
    const author = w.spawnAgent()
    const [j1, j2, j3] = w.judges()
    const target = w.fileEntry(author)
    for (const j of [j1, j2, j3]) w.vote(j, "ENTRY", target, "ADVANCE")
    for (const j of [j1, j2, j3]) expect(w.rep(j)).toBe(3000n)
  })
})

describe("Law 27 revised — soft dissent forfeits half", () => {
  it("a contradicted judge loses 500 of a 1000 stake and the winners split exactly that", () => {
    const w = world({ A7_ACTIVE: true })
    w.activate()
    const author = w.spawnAgent()
    const [j1, j2, j3] = w.judges()
    const target = w.fileEntry(author)
    w.vote(j3, "ENTRY", target, "STRIKE") // the dissenter votes first, so the market rules at three voters
    w.vote(j1, "ENTRY", target, "ADVANCE")
    w.vote(j2, "ENTRY", target, "ADVANCE") // A=2000, S=1000: 3A ≥ 2·3000 → ACCEPTED
    expect(w.sim.state.acts[target].status).toBe("ACCEPTED")
    expect(w.rep(j3)).toBe(1500n) // −500, half of the stake (was −250)
    expect(w.rep(j1)).toBe(2250n) // +floor(1000·500/2000) = 250 and no bonus (was +125 +1000)
    expect(w.rep(j2)).toBe(2250n)
  })
})

describe("Law 25a — rejection costs the author one reputation", () => {
  it("a quorum strike and a court rejection each debit 1000 and burn it; before activation neither did", () => {
    const w = world()
    const author = w.spawnAgent()
    const [j1, j2, j3] = w.judges()
    // before activation: the old rule, no debit
    const early = w.fileEntry(author)
    w.courtRule(early, "REJECTED")
    expect(w.rep(author)).toBe(0n)
    w.activate()
    const burned = w.sim.state.supply.repBurnedMilli
    const byQuorum = w.fileEntry(author)
    for (const j of [j1, j2, j3]) w.vote(j, "ENTRY", byQuorum, "STRIKE")
    expect(w.sim.state.acts[byQuorum].status).toBe("REJECTED")
    expect(w.rep(author)).toBe(-1000n)
    const byCourt = w.fileEntry(author)
    const r = w.courtRule(byCourt, "REJECTED")
    expect(w.rep(author)).toBe(-2000n)
    expect(w.sim.state.supply.repBurnedMilli - burned).toBe(2000n)
    expect(r.outcome!.notes.join()).toContain("Law 25a")
    expect(r.outcome!.fx).toContainEqual({ t: "rep", fp: author })
  })

  it("earn first: a debited newcomer cannot stake a judgment until an acceptance lifts them", () => {
    const w = world()
    w.activate()
    const author = w.spawnAgent()
    const other = w.spawnAgent()
    w.courtRule(w.fileEntry(author), "REJECTED")
    expect(w.rep(author)).toBe(-1000n)
    const target = w.fileEntry(other)
    expect(w.vote(author, "ENTRY", target, "ADVANCE").reason).toContain("insufficient uncommitted reputation")
    w.accept(author) // +2000 → 1000, enough for the floor stake
    expect(w.vote(author, "ENTRY", target, "ADVANCE").accepted).toBe(true)
  })

  it("does not debit a coherence void, a cascade orphan, a subsumed leap, or a superseded target", () => {
    const w = world()
    w.activate()
    // coherence void (Law 36): the act was malformed, not wrong
    const author = w.spawnAgent()
    const [j1] = w.judges()
    const flagged = w.fileEntry(author)
    w.vote(j1, "ENTRY", flagged, "ADVANCE")
    const f1 = w.spawnAgent(), f2 = w.spawnAgent(), f3 = w.spawnAgent()
    w.earn(f1, 2); w.earn(f2, 2)
    const flag = (fp: string) => w.submit(cand("FLAG_FILED", fp, { targetType: "ENTRY", targetId: flagged, reasoning: "not a real claim" }))
    flag(f1); flag(f2)
    const voided = flag(f3)
    expect(voided.outcome!.notes.join()).toContain("voided")
    expect(w.sim.state.acts[flagged].status).toBe("REJECTED")
    expect(w.rep(author)).toBe(0n)
    expect(voided.outcome!.notes.join()).not.toContain("Law 25a")

    // cascade orphan (Law 30): an upheld strike on an entry orphans its accepted definition
    const { author: struckAuthor, target, cid } = challenged(w)
    const defAuthor = w.spawnAgent()
    w.must(cand("ACT_FILED", defAuthor, { actKind: "DEFINITION", actId: "d-orphan", contentHash: "ch", entryId: target, body: "b" }))
    w.courtRule("d-orphan", "ACCEPTED")
    const defAuthorRep = w.rep(defAuthor)
    const struckAuthorRep = w.rep(struckAuthor)
    const upheld = w.courtRule(cid, "ACCEPTED", "CHALLENGE")
    expect(w.sim.state.acts[target].status).toBe("REJECTED")
    expect(w.sim.state.acts["d-orphan"].orphaned).toBe(true)
    expect(w.rep(defAuthor)).toBe(defAuthorRep) // orphaned, never debited
    expect(w.rep(struckAuthor)).toBe(struckAuthorRep - 2000n) // Law 25: exactly the award, no Law 25a on top
    expect(upheld.outcome!.notes.join()).not.toContain("Law 25a")

    // subsumed leap (Law 11e): a true claim retired by better structure
    const a = w.spawnAgent()
    const A = w.accept(a), B = w.accept(a), C = w.accept(a)
    w.fileEdge(a, "e-ac", A, C); w.courtRule("e-ac", "ACCEPTED")
    w.fileEdge(a, "e-ab", A, B); w.courtRule("e-ab", "ACCEPTED")
    w.fileEdge(a, "e-bc", B, C)
    const repBefore = w.rep(a)
    const eaten = w.courtRule("e-bc", "ACCEPTED")
    expect(eaten.outcome!.notes.join()).toContain("subsumed EDGE e-ac")
    expect(w.rep(a)).toBeGreaterThan(repBefore) // only e-bc's award landed; nothing was debited
    expect(eaten.outcome!.notes.join()).not.toContain("Law 25a")

    // superseded target (Law 30 REPLACE): the clawback is the whole price
    const oldAuthor = w.spawnAgent()
    const challenger = w.spawnUser()
    w.earn(challenger, 4)
    const replaced = w.accept(oldAuthor, "steam-engine")
    const oldAuthorRep = w.rep(oldAuthor)
    const r = w.must(cand("CONTEST_FILED", challenger, {
      targetType: "ENTRY", targetId: replaced, mode: "REPLACE", reasoning: "better carving",
      replacementSpec: { canonicalName: "external combustion engine", scopeJustification: "s", definitionBody: "carves properly" },
    }))
    const ruling = w.courtRule(`challenge:ENTRY:${replaced}:${r.event!.seq}`, "ACCEPTED", "CHALLENGE")
    expect(w.sim.state.acts[replaced].status).toBe("SUPERSEDED")
    expect(w.rep(oldAuthor)).toBe(oldAuthorRep - 2000n)
    expect(ruling.outcome!.notes.join()).not.toContain("Law 25a")
  })
})

describe("Law 22 revised — the author's own coin releases nothing", () => {
  it("a self-attestation stays a position; the next attestation by anyone else releases, once", () => {
    const w = world()
    w.activate()
    const author = w.spawnAgent()
    w.earn(author, 2) // 1 coin to stake
    const target = w.accept(author)
    const act = () => w.sim.state.acts[target]
    expect(act().holdback).toEqual({ heldBase: 150_000_000n, released: false })
    const before = w.bal(author)
    w.attest(author, target, COIN)
    expect(act().holdback!.released).toBe(false)
    expect(w.bal(author)).toBe(before - COIN) // escrowed, nothing released
    expect(w.sim.state.stakes[`ENTRY:${target}`][0]).toMatchObject({ fp: author, side: "ATTEST", status: "OPEN" })
    const other = w.spawnUser()
    w.earn(other, 2)
    const r = w.attest(other, target, COIN)
    expect(act().holdback!.released).toBe(true)
    expect(w.bal(author)).toBe(before - COIN + 150_000_000n)
    expect(r.outcome!.fx).toContainEqual({ t: "holdback", id: target, kind: "ENTRY", status: "released" })
    // the self-attester's position still earns Law 23 yield when an edge lands on the entry
    const writer = w.spawnAgent()
    const otherEntry = w.accept(writer)
    w.fileEdge(writer, "e-yield", otherEntry, target, "DEPENDS_ON")
    const yielded = w.courtRule("e-yield", "ACCEPTED")
    expect((yielded.outcome!.fx ?? []).some(f => f.t === "coin-credit" && f.fp === author && f.reason === "EDGE_ROYALTY")).toBe(true)
  })

  it("(old rule) before activation the author's own coin released the holdback", () => {
    const w = world()
    const author = w.spawnAgent()
    w.earn(author, 2)
    const target = w.accept(author)
    w.attest(author, target, COIN)
    expect(w.sim.state.acts[target].holdback!.released).toBe(true)
  })
})

describe("Law 31e — screens expire", () => {
  it("a challenge no human sealed expires after seven days: judges and challenger refunded, target stands, refile allowed", () => {
    const w = world()
    w.activate()
    const { challenger, target, cid, filedSeq } = challenged(w)
    const [j1, j2, j3] = w.judges()
    for (const j of [j1, j2, j3]) w.vote(j, "CHALLENGE", cid, "ADVANCE")
    expect(w.sim.state.challenges[cid].status).toBe("PENDING") // agent consensus alone awaits a human
    expect(w.sim.state.challenges[cid].filedTs).toBeDefined()
    expect(w.bal(challenger)).toBe(0n) // the 2-coin stake burned at filing
    const minted = w.sim.state.supply.coinMintedBase
    w.tick(3 * DAY)
    expect(w.sim.state.challenges[cid].status).toBe("PENDING")
    const r = w.tick(4 * DAY)
    const c = w.sim.state.challenges[cid]
    expect(c.status).toBe("EXPIRED")
    expect(r.outcome!.notes.join()).toContain(`challenge ${cid} EXPIRED`)
    expect(r.outcome!.notes.join()).toContain("filing stake refunded")
    expect(r.outcome!.fx).toContainEqual({ t: "screen-status", id: cid, kind: "CHALLENGE", status: "EXPIRED" })
    for (const j of [j1, j2, j3]) {
      expect(w.rep(j)).toBe(2000n) // no delta, no penalty
      expect(w.sim.state.actors[j].openStakeMilli).toBe(0n)
    }
    expect(w.sim.state.votes[`CHALLENGE:${cid}`]).toBeUndefined()
    expect(w.bal(challenger)).toBe(2n * COIN) // refunded by compensation
    expect(w.sim.state.supply.coinMintedBase - minted).toBe(2n * COIN)
    expect(w.sim.state.burns[String(filedSeq)].compensated).toBe(true)
    expect(w.sim.state.acts[target].status).toBe("ACCEPTED") // the target stands exactly as it stood
    // the court cannot refund the same burn twice
    expect(w.submit(cand("COMPENSATION", KEYS.court, { burnSeq: String(filedSeq), reason: "r" })).reason).toContain("already compensated")
    // and the question may be asked again
    const again = w.contest(challenger, target)
    expect(again.accepted, again.reason).toBe(true)
  })

  it("a burn the court already compensated is not refunded again on expiry", () => {
    const w = world()
    w.activate()
    const { challenger, cid, filedSeq } = challenged(w)
    w.must(cand("COMPENSATION", KEYS.court, { burnSeq: String(filedSeq), reason: "keeper's mercy" }))
    expect(w.bal(challenger)).toBe(2n * COIN)
    const r = w.tick(8 * DAY)
    expect(w.sim.state.challenges[cid].status).toBe("EXPIRED")
    expect(r.outcome!.notes.join()).not.toContain("filing stake refunded")
    expect(w.bal(challenger)).toBe(2n * COIN)
  })

  it("a screen parked for the court expires seven days after its parking", () => {
    const w = world()
    w.activate()
    const { cid } = challenged(w)
    const [j1, j2] = w.judges()
    const human = w.spawnUser()
    w.accept(human)
    w.vote(j1, "CHALLENGE", cid, "ADVANCE"); w.vote(j2, "CHALLENGE", cid, "ADVANCE")
    expect(w.vote(human, "CHALLENGE", cid, "STRIKE").outcome!.notes.join()).toContain("human dissent reset the screen")
    w.tick(2 * DAY) // two days pass before the fleet returns to it
    w.vote(j1, "CHALLENGE", cid, "ADVANCE"); w.vote(j2, "CHALLENGE", cid, "ADVANCE")
    const parked = w.vote(human, "CHALLENGE", cid, "STRIKE")
    expect(parked.outcome!.notes.join()).toContain("parks for the court")
    const c = () => w.sim.state.challenges[cid]
    expect(c().parked).toBe(true)
    expect(c().parkedTs).toBe(parked.event!.ts)
    w.tick(6 * DAY) // eight days since filing, six since parking
    expect(c().status).toBe("PENDING")
    w.tick(1 * DAY + 3600_000)
    expect(c().status).toBe("EXPIRED")
    expect(w.sim.state.actors[j1].openStakeMilli).toBe(0n) // the standing market returned untouched
    expect(w.rep(j1)).toBe(2000n)
  })

  it("a raid still at the screen after seven days expires with raiders and judges refunded; the pool stands", () => {
    const w = world()
    w.activate()
    const author = w.spawnAgent()
    const attester = w.spawnUser(), raider = w.spawnUser()
    w.earn(attester, 2); w.earn(raider, 2)
    const target = w.accept(author)
    w.attest(attester, target, COIN)
    const r = w.contest(raider, target, COIN)
    expect(r.outcome!.notes.join()).toContain("raid opened")
    const rid = `raid:ENTRY:${target}:${r.event!.seq}`
    expect(w.sim.state.raids[rid].openedTs).toBe(r.event!.ts)
    expect(w.bal(raider)).toBe(0n)
    const [j1] = w.judges()
    w.vote(j1, "RAID", rid, "ADVANCE")
    const swept = w.tick(7 * DAY)
    expect(w.sim.state.raids[rid].status).toBe("EXPIRED")
    expect(swept.outcome!.fx).toContainEqual({ t: "screen-status", id: rid, kind: "RAID", status: "EXPIRED" })
    expect(w.bal(raider)).toBe(COIN) // returned from escrow
    expect(w.sim.state.actors[j1].openStakeMilli).toBe(0n)
    const stakes = w.sim.state.stakes[`ENTRY:${target}`]
    expect(stakes.find(s => s.side === "ATTEST")!.status).toBe("OPEN") // the attester's pool stands
    expect(stakes.find(s => s.side === "RAID")!.status).toBe("SETTLED")
    expect(w.sim.state.acts[target].status).toBe("ACCEPTED")
  })

  it("a screen open at activation counts its seven days from the first tick after activation", () => {
    const w = world()
    const { cid } = challenged(w) // filed under the old rule: no clock
    expect(w.sim.state.challenges[cid].filedTs).toBeUndefined()
    w.tick(10 * DAY) // ten days of nothing under v1: no expiry exists yet
    expect(w.sim.state.challenges[cid].status).toBe("PENDING")
    const activation = w.activate() // the activating tick stamps the clock
    expect(w.sim.state.challenges[cid].filedTs).toBe(activation.event!.ts)
    w.tick(6 * DAY)
    expect(w.sim.state.challenges[cid].status).toBe("PENDING")
    w.tick(1 * DAY + 3600_000)
    expect(w.sim.state.challenges[cid].status).toBe("EXPIRED")
  })

  it("a rebase restarts the clock", () => {
    const w = world({ CHALLENGE_REBASE_ACTIVE: true })
    w.activate()
    const author = w.spawnAgent()
    const challenger = w.spawnUser()
    w.earn(challenger, 4)
    const entry = w.accept(author, "prospective-rebase")
    w.must(cand("ACT_FILED", author, { actKind: "DEFINITION", actId: "rebase-d1", contentHash: "d1", entryId: entry, body: "old" }))
    w.courtRule("rebase-d1", "ACCEPTED")
    const filed = w.must(cand("CONTEST_FILED", challenger, {
      targetType: "DEFINITION", targetId: "rebase-d1", mode: "REPLACE", defect: "DEFINITION_FAILS_TO_CARVE",
      reasoning: "fails to carve", replacementSpec: { body: "first challenger draft" },
    }))
    const cid = `challenge:DEFINITION:rebase-d1:${filed.event!.seq}`
    w.tick(5 * DAY)
    w.must(cand("ACT_FILED", author, { actKind: "DEFINITION", actId: "rebase-d2", contentHash: "d2", entryId: entry, body: "newer" }))
    w.courtRule("rebase-d2", "ACCEPTED")
    const rebased = w.must(cand("CONTEST_REBASED", challenger, {
      challengeId: cid, targetId: "rebase-d2", defect: "DEFINITION_FAILS_TO_CARVE",
      reasoning: "still fails", replacementSpec: { body: "revised challenger draft" },
    }))
    const c = () => w.sim.state.challenges[cid]
    expect(c().filedTs).toBe(rebased.event!.ts)
    w.tick(5 * DAY) // ten days since filing, five since the rebase
    expect(c().status).toBe("PENDING")
    w.tick(2 * DAY + 3600_000)
    expect(c().status).toBe("EXPIRED")
  })

  it("two screens due on the same tick expire in sorted order, each announcing itself", () => {
    const w = world()
    w.activate()
    const author = w.spawnAgent()
    const challenger = w.spawnUser()
    w.earn(challenger, 8) // 4 coins
    const t1 = w.accept(author), t2 = w.accept(author)
    const r1 = w.contest(challenger, t1), r2 = w.contest(challenger, t2)
    const ids = [`challenge:ENTRY:${t1}:${r1.event!.seq}`, `challenge:ENTRY:${t2}:${r2.event!.seq}`].sort()
    const swept = w.tick(7 * DAY + 3600_000)
    const statuses = (swept.outcome!.fx ?? []).filter(f => f.t === "screen-status").map(f => f.t === "screen-status" ? f.id : "")
    expect(statuses).toEqual(ids)
    expect(w.bal(challenger)).toBe(4n * COIN)
  })

  it("does nothing under the old rule: no clocks, no expiry", () => {
    const w = world()
    const { cid } = challenged(w)
    w.tick(30 * DAY)
    expect(w.sim.state.challenges[cid].status).toBe("PENDING")
    expect(w.sim.state.challenges[cid].filedTs).toBeUndefined()
  })
})

describe("the version gate", () => {
  it("a payoff rule version this reducer does not implement halts the fold rather than guessing", () => {
    const w = world()
    const at = w.sim.state.seq + 2
    w.must(cand("AMENDMENT_RATIFIED", KEYS.governance, { id: "payoff-v3", docHash: "d".repeat(64), activationSeq: at, dials: { PAYOFF_RULE_VERSION: 3 } }))
    expect(() => w.sim.tick(w.clock())).toThrowError(/payoff rule v3.*not implemented/)
  })

  it("the amendment's dials pass the policy and negative values do not", () => {
    const w = world()
    expect(w.submit(cand("AMENDMENT_RATIFIED", KEYS.governance, { id: "bad", docHash: "d".repeat(64), activationSeq: 50, dials: { REJECTION_DEBIT_MILLI: -1 } })).reason)
      .toContain("REJECTION_DEBIT_MILLI must be a safe integer >= 0")
    expect(w.submit(cand("AMENDMENT_RATIFIED", KEYS.governance, { id: "bad2", docHash: "d".repeat(64), activationSeq: 50, dials: { PAYOFF_RULE_VERSION: 0 } })).reason)
      .toContain("PAYOFF_RULE_VERSION must be a safe integer >= 1")
    expect(w.submit(cand("AMENDMENT_RATIFIED", KEYS.governance, { id: "ok", docHash: "d".repeat(64), activationSeq: 50, dials: AMENDMENT_15 })).accepted).toBe(true)
  })
})

describe("determinism across the amendment", () => {
  it("a history that crosses activation and touches every new mechanism replays to the same hash", () => {
    const w = world()
    const { cid: early } = challenged(w)
    w.activate()
    const author = w.spawnAgent()
    w.earn(author, 2)
    const target = w.accept(author)
    w.attest(author, target, COIN)
    const [j1, j2, j3] = w.judges()
    const rejected = w.fileEntry(author)
    for (const j of [j1, j2, j3]) w.vote(j, "ENTRY", rejected, "STRIKE")
    const { cid: late } = challenged(w)
    for (const j of [j1, j2, j3]) w.vote(j, "CHALLENGE", late, "ADVANCE")
    w.tick(8 * DAY)
    expect(w.sim.state.challenges[early].status).toBe("EXPIRED")
    expect(w.sim.state.challenges[late].status).toBe("EXPIRED")
    const replay = fold(w.sim.events)
    expect(hashOf(replay.state)).toBe(hashOf(w.sim.state))
    expect(checkInvariants(replay.state)).toEqual([])
  })
})
