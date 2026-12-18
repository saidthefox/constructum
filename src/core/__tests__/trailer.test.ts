import { describe, it, expect } from "vitest"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { examplesError, findTrailer, findTrailerA17, trailerError, trailerIndex, type Trailer, type TrailerA17 } from "../definitions"
import { replaceSpecDoorError } from "../ladder"
import { LIMITS } from "../limits"
// The door in force (Amendment 16, retained and selected in production): the expression's own verdicts.
import { trailerError as trailerErrorA16 } from "../../../rulesets/5b95185d8c484b8d07e65c7376a9db757e6fa67867e3e433aef12758f40e7ff9/src/core/definitions"

/**
 * The Law 6 trailer without backtracking. Amendment 16 Part G found the trailer with one regular expression,
 * and the expression backtracks super-linearly on a body that does not match ("[formal: a | substrate: "
 * and 1,500 spaces: 3.7 s on the app's one event loop). `findTrailer` must decide exactly what the
 * expression decided — match or none, the same index, the same five fields — so the door's verdicts, and
 * the body examplesError splits at the trailer, are unchanged. The expression is the oracle here.
 */
const A16_SOURCE = "rulesets/5b95185d8c484b8d07e65c7376a9db757e6fa67867e3e433aef12758f40e7ff9/src/core/definitions.ts"
const ORACLE = /\[\s*formal\s*:\s*([^|\]]*?)\s*\|\s*substrate\s*:\s*([^|\]]*?)\s*\|\s*horizon\s*:\s*([^|\]]*?)\s*\|\s*explicit\s*:\s*([^|\]]*?)\s*\|\s*epoch\s*:\s*([^|\]]*?)\s*\]\s*$/i

function oracle(body: string): Trailer | null {
  const m = ORACLE.exec(body)
  return m && { index: m.index, formal: m[1], substrate: m[2], horizon: m[3], explicit: m[4], epoch: m[5] }
}
/** Amendment 17's trailer (Part G item 5): the same expression with its epoch field removed, nothing else. */
const ORACLE_A17 = new RegExp(ORACLE.source.replace("\\s*\\|\\s*epoch\\s*:\\s*([^|\\]]*?)", ""), "i")
function oracleA17(body: string): TrailerA17 | null {
  const m = ORACLE_A17.exec(body)
  return m && { index: m.index, formal: m[1], substrate: m[2], horizon: m[3], explicit: m[4] }
}
const show = (body: string) => JSON.stringify(body)
function same(body: string) {
  expect(findTrailer(body), show(body)).toEqual(oracle(body))
  expect(trailerError(body), show(body)).toBe(trailerErrorA16(body))
}

const FIELDS = ["formal", "substrate", "horizon", "explicit", "epoch"] as const
const TRAILER = "[formal: res melior | substrate: matter | horizon: generations | explicit: yes | epoch: 0.02]"
/** JavaScript's \s, and characters that look like whitespace but are not \s. */
const SPACES = [" ", "\t", "\n", "\v", "\f", "\r", " ", " ", " ", " ", " ", " ", " ", " ", " ", "　", "﻿"]
const NOT_SPACES = ["\u0085", "᠎", "​", "⁠"]

describe("the oracle is the expression in force", () => {
  it("is the Amendment 16 door's TRAILER, character for character", () => {
    const source = readFileSync(join(__dirname, "..", "..", "..", A16_SOURCE), "utf8")
    expect(source).toContain(`const TRAILER = ${ORACLE.toString()}\n`)
  })
  it("Amendment 17's oracle is that expression with exactly its epoch field taken out", () => {
    expect(ORACLE_A17.toString()).toBe(
      "/\\[\\s*formal\\s*:\\s*([^|\\]]*?)\\s*\\|\\s*substrate\\s*:\\s*([^|\\]]*?)\\s*\\|\\s*horizon\\s*:\\s*([^|\\]]*?)\\s*\\|\\s*explicit\\s*:\\s*([^|\\]]*?)\\s*\\]\\s*$/i")
  })
})

