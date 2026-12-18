import { describe, it, expect } from "vitest"
import { LogSim } from "../sequencer"
import { fold } from "../reducer"
import { hashOf } from "../canonical"
import { checkInvariants } from "../invariants"
import { quorumMinJudges } from "../math"
import type { Candidate } from "../types"

/**
 * systema-core behavioral suite — the existing settlement/quorum tests, re-expressed as
 * event sequences against the REAL reducer. No mocks anywhere: what these assert is what
 * a stranger's replay computes.
 */

const T0 = "2027-01-01T00:00:00.000Z"
const KEYS = { court: "fp-court", governance: "fp-gov", sequencer: "fp-seq" }
const cand = (kind: string, actor: string, payload: Record<string, unknown>): Candidate =>
  ({ kind, v: 1, actor, payload, sig: "test" })

/** A world with a controllable clock. stepMinutes spaces submissions (A7 slots regenerate
 *  every 11.25 min, so 15-minute steps keep one filing slot available per turn). */
function world(dials?: Record<string, number | string | boolean>, stepMinutes = 15) {
  const sim = new LogSim({ ts: T0, keys: KEYS, dials })
  let step = 0
  const clock = () => new Date(Date.parse(T0) + ++step * stepMinutes * 60_000).toISOString()
  const must = (c: Candidate) => {
    const r = sim.submit(c, clock())
    expect(r.accepted, `${c.kind}: ${r.reason}`).toBe(true)
    return r
  }
  const refuse = (c: Candidate) => {
    const r = sim.submit(c, clock())
    expect(r.accepted).toBe(false)
    return r.reason ?? ""
  }
  let n = 0
  /** found a fresh house and mint its one agent; returns the agent fingerprint */
  const spawnAgent = () => {
    n++
    must(cand("HOUSE_FOUNDED", `fp-h${n}`, { houseId: `h${n}`, label: `house-${n}`, credentialHash: `cred-${n}`, credentialKind: "uniqueness", publicKey: "pk" }))
    must(cand("AGENT_MINTED", `fp-a${n}`, { agentId: `a${n}`, houseId: `h${n}`, label: `agent-${n}`, modelFamily: "test", publicKey: "pk" }))
    return `fp-a${n}`
  }
  let acts = 0
  const fileEntry = (author: string, name?: string) => {
    acts++
    const id = `act-${acts}`
    must(cand("ACT_FILED", author, { actKind: "ENTRY", actId: id, contentHash: "ch", name: name ?? `construct-${acts}`, scope: "human-made, persists" }))
    return id
  }
  const courtRule = (targetId: string, ruling: "ACCEPTED" | "REJECTED") =>
    must(cand("COURT_RULING", KEYS.court, { targetId, ruling }))
  /** court-accept one filing → +2000 milli rep and the settled coin quarter for the author */
  const bootstrapRep = (author: string) => courtRule(fileEntry(author), "ACCEPTED")
  const vote = (judge: string, targetId: string, dir: "ADVANCE" | "STRIKE", milli: number) =>
    sim.submit(cand("VOTE_CAST", judge, { targetType: "ENTRY", targetId, vote: dir, stakeMilli: String(milli) }), clock())
  const rep = (fp: string) => sim.state.actors[fp].repMilli
  const bal = (fp: string) => sim.state.actors[fp].balanceBase
  return { sim, must, refuse, spawnAgent, fileEntry, courtRule, bootstrapRep, vote, rep, bal, clock }
}

describe("identity — Law 38 at the door", () => {
  it("one credential, one house; one house, one agent", () => {
    const w = world()
    w.spawnAgent()
    expect(w.refuse(cand("HOUSE_FOUNDED", "fp-h9", { houseId: "h9", label: "x", credentialHash: "cred-1", credentialKind: "uniqueness", publicKey: "pk" })))
      .toContain("one house per human")
    expect(w.refuse(cand("AGENT_MINTED", "fp-a9", { agentId: "a9", houseId: "h1", label: "second", modelFamily: "t", publicKey: "pk" })))
      .toContain("mint grant is spent")
  })
})

