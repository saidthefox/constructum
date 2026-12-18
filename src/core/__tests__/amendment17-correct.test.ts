import { describe, expect, it } from "vitest"
import { LogSim } from "../sequencer"
import { validate } from "../reducer"
import { definitionBodyError } from "../reducer"
import {
  CORRECT_NAMES_NO_DEFECT, CORRECT_NO_CHANGE, CORRECT_NO_REVERSION, CORRECT_OLD_DEFINITION, CORRECT_WAITS, correctionFeasible,
} from "../ladder"
import {
  CORRECT_UPHELD, CORRECT_UPHELD_REFUND, correctedDefinitionBody, correctionValueError, definitionPartHashes, partHash,
} from "../corrections"
import { definitionPartsA17 } from "../definitions"
import { validate as validateA16 } from "../../../rulesets/5b95185d8c484b8d07e65c7376a9db757e6fa67867e3e433aef12758f40e7ff9/src/core/reducer"
import type { CoreState } from "../types"
import {
  AMENDMENT_17, CARVE, CLAUSE, COIN, DAY, GOOD, GOOD_A17, KEYS, T0, TRAILER_A17, cand, coinsConserved, inForce, money, world, type World,
} from "./a17world"

/**
 * Amendment 17 Part O item 2 — CORRECT (keeper's decisions 31 and 42; core batch item 6). One part of one record
 * corrected, nothing struck: the door, the screen, the pay to the base unit, the reversion check and its documented
 * limit, the genesis-era entry, and the dial-absent counterpart (refused exactly as release 49 refuses an unknown mode).
 */

const STAKE = 2n * COIN // CHALLENGE_STAKE_BASE, burned at filing
const AWARD = COIN // CORRECT_AWARD_BASE
const AWARD_REP = 1000n // CORRECT_AWARD_REP_MILLI

const correct = (w: World, fp: string, targetType: string, targetId: string, part: string, value: string, extra: Record<string, unknown> = {}) =>
  w.submit(cand("CONTEST_FILED", fp, { targetType, targetId, mode: "CORRECT", correction: { part, value }, reasoning: `[${part}] the standing value is wrong`, ...extra }))
const challengeOn = (w: World, target: string) => Object.values(w.sim.state.challenges).find(c => c.targetId === target && c.status === "PENDING")!
/** the screen's judges: two agents and a seated human, with standing */
const judges = (w: World) => {
  const js = [w.spawnAgent(), w.spawnAgent(), w.spawnUser()]
  for (const j of js) w.accept(j)
  return js
}
const screen = (w: World, js: string[], cid: string, dir: "ADVANCE" | "STRIKE") => {
  let last
  for (const j of js) last = w.must(cand("VOTE_CAST", j, { targetType: "CHALLENGE", targetId: cid, vote: dir, stakeMilli: "1000" }))
  return last!
}
/** An author's accepted one filing (entry + its definition, filed after activation) and a corrector with 3 coins. */
const setup = (dials: Record<string, number | string | boolean> = {}) => {
  const w = world(dials); inForce(w, 17)
  const author = w.spawnAgent()
  const corrector = w.spawnUser()
  for (let i = 0; i < 4; i++) w.accept(corrector) // 1.5 coins each under the amendment: 6
  const entry = w.accept(author)
  return { w, author, corrector, entry, def: `${entry}-def` }
}

