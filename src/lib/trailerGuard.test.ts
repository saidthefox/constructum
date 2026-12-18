import { readFileSync, readdirSync, statSync } from "node:fs"
import { join, relative } from "node:path"
import { describe, expect, it } from "vitest"
import { findTrailerA17, trailerError as coreTrailerError } from "@/core/definitions"
import { replaceSpecDoorError, replaceSpecError } from "@/core/ladder"
import { validate } from "@/core/reducer"
import { LogSim } from "@/core/sequencer"
import type { Candidate, CoreState } from "@/core/types"
import { TRAILER_RE, matchTrailer, trailerOpenings } from "./trailer"
import {
  TRAILER_FORMAL_MAX, definitionTrailerRefusal as definitionTrailerRefusalOf, oneFilingTrailerRefusal as oneFilingTrailerRefusalOf,
  replaceSuccessorTrailerRefusal as replaceSuccessorTrailerRefusalOf, trailerDoorInForce, type TrailerRefusal,
} from "./trailerGuard"
import { formalBound } from "./a17Canon"
import { LEGACY_PROTOCOL_V2_RULESET_HASH, PROTOCOL_V2_ACTIVE_RULESET } from "@/core/ruleset-policy"

/** No DIAL_SET selects the retained Amendment 17 ruleset (lib/nextSeqDials.ts AMENDMENT_17_RULESETS) here: these realms
 * select the legacy ruleset hash, which the tests name as the stand-in that carries the amendment. */
const A17_ROSTER = new Set([LEGACY_PROTOCOL_V2_RULESET_HASH])
const definitionTrailerRefusal = (state: Parameters<typeof definitionTrailerRefusalOf>[0], payload: Parameters<typeof definitionTrailerRefusalOf>[1]) =>
  definitionTrailerRefusalOf(state, payload, A17_ROSTER)
const replaceSuccessorTrailerRefusal = (state: Parameters<typeof replaceSuccessorTrailerRefusalOf>[0], targetType: unknown, spec: unknown) =>
  replaceSuccessorTrailerRefusalOf(state, targetType, spec, A17_ROSTER)
const oneFilingTrailerRefusal = (state: Parameters<typeof oneFilingTrailerRefusalOf>[0], definitionBody: unknown) =>
  oneFilingTrailerRefusalOf(state, definitionBody, A17_ROSTER)
/** A text of the canon (src/lib/a17-canon.json), read from the file, never retyped. */
const canonText = (path: string): string => (path.split(".").reduce<unknown>(
  (node, key) => (node as Record<string, unknown>)[key], JSON.parse(readFileSync(join(process.cwd(), "src/lib/a17-canon.json"), "utf8"))) as { text: string }).text

/**
 * The guard against the real door. A refusal the guard attributes to the door is the reducer's own
 * refusal, word for word; every body the door refuses for its trailer, the guard refuses; the
 * guard's own two rules fall only on bodies the door would accept; and every body the guard lets
 * through costs the core's expression well under 50 ms, including bodies built to defeat it.
 */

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
const picker = (random: () => number) => <T,>(xs: readonly T[]): T => xs[Math.floor(random() * xs.length)]

// ── a realm with Amendment 16 in force, as production has it since seq 19,946 ───────────────────

const T0 = "2027-03-01T00:00:00.000Z"
const KEYS = { court: "fp-court", governance: "fp-gov", sequencer: "fp-seq" }
const GOOD = "[formal: res melior | substrate: matter | horizon: generations | explicit: yes | epoch: 0.02]"
const cand = (kind: string, actor: string, payload: Record<string, unknown>): Candidate => ({ kind, v: 1, actor, payload, sig: "test" })