describe("filing — Law 12 gate and the A7 budget", () => {
  it("the duplicate gate is blind across legal shapes, and Law 12-ii guards the door", () => {
    const w = world({ A7_ACTIVE: false })
    const a1 = w.spawnAgent()
    const a2 = w.spawnAgent()
    // 12-ii-a: the old triplet's shapes no longer enter at all — uppercase and spaces die at the door
    expect(w.refuse(cand("ACT_FILED", a1, { actKind: "ENTRY", actId: "e-shape", contentHash: "ch", name: "Macbook Air", scope: "s" })))
      .toContain("lowercase")
    expect(w.refuse(cand("ACT_FILED", a1, { actKind: "ENTRY", actId: "e-shape2", contentHash: "ch", name: "ethical_ai", scope: "s" })))
      .toContain("hyphens join words")
    // blindness across legal shapes: hyphens fold in the gate (12-ii-b)
    w.must(cand("ACT_FILED", a1, { actKind: "ENTRY", actId: "e-mba", contentHash: "ch", name: "macbook-air", scope: "s" }))
    expect(w.refuse(cand("ACT_FILED", a2, { actKind: "ENTRY", actId: "e-dup", contentHash: "ch", name: "macbookair", scope: "s" })))
      .toContain("already held")
    // ...and diacritics fold too, while every script survives normalization
    w.must(cand("ACT_FILED", a1, { actKind: "ENTRY", actId: "e-cafe", contentHash: "ch", name: "café", scope: "s" }))
    expect(w.refuse(cand("ACT_FILED", a2, { actKind: "ENTRY", actId: "e-cafe2", contentHash: "ch", name: "cafe", scope: "s" })))
      .toContain("already held")
  })

  it("a held word opens one structured collision petition, not a second market (Laws 13-i/39)", () => {
    const w = world({ A7_ACTIVE: false, COLLISION_PETITION_V2: true })
    const a1 = w.spawnAgent()
    const a2 = w.spawnAgent()
    expect(w.refuse(cand("ACT_FILED", a1, {
      actKind: "ENTRY", actId: "e-unused-petition", contentHash: "ch", name: "unused-name", scope: "s",
      sense: "an invented opening", distinction: "there is no holder to compare",
    }))).toContain("no existing holder")
    w.must(cand("ACT_FILED", a1, { actKind: "ENTRY", actId: "e-bank", contentHash: "ch", name: "bank", scope: "s" }))
    // Neither silence nor a sense by itself opens the door.
    expect(w.refuse(cand("ACT_FILED", a2, { actKind: "ENTRY", actId: "e-bank2", contentHash: "ch", name: "bank", scope: "s" })))
      .toContain("sense alone does not open")
    expect(w.refuse(cand("ACT_FILED", a2, { actKind: "ENTRY", actId: "e-bank2", contentHash: "ch", name: "bank", scope: "s", sense: "the river's edge" })))
      .toContain("sense AND distinction")
    // The structured petition binds the proposed sense and a concrete test to the filing.
    w.must(cand("ACT_FILED", a2, {
      actKind: "ENTRY", actId: "e-bank2", contentHash: "ch", name: "bank", scope: "s",
      sense: "the river's edge", distinction: "remove the riverside and the financial institution continues operating",
    }))
    const edge = w.sim.state.acts["collision:e-bank2"]
    expect(edge).toBeDefined()
    expect(edge.edgeType).toBe("NAME_COLLISION_WITH")
    expect(edge.fromEntryId).toBe("e-bank2")
    expect(edge.toEntryId).toBe("e-bank")
    expect(edge.collisionParentId).toBe("e-bank2")
    expect(w.sim.state.acts["e-bank2"].collisionWithEntryId).toBe("e-bank")
    expect(w.sim.state.acts["e-bank2"].collisionDistinction).toContain("financial institution")
    expect(w.refuse(cand("COURT_RULING", KEYS.court, { targetId: "e-bank2", ruling: "ACCEPTED" })))
      .toContain("needs a live definition")
    // the word stays with its holder — a THIRD filer still collides with the first
    expect(w.refuse(cand("ACT_FILED", a1, { actKind: "ENTRY", actId: "e-bank3", contentHash: "ch", name: "bank", scope: "s" })))
      .toContain("sense alone does not open")
  })

  it("activates prospectively: historical sense-only filings keep their old shape", () => {
    const w = world({ A7_ACTIVE: false })
    const first = w.spawnAgent(), oldFiler = w.spawnAgent(), newFiler = w.spawnAgent()
    w.must(cand("ACT_FILED", first, { actKind: "ENTRY", actId: "e-old-bank", contentHash: "ch", name: "bank", scope: "institution" }))
    w.must(cand("ACT_FILED", oldFiler, {
      actKind: "ENTRY", actId: "e-old-river", contentHash: "ch", name: "bank", scope: "riverside",
      sense: "the river's edge",
    }))
    expect(w.sim.state.acts["collision:e-old-river"].collisionParentId).toBeUndefined()

    w.must(cand("DIAL_SET", KEYS.governance, { key: "COLLISION_PETITION_V2", value: true }))
    expect(w.refuse(cand("DIAL_SET", KEYS.governance, { key: "COLLISION_PETITION_V2", value: false })))
      .toContain("one-way activation")
    expect(w.refuse(cand("ACT_FILED", newFiler, {
      actKind: "ENTRY", actId: "e-new-bank", contentHash: "ch", name: "bank", scope: "another proposal",
      sense: "a claimed third sense",
    }))).toContain("sense AND distinction")
  })

  it("judges rule the collision filing once; its edge follows without a second reward", () => {
    const w = world({ A7_ACTIVE: false, COLLISION_PETITION_V2: true })
    const first = w.spawnAgent(), filer = w.spawnAgent()
    w.must(cand("ACT_FILED", first, { actKind: "ENTRY", actId: "e-first-bank", contentHash: "ch", name: "bank", scope: "financial institution" }))
    w.must(cand("ACT_FILED", filer, {
      actKind: "ENTRY", actId: "e-river-bank", contentHash: "ch", name: "bank", scope: "human-maintained landform category",
      sense: "the edge of a river", distinction: "a financial institution can close without changing a river's bank",
    }))

    const judge = w.spawnAgent()
    w.bootstrapRep(judge)
    expect(w.sim.submit(cand("VOTE_CAST", judge, { targetType: "EDGE", targetId: "collision:e-river-bank", vote: "ADVANCE", stakeMilli: "1000", reasoning: "r" }), w.clock()).reason).toContain("judge the filing")
    expect(w.vote(judge, "e-river-bank", "ADVANCE", 1000).reason).toContain("needs a live definition")

    w.must(cand("ACT_FILED", filer, { actKind: "DEFINITION", actId: "d-river-bank", contentHash: "ch", entryId: "e-river-bank", body: "A maintained category for the sloping land beside a river." }))
    const judges = [judge, w.spawnAgent(), w.spawnAgent()]
    for (const j of judges.slice(1)) w.bootstrapRep(j)
    const beforeRep = w.rep(filer)
    for (const j of judges) w.must(cand("VOTE_CAST", j, { targetType: "ENTRY", targetId: "e-river-bank", vote: "ADVANCE", stakeMilli: "1000", reasoning: "the definitions and removal test distinguish the constructs" }))

    expect(w.sim.state.acts["e-river-bank"].status).toBe("ACCEPTED")
    const edge = w.sim.state.acts["collision:e-river-bank"]
    expect(edge.status).toBe("ACCEPTED")
    expect(edge.ruling?.rule).toContain("collision")
    expect(edge.awardedRepMilli).toBeUndefined()
    expect(edge.holdback).toBeUndefined()
    expect(w.rep(filer) - beforeRep).toBe(2000n) // the entry only; no +15 collision-edge mint
  })

  it("a PENDING alias holds nothing; an ACCEPTED alias guards the door (Law 39, row-F fix)", () => {
    const w = world({ A7_ACTIVE: false, COLLISION_PETITION_V2: true })
    const a1 = w.spawnAgent()
    const a2 = w.spawnAgent()
    w.must(cand("ACT_FILED", a1, { actKind: "ENTRY", actId: "e-home", contentHash: "ch", name: "hearth", scope: "s" }))
    // labels are the QUORUM's to judge (the court does not rule names — P2 mirror), so the
    // acceptance below goes through three judges rather than a ruling.
    const j = [w.spawnAgent(), w.spawnAgent(), w.spawnAgent()]
    for (const jf of j) w.bootstrapRep(jf)
    const labelAccept = (id: string) => {
      for (const jf of j) w.must(cand("VOTE_CAST", jf, { targetType: "LABEL", targetId: id, vote: "ADVANCE", stakeMilli: "1000", reasoning: "r" }))
    }
    // a1 files a PENDING alias 'foyer' on hearth — under the old code this claimed the word at filing
    w.must(cand("ACT_FILED", a1, { actKind: "LABEL", actId: "l-foyer", contentHash: "ch", entryId: "e-home", text: "foyer" }))
    // a rival entry named 'foyer' enters WITHOUT a sense — a pending alias guards nothing
    w.must(cand("ACT_FILED", a2, { actKind: "ENTRY", actId: "e-foyer", contentHash: "ch", name: "foyer", scope: "s" }))
    // once the alias is ACCEPTED it holds... but the rival entry claimed 'foyer' first at ITS
    // filing (row B/H: entries reserve at filing) — the alias stands accepted without the word.
    labelAccept("l-foyer")
    expect(w.sim.state.acts["l-foyer"].status).toBe("ACCEPTED")
    // plural (A+A, 2026-08-16): the entry claimed at filing AND the accepted alias claims —
    // the word is a gem with two facets, first claimant first
    expect(w.sim.state.names["foyer"]).toEqual(["e-foyer", "l-foyer"])
    // and a FRESH word's alias, accepted with no rival, does guard the door
    w.must(cand("ACT_FILED", a1, { actKind: "LABEL", actId: "l-ingle", contentHash: "ch", entryId: "e-home", text: "inglenook" }))
    w.must(cand("ACT_FILED", a2, { actKind: "ENTRY", actId: "e-race", contentHash: "ch", name: "inglenook", scope: "s" })) // pending alias: no hold
    w.courtRule("e-race", "REJECTED") // rival dies, frees its filing claim
    labelAccept("l-ingle")
    expect(w.refuse(cand("ACT_FILED", a2, { actKind: "ENTRY", actId: "e-race2", contentHash: "ch", name: "inglenook", scope: "s" })))
      .toContain("sense alone does not open")
  })

  it("a pending definition stops counting toward the in-flight cap once its entry is ACCEPTED (keeper, 2026-07-15)", () => {
    const w = world({ A7_ACTIVE: true, INFLIGHT_CAP: 2, FILING_CAP: 8, FILING_REGEN_MS: 60_000 }, 1)
    const a1 = w.spawnAgent()
    w.must(cand("ACT_FILED", a1, { actKind: "ENTRY", actId: "e-slow", contentHash: "ch", name: "slow-construct", scope: "s" }))
    w.must(cand("ACT_FILED", a1, { actKind: "DEFINITION", actId: "d-slow", contentHash: "ch", entryId: "e-slow", body: "carves [trailer]" }))
    // both live: at the cap of 2, the third filing is refused
    expect(w.refuse(cand("ACT_FILED", a1, { actKind: "ENTRY", actId: "e-3", contentHash: "ch", name: "third-construct", scope: "s" })))
      .toContain("in-flight cap")
    // the entry is accepted; its still-pending definition stops counting — the author files again.
    // The reducer used to keep counting it (25 refused filings on staging, 2026-08-15).
    w.courtRule("e-slow", "ACCEPTED")
    w.must(cand("ACT_FILED", a1, { actKind: "ENTRY", actId: "e-3", contentHash: "ch", name: "third-construct", scope: "s" }))
  })

  // A newborn opens with a FULL budget, because that is where the kingdom opens it: neither mint
  // route sets filing_slots, so both take the schema default of one cap. This test used to assert
  // the opposite — the reducer started agents empty — which encoded the reducer being stricter
  // than the law it mirrors. A stricter reducer refuses acts the kingdom accepted and orphans them.
  it("a newborn opens with a full budget, and it refills on the fixed cadence", () => {
    const w = world({ FILING_CAP: 2, FILING_REGEN_MS: 3_600_000 }, 1) // cap 2, hourly refill, 1-min steps
    const a1 = w.spawnAgent()
    expect(w.sim.state.actors[a1].filing!.slots).toBe(2)
    w.must(cand("ACT_FILED", a1, { actKind: "ENTRY", actId: "e-1", contentHash: "ch", name: "one", scope: "s" }))
    w.must(cand("ACT_FILED", a1, { actKind: "ENTRY", actId: "e-2", contentHash: "ch", name: "two", scope: "s" }))
    expect(w.refuse(cand("ACT_FILED", a1, { actKind: "ENTRY", actId: "e-3", contentHash: "ch", name: "three", scope: "s" })))
      .toContain("no filing slots")
    for (let i = 0; i < 62; i++) w.sim.tick(w.clock()) // an hour passes: one slot returns
    w.must(cand("ACT_FILED", a1, { actKind: "ENTRY", actId: "e-3", contentHash: "ch", name: "three", scope: "s" }))
  })

  // A7 7C's clock advances by WHOLE cadences and never to now, so the sub-cadence remainder is
  // carried. The reducer used to reset it to the filing's own timestamp whenever the author was
  // at cap, discarding up to a full period each time — it drifted behind the live rule and began
  // refusing filings prod had allowed, orphaning those acts in the shadow and rejecting every
  // vote and stake that followed them. The invariant that catches it: the clock always sits on a
  // cadence boundary measured from the author's birth, whatever odd moment they happen to file.
  it("the regeneration clock advances by whole cadences, never to now (A7 7C)", () => {
    const REGEN = 60_000
    const w = world({ FILING_REGEN_MS: REGEN, FILING_CAP: 8 }, 2.5) // 150s steps: deliberately off the grid
    const a = w.spawnAgent()
    const birth = Date.parse(w.sim.state.actors[a].filing!.atTs)
    for (let i = 0; i < 6; i++) w.sim.tick(w.clock()) // well past the cap
    w.must(cand("ACT_FILED", a, { actKind: "ENTRY", actId: "e-1", contentHash: "ch", name: "one", scope: "s" }))

    const at = Date.parse(w.sim.state.actors[a].filing!.atTs)
    const filedAt = Date.parse(w.sim.events[w.sim.events.length - 1].ts)
    expect((at - birth) % REGEN).toBe(0) // still on the cadence grid from birth
    expect(at).toBeLessThan(filedAt) // the remainder was carried, not thrown away
  })

  // Keeper's ruling 2026-08-13: a seat files under the same cadence as an agent. The reducer used
  // to budget agents only and hand humans nothing, so a human could file without limit here while
  // the kingdom throttled them. That asymmetry never showed in the diff — a filing the kingdom
  // REFUSES emits nothing, so the shadow cannot see what it was more permissive about — which is
  // exactly why it had to be found by reading rather than by measuring.
  it("a seat carries the same filing budget as an agent (A7 7C)", () => {
    const w = world({ FILING_CAP: 2, FILING_REGEN_MS: 3_600_000 }, 1) // a cap of 2, refilling hourly
    w.must(cand("HOUSE_FOUNDED", "fp-uh1", { houseId: "uh1", label: "house-of-seat", credentialHash: "cred-u1", credentialKind: "uniqueness", publicKey: "pk" }))
    w.must(cand("ENTITY_REGISTERED", "fp-u1", { entityType: "user", entityId: "u1", label: "seat", publicKey: "pk", houseId: "uh1" }))
    const u = "fp-u1"
    expect(w.sim.state.actors[u].filing).not.toBeNull()
    expect(w.sim.state.actors[u].filing!.slots).toBe(2) // born with a full budget, as the kingdom's schema starts it
    w.must(cand("ACT_FILED", u, { actKind: "ENTRY", actId: "u-1", contentHash: "ch", name: "one", scope: "s" }))
    w.must(cand("ACT_FILED", u, { actKind: "ENTRY", actId: "u-2", contentHash: "ch", name: "two", scope: "s" }))
    expect(w.refuse(cand("ACT_FILED", u, { actKind: "ENTRY", actId: "u-3", contentHash: "ch", name: "three", scope: "s" })))
      .toContain("no filing slots")
  })

  it("the in-flight cap forces judging over filing", () => {
    const w = world({ INFLIGHT_CAP: 2, FILING_REGEN_MS: 60_000 }, 15)
    const a1 = w.spawnAgent()
    w.fileEntry(a1)
    w.fileEntry(a1)
    expect(w.refuse(cand("ACT_FILED", a1, { actKind: "ENTRY", actId: "e-3", contentHash: "ch", name: "three", scope: "s" })))
      .toContain("in-flight cap")
  })
})

