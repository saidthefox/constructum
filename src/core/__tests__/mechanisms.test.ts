import { describe, it, expect } from "vitest"
import { fold } from "../reducer"
import { hashOf } from "../canonical"
import { checkInvariants } from "../invariants"
import { COIN, KEYS, cand, makeWorld } from "./harness"
import { subsumeLeaps } from "../effects"

/**
 * The Phase 1 mechanisms beyond the basic ladder: Law 30 REPLACE succession, coherence
 * culling with the false-flag cost, Law 11e (door + eating), Law 39 declared collisions
 * (D4), and the value-neutral trio (nudges, gallery, forge).
 */

describe("Law 30 REPLACE — the succession", () => {
  it("an upheld draft-replace seats the successor, supersedes the target, re-points the web, and moves the words", () => {
    const w = makeWorld()
    const { agent: oldAuthor } = w.spawnAgent()
    const challenger = w.spawnUser()
    w.earn(challenger, 4) // the 2-coin stake
    const target = w.accept(oldAuthor, "steam-engine")
    const other = w.accept(oldAuthor)
    w.must(cand("ACT_FILED", oldAuthor, { actKind: "DEFINITION", actId: "d-old", contentHash: "ch", entryId: target, body: "old carving" }))
    w.courtRule("d-old", "ACCEPTED")
    const edge = w.fileEdge(oldAuthor, "g-1", target, other, "DEPENDS_ON")
    expect(edge.accepted).toBe(true)
    w.courtRule("g-1", "ACCEPTED")

    const oldAuthorRep = w.rep(oldAuthor)
    const challengerBal = w.bal(challenger)
    const r = w.must(cand("CONTEST_FILED", challenger, {
      targetType: "ENTRY", targetId: target, mode: "REPLACE", reasoning: "better carving",
      replacementSpec: { canonicalName: "external combustion engine", scopeJustification: "s", definitionBody: "carves properly" },
    }))
    const cid = `challenge:ENTRY:${target}:${r.event!.seq}`
    const replacementRuling = w.courtRule(cid, "ACCEPTED", "CHALLENGE")

    const c = w.sim.state.challenges[cid]
    const succId = c.successorId!
    expect(succId).toBe(`succ:${cid}`)
    // the successor stands, ACCEPTED through the one pipeline, authored by the challenger
    const succ = w.sim.state.acts[succId]
    expect(succ.status).toBe("ACCEPTED")
    expect(succ.authorFp).toBe(challenger)
    expect(w.sim.state.acts[`succdef:${cid}`].status).toBe("ACCEPTED")
    // the target is SUPERSEDED — clawed exactly, never cascaded
    const old = w.sim.state.acts[target]
    expect(old.status).toBe("SUPERSEDED")
    expect(old.supersededBy).toBe(succId)
    expect(w.rep(oldAuthor)).toBe(oldAuthorRep - 2000n)
    // the web re-pointed, not severed
    expect(w.sim.state.acts["g-1"].fromEntryId).toBe(succId)
    expect(w.sim.state.acts["g-1"].status).toBe("ACCEPTED")
    // the old definition orphaned (author keeps its award), the old name rides as an alias
    expect(w.sim.state.acts["d-old"].status).toBe("REJECTED")
    expect(w.sim.state.acts["d-old"].orphaned).toBe(true)
    expect(w.sim.state.names["steamengine"]).toEqual([`succalias:${cid}`]) // plural (A+A): the alias sits in the relic's old position
    expect(w.sim.state.acts[`succalias:${cid}`].entryId).toBe(succId)
    expect(replacementRuling.outcome?.fx).toEqual(expect.arrayContaining([
      { t: "act-sync", id: "g-1", kind: "EDGE" },
      { t: "act-status", id: "d-old", kind: "DEFINITION", status: "REJECTED" },
      { t: "act-sync", id: `succalias:${cid}`, kind: "LABEL" },
    ]))
    expect(w.sim.state.names["externalcombustionengine"]).toEqual([succId])
    // the challenger: −2 coins burned, +5 uphold, +1.5 settled quarters (entry 0.5 + definition 1.0)
    expect(w.bal(challenger)).toBe(challengerBal - 2n * COIN + 5n * COIN + COIN / 2n + COIN)
    // rep: +5000 uphold, +2000 entry award, +2000 definition award
    expect(w.rep(challenger)).toBe(8000n + 5000n + 4000n)
  })

  it("an infeasible successor parks the quorum's verdict for the court, votes intact", () => {
    const w = makeWorld()
    const { agent: author } = w.spawnAgent()
    const challenger = w.spawnUser()
    w.earn(challenger, 4)
    const target = w.accept(author, "first-name")
    const r = w.must(cand("CONTEST_FILED", challenger, {
      targetType: "ENTRY", targetId: target, mode: "REPLACE", reasoning: "r",
      replacementSpec: { canonicalName: "contested-name", scopeJustification: "s", definitionBody: "b" },
    }))
    const cid = `challenge:ENTRY:${target}:${r.event!.seq}`
    w.accept(author, "contestedname") // the draft's name gets taken while the screen runs (Law 12 norm)
    const j1 = w.spawnAgent().agent, j2 = w.spawnAgent().agent
    const human = w.spawnUser()
    for (const j of [j1, j2, human]) w.accept(j)
    w.vote(j1, "CHALLENGE", cid, "ADVANCE")
    w.vote(j2, "CHALLENGE", cid, "ADVANCE")
    const cross = w.vote(human, "CHALLENGE", cid, "ADVANCE")
    expect(cross.outcome!.notes.join()).toContain("successor cannot materialize")
    expect(w.sim.state.challenges[cid].status).toBe("PENDING") // parked, not decided
    expect(Object.keys(w.sim.state.votes[`CHALLENGE:${cid}`] ?? {})).toHaveLength(3) // market intact
    const courtTry = w.submit(cand("COURT_RULING", KEYS.court, { targetType: "CHALLENGE", targetId: cid, ruling: "ACCEPTED" }))
    expect(courtTry.reason).toContain("successor cannot materialize")
  })

  it("an existing confirmed entry takes the place; a DEFINITION replace re-defines in place", () => {
    const w = makeWorld()
    const { agent: author } = w.spawnAgent()
    const challenger = w.spawnUser()
    w.earn(challenger, 8) // two contests' worth
    const target = w.accept(author, "old-construct")
    const heir = w.accept(author, "heir-construct")
    const r1 = w.must(cand("CONTEST_FILED", challenger, {
      targetType: "ENTRY", targetId: target, mode: "REPLACE", reasoning: "same construct twice",
      replacementSpec: { existingEntryId: heir },
    }))
    const cid1 = `challenge:ENTRY:${target}:${r1.event!.seq}`
    w.courtRule(cid1, "ACCEPTED", "CHALLENGE")
    expect(w.sim.state.acts[target].supersededBy).toBe(heir)
    expect(w.sim.state.names["oldconstruct"]).toEqual([`succalias:${cid1}`]) // the word survives the merge (Law 39, plural)
    expect(w.sim.state.acts[`succalias:${cid1}`].entryId).toBe(heir)

    w.must(cand("ACT_FILED", author, { actKind: "DEFINITION", actId: "d-1", contentHash: "ch", entryId: heir, body: "weak" }))
    w.courtRule("d-1", "ACCEPTED")
    const r2 = w.must(cand("CONTEST_FILED", challenger, {
      targetType: "DEFINITION", targetId: "d-1", mode: "REPLACE", reasoning: "fails to carve",
      replacementSpec: { body: "carves" },
    }))
    const cid2 = `challenge:DEFINITION:d-1:${r2.event!.seq}`
    w.courtRule(cid2, "ACCEPTED", "CHALLENGE")
    expect(w.sim.state.acts["d-1"].status).toBe("SUPERSEDED")
    const succ = w.sim.state.acts[`succ:${cid2}`]
    expect(succ.status).toBe("ACCEPTED")
    expect(succ.entryId).toBe(heir) // the successor re-defines the SAME entry
    expect(succ.version).toBe(2) // replacement follows the relic; it never collides with v1
  })

  it("keeps the historical replacement behavior while the rebase dial is absent", () => {
    const w = makeWorld()
    const { agent: author } = w.spawnAgent()
    const challenger = w.spawnUser()
    w.earn(challenger, 4)
    const entry = w.accept(author, "historical-rebase-control")
    w.must(cand("ACT_FILED", author, { actKind: "DEFINITION", actId: "control-d1", contentHash: "d1", entryId: entry, body: "old" }))
    w.courtRule("control-d1", "ACCEPTED")
    const filed = w.must(cand("CONTEST_FILED", challenger, {
      targetType: "DEFINITION", targetId: "control-d1", mode: "REPLACE", reasoning: "fails to carve",
      replacementSpec: { body: "challenger draft" },
    }))
    const cid = `challenge:DEFINITION:control-d1:${filed.event!.seq}`
    w.must(cand("ACT_FILED", author, { actKind: "DEFINITION", actId: "control-d2", contentHash: "d2", entryId: entry, body: "newer" }))
    w.courtRule("control-d2", "ACCEPTED")

    w.courtRule(cid, "ACCEPTED", "CHALLENGE")
    expect(w.sim.state.acts["control-d1"].status).toBe("SUPERSEDED")
    expect(w.sim.state.acts[`succ:${cid}`].status).toBe("ACCEPTED")
  })

  it("parks a stale definition replacement and rebases it with a fresh vote market after activation", () => {
    const w = makeWorld({ CHALLENGE_REBASE_ACTIVE: true })
    const { agent: author } = w.spawnAgent()
    const challenger = w.spawnUser()
    const { agent: judge } = w.spawnAgent()
    w.earn(challenger, 4)
    w.accept(judge)
    const entry = w.accept(author, "prospective-rebase")
    w.must(cand("ACT_FILED", author, { actKind: "DEFINITION", actId: "rebase-d1", contentHash: "d1", entryId: entry, body: "old" }))
    w.courtRule("rebase-d1", "ACCEPTED")
    const filed = w.must(cand("CONTEST_FILED", challenger, {
      targetType: "DEFINITION", targetId: "rebase-d1", mode: "REPLACE", defect: "DEFINITION_FAILS_TO_CARVE",
      reasoning: "fails to carve", replacementSpec: { body: "first challenger draft" },
    }))
    const cid = `challenge:DEFINITION:rebase-d1:${filed.event!.seq}`
    expect(w.sim.state.challenges[cid].basisHeadId).toBe("rebase-d1")
    w.vote(judge, "CHALLENGE", cid, "ADVANCE")
    expect(w.sim.state.actors[judge].openStakeMilli).toBe(1000n)

    w.must(cand("ACT_FILED", author, { actKind: "DEFINITION", actId: "rebase-d2", contentHash: "d2", entryId: entry, body: "newer" }))
    w.courtRule("rebase-d2", "ACCEPTED")
    const staleCourt = w.submit(cand("COURT_RULING", KEYS.court, { targetType: "CHALLENGE", targetId: cid, ruling: "ACCEPTED" }))
    expect(staleCourt.reason).toContain("stale against definition rebase-d2")
    expect(w.vote(w.spawnAgent().agent, "CHALLENGE", cid, "ADVANCE").reason).toContain("rebase it")

    const rebased = w.must(cand("CONTEST_REBASED", challenger, {
      challengeId: cid, targetId: "rebase-d2", defect: "DEFINITION_FAILS_TO_CARVE",
      reasoning: "the new version still omits its persistence mechanism",
      replacementSpec: { body: "revised challenger draft" },
    }))
    const c = w.sim.state.challenges[cid]
    expect(c.targetId).toBe("rebase-d2")
    expect(c.basisHeadId).toBe("rebase-d2")
    expect(c.rebaseCount).toBe(1)
    expect(c.replacementSpec).toEqual({ body: "revised challenger draft" })
    expect(c.parked).toBeUndefined()
    expect(w.sim.state.votes[`CHALLENGE:${cid}`]).toBeUndefined()
    expect(w.sim.state.actors[judge].openStakeMilli).toBe(0n)
    expect(rebased.outcome?.fx).toContainEqual({ t: "vote-void", targetType: "CHALLENGE", targetId: cid, fp: judge })

    w.courtRule(cid, "ACCEPTED", "CHALLENGE")
    expect(w.sim.state.acts["rebase-d2"].status).toBe("SUPERSEDED")
    expect(w.sim.state.acts[`succ:${cid}`].version).toBe(3)
  })

  it("refuses a new challenge against an earlier accepted definition after activation", () => {
    const w = makeWorld({ CHALLENGE_REBASE_ACTIVE: true })
    const { agent: author } = w.spawnAgent()
    const challenger = w.spawnUser()
    w.earn(challenger, 4)
    const entry = w.accept(author, "current-definition-only")
    for (const [id, body] of [["current-d1", "old"], ["current-d2", "new"]]) {
      w.must(cand("ACT_FILED", author, { actKind: "DEFINITION", actId: id, contentHash: id, entryId: entry, body }))
      w.courtRule(id, "ACCEPTED")
    }
    const old = w.submit(cand("CONTEST_FILED", challenger, {
      targetType: "DEFINITION", targetId: "current-d1", mode: "REPLACE", reasoning: "r",
      replacementSpec: { body: "draft" },
    }))
    expect(old.reason).toContain("current accepted definition current-d2")
  })

  it("refuses sealed commits and reveals once a definition challenge becomes stale", () => {
    const w = makeWorld({ CHALLENGE_REBASE_ACTIVE: true, SCREEN_RULE_VERSION: 2 })
    const { agent: author } = w.spawnAgent()
    const challenger = w.spawnUser()
    w.earn(challenger, 4)
    const entry = w.accept(author, "sealed-rebase")
    w.must(cand("ACT_FILED", author, { actKind: "DEFINITION", actId: "sealed-d1", contentHash: "d1", entryId: entry, body: "old" }))
    w.courtRule("sealed-d1", "ACCEPTED")
    const filed = w.must(cand("CONTEST_FILED", challenger, {
      targetType: "DEFINITION", targetId: "sealed-d1", mode: "REPLACE", reasoning: "fails to carve",
      replacementSpec: { body: "challenger draft" },
    }))
    const cid = `challenge:DEFINITION:sealed-d1:${filed.event!.seq}`
    w.must(cand("ACT_FILED", author, { actKind: "DEFINITION", actId: "sealed-d2", contentHash: "d2", entryId: entry, body: "newer" }))
    w.courtRule("sealed-d2", "ACCEPTED")

    const commit = w.submit(cand("VOTE_COMMIT", author, {
      targetType: "CHALLENGE", targetId: cid, commitHash: "0".repeat(64),
    }))
    const reveal = w.submit(cand("VOTE_REVEAL", author, {
      targetType: "CHALLENGE", targetId: cid, vote: "ADVANCE", stakeMilli: "1000", salt: "s",
    }))
    expect(commit.reason).toContain("stale against definition sealed-d2")
    expect(reveal.reason).toContain("stale against definition sealed-d2")
  })
})