describe("findTrailer — targeted cases, against the expression", () => {
  const cases: Array<[string, string, Trailer | null]> = [
    ["a plain trailer", `carves ${TRAILER}`,
      { index: 7, formal: "res melior", substrate: "matter", horizon: "generations", explicit: "yes", epoch: "0.02" }],
    ["no space anywhere, any case", "x[FORMAL:a|SubStrate:b|horizon:c|EXPLICIT:d|Epoch:e]",
      { index: 1, formal: "a", substrate: "b", horizon: "c", explicit: "d", epoch: "e" }],
    ["every field empty", "[formal:|substrate:|horizon:|explicit:|epoch:]",
      { index: 0, formal: "", substrate: "", horizon: "", explicit: "", epoch: "" }],
    ["whitespace-only fields capture nothing", "[formal: \t |substrate:　|horizon:\n\n|explicit:﻿|epoch: ]",
      { index: 0, formal: "", substrate: "", horizon: "", explicit: "", epoch: "" }],
    ["whitespace inside a field is kept, around it trimmed", "[ formal :  res   melior  |substrate : a life|horizon:x|explicit:y|epoch:z ]\n\t ",
      { index: 0, formal: "res   melior", substrate: "a life", horizon: "x", explicit: "y", epoch: "z" }],
    ["a colon and a [ inside a field", "[formal: a:b [c|substrate: [|horizon: :|explicit: y|epoch: 0.12]",
      { index: 0, formal: "a:b [c", substrate: "[", horizon: ":", explicit: "y", epoch: "0.12" }],
    ["two [ in a row: the second opens it", "[[formal: a|substrate: b|horizon: c|explicit: d|epoch: e]",
      { index: 1, formal: "a", substrate: "b", horizon: "c", explicit: "d", epoch: "e" }],
    ["the leftmost [ that opens wins, and the later one is formal's text", "[formal: [formal: a|substrate: b|horizon: c|explicit: d|epoch: e]",
      { index: 0, formal: "[formal: a", substrate: "b", horizon: "c", explicit: "d", epoch: "e" }],
    ["a [ that does not open, then one that does", "[x [ formal: a|substrate: b|horizon: c|explicit: d|epoch: e]",
      { index: 3, formal: "a", substrate: "b", horizon: "c", explicit: "d", epoch: "e" }],
    ["a valid trailer after a broken one", `[formal: a | substrate: b] ${TRAILER}`,
      { index: 27, formal: "res melior", substrate: "matter", horizon: "generations", explicit: "yes", epoch: "0.02" }],
    ["a valid trailer after a whole earlier trailer", `${TRAILER} ${TRAILER}`,
      { index: TRAILER.length + 1, formal: "res melior", substrate: "matter", horizon: "generations", explicit: "yes", epoch: "0.02" }],
    ["a valid trailer after a | in the text", `a | b ${TRAILER}`,
      { index: 6, formal: "res melior", substrate: "matter", horizon: "generations", explicit: "yes", epoch: "0.02" }],
    ["trailing Unicode whitespace", `${TRAILER} 　﻿ `,
      { index: 0, formal: "res melior", substrate: "matter", horizon: "generations", explicit: "yes", epoch: "0.02" }],
    ["a broken trailer after a valid one", `${TRAILER} [formal: a`, null],
    ["text after the final ]", `${TRAILER} and then more words`, null],
    ["a NEL after the final ] (not \\s)", `${TRAILER}\u0085`, null],
    ["a zero-width space after the final ] (not \\s)", `${TRAILER}​`, null],
    ["a doubled ]", `${TRAILER}]`, null],
    ["four fields", "[formal: a | substrate: b | horizon: c | explicit: d]", null],
    ["six fields", "[formal: a | substrate: b | horizon: c | explicit: d | epoch: e | extra: f]", null],
    ["six fields, the extra first", "[formal: a | formal: b | substrate: c | horizon: d | explicit: e | epoch: f]", null],
    ["fields out of order", "[formal: a | horizon: c | substrate: b | explicit: d | epoch: e]", null],
    ["a ] inside a field", "[formal: a] | substrate: b | horizon: c | explicit: d | epoch: e]", null],
    ["a | inside the last field", "[formal: a | substrate: b | horizon: c | explicit: d | epoch: e | f]", null],
    ["a space inside a field name", "[for mal: a | substrate: b | horizon: c | explicit: d | epoch: e]", null],
    ["a missing colon", "[formal a | substrate: b | horizon: c | explicit: d | epoch: e]", null],
    ["long s for s (non-unicode /i does not fold it)", "[formal: a | ſubstrate: b | horizon: c | explicit: d | epoch: e]", null],
    ["dotless i for i", "[formal: a | substrate: b | horızon: c | explicit: d | epoch: e]", null],
    ["dotted capital I for I", "[formal: a | substrate: b | HORİZON: c | explicit: d | epoch: e]", null],
    ["fullwidth letters", "[ｆormal: a | substrate: b | horizon: c | explicit: d | epoch: e]", null],
    ["an astral character and a lone surrogate in a field", "[formal: 𝔣 \ud800 | substrate: b | horizon: c | explicit: d | epoch: e]",
      { index: 0, formal: "𝔣 \ud800", substrate: "b", horizon: "c", explicit: "d", epoch: "e" }],
    ["empty", "", null],
    ["only whitespace", " \n ", null],
    ["brackets alone", "[]", null],
    ["a lone ]", "]", null],
  ]
  for (const [why, body, expected] of cases) {
    it(why, () => {
      expect(oracle(body), "the expression's own verdict").toEqual(expected)
      same(body)
      // the same body, and the same body with its epoch field taken out, read as Amendment 17's four fields
      const four = body.replace(/\|\s*epoch\s*:[^|\]]*(?=\][^\]]*$)/i, "")
      for (const b of [body, four]) {
        expect(findTrailerA17(b), `A17 ${show(b)}`).toEqual(oracleA17(b))
        expect(trailerIndex(b, 4), `A17 ${show(b)}`).toBe(oracleA17(b)?.index ?? -1)
        expect(trailerIndex(b, 5), show(b)).toBe(oracle(b)?.index ?? -1)
      }
      if (expected) expect(findTrailerA17(four), `A17 ${show(four)}`).toEqual({ index: expected.index, formal: expected.formal, substrate: expected.substrate, horizon: expected.horizon, explicit: expected.explicit })
    })
  }
  it("a five-field trailer is never a four-field one, nor a four-field trailer a five-field one", () => {
    for (const [, body] of cases) {
      if (findTrailer(body)) expect(findTrailerA17(body), show(body)).toBeNull()
      if (findTrailerA17(body)) expect(findTrailer(body), show(body)).toBeNull()
    }
    expect(findTrailerA17("[formal: a | substrate: b | horizon: c | explicit: d]")).toEqual({ index: 0, formal: "a", substrate: "b", horizon: "c", explicit: "d" })
    expect(findTrailerA17(`x ${TRAILER}`)).toBeNull()
    expect(findTrailerA17("[formal: a | substrate: b | horizon: c]")).toBeNull()
    expect(findTrailerA17("[formal: a | substrate: b | horizon: c | epoch: 0.12]")).toBeNull()
  })
})