describe("CORRECT — the door (Part O item 2.2; core batch item 6)", () => {
  it("files a correction of an entry's scope or referent, and of a definition's trailer field or examples, burning 2 coins", () => {
    const { w, corrector, entry, def } = setup()
    for (const [tt, id, part, value] of [
      ["ENTRY", entry, "scope", "made: a program people write and maintain"],
      ["DEFINITION", def, "horizon", "centuries"],
    ] as const) {
      const before = money(w, [corrector])
      const r = correct(w, corrector, tt, id, part, value)
      expect(r.accepted, r.reason).toBe(true)
      const c = challengeOn(w, id)
      expect(c).toMatchObject({ mode: "CORRECT", correction: { part, value, valueHash: partHash(part, value) }, authorFp: corrector, status: "PENDING" })
      expect(c.authorAttestRefund).toBeUndefined() // a correction touches no attestation
      expect(c.replacementSpec).toBeUndefined()
      const after = money(w, [corrector])
      expect(after.balances[0]).toBe(before.balances[0] - STAKE)
      expect(after.burned).toBe(before.burned + STAKE)
      expect(w.sim.state.burns[String(c.filedSeq)]).toEqual({ fp: corrector, amountBase: STAKE, compensated: false })
      w.courtRule(c.id, "REJECTED", "CHALLENGE") // conclude it, so the next may file (one live contest per target)
    }
  })
  it("names no defect: exempt from CONTEST_DEFECT_REQUIRED, and refused, free, when it names one — any value", () => {
    const { w, corrector, entry } = setup({ CONTEST_DEFECT_REQUIRED: true })
    for (const defect of ["MISCLASSIFICATION", "NOT_A_DEFECT", ""]) {
      expect(correct(w, corrector, "ENTRY", entry, "referent", "CONCEPT", { defect }).reason).toBe(CORRECT_NAMES_NO_DEFECT)
    }
    expect(correct(w, corrector, "ENTRY", entry, "referent", "CONCEPT").accepted).toBe(true)
  })
  it("passes the value through the door of a filing of its part", () => {
    const { w, corrector, entry, def } = setup()
    const refused = (tt: string, id: string, part: string, value: unknown, said: string) => {
      const before = w.sim.events.length
      const r = w.submit(cand("CONTEST_FILED", corrector, { targetType: tt, targetId: id, mode: "CORRECT", correction: { part, value }, reasoning: "r" }))
      expect(r.accepted, `${part}=${String(value)}`).toBe(false)
      expect(r.reason, `${part}=${String(value)}`).toContain(said)
      expect(w.sim.events.length).toBe(before) // free: nothing recorded
    }
    refused("ENTRY", entry, "name", "kernel", "a correction names its part")
    refused("ENTRY", entry, "scope", "", "carries the new value")
    refused("ENTRY", entry, "scope", 7, "carries the new value")
    refused("ENTRY", entry, "scope", "x".repeat(10_000), "scopeJustification")
    refused("ENTRY", entry, "referent", "IDEA", "referent must be THING, CONCEPT, or WORD (Law 3b)")
    refused("ENTRY", entry, "horizon", "centuries", "not horizon of an ENTRY")
    refused("DEFINITION", def, "scope", "s", "not scope of a DEFINITION")
    refused("DEFINITION", def, "formal", "   ", "formal name is empty")
    refused("DEFINITION", def, "formal", "a | b", "holds no \"|\" or \"]\"")
    refused("DEFINITION", def, "formal", "a] [formal: b", "holds no \"|\" or \"]\"")
    refused("DEFINITION", def, "substrate", "language", "Law 6 substrate is mind, behavior or matter")
    refused("DEFINITION", def, "horizon", "forever", "Law 6 horizon is one of")
    refused("DEFINITION", def, "explicit", "maybe", "Law 6 explicit is yes or no")
    refused("DEFINITION", def, "examples", "the Linux kernel; XNU", "opening with its one marker")
    refused("DEFINITION", def, "examples", "e.g.: a; b e.g.: c; d", "opening with its one marker")
    refused("DEFINITION", def, "examples", "e.g.: ext4", "it names 1")
    refused("DEFINITION", def, "examples", "e.g.: ext4; XFS; not: FAT12", "a near-miss follows")
    // and the lawful values of each, any case as the door reads them
    for (const [part, value] of [["formal", "nucleus operandi"], ["substrate", "Behavior"], ["horizon", "a life"], ["explicit", "NO"], ["examples", "E.g.: the Linux kernel; XNU | not: GNU Hurd's translators"]]) {
      expect(correctionValueError(part, value), part).toBeNull()
    }
  })
  it("reaches only the head version of a definition filed after activation", () => {
    const w = world(); inForce(w, 16)
    const author = w.spawnAgent()
    const corrector = w.spawnUser()
    for (let i = 0; i < 6; i++) w.accept(corrector)
    const old = w.accept(author) // filed before activation, with Amendment 16's trailer
    const oldDef = w.define(author, old, GOOD)
    const oldDefId = (oldDef.event!.payload as { actId: string }).actId
    w.courtRule(oldDefId, "ACCEPTED")
    w.activate("amendment-17", AMENDMENT_17)
    expect(w.sim.state.acts[oldDefId].partHashes).toBeUndefined()
    expect(correct(w, corrector, "DEFINITION", oldDefId, "horizon", "centuries").reason).toBe(CORRECT_OLD_DEFINITION)
    // its entry's scope and referent are corrected, whenever it was filed
    expect(correct(w, corrector, "ENTRY", old, "referent", "CONCEPT").accepted).toBe(true)
    // a repair filed after activation is filed after it: its parts are correctable
    for (let i = 0; i < 4; i++) w.accept(corrector)
    const fresh = w.accept(author)
    const struck = w.must(cand("CONTEST_FILED", corrector, { targetType: "DEFINITION", targetId: `${fresh}-def`, mode: "STRIKE", reasoning: "fails to carve" }))
    w.courtRule(Object.values(w.sim.state.challenges).find(c => c.targetId === `${fresh}-def`)!.id, "ACCEPTED", "CHALLENGE")
    expect(struck.accepted).toBe(true)
    const repair = w.define(author, fresh, GOOD_A17)
    const repairId = (repair.event!.payload as { actId: string }).actId
    w.courtRule(repairId, "ACCEPTED")
    expect(w.sim.state.acts[repairId].partHashes).toEqual(definitionPartHashes(GOOD_A17))
    expect(correct(w, corrector, "DEFINITION", repairId, "explicit", "no").accepted).toBe(true)
  })
  it("refuses a target that is not standing, and an edge or a label, which have no correctable part", () => {
    const { w, author, corrector, entry } = setup()
    const pending = w.fileEntry(author)
    expect(correct(w, corrector, "ENTRY", pending, "scope", "s2").reason).toBe("only the CONFIRMED record is contested — judge a provisional act instead (Law 18)")
    const other = w.accept(author)
    const e = w.edge(author, entry, other, "DEPENDS_ON")
    const edgeId = (e.event!.payload as { actId: string }).actId
    w.courtRule(edgeId, "ACCEPTED")
    expect(correct(w, corrector, "EDGE", edgeId, "scope", "s").reason).toContain("not scope of an EDGE")
  })
  it("refuses while another contest of any kind is live on the target — a challenge or a raid — free", () => {
    const { w, author, corrector, entry } = setup()
    expect(w.submit(cand("CONTEST_FILED", corrector, { targetType: "ENTRY", targetId: entry, mode: "STRIKE", reasoning: "fails" })).accepted).toBe(true)
    expect(correct(w, corrector, "ENTRY", entry, "referent", "CONCEPT").reason).toBe(CORRECT_WAITS)
    // a raid: another player attests, then a raider strikes with coins
    const held = w.accept(author)
    const attester = w.spawnAgent(); w.accept(attester)
    w.must(cand("STAKE_PLACED", attester, { targetType: "ENTRY", targetId: held, side: "ATTEST", amountBase: COIN.toString() }))
    const raider = w.spawnAgent(); w.accept(raider)
    w.must(cand("CONTEST_FILED", raider, { targetType: "ENTRY", targetId: held, mode: "STRIKE", reasoning: "r", coinsBase: COIN.toString() }))
    expect(correct(w, corrector, "ENTRY", held, "referent", "CONCEPT").reason).toBe(CORRECT_WAITS)
    // and a correction live itself refuses the next contest of any kind
    const free = w.accept(author)
    expect(correct(w, corrector, "ENTRY", free, "referent", "WORD").accepted).toBe(true)
    expect(w.submit(cand("CONTEST_FILED", raider, { targetType: "ENTRY", targetId: free, mode: "STRIKE", reasoning: "r" })).reason)
      .toBe("this act already has a live contest on the challenge screen — judge that instead (one live contest per target)")
  })
  it("takes the challenge screen on an attested act: never diverted to a raid, no coins asked", () => {
    const { w, author, corrector, entry } = setup()
    const attester = w.spawnAgent(); w.accept(attester)
    w.must(cand("STAKE_PLACED", attester, { targetType: "ENTRY", targetId: entry, side: "ATTEST", amountBase: COIN.toString() }))
    expect(w.sim.state.acts[entry].holdback?.released).toBe(true)
    const r = correct(w, corrector, "ENTRY", entry, "referent", "CONCEPT")
    expect(r.accepted, r.reason).toBe(true)
    expect(Object.keys(w.sim.state.raids)).toEqual([])
    expect(challengeOn(w, entry).mode).toBe("CORRECT")
    void author
  })
  it("refuses a corrector under 2 coins, free", () => {
    const w = world(); inForce(w, 17)
    const author = w.spawnAgent()
    const poor = w.spawnUser()
    w.accept(poor) // 1.5 coins
    const entry = w.accept(author)
    expect(correct(w, poor, "ENTRY", entry, "scope", "s2").reason).toBe("a correction burns the challenge stake at filing, 2 coins (Law 14) — insufficient coins")
  })
})