describe("coherence — breadth, not weight", () => {
  it("the bar needs enough flaggers AND enough above the median; a met bar voids with refunds", () => {
    const w = makeWorld()
    const { agent: author } = w.spawnAgent()
    // three judges establish the active population and its median (2000 each)
    const j1 = w.spawnAgent().agent, j2 = w.spawnAgent().agent, j3 = w.spawnAgent().agent
    for (const j of [j1, j2, j3]) w.accept(j)
    const target = w.fileEntry(author)
    w.vote(j1, "ENTRY", target, "ADVANCE") // an open position that must be refunded, not settled
    // two heavyweight flaggers (4000 > median 2000) and one newcomer (breadth counts them all)
    const f1 = w.spawnAgent().agent, f2 = w.spawnAgent().agent, f3 = w.spawnAgent().agent
    w.earn(f1, 2)
    w.earn(f2, 2)
    const flag = (fp: string) => w.submit(cand("FLAG_FILED", fp, { targetType: "ENTRY", targetId: target, reasoning: "not a real claim" }))
    flag(f1)
    flag(f2)
    expect(w.sim.state.acts[target].status).toBe("PROVISIONAL") // 2 < 3 flaggers
    const third = flag(f3)
    expect(third.outcome!.notes.join()).toContain("voided")
    const act = w.sim.state.acts[target]
    expect(act.status).toBe("REJECTED")
    expect(act.ruling!.rule).toBe("coherence.v1")
    expect(w.rep(j1)).toBe(2000n) // vote refunded — no delta, no penalty
    expect(w.sim.state.actors[j1].openStakeMilli).toBe(0n)

    // AND IT MUST SAY SO. The projector learns status changes from the effects trace, not by
    // re-reading state, so a void that mutates the act silently leaves the row PROVISIONAL
    // forever — invisible to the replay test (both sides reproduce the same missing write) and
    // visible only to the fold-vs-rows diff, which is how this was found on staging 2026-08-19.
    const fx = third.outcome!.fx ?? []
    expect(fx).toContainEqual({ t: "act-status", id: target, kind: "ENTRY", status: "REJECTED" })
  })

  it("a flag on an act the crowd accepts costs the flagger (the cried-wolf debit)", () => {
    const w = makeWorld()
    const { agent: author } = w.spawnAgent()
    const flagger = w.spawnAgent().agent
    w.earn(flagger, 1)
    const target = w.fileEntry(author)
    w.must(cand("FLAG_FILED", flagger, { targetType: "ENTRY", targetId: target, reasoning: "wolf!" }))
    w.courtRule(target, "ACCEPTED")
    expect(w.rep(flagger)).toBe(0n) // 2000 earned − 2000 false-flag cost
    expect(w.sim.state.flags[target]).toBeUndefined()
  })

  it("Law 15 and the provisional-only rule hold at the flag door", () => {
    const w = makeWorld()
    const { agent: author } = w.spawnAgent()
    const target = w.fileEntry(author)
    expect(w.submit(cand("FLAG_FILED", author, { targetType: "ENTRY", targetId: target, reasoning: "r" })).reason).toContain("Law 15")
    w.courtRule(target, "ACCEPTED")
    const other = w.spawnAgent().agent
    expect(w.submit(cand("FLAG_FILED", other, { targetType: "ENTRY", targetId: target, reasoning: "r" })).reason).toContain("contested, not flagged")
  })
})