describe("findTrailer — every UTF-16 code unit, in every role", () => {
  // One character dropped into each place the expression treats specially. Exhaustive: whitespace, the
  // case-insensitive field names (only ASCII letters fold without the u flag) and the delimiters.
  const base = (f: Record<string, string>) => {
    const { pre = "", open = "", name = "", value = "", bar = "", last = "", post = "" } = f
    return `${pre}[${open}formal${name}:${value}x${value}|${bar}substrate:b|horizon:c|explicit:d|epoch:${last}e${last}]${post}`
  }
  const roles: Array<(ch: string) => string> = [
    ...["pre", "open", "name", "value", "bar", "last", "post"].map(slot => (ch: string) => base({ [slot]: ch })),
    // each distinct letter of the field names, replaced
    ...[...new Set(FIELDS.join(""))].map(letter => (ch: string) => {
      const field = FIELDS.find(f => f.includes(letter))!
      const at = base({}).indexOf(`${field}:`) + field.indexOf(letter)
      const body = base({})
      return body.slice(0, at) + ch + body.slice(at + 1)
    }),
  ]
  it(`agrees for all 65,536 code units in ${roles.length} roles`, () => {
    let differ = 0
    for (let c = 0; c <= 0xffff; c++) {
      const ch = String.fromCharCode(c)
      for (const role of roles) {
        const body = role(ch)
        const a = findTrailer(body), b = oracle(body)
        if (JSON.stringify(a) !== JSON.stringify(b)) { differ++; if (differ < 5) expect(a, show(body)).toEqual(b) }
      }
    }
    expect(differ).toBe(0)
  })
  // Amendment 17's four fields: the same roles on the base without its epoch field, the explicit field last
  const base4 = (f: Record<string, string>) => {
    const { pre = "", open = "", name = "", value = "", bar = "", last = "", post = "" } = f
    return `${pre}[${open}formal${name}:${value}x${value}|${bar}substrate:b|horizon:c|explicit:${last}d${last}]${post}`
  }
  const roles4: Array<(ch: string) => string> = [
    ...["pre", "open", "name", "value", "bar", "last", "post"].map(slot => (ch: string) => base4({ [slot]: ch })),
    ...[...new Set(FIELDS.slice(0, 4).join(""))].map(letter => (ch: string) => {
      const field = FIELDS.slice(0, 4).find(f => f.includes(letter))!
      const at = base4({}).indexOf(`${field}:`) + field.indexOf(letter)
      const body = base4({})
      return body.slice(0, at) + ch + body.slice(at + 1)
    }),
    // and the five-field base: never a four-field trailer, whatever the character
    ...roles,
  ]
  it(`Amendment 17's four fields: agrees for all 65,536 code units in ${roles4.length} roles`, () => {
    let differ = 0
    for (let c = 0; c <= 0xffff; c++) {
      const ch = String.fromCharCode(c)
      for (const role of roles4) {
        const body = role(ch)
        const a = findTrailerA17(body), b = oracleA17(body)
        if (JSON.stringify(a) !== JSON.stringify(b)) { differ++; if (differ < 5) expect(a, show(body)).toEqual(b) }
      }
    }
    expect(differ).toBe(0)
  }, 30_000) // 3.3 million bodies through the expression: seconds alone, more under a parallel suite
  it("the whitespace it trims is exactly \\s", () => {
    for (let c = 0; c <= 0xffff; c++) {
      const ch = String.fromCharCode(c)
      const t = findTrailer(`[formal:${ch}x${ch}|substrate:b|horizon:c|explicit:d|epoch:e]`)
      if (ch === "|" || ch === "]") { expect(t).toBeNull(); continue }
      expect(t!.formal === "x", `U+${c.toString(16)}`).toBe(/\s/.test(ch))
    }
    for (const s of SPACES) expect(/\s/.test(s)).toBe(true)
    for (const s of NOT_SPACES) expect(/\s/.test(s)).toBe(false)
  })
})

