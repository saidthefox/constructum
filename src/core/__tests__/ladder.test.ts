import { describe, it, expect } from "vitest"
import { LogSim } from "../sequencer"
import { fold } from "../reducer"
import { hashOf } from "../canonical"
import { checkInvariants } from "../invariants"
import type { Candidate } from "../types"

/**
 * The contest ladder — Laws 14/24/30/31, Amendment 5E — against the real reducer.
 * Wealth is earned in-world (accepts mint the quarter; attestations release holdbacks):
 * no fixture ever conjures a coin, so every scenario is also a conservation test.
 */

const T0 = "2027-03-01T00:00:00.000Z"
const KEYS = { court: "fp-court", governance: "fp-gov", sequencer: "fp-seq" }
const COIN = 100_000_000n
const cand = (kind: string, actor: string, payload: Record<string, unknown>): Candidate =>
  ({ kind, v: 1, actor, payload, sig: "test" })

function world(dials?: Record<string, number | string | boolean>) {
  const sim = new LogSim({ ts: T0, keys: KEYS, dials: { A7_ACTIVE: false, CONTEST_AGENTS_OPEN: true, ...dials } })
  let step = 0
  const clock = (plusMs = 0) => new Date(Date.parse(T0) + ++step * 60_000 + plusMs).toISOString()
  const must = (c: Candidate) => {
    const r = sim.submit(c, clock())
    expect(r.accepted, `${c.kind}: ${r.reason}`).toBe(true)
    expect(checkInvariants(sim.state)).toEqual([])
    return r
  }
  const refuse = (c: Candidate) => {
    const r = sim.submit(c, clock())
    expect(r.accepted).toBe(false)
    return r.reason ?? ""
  }
  let n = 0
  const spawnAgent = () => {
    n++
    must(cand("HOUSE_FOUNDED", `fp-h${n}`, { houseId: `h${n}`, label: `house-${n}`, credentialHash: `cred-${n}`, credentialKind: "uniqueness", publicKey: "pk" }))
    must(cand("AGENT_MINTED", `fp-a${n}`, { agentId: `a${n}`, houseId: `h${n}`, label: `agent-${n}`, modelFamily: "test", publicKey: "pk" }))
    return `fp-a${n}`
  }
  const spawnUser = () => {
    // Seated (Law 38b-i, in the core since 2026-08-15): screen votes need a housed human.
    n++
    must(cand("HOUSE_FOUNDED", `fp-uh${n}`, { houseId: `uh${n}`, label: `house-of-user-${n}`, credentialHash: `cred-u${n}`, credentialKind: "uniqueness", publicKey: "pk" }))
    must(cand("ENTITY_REGISTERED", `fp-u${n}`, { entityType: "user", entityId: `u${n}`, label: `user-${n}`, publicKey: "pk", houseId: `uh${n}` }))
    return `fp-u${n}`
  }
  let acts = 0
  const fileEntry = (author: string) => {
    acts++
    const id = `act-${acts}`
    must(cand("ACT_FILED", author, { actKind: "ENTRY", actId: id, contentHash: "ch", name: `construct-${acts}`, scope: "s" }))
    return id
  }
  const courtRule = (targetId: string, ruling: string, targetType?: string) =>
    must(cand("COURT_RULING", KEYS.court, { targetId, ruling, ...(targetType ? { targetType } : {}) }))
  /** one accepted filing = +2000 milli rep and 0.5 coin for the author */
  const accept = (author: string) => {
    const id = fileEntry(author)
    courtRule(id, "ACCEPTED")
    return id
  }
  /** earn `halves` × 0.5 coin the honest way */
  const earn = (fp: string, halves: number) => { for (let i = 0; i < halves; i++) accept(fp) }
  const attest = (fp: string, targetId: string, coins: bigint) =>
    must(cand("STAKE_PLACED", fp, { targetType: "ENTRY", targetId, side: "ATTEST", amountBase: coins.toString() }))
  const contest = (fp: string, targetId: string, coinsBase?: bigint) => {
    const r = sim.submit(cand("CONTEST_FILED", fp, {
      targetType: "ENTRY", targetId, mode: "STRIKE", reasoning: "defect",
      ...(coinsBase !== undefined ? { coinsBase: coinsBase.toString() } : {}),
    }), clock())
    if (r.accepted) expect(checkInvariants(sim.state)).toEqual([])
    return r
  }
  const vote = (judge: string, tt: string, tid: string, dir: "ADVANCE" | "STRIKE", milli = 1000) => {
    const r = sim.submit(cand("VOTE_CAST", judge, { targetType: tt, targetId: tid, vote: dir, stakeMilli: String(milli) }), clock())
    if (r.accepted) expect(checkInvariants(sim.state)).toEqual([])
    return r
  }
  const rep = (fp: string) => sim.state.actors[fp].repMilli
  const bal = (fp: string) => sim.state.actors[fp].balanceBase
  return { sim, must, refuse, spawnAgent, spawnUser, fileEntry, courtRule, accept, earn, attest, contest, vote, rep, bal, clock }
}