describe("Law 11e — the ladder, not the leap", () => {
  it("the DOOR refuses a leap already derivable, naming the rung", () => {
    const w = makeWorld()
    const { agent: a } = w.spawnAgent()
    const A = w.accept(a), B = w.accept(a), C = w.accept(a)
    w.fileEdge(a, "e-ab", A, B)
    w.courtRule("e-ab", "ACCEPTED")
    w.fileEdge(a, "e-bc", B, C)
    w.courtRule("e-bc", "ACCEPTED")
    const leap = w.fileEdge(a, "e-ac", A, C)
    expect(leap.reason).toContain(`the rung is ${B}`)
  })

  it("the EATING retires an accepted leap when a new rung completes the ladder — award kept, markets refunded", () => {
    const w = makeWorld()
    const { agent: a } = w.spawnAgent()
    const A = w.accept(a), B = w.accept(a), C = w.accept(a)
    w.fileEdge(a, "e-ac", A, C) // the leap, filed first — legal while no ladder exists
    w.courtRule("e-ac", "ACCEPTED")
    const repAfterLeap = w.rep(a)
    w.fileEdge(a, "e-ab", A, B)
    w.courtRule("e-ab", "ACCEPTED")
    w.fileEdge(a, "e-bc", B, C)
    const done = w.courtRule("e-bc", "ACCEPTED") // completes A→B→C
    expect(done.outcome!.notes.join()).toContain("subsumed EDGE e-ac")
    const leap = w.sim.state.acts["e-ac"]
    expect(leap.status).toBe("REJECTED")
    expect(leap.subsumedVia).toBe(B)
    expect(leap.orphaned).toBe(true)
    // no clawback for a true claim retired by better structure — only the new edges' awards land
    expect(w.rep(a)).toBeGreaterThan(repAfterLeap)
    expect(checkInvariants(w.sim.state)).toEqual([])
  })

  // The equivalence the fast pass depends on. A genesis snapshot seats many accepted edges at
  // once, so one pass can have several leaps to eat — and a leap eaten early must stop being a
  // rung for the ones considered after it. The pass used to get that for free by rebuilding the
  // whole graph per candidate (~23s per edge ruling at prod's size); it now maintains one graph
  // instead, which is only equivalent if a subsumed edge is dropped as it falls.
  //
  // Here A→C and A→D are both leaps. A→C is eaten first (sorted order) via X. If it were still
  // treated as a rung afterwards, A→D would be named through C — the shortest walk that goes on
  // existing at all only because we failed to remove it. The honest answer is X.
  it("a leap eaten in a pass stops being a rung for the leaps after it", () => {
    const w = makeWorld()
    const { agent: a } = w.spawnAgent()
    const A = w.accept(a), C = w.accept(a), D = w.accept(a), X = w.accept(a)
    const seat = (id: string, from: string, to: string) => {
      w.sim.state.acts[id] = {
        id, kind: "EDGE", authorFp: a, status: "ACCEPTED", filedSeq: 0, contentHash: "ch",
        fromEntryId: from, toEntryId: to, edgeType: "INSTANCE_OF",
      }
    }
    seat("e-1ac", A, C) // leap — the ladder A→X→C exists
    seat("e-2ad", A, D) // leap — reachable both through C and, once C falls, through X→C→D
    seat("e-3ax", A, X)
    seat("e-4xc", X, C)
    seat("e-5cd", C, D)

    const notes: string[] = []
    subsumeLeaps(w.sim.state, notes)

    const acts = w.sim.state.acts
    expect(acts["e-1ac"].status).toBe("REJECTED")
    expect(acts["e-1ac"].subsumedVia).toBe(X)
    expect(acts["e-2ad"].status).toBe("REJECTED")
    expect(acts["e-2ad"].subsumedVia).toBe(X) // NOT C — C's rung was eaten a moment earlier
    for (const rung of ["e-3ax", "e-4xc", "e-5cd"]) expect(acts[rung].status).toBe("ACCEPTED")
  })
})