/** mulberry32: a small seeded generator, so a failure names a reproducible case */
function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

describe("findTrailer — differential against the expression on random bodies", () => {
  const r = rng(0x5eed1017)
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]
  const chance = (p: number) => r() < p
  // Whitespace runs stay short, so the expression (super-linear in them) stays fast as an oracle.
  const space = () => (chance(0.75) ? " " : pick(SPACES))
  const ws = () => { const x = r(); return x < 0.4 ? "" : x < 0.85 ? space() : space() + space() }
  const LOOKALIKE: Record<string, string[]> = {
    s: ["ſ", "S"], i: ["ı", "İ", "I"], k: ["K"], e: ["é", "E"], o: ["ο", "O"],
  }
  const letterCase = (ch: string) => (chance(0.3) ? ch.toUpperCase() : ch)
  const keyword = (name: string) => {
    let out = [...name].map(letterCase).join("")
    if (chance(0.06)) {
      const at = Math.floor(r() * name.length)
      const options = LOOKALIKE[name[at]] ?? [String.fromCharCode(0xff41 + name.charCodeAt(at) - 0x61)]
      out = out.slice(0, at) + pick(options) + out.slice(at + 1)
    }
    if (chance(0.03)) { const at = Math.floor(r() * name.length); out = out.slice(0, at) + out.slice(at + 1) }
    if (chance(0.02)) { const at = 1 + Math.floor(r() * (name.length - 1)); out = out.slice(0, at) + " " + out.slice(at) }
    return out
  }
  const ATOMS = ["[", "]", "|", ":", ";", ".", "a", "x", "Z", "0", "7", "e.g.:", "not:", "​", "\u0085", "\ud800", "𝔣", "K", "ſ", "ı"]
  const atom = () => {
    const x = r()
    if (x < 0.25) return space()
    if (x < 0.4) return keyword(pick(FIELDS))
    return pick(ATOMS)
  }
  const atoms = (max: number) => { let s = ""; const n = Math.floor(r() * (max + 1)); for (let i = 0; i < n; i++) s += atom(); return s }
  const VALUES = ["", "res melior", "mind", "Matter", "a life", "as-long-as-us", "yes", "NO", "0.42", "1", "[x", "a:b", "x [formal: y", "\ud800"]
  const value = () => {
    const x = r()
    if (x < 0.55) return pick(VALUES)
    if (x < 0.7) return space()
    if (x < 0.95) return atoms(3).replace(/[|\]]/g, "")
    return atoms(3) // may break the field with a | or ]
  }
  const LAWFUL: Record<string, readonly string[]> = {
    formal: ["res melior", "x", "nucleus systematis"], substrate: ["mind", "behavior", "matter"],
    horizon: ["a moment", "hours", "a life", "generations", "centuries", "as-long-as-us"], explicit: ["yes", "no"],
    epoch: ["0.00", "0.42", "0.99"],
  }
  const lawful = (name: string) => [...pick(LAWFUL[name] ?? [""])].map(letterCase).join("")
  const trailer = (base: readonly string[] = FIELDS) => {
    const names: string[] = [...base]
    const law = chance(0.3) // every field one the door accepts, so the generator reaches acceptance too
    const x = r()
    if (x < 0.06) names.splice(Math.floor(r() * base.length), 1) // a field fewer
    else if (x < 0.12) names.splice(Math.floor(r() * (base.length + 1)), 0, chance(0.5) ? pick(FIELDS) : "extra") // a field more
    else if (x < 0.15) { const i = Math.floor(r() * (base.length - 1)); [names[i], names[i + 1]] = [names[i + 1], names[i]] }
    let s = "[" + names.map((n, i) => `${i ? "|" + ws() : ""}${ws()}${keyword(n)}${ws()}:${ws()}${law ? lawful(n) : value()}${ws()}`).join("") + "]"
    if (chance(0.15)) { const at = Math.floor(r() * (s.length + 1)); s = s.slice(0, at) + atom() + s.slice(at) } // insert
    if (chance(0.1)) { const at = Math.floor(r() * s.length); s = s.slice(0, at) + s.slice(at + 1) } // delete
    return s
  }
  const body = (base: readonly string[] = FIELDS) => {
    const x = r()
    if (x < 0.2) return atoms(30) // anything over the alphabet
    let s = ""
    const y = r()
    if (y < 0.35) s += atoms(8)
    else if (y < 0.55) s += atoms(4) + trailer(chance(0.5) ? base : FIELDS) + ws() // an earlier trailer, whole or broken
    else if (y < 0.65) s += trailer(base) + atoms(3)
    s += trailer(base)
    const z = r()
    if (z < 0.55) s += ws()
    else if (z < 0.75) s += atoms(3)
    else if (z < 0.8) s += pick(NOT_SPACES)
    return s
  }

  it("agrees with the expression on 120,000 random bodies, and the bodies reach every outcome", () => {
    const N = 120_000
    const seen = { match: 0, none: 0, notFirstBracket: 0, laterStart: 0, emptyField: 0, unicodeSpace: 0, refused: 0, accepted: 0 }
    const first: string[] = []
    for (let n = 0; n < N; n++) {
      const b = body()
      const mine = findTrailer(b)
      const theirs = oracle(b)
      if (JSON.stringify(mine) !== JSON.stringify(theirs)) { if (first.length < 5) first.push(show(b)); continue }
      const error = trailerError(b)
      if (error !== trailerErrorA16(b)) { if (first.length < 5) first.push(`trailerError ${show(b)}`); continue }
      if (!mine) { seen.none++; continue }
      seen.match++
      if (b.indexOf("[") < mine.index) seen.notFirstBracket++
      if (mine.index > 0) seen.laterStart++
      if (FIELDS.some(f => mine[f] === "")) seen.emptyField++
      if (/[^\S \t\n]/.test(b)) seen.unicodeSpace++
      if (error) seen.refused++; else seen.accepted++
    }
    expect(first).toEqual([])
    // The generator is worth something only if it reaches both verdicts and the hard shapes.
    const reached = JSON.stringify(seen)
    expect(seen.match, reached).toBeGreaterThan(N / 10)
    expect(seen.none, reached).toBeGreaterThan(N / 4)
    for (const k of ["notFirstBracket", "laterStart", "emptyField", "unicodeSpace", "accepted", "refused"] as const) {
      expect(seen[k], `${k}: ${reached}`).toBeGreaterThan(1_000)
    }
  }, 30_000) // like its four-field sibling: over 5 s under the parallel src suite on this machine

  it("Amendment 17's four fields: agrees with the expression on 120,000 random bodies, and they reach every outcome", () => {
    const N = 120_000
    const FOUR = FIELDS.filter(f => f !== "epoch")
    const seen = { match: 0, none: 0, notFirstBracket: 0, laterStart: 0, emptyField: 0, fiveFieldBody: 0 }
    const first: string[] = []
    for (let n = 0; n < N; n++) {
      const b = body(chance(0.85) ? FOUR : FIELDS)
      const mine = findTrailerA17(b)
      const theirs = oracleA17(b)
      if (JSON.stringify(mine) !== JSON.stringify(theirs)) { if (first.length < 5) first.push(show(b)); continue }
      if (trailerIndex(b, 4) !== (theirs?.index ?? -1)) { if (first.length < 5) first.push(`trailerIndex ${show(b)}`); continue }
      if (oracle(b)) seen.fiveFieldBody++
      if (!mine) { seen.none++; continue }
      seen.match++
      if (b.indexOf("[") < mine.index) seen.notFirstBracket++
      if (mine.index > 0) seen.laterStart++
      if ((["formal", "substrate", "horizon", "explicit"] as const).some(f => mine[f] === "")) seen.emptyField++
    }
    expect(first).toEqual([])
    const reached = JSON.stringify(seen)
    expect(seen.match, reached).toBeGreaterThan(N / 10)
    expect(seen.none, reached).toBeGreaterThan(N / 4)
    for (const k of ["notFirstBracket", "laterStart", "emptyField", "fiveFieldBody"] as const) {
      expect(seen[k], `${k}: ${reached}`).toBeGreaterThan(1_000)
    }
  }, 30_000)

  it("splits the body for examplesError at the expression's index", () => {
    // examplesError reads the trailer only for where it starts; the clause is what comes before it.
    for (let n = 0; n < 20_000; n++) {
      const b = `${pick(["", "carves. ", "e.g.: a; b ", "e.g.: a; b | not: c "])}${body()}`
      expect(findTrailer(b)?.index, show(b)).toBe(oracle(b)?.index)
      expect(trailerIndex(b, 5), show(b)).toBe(oracle(b)?.index ?? -1)
      expect(trailerIndex(b, 4), show(b)).toBe(oracleA17(b)?.index ?? -1)
    }
  })
})