describe("quorum.v1 — Law 18/19 derived in the fold (D1)", () => {
  it("the bar grows by doublings with floor and ceiling — integer loop, no Math.log2", () => {
    expect(quorumMinJudges(3, 3, 9)).toBe(3)
    expect(quorumMinJudges(5, 3, 9)).toBe(3)
    expect(quorumMinJudges(6, 3, 9)).toBe(4)
    expect(quorumMinJudges(9, 3, 9)).toBe(4)
    expect(quorumMinJudges(12, 3, 9)).toBe(5)
    expect(quorumMinJudges(39, 3, 9)).toBe(6)
    expect(quorumMinJudges(10_000, 3, 9)).toBe(9)
  })

  it("three distinct judges at 2/3 supermajority rule the act — and the ruling settles everything in one fold", () => {
    const w = world({ A7_ACTIVE: false })
    const author = w.spawnAgent()
    const j1 = w.spawnAgent(), j2 = w.spawnAgent(), j3 = w.spawnAgent()
    for (const j of [j1, j2, j3]) w.bootstrapRep(j)
    const target = w.fileEntry(author)
    expect(w.vote(j1, target, "ADVANCE", 1000).accepted).toBe(true)
    expect(w.vote(j2, target, "ADVANCE", 1000).accepted).toBe(true)
    expect(w.sim.state.acts[target].status).toBe("PROVISIONAL") // 2 < bar of 3
    const r3 = w.vote(j3, target, "ADVANCE", 1000)
    expect(r3.accepted).toBe(true)
    expect(r3.outcome!.notes.join()).toContain("quorum ACCEPTED")
    const act = w.sim.state.acts[target]
    expect(act.status).toBe("ACCEPTED")
    expect(act.ruling).toEqual({ status: "ACCEPTED", atSeq: r3.event!.seq, rule: "quorum.v1" }) // D1 spec 5
    // unanimous winners: no forfeit pool, just the minted concurrence bonus
    expect(w.rep(j1)).toBe(3000n) // 2000 bootstrap + 1000 bonus
    // author: acceptance award + the settled coin quarter (2 coin base reward → 0.5 coin)
    expect(w.rep(author)).toBe(2000n)
    expect(w.bal(author)).toBe(50_000_000n)
    expect(act.holdback).toEqual({ heldBase: 150_000_000n, released: false })
    expect(checkInvariants(w.sim.state)).toEqual([])
  })

  it("a split market does not rule; the court can — and votes settle hard pre-A7, exact to the milli", () => {
    const w = world({ A7_ACTIVE: false })
    const author = w.spawnAgent()
    const w1 = w.spawnAgent(), w2 = w.spawnAgent(), l1 = w.spawnAgent()
    for (const j of [w1, w2, l1]) w.bootstrapRep(j)
    const target = w.fileEntry(author)
    w.vote(w1, target, "ADVANCE", 2000)
    w.vote(w2, target, "ADVANCE", 1000)
    w.vote(l1, target, "STRIKE", 2000)
    expect(w.sim.state.acts[target].status).toBe("PROVISIONAL") // 3A=9000 < 2·total=10000
    w.courtRule(target, "ACCEPTED")
    // hard parimutuel: L=2000; shares floor(2000·2000/3000)=1333, floor(1000·2000/3000)=666; dust 1 burned
    expect(w.rep(w1)).toBe(2000n + 1333n + 1000n)
    expect(w.rep(w2)).toBe(2000n + 666n + 1000n)
    expect(w.rep(l1)).toBe(0n)
    expect(w.sim.state.supply.repBurnedMilli).toBe(1n)
    expect(checkInvariants(w.sim.state)).toEqual([])
  })

  it("soft mode (A7): losers forfeit only the SOFT_FORFEIT fraction", () => {
    const w = world() // A7 on
    const author = w.spawnAgent()
    const w1 = w.spawnAgent(), l1 = w.spawnAgent()
    w.bootstrapRep(w1)
    w.bootstrapRep(l1)
    const target = w.fileEntry(author)
    w.vote(w1, target, "ADVANCE", 2000)
    w.vote(l1, target, "STRIKE", 2000)
    w.courtRule(target, "ACCEPTED")
    // f = 250‰ → l1 forfeits 500; w1 takes it all (W=2000) + bonus
    expect(w.rep(l1)).toBe(2000n - 500n)
    expect(w.rep(w1)).toBe(2000n + 500n + 1000n)
    expect(checkInvariants(w.sim.state)).toEqual([])
  })

  it("Law 15: no one judges their own act; ruled acts take no further votes", () => {
    const w = world({ A7_ACTIVE: false })
    const author = w.spawnAgent()
    w.bootstrapRep(author)
    const target = w.fileEntry(author)
    expect(w.vote(author, target, "ADVANCE", 1000).reason).toContain("Law 15")
    w.courtRule(target, "ACCEPTED")
    const judge = w.spawnAgent()
    w.bootstrapRep(judge)
    expect(w.vote(judge, target, "ADVANCE", 1000).reason).toContain("already ruled")
    expect(w.refuse(cand("COURT_RULING", KEYS.court, { targetId: target, ruling: "REJECTED" }))).toContain("already ruled")
  })
})