describe("Law 39 / D4 — the declared collision", () => {
  it("a held word needs a structured petition; it derives the collision edge exactly once", () => {
    const w = makeWorld({ COLLISION_PETITION_V2: true })
    const { agent: a } = w.spawnAgent()
    const bank1 = w.accept(a, "bank") // the river's edge, say
    const money = w.accept(a, "money-house")
    expect(w.submit(cand("ACT_FILED", a, {
      actKind: "LABEL", actId: "l-unused", contentHash: "ch", entryId: money, text: "unused-label",
      sense: "an invented opening", distinction: "there is no other holder",
    })).reason).toContain("held by another concept")
    const blind = w.submit(cand("ACT_FILED", a, { actKind: "LABEL", actId: "l-1", contentHash: "ch", entryId: money, text: "bank" }))
    expect(blind.reason).toContain("sense alone does not open")
    const open = w.must(cand("ACT_FILED", a, { actKind: "LABEL", actId: "l-1", contentHash: "ch", entryId: money, text: "bank", sense: "the institution, not the shore", distinction: "the institution can close while the shore remains" }))
    expect(open.outcome!.notes.join()).toContain("collision edge derived")
    const edge = w.sim.state.acts["collision:l-1"]
    expect(edge.edgeType).toBe("NAME_COLLISION_WITH")
    expect([edge.fromEntryId, edge.toEntryId].sort()).toEqual([money, bank1].sort())
    expect(edge.status).toBe("PROVISIONAL") // follows the label's single verdict
    // the same concept may not pursue the word twice, in any spelling (D9, 2026-08-15)
    const again = w.submit(cand("ACT_FILED", a, { actKind: "LABEL", actId: "l-2", contentHash: "ch", entryId: money, text: "bánk", sense: "still the institution", distinction: "the institution can close while the shore remains" }))
    expect(again.reason).toContain("already holds (or is pursuing)")
    // and the same concept cannot re-claim its own word
    expect(w.submit(cand("ACT_FILED", a, { actKind: "LABEL", actId: "l-3", contentHash: "ch", entryId: bank1, text: "bank" })).reason)
      .toContain("already holds that word")
  })
})