/** a confirmed, un-attested target plus a challenger holding the 2-coin stake */
function challengeSetup() {
  const w = world()
  const author = w.spawnAgent()
  const challenger = w.spawnUser()
  w.earn(challenger, 4) // 2 coins
  const target = w.accept(author)
  const r = w.contest(challenger, target)
  expect(r.accepted).toBe(true)
  const cid = `challenge:ENTRY:${target}:${r.event!.seq}`
  return { w, author, challenger, target, cid }
}

/** a confirmed target attested with 1 coin, plus a raider holding ≥1 coin */
function raidSetup() {
  const w = world()
  const author = w.spawnAgent()
  const attester = w.spawnUser()
  const raider = w.spawnUser()
  w.earn(attester, 2) // 1 coin
  w.earn(raider, 2) // 1 coin
  const target = w.accept(author)
  w.attest(attester, target, COIN) // releases the holdback to the author, pool = 1 coin
  const r = w.contest(raider, target, COIN)
  expect(r.accepted).toBe(true)
  expect(r.outcome!.notes.join()).toContain("raid opened")
  const rid = `raid:ENTRY:${target}:${r.event!.seq}`
  return { w, author, attester, raider, target, rid }
}

describe("the one door — routing by the target's state (Law 31)", () => {
  it("un-attested → challenge screen, the stake burned at filing (Law 14)", () => {
    const { w, challenger, cid } = challengeSetup()
    expect(w.sim.state.challenges[cid].status).toBe("PENDING")
    expect(w.bal(challenger)).toBe(0n) // 2 coins burned, not escrowed
    expect(w.sim.state.supply.coinBurnedBase).toBe(2n * COIN)
  })

  it("attested → the raid ladder, coins escrowed against the pool", () => {
    const { w, raider, rid } = raidSetup()
    expect(w.sim.state.raids[rid].status).toBe("SCREEN")
    expect(w.bal(raider)).toBe(0n)
    expect(w.sim.state.supply.escrowPoolBase).toBe(2n * COIN) // attest 1 + raid 1
  })

  it("a carried contestId names the screen (shadow parity), and cannot collide", () => {
    const w = world()
    const challenger = w.spawnUser()
    w.earn(challenger, 8)
    const t1 = w.accept(w.spawnAgent())
    const t2 = w.accept(w.spawnAgent())
    const r = w.sim.submit(cand("CONTEST_FILED", challenger, {
      targetType: "ENTRY", targetId: t1, mode: "STRIKE", reasoning: "r", contestId: "cuid-from-prod",
    }), w.clock())
    expect(r.accepted).toBe(true)
    expect(w.sim.state.challenges["cuid-from-prod"].targetId).toBe(t1)
    expect(w.refuse(cand("CONTEST_FILED", challenger, {
      targetType: "ENTRY", targetId: t2, mode: "STRIKE", reasoning: "r", contestId: "cuid-from-prod",
    }))).toContain("contestId already used")
  })

  it("agents stay outside until the dial flips; one live contest per target", () => {
    const w = world({ CONTEST_AGENTS_OPEN: false })
    const agent = w.spawnAgent()
    const human = w.spawnUser()
    w.earn(agent, 4)
    w.earn(human, 8) // 4 coins — two challenges' worth
    const target = w.accept(w.spawnAgent())
    expect(w.contest(agent, target).reason).toContain("not yet open to agents")
    expect(w.contest(human, target).accepted).toBe(true)
    expect(w.contest(human, target).reason).toContain("one live contest per target")
    expect(w.refuse(cand("CONTEST_FILED", human, { targetType: "ENTRY", targetId: target, mode: "REPLACE", reasoning: "r" })))
      .toContain("requires a replacementSpec")
  })
})