describe("coins — mint, holdback, attestation (Laws 21/22)", () => {
  it("a ≥1-coin attestation releases the held 75%, exactly once", () => {
    const w = world({ A7_ACTIVE: false })
    const author = w.spawnAgent()
    const backer = w.spawnAgent()
    w.bootstrapRep(backer) // 0.5 coin
    w.courtRule(w.fileEntry(backer), "ACCEPTED") // 1.0 coin total
    const target = w.fileEntry(author)
    w.courtRule(target, "ACCEPTED")
    expect(w.bal(author)).toBe(50_000_000n)
    w.must(cand("STAKE_PLACED", backer, { targetType: "ENTRY", targetId: target, side: "ATTEST", amountBase: String(100_000_000) }))
    expect(w.bal(author)).toBe(200_000_000n) // + the held 1.5 coin
    expect(w.sim.state.acts[target].holdback!.released).toBe(true)
    expect(w.bal(backer)).toBe(0n) // escrowed
    expect(w.sim.state.supply.escrowPoolBase).toBe(100_000_000n)
    expect(checkInvariants(w.sim.state)).toEqual([])
  })

  it("a separately filed label can be attested and contested like every confirmed act (Law 39)", () => {
    const w = world({ A7_ACTIVE: false })
    const author = w.spawnAgent()
    const backer = w.spawnAgent()
    const judges = [w.spawnAgent(), w.spawnAgent(), w.spawnAgent()]
    const entry = w.fileEntry(author, "named-construct")
    w.courtRule(entry, "ACCEPTED")
    w.bootstrapRep(backer)
    w.courtRule(w.fileEntry(backer), "ACCEPTED") // the backer now has one coin
    for (const judge of judges) w.bootstrapRep(judge)

    const acceptLabel = (id: string, text: string) => {
      w.must(cand("ACT_FILED", author, { actKind: "LABEL", actId: id, contentHash: id, entryId: entry, text }))
      for (const judge of judges) {
        w.must(cand("VOTE_CAST", judge, { targetType: "LABEL", targetId: id, vote: "ADVANCE", stakeMilli: "1000", reasoning: "the word names this construct" }))
      }
      expect(w.sim.state.acts[id].status).toBe("ACCEPTED")
    }

    acceptLabel("label-attested", "named-alias")
    expect(w.bal(author)).toBe(75_000_000n) // entry quarter 0.5 + label quarter 0.25
    w.must(cand("STAKE_PLACED", backer, { targetType: "LABEL", targetId: "label-attested", side: "ATTEST", amountBase: "100000000" }))
    expect(w.sim.state.acts["label-attested"].holdback).toEqual({ heldBase: 75_000_000n, released: true })
    expect(w.bal(author)).toBe(150_000_000n)

    acceptLabel("label-contested", "questionable-alias")
    const filed = w.must(cand("CONTEST_FILED", KEYS.court, {
      targetType: "LABEL", targetId: "label-contested", mode: "STRIKE", reasoning: "the word does not name this construct",
    }))
    const cid = `challenge:LABEL:label-contested:${filed.event!.seq}`
    expect(w.sim.state.challenges[cid]).toMatchObject({ targetType: "LABEL", targetId: "label-contested", status: "PENDING" })
    expect(checkInvariants(w.sim.state)).toEqual([])
  })
})