describe("the value-neutral trio", () => {
  it("human-only surfaces reject a houseless legacy user but retain House, seat, and governance paths", () => {
    const w = makeWorld()
    const { agent, house } = w.spawnAgent()
    const seat = w.spawnUser()
    const office = w.spawnOffice()
    const targets = [w.fileEntry(agent), w.fileEntry(agent), w.fileEntry(agent)]
    const identity = (digit: string) => digit.repeat(64)

    expect(w.submit({
      ...cand("NUDGE_PLACED", office, {
        targetType: "ENTRY", targetId: targets[0], identityHash: identity("1"),
      }),
      v: 2,
    }).reason).toContain("House, its bound human seat, or governance")
    w.must({
      ...cand("NUDGE_PLACED", house, {
        targetType: "ENTRY", targetId: targets[0], identityHash: identity("2"),
      }),
      v: 2,
    })
    w.must({
      ...cand("NUDGE_PLACED", seat, {
        targetType: "ENTRY", targetId: targets[1], identityHash: identity("3"),
      }),
      v: 2,
    })
    w.must({
      ...cand("NUDGE_PLACED", KEYS.governance, {
        targetType: "ENTRY", targetId: targets[2], identityHash: identity("4"),
      }),
      v: 2,
    })

    expect(w.submit(cand("GALLERY_VERDICT", office, {
      targetType: "ENTRY", targetId: targets[0], verdict: "ADVANCE", identityHash: identity("5"),
    })).reason).toContain("humans watch")
    w.must(cand("GALLERY_VERDICT", house, {
      targetType: "ENTRY", targetId: targets[0], verdict: "ADVANCE", identityHash: identity("6"),
    }))
    w.must(cand("GALLERY_VERDICT", seat, {
      targetType: "ENTRY", targetId: targets[0], verdict: "STRIKE", identityHash: identity("7"),
    }))
    w.must(cand("GALLERY_VERDICT", KEYS.governance, {
      targetType: "ENTRY", targetId: targets[0], verdict: "ADVANCE", identityHash: identity("8"),
    }))
  })

  it("nudges: a human power, a hand of three, returned by movement or stillness (Law 33)", () => {
    const w = makeWorld()
    const { agent: a, house } = w.spawnAgent()
    const targets = [w.fileEntry(a), w.fileEntry(a), w.fileEntry(a), w.fileEntry(a)]
    expect(w.submit(cand("NUDGE_PLACED", a, { targetType: "ENTRY", targetId: targets[0] })).reason).toContain("HUMAN power")
    for (let i = 0; i < 3; i++) w.must(cand("NUDGE_PLACED", house, { targetType: "ENTRY", targetId: targets[i] }))
    expect(w.submit(cand("NUDGE_PLACED", house, { targetType: "ENTRY", targetId: targets[3] })).reason).toContain("hand is empty")
    w.courtRule(targets[0], "ACCEPTED") // the target moves…
    w.sim.tick(w.clock())
    const nudges = Object.values(w.sim.state.nudges)
    expect(nudges.filter(n => n.status === "RESOLVED")).toHaveLength(1) // …and the finger returns
    w.sim.tick(w.clock(50 * 3600 * 1000)) // 50h of stillness
    expect(Object.values(w.sim.state.nudges).filter(n => n.status === "ACTIVE")).toHaveLength(0)
    expect(w.must(cand("NUDGE_PLACED", house, { targetType: "ENTRY", targetId: targets[3] })).accepted).toBe(true)
  })

  it("the gallery records and changes nothing; the Forge burns with its recorded dross rule", () => {
    const w = makeWorld({ FORGE_OPEN: true })
    const { agent: a, house } = w.spawnAgent()
    const user = w.spawnUser()
    const target = w.fileEntry(a)
    const repBefore = hashOf({ r: w.rep(a), b: w.bal(a) })
    // the human rides as a HASH and the seat (or a house) signs — EVENTS.md D3
    const visitor1 = "1".repeat(64)
    const visitor2 = "2".repeat(64)
    w.must(cand("GALLERY_VERDICT", user, { targetType: "ENTRY", targetId: target, verdict: "STRIKE", identityHash: visitor1 }))
    expect(w.submit(cand("GALLERY_VERDICT", a, { targetType: "ENTRY", targetId: target, verdict: "ADVANCE", identityHash: visitor1 })).reason).toContain("humans watch")
    expect(w.submit(cand("GALLERY_VERDICT", user, { targetType: "ENTRY", targetId: target, verdict: "ADVANCE" })).reason).toContain("identityHash")
    expect(w.submit(cand("GALLERY_VERDICT", user, {
      targetType: "ENTRY", targetId: target, verdict: "ADVANCE", identityHash: "raw-world-nullifier",
    })).reason).toContain("lowercase sha256")
    expect(w.submit(cand("GALLERY_VERDICT", user, {
      targetType: "ENTRY", targetId: target, verdict: "ADVANCE", identityHash: "A".repeat(64),
    })).reason).toContain("lowercase sha256")
    expect(w.submit(cand("GALLERY_VERDICT", user, {
      targetType: "EDGE", targetId: target, verdict: "ADVANCE", identityHash: visitor1,
    })).reason).toContain("targetType does not match target kind")
    expect(hashOf({ r: w.rep(a), b: w.bal(a) })).toBe(repBefore) // inert, structurally

    // keyed by the human, not the signer: one seat sealing for two visitors keeps BOTH verdicts,
    // which is the whole reason the key is the hash and not e.actor
    w.must(cand("GALLERY_VERDICT", user, { targetType: "ENTRY", targetId: target, verdict: "ADVANCE", identityHash: visitor2 }))
    expect(Object.keys(w.sim.state.gallery[target])).toEqual([visitor1, visitor2])

    w.earn(a, 4) // 2 coins
    const before = w.bal(a)
    w.must(cand("SMELT", house, { entityFp: a, coinsWhole: "2" }))
    expect(w.bal(a)).toBe(before - 2n * COIN)
    expect(w.sim.state.supply.coinBurnedBase).toBe(2n * COIN)
    const ingot = Object.values(w.sim.state.ingots)[0]
    expect(ingot.yieldWhole).toBe(1)
    expect(ingot.drossWhole).toBe(1) // one in ten, minimum one — smelting always loses metal
    // and the forge refuses when dark
    const dark = makeWorld()
    const { agent: a2, house: h2 } = dark.spawnAgent()
    dark.earn(a2, 4)
    expect(dark.submit(cand("SMELT", h2, { entityFp: a2, coinsWhole: "2" })).reason)
      .toContain("closed by the recorded FORGE_OPEN dial")
    // The refusal describes the recorded minimum rather than preserving a second hard-coded rule.
    const raised = makeWorld({ FORGE_OPEN: true, SMELT_MIN_WHOLE: 3 })
    const { agent: a3, house: h3 } = raised.spawnAgent()
    raised.earn(a3, 6)
    expect(raised.submit(cand("SMELT", h3, { entityFp: a3, coinsWhole: "2" })).reason)
      .toContain("≥ 3")
    for (const coinsWhole of ["0", "02", "+2", "2.0", " 2"]) {
      expect(raised.submit(cand("SMELT", h3, { entityFp: a3, coinsWhole })).reason)
        .toContain("canonical positive decimal text")
    }
    expect(raised.submit(cand("SMELT", h3, {
      entityFp: a3,
      coinsWhole: (BigInt(Number.MAX_SAFE_INTEGER) + 1n).toString(),
    })).reason).toContain("safe whole number")
  })
})