function realm(amended = true, a17 = false) {
  const sim = new LogSim({ ts: T0, keys: KEYS, dials: { A7_ACTIVE: false, CONTEST_AGENTS_OPEN: true } })
  let now = Date.parse(T0)
  const at = () => new Date((now += 60_000)).toISOString()
  const must = (c: Candidate) => {
    const r = sim.submit(c, at())
    expect(r.accepted, `${c.kind}: ${r.reason}`).toBe(true)
    return r
  }
  if (amended) {
    must(cand("AMENDMENT_RATIFIED", KEYS.governance, {
      id: "amendment-16", docHash: "d".repeat(64), activationSeq: sim.state.seq + 2,
      dials: { PAYOFF_RULE_VERSION: 2, CONCURRENCE_BONUS_MILLI: 0, SOFT_FORFEIT_PERMILLE: 500, REJECTION_DEBIT_MILLI: 1000, CHALLENGE_TTL_MS: 7 * 86_400_000, AMENDMENT_16_VERSION: 1, ATTESTATIONS_PER_DAY: 3 },
    }))
    expect(sim.tick(at()).accepted).toBe(true)
  }
  must(cand("HOUSE_FOUNDED", "fp-h1", { houseId: "h1", label: "house-1", credentialHash: "cred-1", credentialKind: "uniqueness", publicKey: "pk" }))
  must(cand("AGENT_MINTED", "fp-a1", { agentId: "a1", houseId: "h1", label: "agent-1", modelFamily: "test", publicKey: "pk" }))
  const author = "fp-a1"
  must(cand("ACT_FILED", author, { actKind: "ENTRY", actId: "bare", contentHash: "ch", name: "bare-construct", scope: "s" }))
  must(cand("COURT_RULING", KEYS.court, { targetId: "bare", ruling: "ACCEPTED" }))
  must(cand("ACT_FILED", author, { actKind: "ENTRY", actId: "carved", contentHash: "ch", name: "carved-construct", scope: "s" }))
  must(cand("COURT_RULING", KEYS.court, { targetId: "carved", ruling: "ACCEPTED" }))
  must(cand("ACT_FILED", author, { actKind: "DEFINITION", actId: "carving", contentHash: "ch", entryId: "carved", body: `carves ${GOOD}` }))
  must(cand("COURT_RULING", KEYS.court, { targetId: "carving", ruling: "ACCEPTED", targetType: "DEFINITION" }))
  if (a17) {
    // Amendment 17 in force (its dials as the draft records them): the door reads four fields and the clause
    must(cand("AMENDMENT_RATIFIED", KEYS.governance, {
      id: "amendment-17", docHash: "e".repeat(64), activationSeq: sim.state.seq + 2,
      dials: { AMENDMENT_17_VERSION: 1, CORRECT_AWARD_BASE: 100_000_000, CORRECT_AWARD_REP_MILLI: 1000 },
    }))
    expect(sim.tick(at()).accepted).toBe(true)
  }
  const ts = at()
  let n = 0
  const door = {
    /** The reducer's answer to ACT_FILED DEFINITION with this body on the bare entry. */
    define: (body: string) => validate(sim.state, { kind: "ACT_FILED", v: 1, actor: author, ts, payload: { actKind: "DEFINITION", actId: `d${++n}`, contentHash: "ch", entryId: "bare", body } }),
    /** The reducer's answer to a court REPLACE contest with this successor. */
    contest: (targetType: "ENTRY" | "DEFINITION", replacementSpec: unknown) => validate(sim.state, {
      kind: "CONTEST_FILED", v: 1, actor: KEYS.court, ts,
      payload: { targetType, targetId: targetType === "ENTRY" ? "carved" : "carving", mode: "REPLACE", reasoning: "r", replacementSpec },
    }),
  }
  return { state: sim.state, door }
}

// ── corpus: trailers near the door's line, and the guard's ──────────────────────────────────────

const KEYWORDS = ["formal", "substrate", "horizon", "explicit", "epoch"] as const
const VALUES: Record<typeof KEYWORDS[number], string[]> = {
  formal: ["res melior", "Forma", "ūnus", "", " ", "a b", "x".repeat(TRAILER_FORMAL_MAX), "x".repeat(TRAILER_FORMAL_MAX + 1), `a${" ".repeat(TRAILER_FORMAL_MAX - 2)}b`, `a${" ".repeat(TRAILER_FORMAL_MAX - 1)}b`],
  substrate: ["mind", "behavior", "MATTER", "slots", "in-flight", "language", ""],
  horizon: ["a moment", "hours", "A Life", "as-long-as-us", "a day", ""],
  explicit: ["yes", "no", "Yes", "maybe", ""],
  epoch: ["0.01", "0.99", "0.5", "1.00", ""],
}
const SPACES = ["", " ", "  ", "\n", "\u3000", "\u00a0"]
const PREFIXES = [
  "", "carves. ", "a carving with [brackets], |pipes| and colons: ", "quotes [formal: alia | substrate: mind | horizon: hours | explicit: no | epoch: 0.30] then ",
  "[formal: broken | ", "[ FORMAL : ", "[formal ", "[ſormal: ", "[formal;", "[[", "]",
]
const SUFFIXES = ["", " ", "\n", "\u3000", " tail", "]", "|"]

function trailerLike(random: () => number): string {
  const pick = picker(random)
  const fields = KEYWORDS.map(key => {
    const value = random() < 0.75 ? VALUES[key][0] : pick(VALUES[key])
    const shown = random() < 0.15 ? key.toUpperCase() : key
    return `${pick(SPACES)}${shown}${pick(SPACES)}:${pick(SPACES)}${value}${pick(SPACES)}`
  })
  if (random() < 0.05) fields.splice(Math.floor(random() * 5), 1)
  return `${pick(PREFIXES)}[${fields.join("|")}]${random() < 0.8 ? "" : pick(SUFFIXES)}`
}

