import { describe, expect, it } from "vitest"
import { REPLACE_ONLY_CORRECTS, replaceOnlyCorrects } from "../ladder"
import { definitionPartsA17, examplesError, trailerIndex } from "../definitions"
import { partHash } from "../corrections"
import type { ActState } from "../types"
import { AMENDMENT_17, CARVE, COIN, GOOD, GOOD_A17, TRAILER, TRAILER_A17, cand, inForce, world, type World } from "./a17world"

/**
 * Amendment 17 Part P rider 2 (Law 30; keeper's decisions 47 and 50; core batch item 11): a REPLACE of a definition filed
 * after activation whose successor is the target's own text but for its examples clause or its trailer's fields — the
 * prose before the clause unchanged, whitespace folded — is refused at the door, free, with the draft's fix: use CORRECT
 * for one part. The core keeps the prose hash of every definition filed after activation; a definition filed before it,
 * or a successor seated after it by a REPLACE filed before it, carries none and is replaced whole, as today.
 */

const CARVE2 = CARVE.replace("privileged program", "privileged, always-resident program")
const id = (r: { event?: { payload: unknown } }) => (r.event!.payload as { actId: string }).actId
const replace = (w: World, fp: string, targetId: string, body: string) =>
  w.submit(cand("CONTEST_FILED", fp, { targetType: "DEFINITION", targetId, mode: "REPLACE", reasoning: "[5 carving]", replacementSpec: { body } }))

describe("Part P rider 2 — the refusal", () => {
  const setup = () => {
    const w = world({ CHALLENGE_REBASE_ACTIVE: true }); inForce(w, 17)
    const author = w.spawnAgent()
    const challenger = w.spawnUser()
    for (let i = 0; i < 6; i++) w.accept(challenger)
    const entry = w.accept(author)
    return { w, author, challenger, entry, def: `${entry}-def` }
  }
  it("is the draft's fix text, word for word", () => {
    expect(REPLACE_ONLY_CORRECTS).toBe("REPLACE refused: the successor changes only the examples or the trailer — use CORRECT for one part (Law 30, Amendment 17)")
  })
  it("refuses, free, a successor that changes only the examples, only a trailer field, several of them, or nothing — the prose read with whitespace folded", () => {
    const { w, challenger, def } = setup()
    const before = { events: w.sim.events.length, balance: w.sim.state.actors[challenger].balanceBase }
    for (const body of [
      GOOD_A17.replace("XNU", "Zircon"), // the examples
      GOOD_A17.replace("generations", "centuries"), // a trailer field
      GOOD_A17.replace("XNU", "Zircon").replace("explicit: yes", "explicit: no"), // several parts at once
      GOOD_A17, // nothing at all
      GOOD_A17.replace("\ne.g.:", "   e.g.:").replace("An operating-system kernel", "  An   operating-system\tkernel"), // whitespace only
      GOOD_A17.replace("e.g.:", "E.G. :"), // the marker's spelling
    ]) {
      const r = replace(w, challenger, def, body)
      expect(r.accepted, body).toBe(false)
      expect(r.reason).toBe(REPLACE_ONLY_CORRECTS)
    }
    expect(w.sim.events.length).toBe(before.events)
    expect(w.sim.state.actors[challenger].balanceBase).toBe(before.balance)
  })
  it("refuses it when the prose differs only in what shows nothing: a zero-width space, a word joiner, a soft hyphen, a byte-order mark, a bidirectional mark, or the same accent decomposed", () => {
    const { w, author, challenger, def } = setup()
    const accented = (text: string) => text.replace("processor", "proc\u00e9ssor") // precomposed é in the target...
    const tdef = `${w.accept(author, {}, accented(GOOD_A17))}-def`
    const before = { events: w.sim.events.length, balance: w.sim.state.actors[challenger].balanceBase }
    for (const [body, on] of [
      [GOOD_A17.replace("kernel is", "ker\u200Bnel is").replace("XNU", "Zircon"), def],
      [GOOD_A17.replace("privileged", "privi\u2060leged").replace("generations", "centuries"), def],
      [GOOD_A17.replace("operating", "oper\u00ADating").replace("XNU", "Zircon"), def],
      [`\uFEFF${GOOD_A17.replace("generations", "centuries")}`, def],
      [GOOD_A17.replace("mediates", "\u200Emediates").replace("XNU", "Zircon"), def],
      [accented(GOOD_A17).replace("proc\u00e9ssor", "proce\u0301ssor").replace("XNU", "Zircon"), tdef], // ...decomposed in the successor
    ] as const) {
      const r = replace(w, challenger, on, body)
      expect(r.accepted, JSON.stringify(body.slice(0, 40))).toBe(false)
      expect(r.reason).toBe(REPLACE_ONLY_CORRECTS)
    }
    expect(w.sim.events.length).toBe(before.events)
    expect(w.sim.state.actors[challenger].balanceBase).toBe(before.balance)
    // a visible change to the prose beside the same invisible ones is a REPLACE like any other
    expect(replace(w, challenger, def, GOOD_A17.replace("kernel is", "ker\u200Bnel is").replace("processor", "CPU")).accepted).toBe(true)
  })
  it("admits a successor whose prose changes by a word, a comma or a letter's case: a REPLACE like any other", () => {
    for (const body of [
      GOOD_A17.replace(CARVE, CARVE2),
      GOOD_A17.replace("processor, memory", "processor memory"),
      GOOD_A17.replace("An operating-system", "an operating-system"),
    ]) {
      const { w, challenger, def } = setup()
      const r = replace(w, challenger, def, body)
      expect(r.accepted, r.reason).toBe(true)
    }
  })
  it("reads the target's prose hash after corrections: a correction changes no prose", () => {
    const { w, challenger, def } = setup()
    w.must(cand("CONTEST_FILED", challenger, { targetType: "DEFINITION", targetId: def, mode: "CORRECT", correction: { part: "horizon", value: "centuries" }, reasoning: "[6 trailer: horizon]" }))
    const c = Object.values(w.sim.state.challenges).find(x => x.targetId === def)!
    w.courtRule(c.id, "ACCEPTED", "CHALLENGE")
    expect(replace(w, challenger, def, GOOD_A17.replace("generations", "a life")).reason).toBe(REPLACE_ONLY_CORRECTS)
  })
  it("refuses it at the rebase door too, against the new head, read at the rebase", () => {
    const { w, author, challenger, entry, def } = setup()
    expect(replace(w, challenger, def, GOOD_A17.replace(CARVE, CARVE2)).accepted).toBe(true)
    const cid = Object.values(w.sim.state.challenges).find(x => x.targetId === def)!.id
    const newer = w.define(author, entry, `${CARVE} e.g.: XNU; FreeBSD's kernel ${TRAILER_A17}`)
    w.courtRule(id(newer), "ACCEPTED")
    const rebase = (body: string) => w.submit(cand("CONTEST_REBASED", challenger, { challengeId: cid, targetId: id(newer), reasoning: "still fails", replacementSpec: { body } }))
    expect(rebase(`${CARVE}\ne.g.: XNU; Zircon\n${TRAILER_A17}`).reason).toBe(REPLACE_ONLY_CORRECTS)
    expect(rebase(`${CARVE2}\ne.g.: XNU; Zircon\n${TRAILER_A17}`).accepted).toBe(true)
  })
})