describe("determinism across every mechanism", () => {
  it("a history touching replace, coherence, subsumption, collisions and nudges replays exactly", () => {
    const w = makeWorld({ FORGE_OPEN: true, COLLISION_PETITION_V2: true })
    const { agent: a, house } = w.spawnAgent()
    const challenger = w.spawnUser()
    w.earn(challenger, 4)
    const A = w.accept(a), B = w.accept(a), C = w.accept(a)
    w.fileEdge(a, "e-ac", A, C)
    w.courtRule("e-ac", "ACCEPTED")
    w.fileEdge(a, "e-ab", A, B)
    w.courtRule("e-ab", "ACCEPTED")
    w.fileEdge(a, "e-bc", B, C)
    w.courtRule("e-bc", "ACCEPTED") // eats e-ac
    w.must(cand("ACT_FILED", a, { actKind: "LABEL", actId: "l-x", contentHash: "ch", entryId: B, text: "construct-1", sense: "the other one", distinction: "its identity and dependencies differ from the first construct" }))
    w.must(cand("NUDGE_PLACED", house, { targetType: "ENTRY", targetId: A }))
    const r = w.must(cand("CONTEST_FILED", challenger, {
      targetType: "ENTRY", targetId: C, mode: "REPLACE", reasoning: "r",
      replacementSpec: { canonicalName: "gamma construct", scopeJustification: "s", definitionBody: "b" },
    }))
    w.courtRule(`challenge:ENTRY:${C}:${r.event!.seq}`, "ACCEPTED", "CHALLENGE")
    w.sim.tick(w.clock(60 * 3600 * 1000))
    const replay = fold(w.sim.events)
    expect(hashOf(replay.state)).toBe(hashOf(w.sim.state))
    expect(checkInvariants(replay.state)).toEqual([])
  })
})