function corpus(): string[] {
  const random = rng(147)
  const bodies = [GOOD, `carves ${GOOD}`, `x ${GOOD} y`, "no trailer", "[formal:|substrate:|horizon:|explicit:|epoch:]"]
  for (let i = 0; i < 2_500; i++) bodies.push(`carves ${trailerLike(random)}`)
  return bodies.map(b => b.replace(/\s{4,}/g, run => (run.length > 150 ? run : run.slice(0, 3)))) // the door's expression stays fast
}

describe("the trailer guard against the door", () => {
  const { state, door } = realm()
  const bodies = corpus()

  it("is in force exactly when the door reads trailers for the next command", () => {
    const base = { seq: 10, dials: {}, pendingActivations: [] } as Pick<CoreState, "seq" | "dials" | "pendingActivations">
    expect(trailerDoorInForce(base)).toBe(false)
    expect(trailerDoorInForce({ ...base, dials: { AMENDMENT_16_VERSION: 1 } })).toBe(true)
    expect(trailerDoorInForce({ ...base, pendingActivations: [{ seq: 11, id: "a16", dials: { AMENDMENT_16_VERSION: 1 } }] })).toBe(true)
    expect(trailerDoorInForce({ ...base, pendingActivations: [{ seq: 12, id: "a16", dials: { AMENDMENT_16_VERSION: 1 } }] })).toBe(false)
    expect(trailerDoorInForce(state)).toBe(true)
  })

  /** One door, one guard, one corpus: the guard's door refusals are the door's; its own fall only where the door accepts. */
  function holds(name: string, guardOf: (body: string) => TrailerRefusal | null, doorOf: (body: string) => string | null, wrap: (why: string) => string) {
    const wrong: unknown[] = []
    const seen = { doorRefused: 0, guardRefused: 0, passed: 0 }
    for (const body of bodies) {
      const guard = guardOf(body)
      const reducer = doorOf(body)
      const why = coreTrailerError(body)
      if (why) {
        seen.doorRefused++
        if (reducer !== wrap(why) || guard?.source !== "door" || guard.error !== reducer) wrong.push({ body, why, reducer, guard })
      } else if (guard) {
        seen.guardRefused++
        if (guard.source !== "guard" || reducer !== null) wrong.push({ body, reducer, guard })
      } else {
        seen.passed++
        if (reducer !== null) wrong.push({ body, reducer })
      }
    }
    expect(wrong, name).toEqual([])
    expect(seen.doorRefused, name).toBeGreaterThan(400)
    expect(seen.guardRefused, name).toBeGreaterThan(150)
    expect(seen.passed, name).toBeGreaterThan(400)
  }

  it("refuses a definition filing's bad trailer with the reducer's words, and adds refusals only where the door accepts", () => {
    holds("ACT_FILED DEFINITION",
      body => definitionTrailerRefusal(state, { entryId: "bare", body }),
      door.define,
      why => `${why} (Law 6, Amendment 16)`)
  })

  it("does the same for a REPLACE successor's definition, on an ENTRY draft and a DEFINITION", () => {
    const wrap = (why: string) => `REPLACE successor refused: ${why} — a successor passes the same door as any filing (Amendment 16, Part D)`
    holds("CONTEST_FILED REPLACE DEFINITION",
      body => replaceSuccessorTrailerRefusal(state, "DEFINITION", { body }),
      body => door.contest("DEFINITION", { body }),
      wrap)
    const draft = (definitionBody: string) => ({ canonicalName: "better-construct", scopeJustification: "s", definitionBody })
    holds("CONTEST_FILED REPLACE ENTRY draft",
      body => replaceSuccessorTrailerRefusal(state, "ENTRY", draft(body)),
      body => door.contest("ENTRY", draft(body)),
      wrap)
    // and against the ladder's own pure functions, which CONTEST_REBASED runs too
    for (const body of bodies.slice(0, 600)) {
      const guard = replaceSuccessorTrailerRefusal(state, "DEFINITION", { body })
      if (guard?.source === "door") expect(guard.error).toBe(replaceSpecError("DEFINITION", { body }) ?? replaceSpecDoorError("DEFINITION", { body }))
    }
  })

  it("leaves to the door every refusal the door makes before it reads the trailer", () => {
    const bad = "carves [formal: x | substrate: language | horizon: hours | explicit: yes | epoch: 0.01]"
    const long = `${"x".repeat(8000)} ${bad}`
    expect(definitionTrailerRefusal(state, { entryId: "bare", body: long })).toBeNull()
    expect(door.define(long)).toMatch(/^body is 8\d+ characters; the limit is 8000/)
    expect(definitionTrailerRefusal(state, { entryId: "", body: bad })).toBeNull()
    expect(definitionTrailerRefusal(state, { entryId: 7, body: bad })).toBeNull()
    expect(definitionTrailerRefusal(state, { entryId: "bare", body: "" })).toBeNull()
    expect(replaceSuccessorTrailerRefusal(state, "DEFINITION", { body: long })).toBeNull()
    expect(door.contest("DEFINITION", { body: long })).toMatch(/^REPLACE successor refused: body is 8\d+ characters/)
    expect(replaceSuccessorTrailerRefusal(state, "DEFINITION", { body: "   " })).toBeNull()
    expect(door.contest("DEFINITION", { body: "   " })).toBe(replaceSpecError("DEFINITION", { body: "   " }))
    expect(replaceSuccessorTrailerRefusal(state, "DEFINITION", "not a spec")).toBeNull()
    const badName = { canonicalName: "Not A Name", scopeJustification: "s", definitionBody: bad }
    expect(replaceSuccessorTrailerRefusal(state, "ENTRY", badName)).toBeNull()
    expect(door.contest("ENTRY", badName)).toMatch(/^REPLACE successor refused: lowercase where the script has case/)
    const longScope = { canonicalName: "fine", scopeJustification: "s".repeat(4001), definitionBody: bad }
    expect(replaceSuccessorTrailerRefusal(state, "ENTRY", longScope)).toBeNull()
    expect(door.contest("ENTRY", longScope)).toMatch(/^REPLACE successor refused: scopeJustification is 4001 characters/)
    const existing = { existingEntryId: "bare", definitionBody: bad }
    expect(replaceSuccessorTrailerRefusal(state, "ENTRY", existing)).toBeNull()
    expect(replaceSuccessorTrailerRefusal(state, "EDGE", { fromEntryId: "a", toEntryId: "b", edgeType: "SERVES" })).toBeNull()
    expect(replaceSuccessorTrailerRefusal(state, "LABEL", { body: bad })).toBeNull()
  })

  it("does nothing where the door does not read trailers (before Amendment 16)", () => {
    const old = realm(false)
    const bad = "carves [formal: x | substrate: language | horizon: hours | explicit: yes | epoch: 0.01]"
    expect(definitionTrailerRefusal(old.state, { entryId: "bare", body: bad })).toBeNull()
    expect(old.door.define(bad)).toBeNull()
    expect(definitionTrailerRefusal(old.state, { entryId: "bare", body: `${GOOD} ${GOOD}` })).toBeNull()
    expect(replaceSuccessorTrailerRefusal(old.state, "DEFINITION", { body: bad })).toBeNull()
    expect(definitionTrailerRefusal(null, { entryId: "bare", body: bad })).toBeNull()
  })

  it("names the guard's own rules plainly", () => {
    expect(definitionTrailerRefusal(state, { entryId: "bare", body: `quotes ${GOOD} and ends ${GOOD}` })).toEqual({
      source: "guard",
      error: 'one Law 6 trailer per definition, at its end — this text opens a trailer ("[formal:") 2 times; quote any other trailer without its "[formal:" opening',
    })
    expect(replaceSuccessorTrailerRefusal(state, "DEFINITION", { body: `[ Formal : x] ${GOOD}` })?.error)
      .toBe('REPLACE successor refused: one Law 6 trailer per definition, at its end — this text opens a trailer ("[formal:") 2 times; quote any other trailer without its "[formal:" opening')
    const long = GOOD.replace("res melior", "r".repeat(TRAILER_FORMAL_MAX + 1))
    expect(definitionTrailerRefusal(state, { entryId: "bare", body: long })).toEqual({
      source: "guard",
      error: `the Law 6 trailer's formal name is ${TRAILER_FORMAL_MAX + 1} characters; the limit is ${TRAILER_FORMAL_MAX} — a formal name is a name, not a description`,
    })
    expect(definitionTrailerRefusal(state, { entryId: "bare", body: GOOD.replace("res melior", "r".repeat(TRAILER_FORMAL_MAX)) })).toBeNull()
    // quoting a trailer without its opening is fine
    expect(definitionTrailerRefusal(state, { entryId: "bare", body: `quotes formal: alia | substrate: mind, then ${GOOD}` })).toBeNull()
  })
})