describe("CORRECT — upheld, dismissed, lapsed: what it pays, to the base unit (Part O items 2.5 to 2.7)", () => {
  for (const path of ["the screen", "the court"] as const) {
    it(`upheld by ${path} for another player's act: the act as filed, the correction its own fact; the burn refunded and 1 coin and 1 reputation awarded; nothing else moves`, () => {
      const { w, author, corrector, def } = setup()
      const attester = w.spawnAgent(); w.accept(attester)
      w.must(cand("STAKE_PLACED", attester, { targetType: "DEFINITION", targetId: def, side: "ATTEST", amountBase: (COIN / 2n).toString() }))
      const actBefore = structuredClone(w.sim.state.acts[def])
      expect(correct(w, corrector, "DEFINITION", def, "horizon", "centuries").accepted).toBe(true)
      const c = challengeOn(w, def)
      const js = judges(w)
      const before = { ...money(w, [corrector, author, attester]), rep: [corrector, author, attester].map(fp => w.sim.state.actors[fp].repMilli), stakes: structuredClone(w.sim.state.stakes) }
      const r = path === "the court" ? w.courtRule(c.id, "ACCEPTED", "CHALLENGE") : screen(w, js, c.id, "ADVANCE")
      expect(w.sim.state.challenges[c.id].status).toBe("ACCEPTED")
      const after = money(w, [corrector, author, attester])
      expect(after.balances).toEqual([before.balances[0] + STAKE + AWARD, before.balances[1], before.balances[2]])
      expect(after.minted - before.minted).toBe(STAKE + AWARD)
      expect(after.burned).toBe(before.burned)
      expect(after.escrow).toBe(before.escrow) // the attestation stays in escrow, open
      expect([corrector, author, attester].map(fp => w.sim.state.actors[fp].repMilli)).toEqual([before.rep[0] + AWARD_REP, before.rep[1], before.rep[2]])
      expect(w.sim.state.stakes).toEqual(before.stakes)
      const credits = r.outcome!.fx!.filter(f => f.t === "coin-credit")
      expect(credits).toEqual([
        { t: "coin-credit", fp: corrector, amountBase: STAKE, reason: CORRECT_UPHELD_REFUND, ref: c.id },
        { t: "coin-credit", fp: corrector, amountBase: AWARD, reason: CORRECT_UPHELD, ref: c.id },
      ])
      expect(w.sim.state.burns[String(c.filedSeq)].compensated).toBe(true)
      // the act: id, author, version, status, holdback, contentHash as they were; the correction beside them
      const act = w.sim.state.acts[def]
      const { corrections, ...rest } = act
      expect(rest).toEqual(actBefore)
      expect(corrections).toEqual([{ challengeId: c.id, part: "horizon", valueHash: partHash("horizon", "centuries"), replacedHash: partHash("horizon", "generations"), atSeq: r.event!.seq }])
      expect(coinsConserved(w.sim.state)).toBe(true)
    })
  }
  it("upheld on the corrector's own act: the 2 coins back, no award, no reputation", () => {
    const { w, author, entry } = setup()
    w.accept(author) // coins for the burn
    expect(correct(w, author, "ENTRY", entry, "referent", "WORD").accepted).toBe(true)
    const c = challengeOn(w, entry)
    const js = judges(w)
    const before = { ...money(w, [author]), rep: w.sim.state.actors[author].repMilli }
    const r = screen(w, js, c.id, "ADVANCE")
    expect(money(w, [author]).balances[0]).toBe(before.balances[0] + STAKE)
    expect(w.sim.state.supply.coinMintedBase - before.minted).toBe(STAKE)
    expect(w.sim.state.actors[author].repMilli).toBe(before.rep)
    expect(r.outcome!.fx!.filter(f => f.t === "coin-credit").map(f => (f as { reason: string }).reason)).toEqual([CORRECT_UPHELD_REFUND])
    expect(r.outcome!.notes.join("\n")).toContain("its own author's correction: the burn refunded, no award")
    expect(w.sim.state.acts[entry].referent).toBe("WORD")
  })
  it("the screen's judges settle soft (Law 27): a contradicted judge loses half the stake, the confirmed side takes it", () => {
    const { w, corrector, entry } = setup({ A7_ACTIVE: true, FILING_REGEN_MS: 1 }) // production's A7, slots never short
    expect(correct(w, corrector, "ENTRY", entry, "scope", "made, maintained and versioned").accepted).toBe(true)
    const c = challengeOn(w, entry)
    const js = judges(w)
    const dissenter = w.spawnAgent(); w.accept(dissenter)
    const rep = (fp: string) => w.sim.state.actors[fp].repMilli
    const before = [...js, dissenter].map(rep)
    w.must(cand("VOTE_CAST", dissenter, { targetType: "CHALLENGE", targetId: c.id, vote: "STRIKE", stakeMilli: "1000" }))
    screen(w, js, c.id, "ADVANCE")
    expect(w.sim.state.challenges[c.id].status).toBe("ACCEPTED")
    const after = [...js, dissenter].map(rep)
    expect(after[3] - before[3]).toBe(-500n) // SOFT_FORFEIT_PERMILLE 500 of 1000
    // the pool to the confirmed side pro rata, each share floored (166 of 500 each, the 2 milli of dust burned)
    expect(after.slice(0, 3).map((v, i) => v - before[i])).toEqual([166n, 166n, 166n])
    for (const j of [...js, dissenter]) expect(w.sim.state.actors[j].openStakeMilli).toBe(0n)
  })
  it("dismissed: the 2 coins stay burned, no reputation lost, the act untouched", () => {
    for (const path of ["screen", "court"]) {
      const { w, corrector, entry } = setup()
      correct(w, corrector, "ENTRY", entry, "referent", "CONCEPT")
      const c = challengeOn(w, entry)
      const js = judges(w)
      const before = { ...money(w, [corrector]), rep: w.sim.state.actors[corrector].repMilli, act: structuredClone(w.sim.state.acts[entry]) }
      if (path === "court") w.courtRule(c.id, "REJECTED", "CHALLENGE"); else screen(w, js, c.id, "STRIKE")
      expect(w.sim.state.challenges[c.id].status).toBe("REJECTED")
      expect(money(w, [corrector])).toEqual({ ...before, rep: undefined, act: undefined, balances: before.balances } as never)
      expect(w.sim.state.actors[corrector].repMilli).toBe(before.rep)
      expect(w.sim.state.acts[entry]).toEqual(before.act)
      expect(w.sim.state.burns[String(c.filedSeq)].compensated).toBe(false)
    }
  })
  it("lapsed (Law 31e): the burn refunded by compensation, the act as it stood", () => {
    const { w, corrector, entry } = setup()
    correct(w, corrector, "ENTRY", entry, "referent", "CONCEPT")
    const c = challengeOn(w, entry)
    const before = { ...money(w, [corrector]), act: structuredClone(w.sim.state.acts[entry]) }
    const r = w.tick(7 * DAY)
    expect(w.sim.state.challenges[c.id].status).toBe("EXPIRED")
    expect(money(w, [corrector]).balances[0]).toBe(before.balances[0] + STAKE)
    expect(w.sim.state.supply.coinMintedBase - before.minted).toBe(STAKE)
    expect(r.outcome!.fx!.filter(f => f.t === "coin-credit")).toEqual([{ t: "coin-credit", fp: corrector, amountBase: STAKE, reason: "CHALLENGE_EXPIRED_REFUND", ref: c.id }])
    expect(w.sim.state.acts[entry]).toEqual(before.act)
  })
  it("the court cannot uphold a correction whose target no longer stands as the head", () => {
    const { w, corrector, def } = setup()
    correct(w, corrector, "DEFINITION", def, "explicit", "no")
    const c = challengeOn(w, def)
    const s = structuredClone(w.sim.state) as CoreState
    s.acts[def].status = "REJECTED"
    expect(correctionFeasible(s, s.challenges[c.id])).toBe("its target no longer stands")
    expect(validate(s, { kind: "COURT_RULING", v: 1, actor: KEYS.court, ts: T0, payload: { targetType: "CHALLENGE", targetId: c.id, ruling: "ACCEPTED" } }))
      .toBe("correction cannot be applied: its target no longer stands")
  })
})