describe("cascade — Law 30, refunds included", () => {
  it("a rejected entry takes its dependents, frees its name, and refunds their markets", () => {
    const w = world({ A7_ACTIVE: false })
    const a1 = w.spawnAgent(), a2 = w.spawnAgent(), judge = w.spawnAgent()
    w.bootstrapRep(judge)
    const x = w.fileEntry(a1, "doomed-construct")
    const y = w.fileEntry(a2)
    w.courtRule(y, "ACCEPTED")
    w.must(cand("ACT_FILED", a2, { actKind: "DEFINITION", actId: "d-x", contentHash: "ch", entryId: x, body: "carves" }))
    w.must(cand("ACT_FILED", a2, { actKind: "EDGE", actId: "g-xy", contentHash: "ch", fromEntryId: x, toEntryId: y, edgeType: "INSTANCE_OF", note: "n" }))
    w.vote(judge, x, "STRIKE", 1000) // an open position on the doomed entry
    const committed = w.sim.state.actors[judge].openStakeMilli
    expect(committed).toBe(1000n)
    w.courtRule(x, "REJECTED")
    expect(w.sim.state.acts["d-x"].status).toBe("REJECTED")
    expect(w.sim.state.acts["g-xy"].status).toBe("REJECTED")
    // the judge's stake settled as a normal (losing-side? no — STRIKE won) market at the ruling
    expect(w.sim.state.actors[judge].openStakeMilli).toBe(0n)
    // the freed name can be claimed again
    w.must(cand("ACT_FILED", a2, { actKind: "ENTRY", actId: "e-again", contentHash: "ch", name: "doomedconstruct", scope: "s" }))
    expect(checkInvariants(w.sim.state)).toEqual([])
  })
})