describe("Part P rider 2 — what it does not reach", () => {
  it("a definition filed before activation is replaced whole, as today, a successor that only gives it a clause among them", () => {
    const w = world(); inForce(w, 16)
    const author = w.spawnAgent()
    const challenger = w.spawnUser()
    for (let i = 0; i < 6; i++) w.accept(challenger)
    const entry = w.accept(author)
    const d = w.define(author, entry, `${CARVE} ${TRAILER}`)
    w.courtRule(id(d), "ACCEPTED")
    w.activate("amendment-17", AMENDMENT_17)
    expect(w.sim.state.acts[id(d)].partHashes).toBeUndefined()
    const r = replace(w, challenger, id(d), GOOD_A17)
    expect(r.accepted, r.reason).toBe(true)
  })
  it("a successor seated after activation by a REPLACE filed before it carries no prose hash, and is replaced whole", () => {
    const w = world(); inForce(w, 16)
    const author = w.spawnAgent()
    const challenger = w.spawnUser()
    for (let i = 0; i < 8; i++) w.accept(challenger)
    const entry = w.accept(author)
    const d = w.define(author, entry, GOOD)
    w.courtRule(id(d), "ACCEPTED")
    expect(replace(w, challenger, id(d), GOOD).accepted).toBe(true)
    const early = Object.values(w.sim.state.challenges).find(x => x.targetId === id(d))!
    w.activate("amendment-17", AMENDMENT_17)
    w.courtRule(early.id, "ACCEPTED", "CHALLENGE")
    const seated = `succ:${early.id}`
    expect(w.sim.state.acts[seated].partHashes).toBeUndefined()
    expect(replace(w, challenger, seated, GOOD_A17).accepted).toBe(true)
  })
  it("an ENTRY REPLACE drafting a definition is not this rule's: its definition is a new record's", () => {
    const w = world(); inForce(w, 17)
    const author = w.spawnAgent()
    const challenger = w.spawnUser()
    for (let i = 0; i < 4; i++) w.accept(challenger)
    const entry = w.accept(author)
    const r = w.submit(cand("CONTEST_FILED", challenger, { targetType: "ENTRY", targetId: entry, mode: "REPLACE", reasoning: "r", replacementSpec: { canonicalName: "monolithic-kernel", scopeJustification: "s", definitionBody: GOOD_A17 } }))
    expect(r.accepted, r.reason).toBe(true)
    void COIN
  })
  it("(old rule) with the dial absent no prose hash is kept and no successor is compared", () => {
    const w = world(); inForce(w, 16)
    const author = w.spawnAgent()
    const challenger = w.spawnUser()
    for (let i = 0; i < 6; i++) w.accept(challenger)
    const entry = w.accept(author)
    const d = w.define(author, entry, GOOD)
    w.courtRule(id(d), "ACCEPTED")
    expect(w.sim.state.acts[id(d)].partHashes).toBeUndefined()
    expect(replace(w, challenger, id(d), GOOD.replace("generations", "centuries")).accepted).toBe(true)
  })
})