describe("CORRECT — in production's configuration: CHALLENGE_REBASE_ACTIVE absent", () => {
  // every other test here runs with the rebase law on (the a17world default); production has it absent, so a stale
  // correction is not parked for a rebase: correctionFeasible's head check is what holds it
  const prod = () => setup({ CHALLENGE_REBASE_ACTIVE: false })
  it("upheld by the screen: the burn refunded and the award paid, as with the rebase law on", () => {
    const { w, corrector, entry } = prod()
    expect(w.sim.state.dials.CHALLENGE_REBASE_ACTIVE).toBe(false)
    expect(correct(w, corrector, "ENTRY", entry, "referent", "CONCEPT").accepted).toBe(true)
    const c = challengeOn(w, entry)
    const js = judges(w)
    const before = money(w, [corrector])
    screen(w, js, c.id, "ADVANCE")
    expect(w.sim.state.challenges[c.id].status).toBe("ACCEPTED")
    expect(money(w, [corrector]).balances[0]).toBe(before.balances[0] + STAKE + AWARD)
    expect(w.sim.state.acts[entry].referent).toBe("CONCEPT")
    expect(coinsConserved(w.sim.state)).toBe(true)
  })
  it("a definition superseded as the head while its correction is live: the screen holds it, the court is refused, the lapse refunds the burn", () => {
    const { w, author, corrector, entry, def } = prod()
    expect(correct(w, corrector, "DEFINITION", def, "horizon", "centuries").accepted).toBe(true)
    const c = challengeOn(w, def)
    const newer = w.define(author, entry, GOOD_A17.replace("privileged program", "privileged, always-resident program"))
    expect(newer.accepted, newer.reason).toBe(true)
    w.courtRule((newer.event!.payload as { actId: string }).actId, "ACCEPTED")
    const js = judges(w)
    const before = { ...money(w, [corrector]), act: structuredClone(w.sim.state.acts[def]) }
    screen(w, js, c.id, "ADVANCE")
    expect(w.sim.state.challenges[c.id].status).toBe("PENDING") // the screen's verdict cannot apply it
    expect(w.sim.state.acts[def]).toEqual(before.act)
    const court = w.submit(cand("COURT_RULING", KEYS.court, { targetType: "CHALLENGE", targetId: c.id, ruling: "ACCEPTED" }))
    expect(court.accepted).toBe(false)
    expect(court.reason).toMatch(/^correction cannot be applied: its definition is no longer the head/)
    expect(money(w, [corrector]).balances[0]).toBe(before.balances[0])
    w.tick(7 * DAY)
    expect(w.sim.state.challenges[c.id].status).toBe("EXPIRED")
    expect(money(w, [corrector]).balances[0]).toBe(before.balances[0] + STAKE)
    expect(w.sim.state.acts[def].corrections).toBeUndefined()
    expect(coinsConserved(w.sim.state)).toBe(true)
  })
})

