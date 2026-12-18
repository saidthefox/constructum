import { describe, it, expect } from "vitest"
import { LogSim } from "../sequencer"
import { checkInvariants } from "../invariants"
import type { Candidate } from "../types"
import { keyFingerprint, nameShapeError, nameShapeErrorV16, norm, normV16 } from "../canonical"
import { attestationKey, attestationOf } from "../attesters"
import { commitHashOf } from "../ladder"
import { LIMITS } from "../limits"

/**
 * Amendment 16 (drafted 2026-10-06), against the real reducer. Every scenario runs with the amendment
 * activated the way the record activates one: AMENDMENT_RATIFIED at a future seq, then the tick that reaches
 * it. Where the old rule differs, the same scenario runs without the amendment, so each test fails on the old
 * ruleset for a stated reason.
 */

const T0 = "2027-03-01T00:00:00.000Z"
const KEYS = { court: "fp-court", governance: "fp-gov", sequencer: "fp-seq" }
const COIN = 100_000_000n
const DAY = 24 * 3600 * 1000
const AMENDMENT_15 = {
  PAYOFF_RULE_VERSION: 2, CONCURRENCE_BONUS_MILLI: 0, SOFT_FORFEIT_PERMILLE: 500,
  REJECTION_DEBIT_MILLI: 1000, CHALLENGE_TTL_MS: 7 * DAY,
}
/** Amendment 16 rides on Amendment 15's dials, as production does (15 is in force). */
const AMENDMENT_16 = { ...AMENDMENT_15, AMENDMENT_16_VERSION: 1, ATTESTATIONS_PER_DAY: 3 }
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
  const activate = (dials: Record<string, number | string | boolean> = AMENDMENT_16) => {
    const at = sim.state.seq + 2
    must(cand("AMENDMENT_RATIFIED", KEYS.governance, { id: "amendment-16", docHash: "d".repeat(64), activationSeq: at, dials }))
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

const TRAILER = "[formal: res melior | substrate: matter | horizon: generations | explicit: yes | epoch: 0.02]"
const COIN_AWARD = (w: ReturnType<typeof world>) => BigInt(w.sim.state.dials.CHALLENGE_UPHELD_COIN_BASE as number)
const REP_AWARD = (w: ReturnType<typeof world>) => BigInt(w.sim.state.dials.CHALLENGE_UPHELD_REP_MILLI as number)

/** an author whose accepted entry they then contest themselves, upheld by the court */
function selfContest(w: ReturnType<typeof world>, mode: "STRIKE" | "REPLACE") {
  const author = w.spawnAgent()
  w.earn(author, 4) // 2 coins for the challenge stake
  const target = w.accept(author, `own-${mode.toLowerCase()}`)
  const r = w.must(cand("CONTEST_FILED", author, {
    targetType: "ENTRY", targetId: target, mode, reasoning: "my own carving was wrong",
    ...(mode === "REPLACE" ? { replacementSpec: { canonicalName: `better-${target}`, scopeJustification: "s", definitionBody: `carves properly ${TRAILER}` } } : {}),
  }))
  const cid = `challenge:ENTRY:${target}:${r.event!.seq}`
  const before = { rep: w.rep(author), bal: w.bal(author) }
  const ruling = w.courtRule(cid, "ACCEPTED", "CHALLENGE")
  return { author, target, cid, before, ruling }
}

describe("Amendment 16 Part C — no award for contesting your own act", () => {
  for (const mode of ["STRIKE", "REPLACE"] as const) {
    it(`an upheld ${mode} of the challenger's own act pays no challenge award, and still takes effect`, () => {
      const w = world()
      w.activate()
      const { author, target, cid, before, ruling } = selfContest(w, mode)
      expect(w.sim.state.challenges[cid].status).toBe("ACCEPTED")
      expect(w.sim.state.acts[target].status).toBe(mode === "REPLACE" ? "SUPERSEDED" : "REJECTED")
      expect(ruling.outcome!.notes.join()).toContain("no challenge award (Amendment 16, Part C)")
      expect((ruling.outcome!.fx ?? []).some(f => f.t === "coin-credit" && f.fp === author && f.reason === "CHALLENGE_UPHELD")).toBe(false)
      // the author loses the target's award (Law 25) and gains no challenge award
      expect(w.rep(author)).toBeLessThan(before.rep + REP_AWARD(w))
      expect(w.bal(author)).toBeLessThan(before.bal + COIN_AWARD(w))
    })
  }

  it("(old rule) before activation the author-challenger was paid the award", () => {
    const w = world()
    const { author, ruling } = selfContest(w, "STRIKE")
    expect((ruling.outcome!.fx ?? []).some(f => f.t === "coin-credit" && f.fp === author && f.reason === "CHALLENGE_UPHELD")).toBe(true)
  })

  it("a challenger who did not author the target is still paid under the amendment", () => {
    const w = world()
    w.activate()
    const { challenger, cid } = challenged(w)
    const before = w.bal(challenger)
    const ruling = w.courtRule(cid, "ACCEPTED", "CHALLENGE")
    expect(w.bal(challenger)).toBe(before + COIN_AWARD(w))
    expect(ruling.outcome!.notes.join()).not.toContain("Part C")
  })
})

describe("Amendment 16 Part G — the Law 6 trailer is enforced at the door", () => {
  const defineWith = (w: ReturnType<typeof world>, body: string) => {
    const author = w.spawnAgent()
    const entry = w.accept(author)
    return w.submit(cand("ACT_FILED", author, { actKind: "DEFINITION", actId: `def-${body.length}`, contentHash: "ch", entryId: entry, body }))
  }
  it("accepts a definition ending with a well-formed trailer, in any case and spacing", () => {
    const w = world(); w.activate()
    expect(defineWith(w, `a thing that carves ${TRAILER}`).accepted).toBe(true)
    expect(defineWith(w, "carves [Formal: x |substrate:MIND| horizon: A Life | explicit: No | epoch: 0.45]  ").accepted).toBe(true)
  })
  for (const [why, body, said] of [
    ["no trailer", "a thing that carves", "ends with the Law 6 trailer"],
    ["a trailer not at the end", `${TRAILER} and then more words`, "ends with the Law 6 trailer"],
    ["an off-law substrate", "carves [formal: x | substrate: brain | horizon: hours | explicit: yes | epoch: 0.01]", "substrate"],
    ["an off-law horizon", "carves [formal: x | substrate: mind | horizon: a lifetime | explicit: yes | epoch: 0.01]", "horizon"],
    ["a malformed epoch", "carves [formal: x | substrate: mind | horizon: hours | explicit: yes | epoch: 1]", "epoch"],
    ["an empty formal name", "carves [formal: | substrate: mind | horizon: hours | explicit: yes | epoch: 0.01]", "formal name is empty"],
  ] as const) {
    it(`refuses ${why}`, () => {
      const w = world(); w.activate()
      const r = defineWith(w, body)
      expect(r.accepted).toBe(false)
      expect(r.reason).toContain(said)
    })
  }
  it("(old rule) before activation a definition without a trailer was accepted", () => {
    const w = world()
    expect(defineWith(w, "a thing that carves").accepted).toBe(true)
  })
  it("refuses a body at the length limit that the trailer expression backtracked on, at once", () => {
    // The door found the trailer with a regular expression that took 3.5 s on this shape at 1,500
    // characters, and longer by the cube of the length; it now finds it in one pass (trailer.test.ts).
    const w = world(); w.activate()
    const author = w.spawnAgent()
    const entry = w.accept(author)
    const body = "[formal: a | substrate: " + " ".repeat(LIMITS.DEFINITION_BODY - 24)
    expect(body.length).toBe(LIMITS.DEFINITION_BODY)
    const started = performance.now()
    const r = w.submit(cand("ACT_FILED", author, { actKind: "DEFINITION", actId: "def-backtrack", contentHash: "ch", entryId: entry, body }))
    const ms = performance.now() - started
    expect(r.accepted).toBe(false)
    expect(r.reason).toContain("ends with the Law 6 trailer")
    expect(ms).toBeLessThan(50)
  })
})

describe("Amendment 16 Part D — a REPLACE successor passes the same door as any filing", () => {
  const replace = (w: ReturnType<typeof world>, spec: Record<string, unknown>) => {
    const author = w.spawnAgent()
    const challenger = w.spawnUser()
    w.earn(challenger, 4)
    const target = w.accept(author)
    return w.submit(cand("CONTEST_FILED", challenger, { targetType: "ENTRY", targetId: target, mode: "REPLACE", reasoning: "better carving", replacementSpec: spec }))
  }
  const good = { canonicalName: "external-combustion-engine", scopeJustification: "s", definitionBody: `carves ${TRAILER}` }
  it("accepts a successor that a fresh filing would pass", () => {
    const w = world(); w.activate()
    const r = replace(w, good)
    expect(r.accepted, r.reason).toBe(true)
  })
  for (const [why, spec, said] of [
    ["a name that normalizes to nothing", { ...good, canonicalName: "!!!" }, "Part D"],
    ["a name with spaces", { ...good, canonicalName: "Bad Name_With SPACES" }, "Part D"],
    ["a 500-character name", { ...good, canonicalName: "a".repeat(500) }, "80-character"],
    ["a definition over the length limit", { ...good, definitionBody: `${"x".repeat(20000)} ${TRAILER}` }, "Part D"],
    ["a definition without the trailer", { ...good, definitionBody: "carves" }, "Law 6 trailer"],
  ] as const) {
    it(`refuses ${why}`, () => {
      const w = world(); w.activate()
      const r = replace(w, spec)
      expect(r.accepted).toBe(false)
      expect(r.reason).toContain(said)
    })
  }
  it("(old rule) before activation a successor named \"!!!\" with a 20,000-character body was accepted for judgment", () => {
    const w = world()
    const r = replace(w, { canonicalName: "!!!", scopeJustification: "s", definitionBody: "x".repeat(20000) })
    expect(r.accepted, r.reason).toBe(true)
  })
})

describe("Amendment 16 Part F — the attester holds the act", () => {
  /** a challenged act that others then attest (allowed; Law 20), struck when the court upholds the challenge */
  const attestThenStrike = (w: ReturnType<typeof world>, coins: bigint[], selfCoins = 0n) => {
    const { author, target, cid } = challenged(w)
    if (selfCoins) { w.earn(author, 2 * Number(selfCoins / COIN)); w.attest(author, target, selfCoins) }
    const attesters = coins.map(c => { const u = w.spawnUser(); w.earn(u, 2 * Number(c / COIN)); w.attest(u, target, c); return u })
    const award = w.sim.state.acts[target].awardedRepMilli!
    const before = { author: w.rep(author), attesters: attesters.map(a => w.rep(a)) }
    const ruling = w.courtRule(cid, "ACCEPTED", "CHALLENGE")
    expect(w.sim.state.acts[target].status).toBe("REJECTED")
    return { author, attesters, award, before, ruling }
  }

  it("a struck act attested by someone else claws nothing from its author; the attester bears it", () => {
    const w = world(); w.activate()
    const { author, attesters: [a], award, before, ruling } = attestThenStrike(w, [COIN])
    expect(award).toBeGreaterThan(0n)
    expect(w.rep(author)).toBe(before.author)
    expect(w.rep(a)).toBe(before.attesters[0] - award)
    expect(ruling.outcome!.notes.join()).toContain("the author is immune (Amendment 16, Part F)")
  })

  it("several attesters share the clawback in proportion to their coins, exactly", () => {
    const w = world(); w.activate()
    const { attesters: [a, b], award, before } = attestThenStrike(w, [COIN, 3n * COIN])
    const lostA = before.attesters[0] - w.rep(a)
    const lostB = before.attesters[1] - w.rep(b)
    expect(lostA + lostB).toBe(award)
    expect(lostB).toBe(lostA * 3n)
  })

  it("an author who only attested their own act still holds it themselves", () => {
    const w = world(); w.activate()
    const { author, award, before } = attestThenStrike(w, [], COIN)
    expect(w.rep(author)).toBe(before.author - award)
  })

  it("(old rule) before activation the author was clawed back even though another had attested", () => {
    const w = world()
    const { author, attesters: [a], award, before } = attestThenStrike(w, [COIN])
    expect(w.rep(author)).toBe(before.author - award)
    expect(w.rep(a)).toBe(before.attesters[0])
  })
})

describe("Amendment 16 Part H — an agent's model is declared in the record", () => {
  const declare = (w: ReturnType<typeof world>, signer: string, agentFp: string, extra: Record<string, unknown> = {}) =>
    w.submit(cand("AGENT_MODEL_DECLARED", signer, { agentFp, modelFamily: "qwen3.6", modelVersion: "35B-A3B", ...extra }))

  it("governance or the agent's own House declares it, and the record holds it from that sequence", () => {
    const w = world(); w.activate()
    const agent = w.spawnAgent() // fp-a1, a hand of house h1 (key fp-h1)
    const r = declare(w, KEYS.governance, agent, { note: "Earlier stamps reading qwen / claude-sonnet-4 were wrong; the model before 2026-08 is not known exactly." })
    expect(r.accepted, r.reason).toBe(true)
    expect(w.sim.state.actors[agent].model).toEqual({ family: "qwen3.6", version: "35B-A3B", atSeq: r.event!.seq })
    expect(r.outcome!.notes.join()).toContain("(Amendment 16, Part H)")
    const r2 = declare(w, "fp-h1", agent, { modelFamily: "muse-glimmer", modelVersion: "30B-UD-Q4_K_XL" })
    expect(r2.accepted, r2.reason).toBe(true)
    expect(w.sim.state.actors[agent].model).toEqual({ family: "muse-glimmer", version: "30B-UD-Q4_K_XL", atSeq: r2.event!.seq })
    const r3 = declare(w, KEYS.governance, agent, { modelFamily: "unknown", modelVersion: undefined })
    expect(r3.accepted, r3.reason).toBe(true)
    expect(w.sim.state.actors[agent].model).toEqual({ family: "unknown", version: null, atSeq: r3.event!.seq })
  })

  it("no one else may declare it: not the agent, not another House, not the court", () => {
    const w = world(); w.activate()
    const agent = w.spawnAgent()
    const other = w.spawnAgent() // house h2
    for (const signer of [agent, "fp-h2", other, KEYS.court]) {
      expect(declare(w, signer, agent).reason).toContain("declared by its House or by governance")
    }
    expect(w.sim.state.actors[agent].model).toBeUndefined()
  })

  it("refuses a malformed declaration, a non-agent, and a repeat of what the record already says", () => {
    const w = world(); w.activate()
    const agent = w.spawnAgent()
    const user = w.spawnUser()
    expect(declare(w, KEYS.governance, user).reason).toContain("must name a recorded agent")
    expect(declare(w, KEYS.governance, "fp-nobody").reason).toContain("must name a recorded agent")
    for (const modelFamily of ["", "Qwen", "qwen 3", "-qwen", "q".repeat(65), 7]) {
      expect(declare(w, KEYS.governance, agent, { modelFamily }).reason, String(modelFamily)).toContain("modelFamily must be")
    }
    for (const modelVersion of ["", " 35B", "35B\n", "v".repeat(129), 35]) {
      expect(declare(w, KEYS.governance, agent, { modelVersion }).reason, String(modelVersion)).toContain("modelVersion")
    }
    expect(declare(w, KEYS.governance, agent, { note: "n".repeat(2001) }).reason).toContain("note")
    expect(declare(w, KEYS.governance, agent, { note: "line one\nline two" }).accepted).toBe(true)
    expect(declare(w, KEYS.governance, agent, { note: "again" }).reason).toContain("already declares this model")
  })

  it("(old rule) before activation the fact does not exist", () => {
    const w = world()
    const agent = w.spawnAgent()
    expect(declare(w, KEYS.governance, agent).reason).toContain("not yet law (Amendment 16, Part H)")
  })
})

describe("Amendment 16 Part A — attesters are named", () => {
  /** an outside system's key: the fingerprint is derived from the public key, as the door derives it */
  const system = (seed: string) => { const publicKey = Buffer.from(`key-${seed}`).toString("base64"); return { fp: keyFingerprint(publicKey), publicKey } }
  const QM = system("qm"), COC = system("coc"), STRANGER = system("stranger")
  const attest = (w: ReturnType<typeof world>, who: { fp: string; publicKey: string }, actId: string, plusMs = 0) =>
    w.submit(cand("ATTESTATION", who.fp, { actId, actHash: "a".repeat(64), publicKey: who.publicKey }), plusMs)
  const name = (w: ReturnType<typeof world>, who: { fp: string; publicKey: string }, label: string, signer = KEYS.governance) =>
    w.submit(cand("ATTESTER_NAMED", signer, { fingerprint: who.fp, publicKey: who.publicKey, name: label }))

  it("only governance or a named attester may attest once it is in force", () => {
    const w = world(); w.activate()
    expect(attest(w, STRANGER, "qm-draw-14").reason).toBe("only a named attester may attest (Amendment 16, Part A)")
    expect(name(w, QM, "Quarter Machines").accepted).toBe(true)
    const r = attest(w, QM, "qm-draw-14")
    expect(r.accepted, r.reason).toBe(true)
    expect(w.sim.state.attestations[attestationKey(QM.fp, "qm-draw-14")]).toMatchObject({ fp: QM.fp, atSeq: r.event!.seq })
    expect(w.sim.state.attestations["qm-draw-14"]).toBeUndefined()
    // governance attests by its office, unnamed and unlimited (production registers it in the genesis roster)
    w.must(cand("ENTITY_REGISTERED", KEYS.governance, { entityType: "system", entityId: "governance", label: "governance", publicKey: "pk" }))
    for (let i = 0; i < 5; i++) expect(attest(w, { fp: KEYS.governance, publicKey: "pk" }, `office-${i}`).accepted).toBe(true)
  })

  it("an id is the attester's own: two attesters may each record draw-14, neither twice", () => {
    const w = world(); w.activate()
    name(w, QM, "Quarter Machines"); name(w, COC, "coc")
    expect(attest(w, QM, "draw-14").accepted).toBe(true)
    expect(attest(w, COC, "draw-14").accepted).toBe(true)
    expect(attest(w, QM, "draw-14").reason).toBe("already anchored: draw-14")
    expect(attestationOf(w.sim.state, QM.fp, "draw-14")!.fp).toBe(QM.fp)
    expect(attestationOf(w.sim.state, COC.fp, "draw-14")!.fp).toBe(COC.fp)
  })

  it("a stranger's earlier claim to an id blocks its owner no longer; the owner's own earlier fact still counts", () => {
    const w = world()
    expect(attest(w, STRANGER, "qm-draw-14").accepted).toBe(true) // the hole: first come, before the amendment
    expect(attest(w, QM, "qm-draw-14").reason).toBe("already anchored: qm-draw-14")
    expect(attest(w, QM, "qm-draw-13").accepted).toBe(true)
    w.activate()
    name(w, QM, "Quarter Machines")
    const r = attest(w, QM, "qm-draw-14")
    expect(r.accepted, r.reason).toBe(true)
    expect(attestationOf(w.sim.state, QM.fp, "qm-draw-14")!.atSeq).toBe(r.event!.seq)
    expect(attestationOf(w.sim.state, STRANGER.fp, "qm-draw-14")!.fp).toBe(STRANGER.fp) // the stranger's fact stands
    expect(attest(w, QM, "qm-draw-13").reason).toBe("already anchored: qm-draw-13")
  })

  it("a named attester records at most ATTESTATIONS_PER_DAY facts per UTC day", () => {
    const w = world(); w.activate()
    name(w, QM, "Quarter Machines")
    for (let i = 0; i < 3; i++) expect(attest(w, QM, `n-${i}`).accepted).toBe(true)
    expect(attest(w, QM, "n-3").reason).toBe("Quarter Machines has recorded 3 attestations today (UTC); the limit is 3 (Amendment 16, Part A)")
    expect(attest(w, QM, "n-3", DAY).accepted).toBe(true) // the next UTC day
    expect(w.sim.state.attesters![QM.fp]).toMatchObject({ count: 1 })
  })

  it("governance alone names and retires; a retired attester attests no more and its facts stand", () => {
    const w = world(); w.activate()
    expect(name(w, QM, "Quarter Machines", KEYS.court).reason).toContain("governance alone")
    expect(name(w, { fp: QM.fp, publicKey: COC.publicKey }, "Quarter Machines").reason).toContain("publicKey must be the key")
    expect(name(w, QM, " Quarter").reason).toContain("name must be")
    expect(name(w, QM, "x".repeat(49)).reason).toContain("name must be")
    expect(name(w, { fp: KEYS.governance, publicKey: "pk" }, "gov").reason).toContain("fingerprint must be")
    expect(name(w, QM, "Quarter Machines").accepted).toBe(true)
    expect(name(w, QM, "QM").reason).toBe("already an attester: Quarter Machines")
    expect(name(w, COC, "quarter machines").reason).toBe("another attester already goes by Quarter Machines")
    const fact = attest(w, QM, "before-retirement").event!
    expect(w.submit(cand("ATTESTER_RETIRED", KEYS.court, { fingerprint: QM.fp })).reason).toContain("governance alone")
    expect(w.submit(cand("ATTESTER_RETIRED", KEYS.governance, { fingerprint: QM.fp, reason: "key rotated" })).accepted).toBe(true)
    expect(attest(w, QM, "after-retirement").reason).toBe("only a named attester may attest (Amendment 16, Part A)")
    expect(attestationOf(w.sim.state, QM.fp, "before-retirement")!.atSeq).toBe(fact.seq)
    expect(w.submit(cand("ATTESTER_RETIRED", KEYS.governance, { fingerprint: QM.fp })).reason).toBe("fingerprint must name a live attester")
    expect(name(w, COC, "Quarter Machines").accepted).toBe(true) // a retired attester's name is free again
  })

  it("(old rule) before activation there are no attesters and the facts naming them do not exist", () => {
    const w = world()
    expect(name(w, QM, "Quarter Machines").reason).toBe("ATTESTER_NAMED is not yet law (Amendment 16, Part A)")
    expect(attest(w, STRANGER, "anything").accepted).toBe(true)
    expect(w.sim.state.attesters).toBeUndefined()
  })

  it("the amendment cannot be ratified without its daily limit", () => {
    const w = world()
    const r = w.submit(cand("AMENDMENT_RATIFIED", KEYS.governance, {
      id: "amendment-16", docHash: "d".repeat(64), activationSeq: w.sim.state.seq + 5, dials: { ...AMENDMENT_15, AMENDMENT_16_VERSION: 1 },
    }))
    expect(r.reason).toContain("Amendment 16 needs ATTESTATIONS_PER_DAY")
  })
})

describe("Amendment 16 Part B — judgments on acts are sealed", () => {
  const SALT = "pepper"
  /** a provisional entry, its author, and judges with 4 reputation each (two accepted filings) */
  const market = (w: ReturnType<typeof world>, n = 4) => {
    const author = w.spawnAgent()
    const js = Array.from({ length: n }, () => { const j = w.spawnAgent(); w.earn(j, 2); return j })
    const target = w.fileEntry(author)
    return { author, js, target, key: `ENTRY:${target}` }
  }
  const commit = (w: ReturnType<typeof world>, fp: string, target: string, vote: "ADVANCE" | "STRIKE", milli: number, extra: Record<string, unknown> = {}) =>
    w.submit(cand("VOTE_COMMIT", fp, { targetType: "ENTRY", targetId: target, commitHash: commitHashOf(vote, String(milli), SALT), stakeMilli: String(milli), ...extra }))
  const reveal = (w: ReturnType<typeof world>, fp: string, target: string, vote: "ADVANCE" | "STRIKE", milli: number, salt = SALT) =>
    w.submit(cand("VOTE_REVEAL", fp, { targetType: "ENTRY", targetId: target, vote, stakeMilli: String(milli), salt }))

  it("an act is judged only sealed: commit, the reveal opens at the bar, the market rules when all have revealed", () => {
    const w = world(); w.activate()
    const { js: [a, b, c, d], target, key } = market(w)
    expect(w.vote(a, "ENTRY", target, "ADVANCE").reason).toContain("judgments on acts are sealed (Amendment 16, Part B)")
    expect(commit(w, a, target, "ADVANCE", 1000).accepted).toBe(true)
    expect(w.sim.state.actors[a].openStakeMilli).toBe(1000n) // the stake is escrowed, the side is not shown
    expect(reveal(w, a, target, "ADVANCE", 1000).reason).toContain("the reveal has not opened")
    expect(commit(w, b, target, "ADVANCE", 1000).accepted).toBe(true)
    const third = commit(w, c, target, "STRIKE", 1000)
    expect(third.outcome!.notes.join()).toContain("the reveal opens")
    expect(commit(w, d, target, "ADVANCE", 1000).reason).toContain("this market is revealing")
    expect(reveal(w, a, target, "ADVANCE", 1000, "salt").reason).toContain("the hash is the vow")
    expect(reveal(w, a, target, "STRIKE", 1000).reason).toContain("the hash is the vow")
    expect(reveal(w, a, target, "ADVANCE", 1000).accepted).toBe(true)
    expect(reveal(w, b, target, "ADVANCE", 1000).accepted).toBe(true)
    expect(w.sim.state.acts[target].status).toBe("PROVISIONAL")
    const last = reveal(w, c, target, "STRIKE", 1000)
    expect(last.outcome!.notes.join()).toContain("quorum ACCEPTED on revealed stakes")
    expect(w.sim.state.acts[target].status).toBe("ACCEPTED")
    expect(w.sim.state.acts[target].ruling!.rule).toBe("quorum.v1.sealed")
    expect(w.sim.state.sealed?.[key]).toBeUndefined()
    for (const j of [a, b, c]) expect(w.sim.state.actors[j].openStakeMilli).toBe(0n)
    expect(w.rep(c)).toBeLessThan(4000n) // the losing side forfeits as in any settlement
  })

  it("a commitment never revealed forfeits half its stake when the window closes; the rest of the round is judged as it stands", () => {
    const w = world(); w.activate()
    const { js: [a, b, c], target, key } = market(w, 3)
    commit(w, a, target, "ADVANCE", 1000); commit(w, b, target, "ADVANCE", 1000); commit(w, c, target, "STRIKE", 3000)
    reveal(w, a, target, "ADVANCE", 1000); reveal(w, b, target, "ADVANCE", 1000)
    const burned = w.sim.state.supply.repBurnedMilli
    w.tick(24 * 3600 * 1000)
    expect(w.rep(c)).toBe(4000n - 1500n)
    expect(w.sim.state.actors[c].openStakeMilli).toBe(0n)
    expect(w.sim.state.supply.repBurnedMilli - burned).toBe(1500n)
    // two revealed judges are below the bar: no ruling, a new round opens with their positions standing
    expect(w.sim.state.acts[target].status).toBe("PROVISIONAL")
    expect(w.sim.state.sealed![key]).toMatchObject({ phase: "COMMIT", round: 2, commits: {} })
    expect(Object.keys(w.sim.state.votes[key])).toEqual(expect.arrayContaining([a, b]))
    // a third judge in round two meets the bar at once; the reveal rules the act
    expect(commit(w, c, target, "ADVANCE", 1000).outcome!.notes.join()).toContain("the reveal opens")
    expect(reveal(w, c, target, "ADVANCE", 1000).outcome!.notes.join()).toContain("quorum ACCEPTED on revealed stakes (round 2)")
  })

  it("a judge may reconsider in a later round; the new reveal replaces the standing position", () => {
    const w = world(); w.activate()
    const { js: [a, b, c], target, key } = market(w, 3)
    commit(w, a, target, "ADVANCE", 2000); commit(w, b, target, "STRIKE", 1000); commit(w, c, target, "STRIKE", 1000)
    reveal(w, a, target, "ADVANCE", 2000); reveal(w, b, target, "STRIKE", 1000)
    expect(reveal(w, c, target, "STRIKE", 1000).outcome!.notes.join()).toContain("no crossing") // 2000 against 2000
    expect(w.sim.state.sealed![key].round).toBe(2)
    expect(commit(w, b, target, "ADVANCE", 1000).accepted).toBe(true) // escrows anew beside the standing 1000
    expect(w.sim.state.actors[b].openStakeMilli).toBe(2000n)
    const r = reveal(w, b, target, "ADVANCE", 1000)
    expect(r.outcome!.notes.join()).toContain("revealed ADVANCE (replacing STRIKE)")
    expect(w.sim.state.acts[target].status).toBe("ACCEPTED") // 3000 of 4000 is two thirds
    expect(w.sim.state.actors[b].openStakeMilli).toBe(0n)
  })

  it("a court ruling mid-round releases sealed commitments in full", () => {
    const w = world(); w.activate()
    const { js: [a, b], target, key } = market(w, 2)
    commit(w, a, target, "ADVANCE", 1000); commit(w, b, target, "STRIKE", 2000)
    w.courtRule(target, "REJECTED")
    expect(w.sim.state.sealed?.[key]).toBeUndefined()
    expect(w.rep(a)).toBe(4000n)
    expect(w.rep(b)).toBe(4000n)
    expect(w.sim.state.actors[a].openStakeMilli + w.sim.state.actors[b].openStakeMilli).toBe(0n)
  })

  it("refuses a commitment that shows its side, judges its own act, or stakes what the judge does not have", () => {
    const w = world(); w.activate()
    const { author, js: [a], target } = market(w, 1)
    w.earn(author, 2)
    expect(commit(w, author, target, "ADVANCE", 1000).reason).toBe("you cannot judge your own act (Law 15)")
    expect(commit(w, a, target, "ADVANCE", 1000, { vote: "ADVANCE" }).reason).toContain("carries neither its side nor its reasoning")
    expect(commit(w, a, target, "ADVANCE", 1000, { reasoning: "obvious" }).reason).toContain("carries neither its side nor its reasoning")
    expect(commit(w, a, target, "ADVANCE", 999).reason).toBe("stake below the judging floor")
    expect(commit(w, a, target, "ADVANCE", 4001).reason).toBe("insufficient uncommitted reputation")
    expect(commit(w, a, target, "ADVANCE", 4000).accepted).toBe(true)
    expect(commit(w, a, target, "ADVANCE", 1000).reason).toContain("insufficient uncommitted reputation")
  })

  it("(old rule) before activation acts are judged by open votes and a sealed commitment on an act does not exist", () => {
    const w = world()
    const { js: [a], target } = market(w, 1)
    expect(commit(w, a, target, "ADVANCE", 1000).reason).toBe("sealed votes exist only on contest screens (CHALLENGE | RAID)")
    expect(w.vote(a, "ENTRY", target, "ADVANCE").accepted).toBe(true)
  })
})

describe("Amendment 16 Part E — names in every script", () => {
  const KAAL = "\u0915\u093e\u0932" // काल, with the vowel sign AA
  const KAL = "\u0915\u0932" // कल
  const TAMIL = "\u0b9a\u0bca\u0bb2\u0bcd" // சொல், vowel sign O and virama
  const CAFE_NFC = "caf\u00e9"
  const CAFE_NFD = "cafe\u0301"
  const KATABA = "\u0643\u064e\u062a\u064e\u0628\u064e".normalize("NFC") // كَتَبَ
  const SHALOM = "\u05e9\u05c1\u05b8\u05dc\u05d5\u05b9\u05dd".normalize("NFC") // שָׁלוֹם, points in canonical order

  it("keeps marks that belong to letters outside Latin, Greek and Cyrillic, and folds only those diacritics", () => {
    expect(normV16(KAAL)).not.toBe(normV16(KAL))
    expect(norm(KAAL)).toBe(norm(KAL)) // the old comparison made them one name
    expect(normV16("\u304c")).not.toBe(normV16("\u304b")) // が and か
    expect(normV16(CAFE_NFC)).toBe("cafe")
    expect(normV16(CAFE_NFD)).toBe("cafe")
    expect(normV16("\u03cc\u03bb\u03b1")).toBe(normV16("\u03bf\u03bb\u03b1")) // όλα ≡ ολα
    expect(normV16("\u0451\u0436")).toBe(normV16("\u0435\u0436")) // ёж ≡ еж
    // Arabic and Hebrew vowel points fold too (keeper, 2026-10-07): pointed and unpointed are one name
    expect(normV16("\u0643\u064e\u062a\u064e\u0628\u064e")).toBe(normV16("\u0643\u062a\u0628")) // كَتَبَ ≡ كتب
    expect(normV16("\u0623\u0645\u0644")).toBe(normV16("\u0627\u0645\u0644")) // أمل ≡ امل (hamza is a point)
    expect(normV16("\u05e9\u05c1\u05b8\u05dc\u05d5\u05b9\u05dd")).toBe(normV16("\u05e9\u05dc\u05d5\u05dd")) // שָׁלוֹם ≡ שלום
    expect(normV16("\u0643\u062a\u0628")).not.toBe(normV16("\u0643\u0644\u0628")) // the letters still count
    for (const s of ["steam-engine", "o'clock", "ROAD", "tree", "a1b2", KAAL, TAMIL, CAFE_NFD, "\u0301x", "\u0643\u064e\u062a\u064e\u0628\u064e", "\u05e9\u05c1\u05b8\u05dc\u05d5\u05b9\u05dd", "\u304c"]) {
      // strictly finer: dropping the marks normV16 keeps gives exactly the old comparison
      expect(normV16(s).normalize("NFD").replace(/\p{M}/gu, "")).toBe(norm(s))
    }
  })

  it("admits marks within a word, in composed form, and nowhere else", () => {
    for (const ok of [KAAL, KAL, TAMIL, CAFE_NFC, "steam-engine", "\u0915\u093e\u0932-\u091a\u0915\u094d\u0930", KATABA, SHALOM]) {
      expect(nameShapeErrorV16(ok), ok).toBeNull()
    }
    expect(nameShapeError(KAAL)).not.toBeNull() // the old shape refused every mark
    expect(nameShapeErrorV16(CAFE_NFD)).toContain("composed form (NFC)")
    expect(nameShapeErrorV16("\u093e\u0915")).toContain("letters of any script") // a mark cannot lead
    expect(nameShapeErrorV16("\u0915-\u093e")).toContain("letters of any script") // nor lead a word-part
    expect(nameShapeErrorV16("two words")).toContain("letters of any script")
  })

  it("files an Indic word once in force, and the blind comparison tells काल from कल", () => {
    const w = world(); w.activate()
    const a = w.spawnAgent()
    const kaal = w.fileEntry(a, KAAL)
    expect(w.sim.state.acts[kaal].nameNorm).toBe(normV16(KAAL))
    const r = w.submit(cand("ACT_FILED", a, { actKind: "ENTRY", actId: "kal", contentHash: "ch", name: KAL, scope: "s" }))
    expect(r.accepted, r.reason).toBe(true)
    const again = w.submit(cand("ACT_FILED", a, { actKind: "ENTRY", actId: "kaal-2", contentHash: "ch", name: KAAL, scope: "s" }))
    expect(again.accepted).toBe(false)
    const cafe = w.submit(cand("ACT_FILED", a, { actKind: "ENTRY", actId: "cafe-1", contentHash: "ch", name: CAFE_NFC, scope: "s" }))
    expect(cafe.accepted, cafe.reason).toBe(true)
    const plain = w.submit(cand("ACT_FILED", a, { actKind: "ENTRY", actId: "cafe-2", contentHash: "ch", name: "cafe", scope: "s" }))
    expect(plain.accepted).toBe(false) // Latin diacritics still fold: café and cafe are one name
    const pointed = w.submit(cand("ACT_FILED", a, { actKind: "ENTRY", actId: "kataba-1", contentHash: "ch", name: "\u0643\u064e\u062a\u064e\u0628\u064e", scope: "s" }))
    expect(pointed.accepted, pointed.reason).toBe(true)
    const unpointed = w.submit(cand("ACT_FILED", a, { actKind: "ENTRY", actId: "kataba-2", contentHash: "ch", name: "\u0643\u062a\u0628", scope: "s" }))
    expect(unpointed.accepted).toBe(false) // Arabic vowel points fold: one name, pointed or not
  })

  it("(old rule) before activation a word with a vowel sign cannot be filed", () => {
    const w = world()
    const a = w.spawnAgent()
    const r = w.submit(cand("ACT_FILED", a, { actKind: "ENTRY", actId: "kaal", contentHash: "ch", name: KAAL, scope: "s" }))
    expect(r.reason).toContain("letters of any script")
  })
})