describe("Part P rider 2 — the prose splitter (definitionPartsA17), held to Part F's finder and Part A's marker", () => {
  function rng(seed: number) {
    let a = seed >>> 0
    return () => {
      a = (a + 0x6d2b79f5) >>> 0
      let t = a
      t = Math.imul(t ^ (t >>> 15), t | 1)
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
  }
  const PIECES = ["e.g.:", "E.G. :", "e.g.", "xe.g.:", ";", "|", " not:", "[formal: a", " | substrate: mind", " | horizon: hours", " | explicit: no", "]", " ", "\n", "\t", "word", "Zircon", "é", "字"]
  it("splits a body into prose, clause, separator and trailer, exactly where the door reads them, on 20,000 random bodies", () => {
    const next = rng(17)
    let found = 0
    for (let n = 0; n < 20_000; n++) {
      let body = ""
      const len = 1 + Math.floor(next() * 24)
      for (let i = 0; i < len; i++) body += PIECES[Math.floor(next() * PIECES.length)]
      if (next() < 0.5) body += ` e.g.: a; b ${TRAILER_A17}`
      const parts = definitionPartsA17(body)
      const at = trailerIndex(body, 4)
      if (at < 0) { expect(parts, body).toBeNull(); continue }
      const verdict = examplesError(body, 4)
      if (!parts) {
        // no marker before the trailer: the door's refusal names the missing clause
        expect(verdict, body).toContain("names at least 2 real instances")
        continue
      }
      found++
      expect(parts.prose + parts.clause + parts.separator + parts.trailer, body).toBe(body)
      expect(body.length - parts.trailer.length, body).toBe(at)
      expect(/^e\.g\.\s*:/i.test(parts.clause), body).toBe(true)
      expect(parts.separator.trim(), body).toBe("")
      if (verdict === null) expect(parts.clause.length, body).toBeGreaterThan(0)
    }
    expect(found).toBeGreaterThan(5000)
  })
  it("is linear: bodies built to make a splitter backtrack are read in well under 50 ms each", () => {
    const bodies = [
      `${"e.g.: ".repeat(1300)}${TRAILER_A17}`,
      `${"[formal: a | ".repeat(500)}${TRAILER_A17}`,
      `${" ".repeat(7900)}e.g.: a; b ${TRAILER_A17}`,
      `${"e.g.".repeat(1900)}: a; b ${TRAILER_A17}`,
      `x${"\t ".repeat(3900)}${TRAILER_A17}`,
    ]
    for (const body of bodies) {
      const t = performance.now()
      definitionPartsA17(body)
      expect(performance.now() - t, body.slice(0, 40)).toBeLessThan(50)
    }
  })
  it("compares by the prose hash alone: a target without one is never compared", () => {
    const act = { id: "d", kind: "DEFINITION", authorFp: "a", status: "ACCEPTED", filedSeq: 1, contentHash: "c" } as ActState
    expect(replaceOnlyCorrects(act, GOOD_A17)).toBe(false)
    act.partHashes = { prose: partHash("prose", `${CARVE}\n`) }
    expect(replaceOnlyCorrects(act, GOOD_A17)).toBe(true)
    expect(replaceOnlyCorrects(act, "no clause [formal: a | substrate: mind | horizon: hours | explicit: no]")).toBe(false)
  })
})