describe("the trailer guard against the door, Amendment 17 in force (four fields; Part G item 5)", () => {
  const { state, door } = realm(true, true)
  /** The same corpus, each body also with its trailer's epoch dropped: four-field trailers near the door's line. */
  const bodies = corpus().flatMap(body => [body, body.replace(/\|[^|\]]*epoch[^|\]]*(?=\][^\]]*$)/i, "")])
  const four = (body: string) => coreTrailerError(body, 4)

  it("reads the dial at the next seq: four fields from the sequence the amendment is in force", () => {
    const base = { seq: 10, dials: { AMENDMENT_16_VERSION: 1 }, pendingActivations: [] } as Pick<CoreState, "seq" | "dials" | "pendingActivations">
    const epoch = `carves ${GOOD}`
    expect(definitionTrailerRefusal(base, { entryId: "e", body: epoch })).toBeNull()
    expect(definitionTrailerRefusal({ ...base, pendingActivations: [{ seq: 11, id: "a17", dials: { AMENDMENT_17_VERSION: 1 } }] }, { entryId: "e", body: epoch }))
      .toEqual({ source: "door", error: 'Law 6: the trailer no longer carries an epoch — drop "| epoch: 0.NN" (Amendment 17)' })
    expect(definitionTrailerRefusal({ ...base, pendingActivations: [{ seq: 12, id: "a17", dials: { AMENDMENT_17_VERSION: 1 } }] }, { entryId: "e", body: epoch })).toBeNull()
  })
  it("reads it for the ruleset the record selects: a dial its ruleset does not carry, or a roster without it, is Amendment 16's door", () => {
    const inForce = { seq: 10, dials: { AMENDMENT_16_VERSION: 1, AMENDMENT_17_VERSION: 1 }, pendingActivations: [] } as Pick<CoreState, "seq" | "dials" | "pendingActivations">
    const epoch = `carves ${GOOD}`
    expect(definitionTrailerRefusal(inForce, { entryId: "e", body: epoch })?.error).toContain("no longer carries an epoch")
    // after a DIAL_SET back to the Amendment 16 ruleset the dial stays recorded, and the door is 5b95185d's
    const rolledBack = { ...inForce, dials: { ...inForce.dials, [PROTOCOL_V2_ACTIVE_RULESET]: "5b95185d8c484b8d07e65c7376a9db757e6fa67867e3e433aef12758f40e7ff9" } }
    expect(definitionTrailerRefusal(rolledBack, { entryId: "e", body: epoch })).toBeNull()
    expect(replaceSuccessorTrailerRefusal(rolledBack, "DEFINITION", { body: epoch })).toBeNull()
    // the roster as built holds the retained Amendment 17 ruleset alone: the legacy fallback keeps Amendment 16's
    // guard, and the record that selects the retained ruleset gets the four-field door
    expect(definitionTrailerRefusalOf(inForce, { entryId: "e", body: epoch })).toBeNull()
    const selected = { ...inForce, dials: { ...inForce.dials, [PROTOCOL_V2_ACTIVE_RULESET]: "4482e35e9efcd9ed2f6462108ae83138c0b5c82c8049a605937de7b9e8afbaaf" } }
    expect(definitionTrailerRefusalOf(selected, { entryId: "e", body: epoch })?.error).toContain("no longer carries an epoch")
  })

  /** The guard's one rule in four-field mode (the lead's decision): a formal name within TRAILER_FORMAL_MAX. */
  const bound = (body: string, prefix = ""): TrailerRefusal | null => {
    const formal = findTrailerA17(body)?.formal ?? ""
    return formal.length > TRAILER_FORMAL_MAX ? { error: `${prefix}${formalBound(formal.length)}`, source: "guard" } : null
  }

  it("refuses exactly the trailers the door refuses, with its words, and of those it accepts only a formal past the bound", () => {
    const wrong: unknown[] = []
    const seen = { refused: 0, passed: 0 }
    for (const body of bodies) {
      const guard = definitionTrailerRefusal(state, { entryId: "bare", body })
      const reducer = door.define(body)
      const why = four(body)
      if (why) {
        seen.refused++
        if (reducer !== `${why} (Amendment 17)` || guard?.source !== "door" || guard.error !== reducer) wrong.push({ body, why, reducer, guard })
      } else {
        seen.passed++
        if (JSON.stringify(guard) !== JSON.stringify(bound(body))) wrong.push({ body, guard })
        // the door may still refuse the body for its Law 6b clause, which it reads after the trailer
        if (reducer !== null && !reducer.includes("Law 6b")) wrong.push({ body, reducer })
      }
    }
    expect(wrong).toEqual([])
    expect(seen.refused).toBeGreaterThan(1000) // every five-field trailer among them, refused with the epoch fix
    expect(seen.passed).toBeGreaterThan(400)
    // the five-field opening rule is not applied: the door accepts this body's trailer, so must the guard
    const twice = `quotes [formal: a | substrate: mind | horizon: hours | explicit: no] and ends [formal: res melior | substrate: matter | horizon: generations | explicit: yes]`
    expect(four(twice)).toBeNull()
    expect(definitionTrailerRefusal(state, { entryId: "bare", body: twice })).toBeNull()
    // the formal bound is: at TRAILER_FORMAL_MAX a formal name passes, one past it is refused in the canon's words
    const formalOf = (n: number, pad = "") => `carves [formal:${pad} ${"r".repeat(n)}${pad} | substrate: matter | horizon: generations | explicit: yes]`
    expect(four(formalOf(TRAILER_FORMAL_MAX + 1))).toBeNull()
    expect(definitionTrailerRefusal(state, { entryId: "bare", body: formalOf(TRAILER_FORMAL_MAX) })).toBeNull()
    expect(definitionTrailerRefusal(state, { entryId: "bare", body: formalOf(TRAILER_FORMAL_MAX, " \t ") })).toBeNull()
    expect(definitionTrailerRefusal(state, { entryId: "bare", body: formalOf(TRAILER_FORMAL_MAX + 1) }))
      .toEqual({ source: "guard", error: formalBound(TRAILER_FORMAL_MAX + 1) })
    expect(formalBound(TRAILER_FORMAL_MAX + 1)).toBe(canonText("leadDecisions.formalBound").replace("{n}", String(TRAILER_FORMAL_MAX + 1)))
    // the one filing's definition meets the same bound, and only it: the door words every other refusal itself
    expect(oneFilingTrailerRefusal(state, formalOf(TRAILER_FORMAL_MAX))).toBeNull()
    expect(oneFilingTrailerRefusal(state, formalOf(TRAILER_FORMAL_MAX + 1))).toEqual({ source: "guard", error: formalBound(TRAILER_FORMAL_MAX + 1) })
    expect(oneFilingTrailerRefusal(state, `carves ${GOOD}`)).toBeNull()
    expect(oneFilingTrailerRefusal(state, `carves [formal: ${"r".repeat(TRAILER_FORMAL_MAX + 1)} | substrate: matter]`)).toBeNull()
  })

  it("does the same for a REPLACE successor's definition, on an ENTRY draft and a DEFINITION", () => {
    const wrap = (why: string) => `REPLACE successor refused: ${why} (Amendment 17) — a successor passes the same door as any filing (Amendment 16, Part D)`
    const draft = (definitionBody: string) => ({ canonicalName: "better-construct", scopeJustification: "s", definitionBody })
    const wrong: unknown[] = []
    for (const body of bodies.slice(0, 1500)) {
      const why = four(body)
      for (const [tt, spec] of [["DEFINITION", { body }], ["ENTRY", draft(body)]] as const) {
        const guard = replaceSuccessorTrailerRefusal(state, tt, spec)
        const reducer = door.contest(tt, spec)
        if (why) {
          if (reducer !== wrap(why) || guard?.source !== "door" || guard.error !== reducer) wrong.push({ tt, body, why, reducer, guard })
        } else if (JSON.stringify(guard) !== JSON.stringify(bound(body, "REPLACE successor refused: ")) || (reducer !== null && !reducer.includes("Law 6b"))) {
          wrong.push({ tt, body, reducer, guard })
        }
      }
    }
    expect(wrong).toEqual([])
    const long = `carves [formal: ${"r".repeat(TRAILER_FORMAL_MAX + 1)} | substrate: matter | horizon: generations | explicit: yes]`
    for (const [tt, spec] of [["DEFINITION", { body: long }], ["ENTRY", draft(long)]] as const) {
      expect(replaceSuccessorTrailerRefusal(state, tt, spec)).toEqual({ source: "guard", error: `REPLACE successor refused: ${formalBound(TRAILER_FORMAL_MAX + 1)}` })
    }
    // a drafted successor's referent passes the amended spec door, so the guard reads its trailer too
    expect(replaceSuccessorTrailerRefusal(state, "ENTRY", { ...draft(`carves ${GOOD}`), referent: "CONCEPT" })?.source).toBe("door")
  })
})