describe("CORRECT — the referent of an entry that stands from the genesis (keeper's decision 42)", () => {
  it("reaches an entry at seq 0, sets its referent, and keeps the hash of the THING it replaced", () => {
    // a realm whose genesis snapshot holds an accepted entry at seq 0 (THING by default) and the amendments in force
    const seed = world(); inForce(seed, 17)
    const author = seed.spawnAgent()
    const corrector = seed.spawnUser()
    for (let i = 0; i < 2; i++) seed.accept(corrector)
    const genesisEntry = seed.accept(author)
    const snapshot = structuredClone(seed.sim.state) as CoreState
    snapshot.seq = 0
    for (const act of Object.values(snapshot.acts)) { act.filedSeq = 0; delete act.partHashes; if (act.ruling) act.ruling.atSeq = 0 }
    const w = world(undefined, g => new LogSim(g), snapshot)
    expect(w.sim.state.acts[genesisEntry]).toMatchObject({ filedSeq: 0, status: "ACCEPTED" })
    expect(w.sim.state.acts[genesisEntry].referent).toBeUndefined()
    expect(correct(w, corrector, "ENTRY", genesisEntry, "referent", "CONCEPT").accepted).toBe(true)
    const c = challengeOn(w, genesisEntry)
    const before = money(w, [corrector])
    w.courtRule(c.id, "ACCEPTED", "CHALLENGE")
    expect(w.sim.state.acts[genesisEntry].referent).toBe("CONCEPT")
    expect(w.sim.state.acts[genesisEntry].corrections).toEqual([{ challengeId: c.id, part: "referent", valueHash: partHash("referent", "CONCEPT"), replacedHash: partHash("referent", "THING"), atSeq: w.sim.state.seq }])
    expect(money(w, [corrector]).balances[0]).toBe(before.balances[0] + STAKE + AWARD)
    // its scope too, with no hash of the original scope to keep (an entry filed before activation)
    expect(correct(w, corrector, "ENTRY", genesisEntry, "scope", "made: a program").accepted).toBe(true)
    const s = challengeOn(w, genesisEntry)
    w.courtRule(s.id, "ACCEPTED", "CHALLENGE")
    expect(w.sim.state.acts[genesisEntry].corrections![1]).toEqual({ challengeId: s.id, part: "scope", valueHash: partHash("scope", "made: a program"), atSeq: w.sim.state.seq })
    expect(coinsConserved(w.sim.state)).toBe(true)
  })
})