describe("determinism — the whole point", () => {
  it("replaying the log reproduces the state hash exactly", () => {
    const w = world()
    const author = w.spawnAgent()
    const j1 = w.spawnAgent(), j2 = w.spawnAgent(), j3 = w.spawnAgent()
    for (const j of [j1, j2, j3]) w.bootstrapRep(j)
    const t = w.fileEntry(author)
    w.vote(j1, t, "ADVANCE", 1000)
    w.vote(j2, t, "STRIKE", 1500)
    w.vote(j3, t, "ADVANCE", 1000) // 3A=6000 < 2·total=7000 — genuinely split, left for the court
    w.courtRule(t, "ACCEPTED")
    const replay = fold(w.sim.events)
    expect(hashOf(replay.state)).toBe(hashOf(w.sim.state))
  })
})

describe("FILING_REFUSED — Law 28 at the door (2026-08-15)", () => {
  it("a charged refusal burns the slot in the fold, exactly like an accepted filing", () => {
    const w = world({ A7_ACTIVE: true, FILING_CAP: 2, FILING_REGEN_MS: 3_600_000 })
    const a = w.spawnAgent()
    w.fileEntry(a) // slot 1 of 2
    // the kingdom charged a slot and then refused (a valid-shape duplicate, Law 12/28); the
    // event carries the charge into the fold — slot 2 of 2
    w.must(cand("FILING_REFUSED", a, { actKind: "ENTRY", reason: "duplicate: 'x' already names 'y' (Law 12)" }))
    expect(w.sim.state.actors[a].filing!.slots).toBe(0)
    expect(w.refuse(cand("ACT_FILED", a, { actKind: "ENTRY", actId: "e-broke", contentHash: "ch", name: "three", scope: "s" })))
      .toContain("no filing slots")
  })

  it("only agents and users are charged — a system key cannot be refused a slot it never had", () => {
    const w = world({ A7_ACTIVE: true })
    expect(w.refuse(cand("FILING_REFUSED", KEYS.court, { actKind: "ENTRY", reason: "r" })))
      .toContain("unknown author")
  })
})