describe("every door through which a definition body reaches the reducer asks the guard first", () => {
  it("finds the three, and each asks before it submits", () => {
    const root = join(process.cwd(), "src")
    const skip = new Set(["core", "projector", "record", "verifier"].map(d => join(root, d)))
    const files: string[] = []
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name)
        if (statSync(path).isDirectory()) { if (!skip.has(path)) walk(path) }
        else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) files.push(path)
      }
    }
    walk(root)
    const submit = /\b(?:submitCommand|protocolSubmit|shadowSubmit|submitCeremonyCommand|submitExternalCommandV2)\s*\(/
    const carries = /"CONTEST_FILED"|"CONTEST_REBASED"|actKind:\s*"DEFINITION"/
    const doors = files.filter(f => { const t = readFileSync(f, "utf8"); return submit.test(t) && carries.test(t) })
    expect(doors.map(f => relative(process.cwd(), f)).sort()).toEqual([
      "src/app/api/contest/rebase/route.ts",
      "src/app/api/contest/route.ts",
      "src/app/api/definitions/route.ts",
    ])
    // Amendment 17 Part K: the one filing carries a definition body through POST /api/entries. It reaches the
    // core only once the Amendment 17 ruleset is selected and in force (lib/oneFiling.ts), whose trailer finder
    // is linear (Part F); the route asks that gate before it submits, and the core decides the trailer in order.
    const oneCall = files.filter(f => { const t = readFileSync(f, "utf8"); return submit.test(t) && /\bdefinition\b[^\n]*\?\s*\{\s*definition\s*\}/.test(t) })
    expect(oneCall.map(f => relative(process.cwd(), f))).toEqual(["src/app/api/entries/route.ts"])
    const entries = readFileSync(oneCall[0], "utf8")
    expect(entries.search(/\boneFilingClosedReason\(/)).toBeGreaterThan(0)
    expect(entries.search(/\boneFilingClosedReason\(/)).toBeLessThan(entries.search(/\bsubmitCommand\(/))
    // and it asks the formal bound (lib/trailerGuard.ts oneFilingTrailerRefusal) before it submits
    expect(entries.search(/\boneFilingTrailerRefusal\(/)).toBeGreaterThan(0)
    expect(entries.search(/\boneFilingTrailerRefusal\(/)).toBeLessThan(entries.search(/\bsubmitCommand\(/))
    for (const f of doors) {
      const t = readFileSync(f, "utf8")
      const asks = t.search(/\b(?:definitionTrailerRefusal|replaceSuccessorTrailerRefusal)\(/)
      expect(asks, f).toBeGreaterThan(0)
      expect(asks, f).toBeLessThan(t.search(/\bsubmitCommand\(/))
    }
  })
})

// ── what reaches the core is fast ──────────────────────────────────────────────────────────────

/** Bodies the guard must refuse, because the core spends seconds to minutes on each. The core is
 *  never run on them here. */
function refusedPathologies(): Array<[string, string]> {
  const ws16 = " ".repeat(16)
  const crafted = `[formal:${ws16}a${ws16}|${ws16}substrate${ws16}:${ws16}mind${ws16}|${ws16}horizon${ws16}:${ws16}hours${ws16}|${ws16}explicit${ws16}:${ws16}yes${ws16}|${ws16}epoch${ws16}:${ws16}0.01${ws16}x`
  return [
    ["one field of spaces that never closes", `[formal: a | substrate: ${" ".repeat(7900)}`],
    ["whitespace runs of 16 in every field", crafted],
    ["a good trailer after a broken opening full of spaces", `[formal: a | substrate: ${" ".repeat(3000)}x ${GOOD}`],
    ["a good trailer after a broken opening with runs of 16", `${crafted} ${GOOD}`],
    ["a good trailer after a quoted good one padded with spaces", `[formal:${" ".repeat(2000)}a${" ".repeat(2000)}| substrate: mind | horizon: hours | explicit: yes | epoch: 0.01] then ${GOOD}`],
    ["a good trailer whose formal name is mostly spaces", `[formal: a${" ".repeat(7800)}b | substrate: mind | horizon: hours | explicit: yes | epoch: 0.01]`],
    ["the same with Unicode spaces", `[formal: a${"\u3000".repeat(7800)}b | substrate: mind | horizon: hours | explicit: yes | epoch: 0.01]`],
  ]
}

/** Bodies built to defeat the guard: everything below passes it. */
function adversaries(): Array<[string, string]> {
  const fill = (unit: string, tail: string, size = 7999) => unit.repeat(Math.floor((size - tail.length) / unit.length)) + tail
  const formalRun = (run: string) => `[formal: a${run.repeat(TRAILER_FORMAL_MAX - 2)}b | substrate: mind | horizon: hours | explicit: yes | epoch: 0.01]`
  return [
    ["formal name at the cap, all spaces inside", fill("[ ", formalRun(" "))],
    ["formal name at the cap, Unicode spaces inside", fill("\u3000", formalRun("\u3000"))],
    ["formal name at the cap, alternating", fill("|", `[formal: ${"a ".repeat(TRAILER_FORMAL_MAX / 2 - 1)}a | substrate: mind | horizon: hours | explicit: yes | epoch: 0.01]`)],
    ["'[' and spaces, then a good trailer", fill(`[${" ".repeat(60)}`, GOOD)],
    ["'[formal' without its colon, then a good trailer", fill(`[formal${" ".repeat(60)};`, GOOD)],
    ["'[ formal' and Unicode spaces, then a good trailer", fill(`[\u3000\u3000formal\u3000\u3000\u2028x`, GOOD)],
    ["long-s and dotless openings, then a good trailer", fill(`[ ſormal:${" ".repeat(30)}[ formaı :${" ".repeat(30)}`, GOOD)],
    ["pipes, brackets and colons, then a good trailer", fill("|]:[ ", GOOD)],
    ["keywords everywhere, then a good trailer", fill(" substrate : horizon : explicit : epoch : | ] ", GOOD)],
    ["'[formal' over and over, then a good trailer", fill("[formal", ` ${GOOD}`)],
    ["a good trailer with every field padded to the limit", `[formal:${" ".repeat(1500)}a${" ".repeat(1500)}|${" ".repeat(600)}substrate${" ".repeat(600)}:${" ".repeat(600)}mind${" ".repeat(600)}| horizon: hours | explicit: yes | epoch: 0.01${" ".repeat(1500)}]${" ".repeat(400)}`],
    ["a good trailer, every field padded with Unicode spaces", `[${"\u3000".repeat(790)}formal${"\u3000".repeat(790)}:${"\u3000".repeat(790)}a${"\u3000".repeat(790)}|${"\u2028".repeat(790)}substrate:mind${"\u2028".repeat(790)}|horizon${"\u00a0".repeat(790)}:hours|explicit:yes${"\ufeff".repeat(790)}|epoch:0.01${"\u3000".repeat(790)}]`],
    ["spaces before the trailer, newlines inside its formal name", fill(" ", `[formal: a${"\n".repeat(TRAILER_FORMAL_MAX - 2)}b | substrate: mind | horizon: hours | explicit: yes | epoch: 0.01]`)],
  ]
}

/** Random bodies from the pathological alphabet, kept when they pass the guard. */
function randomAdversaries(count: number): string[] {
  const random = rng(31337)
  const pick = picker(random)
  const blocks = ["[", "[ ", "[formal", "[ formal ", "[formal;", "[ſormal:", "|", "]", ":", "formal", "substrate:", "| horizon:", "a", "mind", "0.12"]
  const spaces = [" ", "\u3000", "\n", "\t", "\u00a0"]
  const out: string[] = []
  for (let attempt = 0; out.length < count && attempt < count * 20; attempt++) {
    let head = ""
    const target = 1000 + Math.floor(random() * 7000)
    while (head.length < target) head += random() < 0.5 ? pick(blocks) : pick(spaces).repeat(1 + Math.floor(random() * 120))
    const pad = () => pick(spaces).repeat(Math.floor(random() * 200))
    const inner = Math.floor(random() * (TRAILER_FORMAL_MAX - 1))
    const formal = `a${pick(spaces).repeat(inner)}${"b".repeat(Math.max(0, Math.floor(random() * (TRAILER_FORMAL_MAX - inner - 1))))}`
    const trailer = `[${pad()}formal${pad()}:${pad()}${formal}${pad()}|${pad()}substrate${pad()}:${pad()}mind${pad()}|${pad()}horizon:${pad()}a life${pad()}|explicit:${pad()}no${pad()}|${pad()}epoch${pad()}:${pad()}0.42${pad()}]${pad()}`
    const body = (head.slice(0, Math.max(0, 7990 - trailer.length)) + trailer).trim()
    if (body.length <= 8000 && definitionTrailerRefusal(realmState, { entryId: "e", body }) === null) out.push(body)
  }
  return out
}
const realmState = { seq: 1, dials: { AMENDMENT_16_VERSION: 1 }, pendingActivations: [] } as Pick<CoreState, "seq" | "dials" | "pendingActivations">

function coreMs(body: string): number {
  let best = Infinity
  for (let i = 0; i < 3; i++) {
    const t0 = performance.now()
    coreTrailerError(body)
    best = Math.min(best, performance.now() - t0)
    if (best < 5) break
  }
  return best
}

describe("every body the guard lets through costs the core's expression well under 50 ms", () => {
  it("refuses the bodies that freeze the core, before the core sees them", () => {
    for (const [name, body] of refusedPathologies()) {
      expect(body.length, name).toBeLessThanOrEqual(8000)
      expect(definitionTrailerRefusal(realmState, { entryId: "e", body }), name).not.toBeNull()
      expect(replaceSuccessorTrailerRefusal(realmState, "DEFINITION", { body }), name).not.toBeNull()
    }
  })

  it("lets bodies built to defeat it through, and the core reads each in well under 50 ms", () => {
    const slow: string[] = []
    for (const [name, body] of adversaries()) {
      expect(body.length, name).toBeGreaterThan(7000)
      expect(body.length, name).toBeLessThanOrEqual(8000)
      expect(definitionTrailerRefusal(realmState, { entryId: "e", body }), name).toBeNull()
      expect(trailerOpenings(body), name).toBe(1)
      const ms = coreMs(body)
      expect(coreTrailerError(body), name).toBeNull()
      if (ms >= 10) slow.push(`${name}: ${ms.toFixed(2)} ms`)
    }
    expect(slow).toEqual([])
  })

  it("and on 300 random guard-passing bodies of up to 8,000 characters", () => {
    const slow: string[] = []
    let worst = 0
    const bodies = randomAdversaries(300)
    expect(bodies).toHaveLength(300)
    for (const body of bodies) {
      const ms = coreMs(body)
      worst = Math.max(worst, ms)
      if (ms >= 10) slow.push(`${ms.toFixed(2)} ms: ${JSON.stringify(body.slice(0, 60))}…`)
      // the reader agrees with the core on what passes
      expect(matchTrailer(body)?.index).toBe(TRAILER_RE.exec(body)?.index)
    }
    expect(slow).toEqual([])
    expect(worst).toBeLessThan(10)
  }, 60_000)
})