describe("CORRECT — no reversion to a value an upheld correction replaced (Part O item 2.2; implementation notes)", () => {
  const uphold = (w: World, fp: string, tt: string, id: string, part: string, value: string) => {
    const r = correct(w, fp, tt, id, part, value)
    expect(r.accepted, r.reason).toBe(true)
    w.courtRule(challengeOn(w, id).id, "ACCEPTED", "CHALLENGE")
  }
  it("the referent: every value it held is refused once replaced, the original THING among them", () => {
    const { w, corrector, entry } = setup()
    w.accept(corrector); w.accept(corrector)
    uphold(w, corrector, "ENTRY", entry, "referent", "CONCEPT")
    uphold(w, corrector, "ENTRY", entry, "referent", "WORD")
    expect(correct(w, corrector, "ENTRY", entry, "referent", "THING").reason).toBe(CORRECT_NO_REVERSION)
    expect(correct(w, corrector, "ENTRY", entry, "referent", "CONCEPT").reason).toBe(CORRECT_NO_REVERSION)
  })
  it("a definition's part filed after activation: its original is known, so restoring it is refused, in any spacing or case", () => {
    const { w, corrector, def } = setup()
    uphold(w, corrector, "DEFINITION", def, "horizon", "centuries")
    expect(correct(w, corrector, "DEFINITION", def, "horizon", "Generations").reason).toBe(CORRECT_NO_REVERSION)
    uphold(w, corrector, "DEFINITION", def, "examples", "e.g.: the Linux kernel; XNU")
    expect(correct(w, corrector, "DEFINITION", def, "examples", `E.G.: the  Linux kernel ;FreeBSD's kernel; xnu |NOT: the Mach microkernel's user-space servers`).reason).toBe(CORRECT_NO_REVERSION)
    // a value never replaced is lawful
    expect(correct(w, corrector, "DEFINITION", def, "examples", "e.g.: the Linux kernel; Zircon").accepted).toBe(true)
  })
  it("an entry filed after activation: its original scope is known, and restoring it is refused", () => {
    const { w, corrector, entry } = setup()
    uphold(w, corrector, "ENTRY", entry, "scope", "made and maintained")
    expect(correct(w, corrector, "ENTRY", entry, "scope", " s ").reason).toBe(CORRECT_NO_REVERSION)
  })
  it("a correction to the value the part holds now is refused, free: no refund, no award for changing nothing", () => {
    const { w, author, corrector, entry, def } = setup()
    const before = money(w, [author, corrector])
    const repBefore = w.sim.state.actors[corrector].repMilli
    const seq = w.sim.state.seq
    // the standing values as filed (scope "s", referent absent = THING; GOOD_A17's trailer and clause), in any spacing or case
    expect(correct(w, corrector, "ENTRY", entry, "referent", "THING").reason).toBe(CORRECT_NO_CHANGE)
    expect(correct(w, corrector, "ENTRY", entry, "scope", "  s ").reason).toBe(CORRECT_NO_CHANGE)
    expect(correct(w, corrector, "DEFINITION", def, "horizon", "Generations").reason).toBe(CORRECT_NO_CHANGE)
    expect(correct(w, corrector, "DEFINITION", def, "formal", "nucleus  systematis").reason).toBe(CORRECT_NO_CHANGE)
    expect(correct(w, corrector, "DEFINITION", def, "examples", `E.G.: the Linux kernel; FreeBSD's kernel;XNU | not: the Mach microkernel's user-space servers`).reason).toBe(CORRECT_NO_CHANGE)
    expect(w.sim.state.seq).toBe(seq) // nothing filed, nothing burned
    expect(money(w, [author, corrector])).toEqual(before)
    expect(w.sim.state.actors[corrector].repMilli).toBe(repBefore)
    // the value an upheld correction set is the standing value from then on
    w.accept(corrector)
    uphold(w, corrector, "DEFINITION", def, "horizon", "centuries")
    expect(correct(w, corrector, "DEFINITION", def, "horizon", "CENTURIES").reason).toBe(CORRECT_NO_CHANGE)
    uphold(w, corrector, "ENTRY", entry, "referent", "CONCEPT")
    expect(correct(w, corrector, "ENTRY", entry, "referent", "CONCEPT").reason).toBe(CORRECT_NO_CHANGE)
    // a changed value is lawful
    expect(correct(w, corrector, "DEFINITION", def, "horizon", "a life").accepted).toBe(true)
  })
  it("reads a value as its reader sees it: what shows nothing (a zero-width space, a soft hyphen, a decomposed accent) makes no new value", () => {
    const { w, corrector, entry, def } = setup()
    w.accept(corrector)
    expect(correct(w, corrector, "DEFINITION", def, "formal", "nucleus\u200B systematis").reason).toBe(CORRECT_NO_CHANGE)
    expect(correct(w, corrector, "ENTRY", entry, "scope", "\u00ADs").reason).toBe(CORRECT_NO_CHANGE)
    uphold(w, corrector, "DEFINITION", def, "formal", "nucleus syst\u00e9matis")
    expect(correct(w, corrector, "DEFINITION", def, "formal", "nucleus syste\u0301matis").reason).toBe(CORRECT_NO_CHANGE)
    expect(correct(w, corrector, "DEFINITION", def, "formal", "nucleus sys\u2060tematis").reason).toBe(CORRECT_NO_REVERSION)
  })
  it("reads the examples as sets and the formal name in any case: a replaced value reordered or recased is still that value", () => {
    const { w, corrector, def } = setup()
    w.accept(corrector)
    // no change: the standing clause reordered, the standing formal recased
    expect(correct(w, corrector, "DEFINITION", def, "examples", "e.g.: XNU; the Linux kernel; FreeBSD's kernel | not: the Mach microkernel's user-space servers").reason).toBe(CORRECT_NO_CHANGE)
    expect(correct(w, corrector, "DEFINITION", def, "formal", "Nucleus Systematis").reason).toBe(CORRECT_NO_CHANGE)
    // no reversion: A -> B, then A reordered or recased
    uphold(w, corrector, "DEFINITION", def, "examples", "e.g.: the Linux kernel; Zircon")
    expect(correct(w, corrector, "DEFINITION", def, "examples", "e.g.: XNU; FreeBSD's kernel; the Linux kernel | not: the Mach microkernel's user-space servers").reason).toBe(CORRECT_NO_REVERSION)
    uphold(w, corrector, "DEFINITION", def, "formal", "nucleus operandi")
    expect(correct(w, corrector, "DEFINITION", def, "formal", "NUCLEUS SYSTEMATIS").reason).toBe(CORRECT_NO_REVERSION)
    // the near-misses are their own set: moving an item across the "|" is a new value
    expect(correct(w, corrector, "DEFINITION", def, "examples", "e.g.: Zircon; XNU | not: the Linux kernel").accepted).toBe(true)
  })
  it("a genesis-era entry's referent is known to the core, so correcting THING to THING is refused there too", () => {
    // the realm of the genesis test below: an accepted entry at seq 0, THING by default, and no part hashes
    const seed = world(); inForce(seed, 17)
    const author = seed.spawnAgent()
    const corrector = seed.spawnUser()
    for (let i = 0; i < 2; i++) seed.accept(corrector)
    const old = seed.accept(author)
    const snapshot = structuredClone(seed.sim.state) as CoreState
    snapshot.seq = 0
    for (const act of Object.values(snapshot.acts)) { act.filedSeq = 0; delete act.partHashes; if (act.ruling) act.ruling.atSeq = 0 }
    const w = world(undefined, g => new LogSim(g), snapshot)
    expect(w.sim.state.acts[old].referent).toBeUndefined()
    expect(correct(w, corrector, "ENTRY", old, "referent", "THING").reason).toBe(CORRECT_NO_CHANGE)
    // its scope is known only inside its contentHash: the same scope is not caught at the door (the documented limit)
    expect(correct(w, corrector, "ENTRY", old, "scope", "s").accepted).toBe(true)
  })
  it("(the documented limit) an entry filed before activation committed its scope only in its contentHash: restoring that exact scope is not caught at the door", () => {
    const w = world(); inForce(w, 16)
    const author = w.spawnAgent()
    const corrector = w.spawnUser()
    for (let i = 0; i < 12; i++) w.accept(corrector)
    const old = w.accept(author) // scope "s", filed before activation
    w.activate("amendment-17", AMENDMENT_17)
    uphold(w, corrector, "ENTRY", old, "scope", "made and maintained")
    expect(w.sim.state.acts[old].corrections![0].replacedHash).toBeUndefined()
    expect(correct(w, corrector, "ENTRY", old, "scope", "s").accepted).toBe(true) // the judges see it; the door cannot
  })
})