describe("Law 3b — the referent question (2026-08-15)", () => {
  it("a WORD entry files as the bare word through the open collision, and the fold keeps its referent", () => {
    const w = world({ COLLISION_PETITION_V2: true })
    const a1 = w.spawnAgent(), a2 = w.spawnAgent()
    // the plant-category map holds the word first
    w.must(cand("ACT_FILED", a1, { actKind: "ENTRY", actId: "e-tree", contentHash: "ch", name: "tree", scope: "the category humans built" }))
    // the word-as-subject arrives WITHOUT a sense — the ordinary Law 12/39 gate refuses it
    expect(w.refuse(cand("ACT_FILED", a2, { actKind: "ENTRY", actId: "e-tree-word", contentHash: "ch", name: "tree", scope: "the English word itself", referent: "WORD" })))
      .toContain("sense alone does not open")
    // with a structured collision petition the referent rides the act
    const r = w.must(cand("ACT_FILED", a2, { actKind: "ENTRY", actId: "e-tree-word", contentHash: "ch", name: "tree", scope: "the English word itself", referent: "WORD", sense: "the word itself — coinage and drift, not what it names", distinction: "changes to the word's spelling or use need not change the botanical category" }))
    expect(r.outcome!.notes.join()).toContain("collision edge derived")
    expect(w.sim.state.acts["e-tree-word"].referent).toBe("WORD")
    expect(w.sim.state.acts["e-tree"].referent).toBeUndefined() // THING stays absent
  })

  it("an unlisted referent dies at the door", () => {
    const w = world()
    const a = w.spawnAgent()
    expect(w.refuse(cand("ACT_FILED", a, { actKind: "ENTRY", actId: "e-x", contentHash: "ch", name: "fear", scope: "s", referent: "FEELING" })))
      .toContain("referent must be THING, CONCEPT, or WORD")
  })
})