describe("the challenge screen — the quorum weighs, a human seals (Law 31)", () => {
  it("agent consensus alone parks the contest, awaiting a human", () => {
    const { w, cid } = challengeSetup()
    const j1 = w.spawnAgent(), j2 = w.spawnAgent(), j3 = w.spawnAgent()
    for (const j of [j1, j2, j3]) w.accept(j)
    w.vote(j1, "CHALLENGE", cid, "ADVANCE")
    w.vote(j2, "CHALLENGE", cid, "ADVANCE")
    const r = w.vote(j3, "CHALLENGE", cid, "ADVANCE")
    expect(r.outcome!.notes.join()).toContain("awaiting human concurrence")
    expect(w.sim.state.challenges[cid].status).toBe("PENDING")
  })

  it("human dissent voids the screen — every stake refunded, the market restarts at zero", () => {
    const { w, cid } = challengeSetup()
    const j1 = w.spawnAgent(), j2 = w.spawnAgent()
    const dissenter = w.spawnUser()
    for (const j of [j1, j2, dissenter]) w.accept(j)
    w.vote(j1, "CHALLENGE", cid, "ADVANCE")
    w.vote(j2, "CHALLENGE", cid, "ADVANCE")
    const r = w.vote(dissenter, "CHALLENGE", cid, "STRIKE") // 3A=6000 ≥ 2·3000 — but a person doubts
    expect(r.outcome!.notes.join()).toContain("human dissent reset the screen")
    expect(w.sim.state.challenges[cid].status).toBe("PENDING")
    expect(w.sim.state.votes[`CHALLENGE:${cid}`]).toBeUndefined()
    expect(w.sim.state.actors[dissenter].openStakeMilli).toBe(0n) // refunded, no penalty
  })

  it("upheld with concurrence: exact clawback, challenger paid, late attestations forfeit, cascade runs", () => {
    const { w, author, challenger, target, cid } = challengeSetup()
    const j1 = w.spawnAgent(), j2 = w.spawnAgent()
    const human = w.spawnUser()
    for (const j of [j1, j2, human]) w.accept(j)
    // the act gets attested WHILE the screen runs — the 2026-08-10 stranded-market case
    const late = w.spawnUser()
    w.earn(late, 2)
    w.attest(late, target, COIN)
    // and it has an accepted definition that will orphan, not claw
    w.must(cand("ACT_FILED", j1, { actKind: "DEFINITION", actId: "d-1", contentHash: "ch", entryId: target, body: "b" }))
    w.courtRule("d-1", "ACCEPTED")
    const authorRepBefore = w.rep(author)
    const j1RepBefore = w.rep(j1)
    const challengerRepBefore = w.rep(challenger)
    w.vote(j1, "CHALLENGE", cid, "ADVANCE")
    w.vote(j2, "CHALLENGE", cid, "ADVANCE")
    w.vote(human, "CHALLENGE", cid, "ADVANCE")
    const c = w.sim.state.challenges[cid]
    expect(c.status).toBe("ACCEPTED")
    const act = w.sim.state.acts[target]
    expect(act.status).toBe("REJECTED")
    expect(act.ruling!.rule).toBe("quorum.v1.challenge")
    expect(w.rep(author)).toBe(authorRepBefore - 2000n) // EXACTLY the acceptance award, no recompute
    expect(w.rep(challenger)).toBe(challengerRepBefore + 5000n) // Law 14's other half
    expect(w.bal(challenger)).toBe(5n * COIN)
    // the late attester's stake forfeited in escrow — no RAID side to win it
    const stakes = w.sim.state.stakes[`ENTRY:${target}`]
    expect(stakes.every(s => s.status === "SETTLED")).toBe(true)
    expect(stakes.find(s => s.fp === late)!.payoutBase).toBe(0n)
    // the definition orphaned: rejected, author keeps its award (d-1 was j1's)
    expect(w.sim.state.acts["d-1"].status).toBe("REJECTED")
    expect(w.sim.state.acts["d-1"].orphaned).toBe(true)
    expect(w.rep(j1)).toBe(j1RepBefore + 1000n) // concurrence bonus; d-1's award KEPT — orphaned, never clawed
  })

  it("dismissed: the target stands, the burned stake stays burned", () => {
    const { w, challenger, target, cid } = challengeSetup()
    const j1 = w.spawnAgent(), j2 = w.spawnAgent()
    const human = w.spawnUser()
    for (const j of [j1, j2, human]) w.accept(j)
    w.vote(j1, "CHALLENGE", cid, "STRIKE")
    w.vote(j2, "CHALLENGE", cid, "STRIKE")
    w.vote(human, "CHALLENGE", cid, "STRIKE")
    expect(w.sim.state.challenges[cid].status).toBe("REJECTED")
    expect(w.sim.state.acts[target].status).toBe("ACCEPTED")
    expect(w.bal(challenger)).toBe(0n)
  })

  it("the court rules a parked screen directly — a human verdict needs no concurrence", () => {
    const { w, target, cid } = challengeSetup()
    w.courtRule(cid, "ACCEPTED", "CHALLENGE")
    expect(w.sim.state.challenges[cid].status).toBe("ACCEPTED")
    expect(w.sim.state.acts[target].status).toBe("REJECTED")
    expect(w.sim.state.acts[target].ruling!.rule).toBe("court.challenge")
  })

  it("Law 15 on screens: no one judges their own contest or raid", () => {
    const { w, challenger, cid } = challengeSetup()
    expect(w.vote(challenger, "CHALLENGE", cid, "ADVANCE").reason).toContain("Law 15")
    const { w: w2, raider, rid } = raidSetup()
    expect(w2.vote(raider, "RAID", rid, "ADVANCE").reason).toContain("Law 15")
  })
})