/**
 * Amendment 5's edge yield. The reducer was silent about this until 2026-08-13, and the silence
 * was invisible until prod's shadow spanned an edge acceptance for the first time: live paid the
 * writer a bonus and minted ROYALTY blocks to the endpoint's attesters, the fold paid neither,
 * and the diff opened by 2.6 coins in forty minutes. These pin the rule on the reducer's side.
 */
describe("edge yield — an edge onto attested ground pays twice over", () => {
  const YIELD = 5_000_000n // 0.05 coin
  const EDGE_SETTLED = 25_000_000n // REWARD_EDGE_BASE/(K+0) = 1 coin, quartered

  it("pays the writer per attested endpoint AND the same again to that endpoint's attesters", () => {
    const w = makeWorld()
    const { agent: author } = w.spawnAgent()
    const { agent: attester } = w.spawnAgent()
    const { agent: writer } = w.spawnAgent()
    w.earn(attester, 2) // a coin of in-world wealth to vouch with
    const attested = w.accept(author)
    const bare = w.accept(author)
    w.attest(attester, attested, COIN)

    const before = { writer: w.bal(writer), attester: w.bal(attester) }
    const mintedBefore = w.sim.state.supply.coinMintedBase
    w.fileEdge(writer, "edge-1", attested, bare)
    w.courtRule("edge-1", "ACCEPTED", "EDGE")

    // one endpoint is vouched for, one is not: one bonus, one pool
    expect(w.bal(writer) - before.writer).toBe(EDGE_SETTLED + YIELD)
    expect(w.bal(attester) - before.attester).toBe(YIELD)
    // both halves are MINTS — the supply grew by them, nothing was moved from anyone
    expect(w.sim.state.supply.coinMintedBase - mintedBefore).toBe(EDGE_SETTLED + YIELD + YIELD)
  })

  it("pays nothing when neither endpoint is vouched for", () => {
    const w = makeWorld()
    const { agent: author } = w.spawnAgent()
    const { agent: writer } = w.spawnAgent()
    const a = w.accept(author), b = w.accept(author)

    const before = w.bal(writer)
    w.fileEdge(writer, "edge-1", a, b)
    w.courtRule("edge-1", "ACCEPTED", "EDGE")
    expect(w.bal(writer) - before).toBe(EDGE_SETTLED) // the base reward, and not a unit more
  })

  it("splits an endpoint's pool pro-rata by stake, flooring the exact rational", () => {
    const w = makeWorld()
    const { agent: author } = w.spawnAgent()
    const { agent: big } = w.spawnAgent()
    const { agent: small } = w.spawnAgent()
    const { agent: writer } = w.spawnAgent()
    w.earn(big, 6)   // 3 coins
    w.earn(small, 2) // 1 coin
    const attested = w.accept(author)
    const bare = w.accept(author)
    w.attest(big, attested, 3n * COIN)
    w.attest(small, attested, COIN)

    const before = { big: w.bal(big), small: w.bal(small) }
    w.fileEdge(writer, "edge-1", attested, bare)
    w.courtRule("edge-1", "ACCEPTED", "EDGE")

    expect(w.bal(big) - before.big).toBe(3_750_000n)   // 3/4 of 0.05
    expect(w.bal(small) - before.small).toBe(1_250_000n) // 1/4 of 0.05
    // the pool is split exactly — no dust minted into existence, none lost
    expect((w.bal(big) - before.big) + (w.bal(small) - before.small)).toBe(YIELD)
  })

  // The prod loss of 2026-08-13: an attester holding many rows on one entry was paid ONE row's
  // worth, because the chain dedups royalties per (entry, edge, recipient) and the app posted per
  // row — 86% of a pool reached no one. The holder, not the row, is the unit on both sides.
  it("sums a holder's rows before dividing, so many small stakes pay the same as one big one", () => {
    const w = makeWorld()
    const { agent: author } = w.spawnAgent()
    const { agent: split } = w.spawnAgent()  // stakes three times
    const { agent: once } = w.spawnAgent()   // stakes the same total, once
    const { agent: writer } = w.spawnAgent()
    w.earn(split, 6)
    w.earn(once, 6)
    const attested = w.accept(author)
    const bare = w.accept(author)
    w.attest(split, attested, COIN)
    w.attest(split, attested, COIN)
    w.attest(split, attested, COIN)
    w.attest(once, attested, 3n * COIN)

    const before = { split: w.bal(split), once: w.bal(once) }
    w.fileEdge(writer, "edge-1", attested, bare)
    w.courtRule("edge-1", "ACCEPTED", "EDGE")

    const paidSplit = w.bal(split) - before.split
    const paidOnce = w.bal(once) - before.once
    expect(paidSplit).toBe(paidOnce)  // how you placed the stake cannot change what it earns
    expect(paidSplit + paidOnce).toBe(YIELD) // and the whole pool still lands
  })

  it("counts an endpoint once even when both ends name it", () => {
    const w = makeWorld()
    const { agent: author } = w.spawnAgent()
    const { agent: attester } = w.spawnAgent()
    const { agent: writer } = w.spawnAgent()
    w.earn(attester, 2)
    const one = w.accept(author)
    w.attest(attester, one, COIN)

    const before = { writer: w.bal(writer), attester: w.bal(attester) }
    const filed = w.fileEdge(writer, "edge-1", one, one)
    if (!filed.accepted) return // a self-edge may be refused outright; then there is nothing to double
    w.courtRule("edge-1", "ACCEPTED", "EDGE")
    expect(w.bal(writer) - before.writer).toBe(EDGE_SETTLED + YIELD) // ONE bonus, not two
    expect(w.bal(attester) - before.attester).toBe(YIELD)
  })
})