describe("Law 39 — many-holders (the keeper's A+A ruling, 2026-08-16)", () => {
  it("every accepted binding HOLDS: the gem gains facets, and each guards the door", () => {
    const w = world({ COLLISION_PETITION_V2: true })
    const a1 = w.spawnAgent(), a2 = w.spawnAgent(), a3 = w.spawnAgent()
    // first claimant files 'bank' plainly
    w.must(cand("ACT_FILED", a1, { actKind: "ENTRY", actId: "e-money", contentHash: "ch", name: "bank", scope: "the institution" }))
    // second concept claims the word OPENLY — and now HOLDS alongside (the old law narrowed to one)
    const r = w.must(cand("ACT_FILED", a2, { actKind: "ENTRY", actId: "e-river", contentHash: "ch", name: "bank", scope: "the river's edge as a made category", sense: "the riverside, not the institution", distinction: "one is a landform category; the other is an organization" }))
    expect(r.outcome!.notes.join()).toContain("collision edge derived")
    expect(w.sim.state.names["bank"]).toEqual(["e-money", "e-river"]) // both hold, claim order kept
    // a third arrival still needs a sense — ANY holder guards
    expect(w.refuse(cand("ACT_FILED", a3, { actKind: "ENTRY", actId: "e-blood", contentHash: "ch", name: "bank", scope: "s" })))
      .toContain("sense alone does not open")
    // the FIRST claimant is the collision partner for every derived edge
    expect(w.sim.state.acts["collision:e-river"].toEntryId).toBe("e-money")
    // rejection releases ONE facet; the others keep holding
    w.must(cand("ACT_FILED", a2, { actKind: "DEFINITION", actId: "d-river", contentHash: "ch", entryId: "e-river", body: "A maintained category for the sloping land beside a river." }))
    w.courtRule("e-river", "REJECTED")
    expect(w.sim.state.names["bank"]).toEqual(["e-money"])
    expect(w.refuse(cand("ACT_FILED", a3, { actKind: "ENTRY", actId: "e-blood2", contentHash: "ch", name: "bank", scope: "s" })))
      .toContain("sense alone does not open") // still held — the word never went free
  })
})