describe("findTrailer — linear time at the 8,000-character body limit", () => {
  const LIMIT = LIMITS.DEFINITION_BODY
  const fill = (unit: string, n: number) => unit.repeat(Math.max(0, Math.floor(n / unit.length)))
  const crafted = (n: number, sp = " ") => {
    // five fields padded with equal whitespace runs: the expression's worst shape, a run per side
    const fixed = "[formal:a|substrate:a|horizon:a|explicit:a|epoch:a".length
    const w = sp.repeat(Math.max(1, Math.floor((n - fixed - 1) / 14 / sp.length)))
    return `[formal:${w}a${w}|${w}substrate:${w}a${w}|${w}horizon:${w}a${w}|${w}explicit:${w}a${w}|${w}epoch:${w}a${w}`
  }
  const tail = " formal: x | substrate: mind | horizon: hours | explicit: yes | epoch: 0.12]"
  const valid = (t: Trailer | null) => t !== null && t.substrate === "mind" && t.epoch === "0.12"
  const shapes: Array<[string, (n: number) => string, (t: Trailer | null) => boolean]> = [
    ["an open field and spaces", n => "[formal: a | substrate: " + " ".repeat(n - 24), t => t === null],
    ["an open last field and spaces", n => "[formal: a | substrate: b | horizon: c | explicit: d | epoch:" + " ".repeat(n - 62), t => t === null],
    ["five fields padded with runs of spaces, unclosed", n => crafted(n), t => t === null],
    ["five fields padded with runs of Unicode spaces, unclosed", n => crafted(n, "　 "), t => t === null],
    ["five fields padded with runs of spaces, closed", n => crafted(n - 1) + "]", t => t !== null && t.formal === "a" && t.epoch === "a"],
    ["nothing but [", n => "[".repeat(n), t => t === null],
    ["nothing but |, closed", n => "|".repeat(n - 1) + "]", t => t === null],
    ["[formal: repeated, closed", n => fill("[formal:", n - 1) + "]", t => t === null],
    ["[formal: x | repeated, then a trailer", n => fill("[formal: x | ", n - TRAILER.length) + TRAILER, t => t !== null && t.formal === "res melior"],
    ["[ and a space repeated, then the trailer's fields", n => fill("[ ", n - tail.length) + tail, valid],
    ["openers padded with spaces that never open", n => fill(`[${" ".repeat(Math.floor(n / 200))}formal${" ".repeat(Math.floor(n / 200))}x`, n - tail.length) + "|" + tail.slice(tail.indexOf("substrate") - 1), t => t === null],
    ["a field of 7,900 characters", n => `[formal: ${fill("a ", n - 80)}|${tail.slice(tail.indexOf("substrate") - 1)}`, valid],
  ]
  // Amendment 17's four fields: the same worst shapes, one field fewer
  const crafted4 = (n: number, sp = " ") => {
    const fixed = "[formal:a|substrate:a|horizon:a|explicit:a".length
    const w = sp.repeat(Math.max(1, Math.floor((n - fixed - 1) / 11 / sp.length)))
    return `[formal:${w}a${w}|${w}substrate:${w}a${w}|${w}horizon:${w}a${w}|${w}explicit:${w}a${w}`
  }
  const tail4 = " formal: x | substrate: mind | horizon: hours | explicit: yes]"
  const shapes4: Array<[string, (n: number) => string, (t: TrailerA17 | null) => boolean]> = [
    ["an open field and spaces", n => "[formal: a | substrate: " + " ".repeat(n - 24), t => t === null],
    ["an open last field and spaces", n => "[formal: a | substrate: b | horizon: c | explicit:" + " ".repeat(n - 50), t => t === null],
    ["four fields padded with runs of spaces, unclosed", n => crafted4(n), t => t === null],
    ["four fields padded with runs of Unicode spaces, unclosed", n => crafted4(n, "　 "), t => t === null],
    ["four fields padded with runs of spaces, closed", n => crafted4(n - 1) + "]", t => t !== null && t.formal === "a" && t.explicit === "a"],
    ["five fields padded with runs of spaces, closed (an epoch carried)", n => crafted(n - 1) + "]", t => t === null],
    ["nothing but |, closed", n => "|".repeat(n - 1) + "]", t => t === null],
    ["[ and a space repeated, then the trailer's fields", n => fill("[ ", n - tail4.length) + tail4, t => t !== null && t.explicit === "yes"],
  ]
  for (const [why, make, expected] of shapes4) {
    it(`Amendment 17's four fields — ${why}: the expression's verdict at small size, and well under 50 ms at ${LIMIT.toLocaleString("en")}`, () => {
      const small = make(100)
      expect(findTrailerA17(small), show(small)).toEqual(oracleA17(small))
      const big = make(LIMIT)
      expect(big.length).toBeLessThanOrEqual(LIMIT)
      expect(big.length).toBeGreaterThan(LIMIT - 200)
      findTrailerA17(big) // warm
      const started = performance.now()
      const t = findTrailerA17(big)
      examplesError(big, 4)
      const ms = performance.now() - started
      expect(expected(t), why).toBe(true)
      expect(ms, `${why}: ${ms.toFixed(2)} ms`).toBeLessThan(50)
    })
  }
  for (const [why, make, expected] of shapes) {
    it(`${why}: the expression's verdict at small size, and well under 50 ms at ${LIMIT.toLocaleString("en")}`, () => {
      const small = make(100) // small enough for the expression to answer in milliseconds
      expect(findTrailer(small), show(small)).toEqual(oracle(small))
      const big = make(LIMIT)
      expect(big.length).toBeLessThanOrEqual(LIMIT)
      expect(big.length).toBeGreaterThan(LIMIT - 200)
      findTrailer(big) // warm
      const started = performance.now()
      const t = findTrailer(big)
      trailerError(big)
      examplesError(big, 5)
      examplesError(big, 4)
      findTrailerA17(big)
      replaceSpecDoorError("DEFINITION", { body: big })
      replaceSpecDoorError("ENTRY", { canonicalName: "a-thing", scopeJustification: "s", definitionBody: big })
      const ms = performance.now() - started
      expect(expected(t), why).toBe(true)
      expect(ms, `${why}: ${ms.toFixed(2)} ms`).toBeLessThan(50)
    })
  }
})