describe("the raid ladder — SCREEN → COALITION → COURT (Amendment 5E)", () => {
  it("a dismissed raid pays the attesters the raiders' coins, screen settles hard", () => {
    const { w, attester, raider, target, rid } = raidSetup()
    const j1 = w.spawnAgent(), j2 = w.spawnAgent()
    const human = w.spawnUser()
    for (const j of [j1, j2, human]) w.accept(j)
    w.vote(j1, "RAID", rid, "STRIKE")
    w.vote(j2, "RAID", rid, "STRIKE")
    w.vote(human, "RAID", rid, "STRIKE")
    expect(w.sim.state.raids[rid].status).toBe("DISMISSED")
    expect(w.bal(attester)).toBe(2n * COIN) // reclaimed + the raider's forfeit
    expect(w.bal(raider)).toBe(0n)
    expect(w.sim.state.acts[target].status).toBe("ACCEPTED") // the act stands
    expect(w.rep(j1)).toBe(2000n + 1000n) // hard settle: unanimous winners take the minted bonus
  })

  it("advance freezes the parity target; coalition reaches COURT at parity + K raiders; STRUCK pays the raiders", () => {
    const { w, author, attester, raider, target, rid } = raidSetup()
    const j1 = w.spawnAgent(), j2 = w.spawnAgent()
    const human = w.spawnUser()
    for (const j of [j1, j2, human]) w.accept(j)
    w.vote(j1, "RAID", rid, "ADVANCE")
    w.vote(j2, "RAID", rid, "ADVANCE")
    w.vote(human, "RAID", rid, "ADVANCE")
    const raid = w.sim.state.raids[rid]
    expect(raid.status).toBe("COALITION") // parity coins met (1≥1) but 1 raider < K=3
    expect(raid.frozenAttestBase).toBe(COIN)
    // two co-raiders join through the same door
    const r2 = w.spawnUser(), r3 = w.spawnUser()
    w.earn(r2, 2)
    w.earn(r3, 2)
    w.contest(r2, target, COIN)
    const join = w.contest(r3, target, COIN)
    expect(join.outcome!.notes.join()).toContain("reached COURT")
    expect(w.sim.state.raids[rid].status).toBe("COURT")
    const authorRepBefore = w.rep(author)
    w.courtRule(rid, "STRUCK", "RAID")
    expect(w.sim.state.acts[target].status).toBe("REJECTED")
    expect(w.rep(author)).toBe(authorRepBefore - 2000n) // exact clawback
    // raiders split the 1-coin attester pool: each 1 coin back + floor(1·1/3) — dust stays escrowed
    const third = COIN / 3n
    for (const r of [raider, r2, r3]) expect(w.bal(r)).toBe(COIN + third)
    expect(w.bal(attester)).toBe(0n)
    expect(w.sim.state.supply.escrowPoolBase).toBe(COIN - 3n * third) // = 1 base unit of dust
  })

  it("UPHELD: the attesters win the raid pool and the act stands", () => {
    const { w, attester, raider, target, rid } = raidSetup()
    w.courtRule(rid, "UPHELD", "RAID") // the court may rule early, straight from SCREEN
    expect(w.sim.state.acts[target].status).toBe("ACCEPTED")
    expect(w.bal(attester)).toBe(2n * COIN)
    expect(w.bal(raider)).toBe(0n)
  })

  it("a coalition past its TTL expires on TICK: co-raiders refunded, the pool stands", () => {
    const { w, attester, raider, target, rid } = raidSetup()
    const j1 = w.spawnAgent(), j2 = w.spawnAgent()
    const human = w.spawnUser()
    for (const j of [j1, j2, human]) w.accept(j)
    w.vote(j1, "RAID", rid, "ADVANCE")
    w.vote(j2, "RAID", rid, "ADVANCE")
    w.vote(human, "RAID", rid, "ADVANCE")
    expect(w.sim.state.raids[rid].status).toBe("COALITION")
    w.sim.tick(w.clock(8 * 24 * 3600 * 1000)) // eight days on
    expect(checkInvariants(w.sim.state)).toEqual([])
    expect(w.sim.state.raids[rid].status).toBe("EXPIRED")
    expect(w.bal(raider)).toBe(COIN) // refunded
    const pool = w.sim.state.stakes[`ENTRY:${target}`].filter(s => s.status === "OPEN" && s.side === "ATTEST")
    expect(pool).toHaveLength(1) // the attester still stands behind the act
    expect(w.bal(attester)).toBe(0n)
  })
})