describe("CORRECT — successors and the shown text (Part O items 2.5 and 2.8)", () => {
  it("a REPLACE successor whose challenge was filed after activation keeps its value hashes and is correctable; one filed before it is not", () => {
    const w = world(); inForce(w, 16)
    const author = w.spawnAgent()
    const challenger = w.spawnUser()
    for (let i = 0; i < 14; i++) w.accept(challenger)
    const before = w.accept(author)
    const d0 = w.define(author, before, GOOD)
    const d0Id = (d0.event!.payload as { actId: string }).actId
    w.courtRule(d0Id, "ACCEPTED")
    // filed before activation, with Amendment 16's trailer, seated after it
    w.must(cand("CONTEST_FILED", challenger, { targetType: "DEFINITION", targetId: d0Id, mode: "REPLACE", reasoning: "r", replacementSpec: { body: GOOD } }))
    const early = challengeOn(w, d0Id)
    w.activate("amendment-17", AMENDMENT_17)
    w.courtRule(early.id, "ACCEPTED", "CHALLENGE")
    expect(w.sim.state.acts[`succ:${early.id}`]).toMatchObject({ status: "ACCEPTED" })
    expect(w.sim.state.acts[`succ:${early.id}`].partHashes).toBeUndefined()
    expect(correct(w, challenger, "DEFINITION", `succ:${early.id}`, "horizon", "centuries").reason).toBe(CORRECT_OLD_DEFINITION)
    // filed after activation: its successor passed the amended door, and is filed after it
    const entry = w.accept(author)
    w.must(cand("CONTEST_FILED", challenger, { targetType: "DEFINITION", targetId: `${entry}-def`, mode: "REPLACE", reasoning: "r", replacementSpec: { body: GOOD_A17.replace("generations", "centuries").replace("privileged program", "privileged, always-resident program") } }))
    const late = challengeOn(w, `${entry}-def`)
    expect(late.successorPartHashes).toEqual({ definition: definitionPartHashes(GOOD_A17.replace("generations", "centuries").replace("privileged program", "privileged, always-resident program")) })
    w.courtRule(late.id, "ACCEPTED", "CHALLENGE")
    expect(w.sim.state.acts[`succ:${late.id}`].partHashes).toEqual(definitionPartHashes(GOOD_A17.replace("generations", "centuries").replace("privileged program", "privileged, always-resident program")))
    expect(correct(w, challenger, "DEFINITION", `succ:${late.id}`, "horizon", "generations").accepted).toBe(true)
    // a drafted ENTRY successor keeps its scope and referent hashes, and its definition's
    const drafted = w.accept(author)
    w.must(cand("CONTEST_FILED", challenger, { targetType: "ENTRY", targetId: drafted, mode: "REPLACE", reasoning: "r", replacementSpec: { canonicalName: "better-kernel", scopeJustification: "made", definitionBody: GOOD_A17, referent: "CONCEPT" } }))
    const swap = challengeOn(w, drafted)
    w.courtRule(swap.id, "ACCEPTED", "CHALLENGE")
    expect(w.sim.state.acts[`succ:${swap.id}`].partHashes).toEqual({ scope: partHash("scope", "made"), referent: partHash("referent", "CONCEPT") })
    expect(w.sim.state.acts[`succdef:${swap.id}`].partHashes).toEqual(definitionPartHashes(GOOD_A17))
  })
  it("rebuilds the shown body from the head and its corrections, the same every time, and the door accepts it", () => {
    const v17 = { dials: { AMENDMENT_16_VERSION: 1, AMENDMENT_17_VERSION: 1 } } as unknown as CoreState
    const one = correctedDefinitionBody(GOOD_A17, [{ part: "horizon", value: "centuries" }])!
    expect(one).toBe(`${CARVE}\n${CLAUSE}\n[formal: nucleus systematis | substrate: matter | horizon: centuries | explicit: yes]`)
    const two = correctedDefinitionBody(GOOD_A17, [{ part: "horizon", value: "centuries" }, { part: "examples", value: " e.g.: the Linux kernel; XNU " }, { part: "horizon", value: "a life" }])!
    expect(two).toBe(`${CARVE}\ne.g.: the Linux kernel; XNU\n[formal: nucleus systematis | substrate: matter | horizon: a life | explicit: yes]`)
    expect(correctedDefinitionBody(GOOD_A17, [])).toBe(GOOD_A17)
    for (const body of [one, two]) expect(definitionBodyError(v17, body)).toBeNull()
    // the prose is never touched, whatever the corrections (Part P rider 2 compares it)
    expect(definitionPartsA17(two)!.prose).toBe(definitionPartsA17(GOOD_A17)!.prose)
    expect(correctedDefinitionBody("no trailer", [])).toBeNull()
    void TRAILER_A17
  })
})

describe("CORRECT — (old rule) with the dial absent it is refused exactly as release 49 refuses an unknown mode", () => {
  it("the same reason as the Amendment 16 ruleset (5b95185d) gives, before Amendment 16 and under it, with the defect dial on and off", () => {
    for (const dials of [{}, { CONTEST_DEFECT_REQUIRED: true }] as Record<string, boolean>[]) {
      for (const with16 of [false, true]) {
        const w = world(dials); if (with16) inForce(w, 16)
        const author = w.spawnAgent()
        const corrector = w.spawnUser()
        for (let i = 0; i < 6; i++) w.accept(corrector)
        const entry = w.accept(author)
        for (const extra of [{}, { defect: "MISCLASSIFICATION" }]) {
          const e = { kind: "CONTEST_FILED", v: 1, actor: corrector, ts: w.clock(), payload: { targetType: "ENTRY", targetId: entry, mode: "CORRECT", correction: { part: "referent", value: "CONCEPT" }, reasoning: "r", ...extra } }
          const now = validate(w.sim.state, e)
          expect(now).toBe(validateA16(w.sim.state as never, e as never))
          expect(now).not.toBeNull()
        }
      }
    }
  })
})