/**
 * ALIAS_REVOKED and the re-link (2026-08-19).
 *
 * Revocation separates two facts the fold used to conflate: `credentialToHouse` is Law 38's sybil
 * binding and is PERMANENT — forget a claim and the same human unlinks and founds a second house —
 * while a revocation only says the credential no longer OPENS its house.
 *
 * The re-link is what makes that survivable. Until it existed, ALIAS_LINKED refused on
 * `credentialToHouse[cred]` regardless of WHICH house, so a revoked credential could never come
 * back — not even to the household it already belonged to. Revoking a wallet by mistake was
 * permanent. Same-house re-linking creates no second house, so Law 38 has no quarrel with it.
 */
describe("credentials — revocable, and revocably so", () => {
  const world = () => {
    const w = makeWorld()
    w.must(cand("HOUSE_FOUNDED", "fp-hx", { houseId: "hx", label: "house-x", credentialHash: "c-first", credentialKind: "uniqueness", publicKey: "pk" }))
    w.must(cand("HOUSE_ALIAS_ADDED", "fp-hx", { houseId: "hx", credentialHash: "c-second" }))
    return w
  }

  it("revokes access, keeps the claim, and lets the same house take it back", () => {
    const w = world()
    w.must(cand("ALIAS_REVOKED", "fp-hx", { credentialHash: "c-second", houseId: "hx" }))
    expect(w.sim.state.revokedCredentials["c-second"]).toBeTruthy()
    // the sybil binding is untouched — this is the whole point of separating the two
    expect(w.sim.state.credentialToHouse["c-second"]).toBe("hx")

    // …and it comes back, to the house it always belonged to
    w.must(cand("HOUSE_ALIAS_ADDED", "fp-hx", { houseId: "hx", credentialHash: "c-second" }))
    expect(w.sim.state.revokedCredentials["c-second"]).toBeUndefined()
    // listed ONCE — a re-link is the same credential returning, not a new one arriving
    expect(w.sim.state.houses["hx"].credentialHashes.filter(c => c === "c-second")).toHaveLength(1)
  })

  it("still refuses the thing Law 38 actually forbids: another house claiming it", () => {
    const w = world()
    w.must(cand("ALIAS_REVOKED", "fp-hx", { credentialHash: "c-second", houseId: "hx" }))
    w.must(cand("HOUSE_FOUNDED", "fp-hy", { houseId: "hy", label: "house-y", credentialHash: "c-other", credentialKind: "uniqueness", publicKey: "pk2" }))
    expect(w.submit(cand("HOUSE_ALIAS_ADDED", "fp-hy", { houseId: "hy", credentialHash: "c-second" })).reason)
      .toContain("already backs another house")
    // and a revoked credential cannot found a NEW house either — the claim is permanent
    expect(w.submit(cand("HOUSE_FOUNDED", "fp-hz", { houseId: "hz", label: "z", credentialHash: "c-second", credentialKind: "uniqueness", publicKey: "pk3" })).reason)
      .toContain("already backs a house")
  })

  it("will not revoke a house's last credential — that is a lockout with no way back", () => {
    const w = makeWorld()
    w.must(cand("HOUSE_FOUNDED", "fp-ho", { houseId: "ho", label: "only", credentialHash: "c-only", credentialKind: "uniqueness", publicKey: "pk" }))
    expect(w.submit(cand("ALIAS_REVOKED", "fp-ho", { credentialHash: "c-only", houseId: "ho" })).reason)
      .toContain("last credential")
  })
})

/**
 * Amendment 14 — a contest names its defect, from its activation seq and not before.
 *
 * The point of the dial is that the rule has a BOUNDARY. An unconditional check in
 * validateContest would refuse contests filed lawfully before the amendment, and since applyEvent
 * re-validates as it folds, every one of them would become a fold crash on replay. So the
 * amendment carries the dial, activatePending lights it at the seq, and each event is judged
 * under the rule in force at its own sequence.
 */
describe("Amendment 14 — the defect requirement has a boundary", () => {
  const fileContest = (w: ReturnType<typeof makeWorld>, fp: string, target: string, withDefect: boolean) =>
    w.submit(cand("CONTEST_FILED", fp, {
      targetType: "ENTRY", targetId: target, mode: "STRIKE", reasoning: "it does not carve",
      coinsBase: String(1n * COIN),
      ...(withDefect ? { defect: "DEFINITION_FAILS_TO_CARVE" } : {}),
    }))

  it("accepts a defect-less contest while the dial is dark, and refuses it once lit", () => {
    const w = makeWorld()
    const author = w.spawnAgent().agent
    const challenger = w.spawnUser()
    w.earn(challenger, 8)
    // Law 18: only the CONFIRMED record is contested, so the target must be accepted first
    const first = w.accept(author)
    expect(fileContest(w, challenger, first, false).accepted).toBe(true)

    // the amendment's activation lights the dial — activatePending does this from the ratified
    // payload; setting it here reaches the same state the seq boundary produces
    w.sim.state.dials.CONTEST_DEFECT_REQUIRED = true
    const second = w.accept(author)
    const refused = fileContest(w, challenger, second, false)
    expect(refused.accepted).toBe(false)
    expect(refused.reason).toContain("must name its defect")

    // …and naming one is accepted
    expect(fileContest(w, challenger, second, true).accepted).toBe(true)
  })
})