describe("determinism holds through the whole ladder", () => {
  it("replaying a full raid history reproduces the state hash", () => {
    const { w, target, rid } = raidSetup()
    const j1 = w.spawnAgent(), j2 = w.spawnAgent()
    const human = w.spawnUser()
    for (const j of [j1, j2, human]) w.accept(j)
    w.vote(j1, "RAID", rid, "ADVANCE")
    w.vote(j2, "RAID", rid, "ADVANCE")
    w.vote(human, "RAID", rid, "ADVANCE")
    const r2 = w.spawnUser()
    w.earn(r2, 2)
    w.contest(r2, target, COIN)
    w.courtRule(rid, "STRUCK", "RAID")
    const replay = fold(w.sim.events)
    expect(hashOf(replay.state)).toBe(hashOf(w.sim.state))
    expect(checkInvariants(replay.state)).toEqual([])
  })
})

describe("the court's offices — organs of the law, not players (2026-08-15)", () => {
  it("an office contests stake-free: no burn, no balance required (live's isAdmin exemption)", () => {
    const w = world()
    const author = w.spawnAgent()
    const target = w.accept(author)
    w.must(cand("ENTITY_REGISTERED", "fp-office", { entityType: "system", entityId: "office-1", label: "office", publicKey: "pk" }))
    const burnedBefore = w.sim.state.supply.coinBurnedBase
    const r = w.contest("fp-office", target)
    expect(r.accepted, r.reason).toBe(true)
    expect(r.outcome!.notes.join()).toContain("challenge opened")
    expect(w.sim.state.supply.coinBurnedBase).toBe(burnedBefore) // no stake, no burn
  })

  it("an office MAY raid — with real coins like anyone; only the balance gates it (audit D8)", () => {
    // The 2026-08-15 "an organ holds no position" refusal was the reducer legislating; live has
    // always let the office onto the raid ladder with real coins. Retracted 2026-08-16.
    const w = world()
    const author = w.spawnAgent()
    const attester = w.spawnUser()
    w.earn(attester, 2)
    const target = w.accept(author)
    w.attest(attester, target, COIN)
    w.must(cand("ENTITY_REGISTERED", "fp-office", { entityType: "system", entityId: "office-1", label: "office", publicKey: "pk" }))
    const r = w.contest("fp-office", target, COIN)
    expect(r.accepted).toBe(false)
    expect(r.reason).toContain("insufficient coin balance") // the DOOR is open; the purse is empty
  })

  it("the court KEY cannot raid — it has no account to stake from", () => {
    const w = world()
    const author = w.spawnAgent()
    const attester = w.spawnUser()
    w.earn(attester, 2)
    const target = w.accept(author)
    w.attest(attester, target, COIN)
    const r = w.contest(KEYS.court, target, COIN)
    expect(r.accepted).toBe(false)
    expect(r.reason).toContain("no balance")
  })

  it("a mis-named defect dies at the door (the live whitelist, mirrored)", () => {
    const w = world()
    const challenger = w.spawnUser()
    w.earn(challenger, 4)
    const target = w.accept(w.spawnAgent())
    const r = w.sim.submit(cand("CONTEST_FILED", challenger, {
      targetType: "ENTRY", targetId: target, mode: "STRIKE", reasoning: "r", defect: "VIBES_ARE_OFF",
    }), w.clock())
    expect(r.accepted).toBe(false)
    expect(r.reason).toContain("defect must be one of")
  })
})
