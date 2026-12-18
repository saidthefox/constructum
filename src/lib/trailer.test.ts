import { readFileSync, readdirSync, statSync } from "node:fs"
import { join, relative } from "node:path"
import { describe, expect, it } from "vitest"
import { findTrailerA17, trailerError as coreTrailerError } from "@/core/definitions"
import { GENESIS_DIALS } from "@/core/dials"
import {
  TRAILER_RE, TRAILER_SHAPE, bodyWithoutTrailer, isWhitespace, matchTrailer, parseTrailer, readsFourFields, trailerError,
  trailerOpenings, type TrailerMatch,
} from "./trailer"

const NO_TRAILER = `a definition ends with the Law 6 trailer: ${TRAILER_SHAPE}`

/** A small deterministic generator (mulberry32), so every corpus is the same on every run. */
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

// ── the reference: the core's own expression, run where it is fast ──────────────────────────────

/** What TRAILER_RE.exec returns, in the reader's shape. Only ever run on bounded bodies. */
function reference(body: string): TrailerMatch | null {
  const m = TRAILER_RE.exec(body)
  return m ? { index: m.index, formal: m[1], substrate: m[2], horizon: m[3], explicit: m[4], epoch: m[5] } : null
}
/** Positions where the expression's opening matches (sticky, so every '[' is tried). */
const OPENING = new RegExp(TRAILER_RE.source.slice(0, TRAILER_RE.source.indexOf("\\s*([^")), "iy")
function referenceOpenings(body: string): number {
  let n = 0
  for (let i = body.indexOf("["); i >= 0; i = body.indexOf("[", i + 1)) {
    OPENING.lastIndex = i
    if (OPENING.test(body)) n++
  }
  return n
}

/** Every disagreement between the reader and the door over these bodies (empty: none), and how
 *  often each outcome occurred. parseTrailer and bodyWithoutTrailer read the five fields as the
 *  expression does and, asked for `fourFields`, on a body that does not end with them, Amendment
 *  17's four as the core's own finder does; not asked, the five alone, as release 50 read them. */
function compare(bodies: readonly string[], fourFields: boolean) {
  const wrong: Array<{ body: string; what: string; reader: unknown; door: unknown }> = []
  const note = (body: string, what: string, reader: unknown, door: unknown) => {
    if (JSON.stringify(reader) !== JSON.stringify(door)) wrong.push({ body, what, reader, door })
  }
  const outcomes = { accepted: 0, refusedField: 0, noTrailer: 0, laterStart: 0, multiOpening: 0, fourFields: 0, fourAccepted: 0 }
  for (const body of bodies) {
    const ref = reference(body)
    const four = ref ? null : findTrailerA17(body)
    const fourRead = fourFields ? four : null
    const door = coreTrailerError(body)
    const openings = referenceOpenings(body)
    note(body, "match", matchTrailer(body), ref)
    note(body, "trailerError", trailerError(body), door)
    note(body, "openings", trailerOpenings(body), openings)
    const parsed = parseTrailer(body, fourFields)
    note(body, "parsed?", parsed !== null, ref !== null || fourRead !== null)
    if (parsed && ref) {
      note(body, "start", parsed.start, ref.index)
      note(body, "text", parsed.text, body.slice(ref.index).trimEnd()) // exec's match runs to the end
      note(body, "raw", parsed.raw, { formal: ref.formal, substrate: ref.substrate, horizon: ref.horizon, explicit: ref.explicit, epoch: ref.epoch })
      note(body, "error", parsed.error, door)
    }
    if (parsed && fourRead) {
      note(body, "start", parsed.start, fourRead.index)
      note(body, "text", parsed.text, body.slice(fourRead.index).trimEnd())
      note(body, "raw", parsed.raw, { formal: fourRead.formal, substrate: fourRead.substrate, horizon: fourRead.horizon, explicit: fourRead.explicit })
      note(body, "epoch", parsed.epoch, null)
      note(body, "error", parsed.error, coreTrailerError(body, 4))
    }
    note(body, "carving", bodyWithoutTrailer(body, fourFields), (ref ? body.slice(0, ref.index) : fourRead ? body.slice(0, fourRead.index) : body).trim())
    if (wrong.length > 20) break
    if (door === null) outcomes.accepted++
    else if (door === NO_TRAILER) outcomes.noTrailer++
    else outcomes.refusedField++
    if (ref && referenceOpenings(body.slice(0, ref.index)) > 0) outcomes.laterStart++
    if (openings > 1) outcomes.multiOpening++
    if (four) outcomes.fourFields++
    if (four && coreTrailerError(body, 4) === null) outcomes.fourAccepted++
  }
  return { wrong, outcomes }
}

// ── corpora ────────────────────────────────────────────────────────────────────────────────────

const GOOD = "[formal: forma | substrate: mind | horizon: hours | explicit: yes | epoch: 0.01]"

const HAND: string[] = [
  "",
  "no trailer at all",
  "A carving. [formal: forma | substrate: mind | horizon: a moment | explicit: yes | epoch: 0.01]",
  "A carving.\n\n[formal: forma | substrate: mind | horizon: a moment | explicit: yes | epoch: 0.01]\n\n  ",
  "[Formal: Res | Substrate: Mind | Horizon: Hours | Explicit: Yes | Epoch: 0.12]",
  "[FORMAL:RES|SUBSTRATE:MATTER|HORIZON:AS-LONG-AS-US|EXPLICIT:NO|EPOCH:0.99]",
  "[  formal  :  forma  |  substrate  :  behavior  |  horizon  :  a life  |  explicit  :  no  |  epoch  :  0.50  ]",
  "x [formal: forma | substrate: mind | horizon: hours | explicit: yes | epoch: 0.01] trailing words",
  "x [formal: | substrate: mind | horizon: hours | explicit: yes | epoch: 0.01]",
  "x [formal:  | substrate: mind | horizon: hours | explicit: yes | epoch: 0.01]",
  "x [formal: forma | substrate: language | horizon: hours | explicit: yes | epoch: 0.01]",
  "x [formal: forma | substrate: mind | horizon: a day | explicit: yes | epoch: 0.01]",
  "x [formal: forma | substrate: mind | horizon: hours | explicit: maybe | epoch: 0.01]",
  "x [formal: forma | substrate: mind | horizon: hours | explicit: yes | epoch: 0.1]",
  "x [formal: forma | substrate: mind | horizon: hours | explicit: yes | epoch: 1.00]",
  "x [formal: forma | substrate: mind | horizon: hours | explicit: yes | epoch: 0.001]",
  "x [formal: forma | substrate: mind | horizon: hours | explicit: yes]",
  "x [formal: forma | horizon: hours | substrate: mind | explicit: yes | epoch: 0.01]",
  "x [substrate: mind | formal: forma | horizon: hours | explicit: yes | epoch: 0.01]",
  "x [formal: forma | substrate: mind | horizon: hours | explicit: yes | epoch: 0.01 | extra: 1]",
  "x [formal: forma | substrate: mind | horizon: hours | explicit: yes | epoch: 0.01",
  "x formal: forma | substrate: mind | horizon: hours | explicit: yes | epoch: 0.01]",
  "x (formal: forma | substrate: mind | horizon: hours | explicit: yes | epoch: 0.01)",
  "quoted [formal: alia | substrate: matter | horizon: centuries | explicit: no | epoch: 0.30] mid-body, then\n[formal: forma | substrate: mind | horizon: hours | explicit: yes | epoch: 0.01]",
  "quoted [formal: alia | substrate: matter | horizon: centuries | explicit: no | epoch: 0.30] mid-body only.",
  "|H(jw)| and D[P||Q] in the carving [formal: forma | substrate: mind | horizon: hours | explicit: yes | epoch: 0.01]",
  "x [formal: [nested] | substrate: mind | horizon: hours | explicit: yes | epoch: 0.01]",
  "x [formal: forma] [formal: forma | substrate: mind | horizon: hours | explicit: yes | epoch: 0.01]",
  "x [formal: forma | substrate: mind | horizon: hours | explicit: yes | epoch: 0.01][formal: secunda | substrate: matter | horizon: hours | explicit: no | epoch: 0.02]",
  "x [formal: ūnus | substrate: mind | horizon: as-long-as-us | explicit: yes | epoch: 0.07] ",
  "x [formal: forma | substrate: mind | horizon: a  moment | explicit: yes | epoch: 0.01]",
  "x [formal: forma | substrate: Mind | horizon: A Moment | explicit: YES | epoch: 0.01]",
  "x [formal: forma | substrate: mind\n| horizon: hours\n| explicit: yes\n| epoch: 0.01\n]\n",
  "e.g.: trousers; jeans | not: kilt [formal: bracae | substrate: matter | horizon: generations | explicit: yes | epoch: 0.10]",
  // several '[' starts: the leftmost whose whole pattern matches wins, and a '[' may sit in the formal field
  `[[[ ${GOOD}`,
  `[ [formal: a ${GOOD.slice(1)}`,
  "[formal: [formal: inner | substrate: mind | horizon: hours | explicit: yes | epoch: 0.01]",
  "[formal: outer [ formal : inner | substrate: mind | horizon: hours | explicit: yes | epoch: 0.01]",
  "[formal: a [formal: b [formal: c | substrate: mind | horizon: hours | explicit: yes | epoch: 0.01]",
  "[formal [formal: b | substrate: mind | horizon: hours | explicit: yes | epoch: 0.01]",
  "[formal: a | [formal: b | substrate: mind | horizon: hours | explicit: yes | epoch: 0.01]",
  // a good trailer after a broken one
  `[formal: a | substrate: mind] ${GOOD}`,
  `[formal: a | substrate: mind | horizon: hours | explicit: yes | epoch: ${GOOD}`,
  `[formal: a | substrate: ${GOOD}`,
  `[formal: a ${GOOD}`,
  `[formal: a | substrate: mind | horizon: hours | explicit: yes | epoch: 0.01 | ${GOOD}`,
  // text after the final ']', and whitespace of every kind after it
  `${GOOD}.`,
  `${GOOD} \u00a0\u2028\u2029\ufeff\u3000\t\r\n\v\f`,
  `${GOOD}\u200b`, // zero-width space is not \s
  `${GOOD}\u0085`, // NEL is not \s in ECMAScript
  `${GOOD}\u180e`, // Mongolian vowel separator left Zs in Unicode 6.3
  // empty fields, four fields, six fields
  "[formal:|substrate:|horizon:|explicit:|epoch:]",
  "[formal: | substrate: | horizon: | explicit: | epoch: ]",
  "[formal:\u3000|substrate:\u00a0|horizon:\u2028|explicit:\ufeff|epoch:\u2029]",
  "[formal: a | substrate: mind | horizon: hours | explicit: yes]",
  "[formal: a | substrate: mind | horizon: hours | epoch: 0.01]",
  "[formal: a | substrate: mind | horizon: hours | explicit: yes | epoch: 0.01 | epoch: 0.02]",
  "[formal: a | formal: b | substrate: mind | horizon: hours | explicit: yes | epoch: 0.01]",
  // Unicode whitespace around every token
  "\u3000[\u00a0formal\u2028:\u2029forma\ufeff|\u1680substrate\u2000:\u200amind\u202f|\u205fhorizon\u3000:\thours\v|\fexplicit\r:\nyes |epoch:0.01\u3000]\u3000",
  // keyword lookalikes: only ASCII case variants match under the non-unicode /i rule
  "[formal: a | ſubstrate: mind | horizon: hours | explicit: yes | epoch: 0.01]",
  "[formal: a | substrate: mind | horızon: hours | explicit: yes | epoch: 0.01]",
  "[formal: a | substrate: mind | horİzon: hours | explicit: yes | epoch: 0.01]",
  "[formal: a | substrate: mind | horizon: hours | explıcit: yes | epoch: 0.01]",
  "[ｆormal: a | substrate: mind | horizon: hours | explicit: yes | epoch: 0.01]",
  "[formal: a | substrate: mind | horizon: hours | explicit: yes | epoch: 0.01\u2028]",
  "[fOrMaL: a | SuBsTrAtE: mind | HoRiZoN: hours | ExPlIcIt: yes | EpOcH: 0.01]",
  // values the door folds with toLowerCase (full Unicode) and tests with the non-unicode /i
  "[formal: a | substrate: MİND | horizon: hours | explicit: yes | epoch: 0.01]",
  "[formal: a | substrate: mind | horizon: hours | explicit: yeſ | epoch: 0.01]",
  "[formal: a | substrate: mind | horizon: HOURS | explicit: No | epoch: 0.01]",
  "[formal: a | substrate: mind | horizon: hours | explicit: yes | epoch: ０.01]",
  // stops in odd places
  "]]]|||[[[",
  "[formal: a ] substrate: mind | horizon: hours | explicit: yes | epoch: 0.01]",
  "[formal: a | substrate: mind | horizon: hours | explicit: yes | epoch: 0.01]]",
  "[formal: a | substrate: mind | horizon: hours | explicit: yes | epoch: 0.01] ]",
  "[formal: a || substrate: mind | horizon: hours | explicit: yes | epoch: 0.01]",
  "[formal: a | substrate: mind | horizon: hours | explicit: yes | epoch: 0.01|]",
  "[formal: a : b | substrate : : mind | horizon: hours | explicit: yes | epoch: 0.01]",
  "[formal a | substrate: mind | horizon: hours | explicit: yes | epoch: 0.01]",
  "[formal: a | substrate mind | horizon: hours | explicit: yes | epoch: 0.01]",
  "[\r\nformal\r\n:\r\na\r\n|\r\nsubstrate\r\n:\r\nmind\r\n|\r\nhorizon\r\n:\r\nhours\r\n|\r\nexplicit\r\n:\r\nyes\r\n|\r\nepoch\r\n:\r\n0.01\r\n]\r\n",
  "]",
  "[",
  "|",
  " ]",
  "[]",
  "[ formal : ]",
]

const KEYS = ["formal", "substrate", "horizon", "explicit", "epoch"] as const
// Values the door accepts, and values it refuses; the generator favours the first so that every
// outcome (accepted, refused for a field, no trailer) appears in volume.
const VALID: Record<typeof KEYS[number], string[]> = {
  formal: ["forma", "res publica", "Forma Vera", "ūnus", "test", "a[b", "x:y"],
  substrate: ["mind", "behavior", "matter", "MIND", "Behavior"],
  horizon: ["a moment", "hours", "a life", "generations", "centuries", "as-long-as-us", "A Life"],
  explicit: ["yes", "no", "YES", "No"],
  epoch: ["0.01", "0.99", "0.50", "0.12"],
}
const INVALID: Record<typeof KEYS[number], string[]> = {
  formal: ["", " ", "a|b", "x]", "\u3000"],
  substrate: ["language", "", "mind matter", "b|c", "mınd", "MİND"],
  horizon: ["a day", "", "years", "a  moment", "a\u00a0moment"],
  explicit: ["maybe", "", "y", "yeſ"],
  epoch: ["0.5", "1.00", "0.001", "", "0.1x", ".05", "00.10", "0.1\u00a0"],
}
const SPACES = ["", " ", "  ", "\n", "\t", "\u00a0", "\u2028", "\u3000", "\ufeff", " \r\n "]
const PREFIXES = ["", "A carving. ", "Text with [brackets] and | pipes | inside. ", "[formal: alia | substrate: mind | horizon: hours | explicit: yes | epoch: 0.20] then ", "e.g.: a; b | not: c ", "[formal: broken | substrate: ", "[ formal :", "[[", "]"]
const SUFFIXES = ["", " ", "\n", "\n\n  ", " tail", "]", " [x]", "\u3000", "|", "\u200b"]

function caseOf(random: () => number, key: string): string {
  const r = random()
  if (r < 0.7) return key
  if (r < 0.8) return key.toUpperCase()
  if (r < 0.9) return key[0].toUpperCase() + key.slice(1)
  return [...key].map(c => (random() < 0.5 ? c.toUpperCase() : c)).join("")
}

/** Amendment 17's trailer (Part G item 5): the five fields without the epoch. */
const KEYS_A17 = KEYS.slice(0, 4)
const GOOD_A17 = "[formal: forma | substrate: mind | horizon: hours | explicit: yes]"

function structured(random: () => number, names: readonly string[] = KEYS): string {
  const pick = picker(random)
  const keys: string[] = [...names]
  if (random() < 0.08) { const i = Math.floor(random() * (names.length - 1)); [keys[i], keys[i + 1]] = [keys[i + 1], keys[i]] }
  if (random() < 0.06) keys.splice(Math.floor(random() * keys.length), 1)
  if (random() < 0.04) keys.push(pick(names))
  const fields = keys.map(key => {
    const k = key as typeof KEYS[number]
    const value = random() < 0.85 ? pick(VALID[k]) : pick(INVALID[k])
    return `${pick(SPACES)}${caseOf(random, key)}${pick(SPACES)}:${pick(SPACES)}${value}${pick(SPACES)}`
  })
  const open = random() < 0.05 ? "(" : "["
  const close = random() < 0.05 ? ")" : "]"
  return `${pick(PREFIXES)}${pick(SPACES)}${open}${fields.join(random() < 0.04 ? "," : "|")}${close}${pick(SUFFIXES)}`
}

/** The task's alphabet: brackets, pipes, colons, the keywords in mixed case, letters, digits, ASCII
 *  and Unicode whitespace, and the characters that fold to ASCII under full Unicode case rules. */
const TOKENS = [
  "[", "[", "]", "]", "|", "|", "|", ":", ":", ":",
  "formal", "substrate", "horizon", "explicit", "epoch", "FORMAL", "Substrate", "HoRiZoN", "eXPLICIT", "Epoch",
  "mind", "hours", "a life", "yes", "no", "0.12", "0.1", "a", "Z", "q", "é", "0", "7", ".", "-",
  " ", " ", " ", "\t", "\n", "\r", "\v", "\f", "\u00a0", "\u1680", "\u2000", "\u200a", "\u2028", "\u2029", "\u202f", "\u205f", "\u3000", "\ufeff",
  "\u200b", "\u0085", "\u180e",
  "ı", "ſ", "İ", "\u212a", "ﬀ", "ｆ",
] as const

function noise(random: () => number, maxTokens: number): string {
  const pick = picker(random)
  let s = ""
  let spaceRun = 0
  const n = Math.floor(random() * maxTokens)
  for (let i = 0; i < n; i++) {
    const t = pick(TOKENS)
    // Bounded whitespace runs keep the REFERENCE fast (the door's expression is the slow one).
    const ws = /^\s+$/.test(t)
    if (ws && spaceRun >= 3) continue
    spaceRun = ws ? spaceRun + 1 : 0
    s += t
  }
  return s
}

/** A good trailer, with one to four random edits: near-misses on every boundary. */
function mutated(random: () => number, names: readonly string[] = KEYS): string {
  const pick = picker(random)
  let s = random() < 0.5 ? structured(random, names) : `${pick(PREFIXES)}${names === KEYS ? GOOD : GOOD_A17}${pick(SUFFIXES)}`
  const edits = 1 + Math.floor(random() * 4)
  for (let e = 0; e < edits; e++) {
    const at = Math.floor(random() * (s.length + 1))
    const r = random()
    if (r < 0.35) s = s.slice(0, at) + pick(TOKENS) + s.slice(at)
    else if (r < 0.6) s = s.slice(0, at) + s.slice(at + 1 + Math.floor(random() * 3))
    else if (r < 0.8) s = s.slice(0, at) + pick(TOKENS) + s.slice(at + 1)
    else if (r < 0.9) { const to = at + Math.floor(random() * 12); s = s.slice(0, to) + s.slice(at, to) + s.slice(to) } // duplicate a slice
    else s = s.slice(at) + s.slice(0, at) // rotate
  }
  return bounded(s)
}

/** Whitespace runs of at most three keep the REFERENCE fast: the door's expression is the slow one. */
const bounded = (s: string) => s.replace(/\s{4,}/g, run => run.slice(0, 3))

/** Long whitespace runs only where the expression stays fast: on its way to a match, or inside the
 *  last field alone when nothing before it can be split another way. */
function longRuns(random: () => number): string {
  const pick = picker(random)
  const run = (max = 400) => pick([" ", "\n", "\u3000", "\u00a0", "\t"]).repeat(20 + Math.floor(random() * max))
  if (random() < 0.7) {
    const fields = KEYS.map(key => `${run()}${caseOf(random, key)}${run()}:${run()}${pick(VALID[key])}${run()}`)
    return `${pick(["", "A carving. ", "[[", "]", "e.g.: a; b | not: c "])}[${fields.join("|")}]${run()}`
  }
  return `[formal:a|substrate:mind|horizon:hours|explicit:yes|epoch:${run(100)}${pick(["0.12", "x", "", "|", "0.12 ]x"])}${run(100)}${pick(["", "]", "|]", "] x"])}`
}

function corpus(): string[] {
  const random = rng(20261014)
  const bodies = [...HAND]
  for (let i = 0; i < 12_000; i++) bodies.push(bounded(structured(random)))
  for (let i = 0; i < 12_000; i++) bodies.push(mutated(random))
  for (let i = 0; i < 12_000; i++) bodies.push(noise(random, 40))
  // the alphabet with a good trailer planted at a random place
  for (let i = 0; i < 6_000; i++) {
    const s = noise(random, 24)
    const at = Math.floor(random() * (s.length + 1))
    bodies.push(bounded(s.slice(0, at) + structured(random) + s.slice(at)))
  }
  for (let i = 0; i < 1_000; i++) bodies.push(longRuns(random))
  return bodies
}

// ── the proof ──────────────────────────────────────────────────────────────────────────────────

describe("the Law 6 trailer reader returns exactly what the door's expression returns", () => {
  const bodies = corpus()

  // The reference is the expression the door ran under ruleset 5b95185d, the one Amendment 16 activated.
  // It is read from that retained ruleset's own copy of the core, which never changes: Amendment 17's core
  // finds the trailer without an expression, and the live core may stop carrying this literal. Where the live
  // core still carries it, it must be the same expression.
  it("keeps the door's expression, character for character, as its reference", () => {
    const literal = `const TRAILER = /${TRAILER_RE.source}/${TRAILER_RE.flags}\n`
    const retained = readFileSync(join(process.cwd(),
      "rulesets/5b95185d8c484b8d07e65c7376a9db757e6fa67867e3e433aef12758f40e7ff9/src/core/definitions.ts"), "utf8")
    expect(retained).toContain(literal)
    const live = readFileSync(join(process.cwd(), "src/core/definitions.ts"), "utf8")
    if (live.includes("const TRAILER = /")) expect(live).toContain(literal)
  })

  it("never executes that expression on a live path", () => {
    const root = join(process.cwd(), "src")
    const files: string[] = []
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name)
        if (statSync(path).isDirectory()) walk(path)
        else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) files.push(path)
      }
    }
    walk(root)
    const users = files.filter(f => readFileSync(f, "utf8").includes("TRAILER_RE")).map(f => relative(process.cwd(), f))
    expect(users).toEqual(["src/lib/trailer.ts"])
    const code = readFileSync(join(root, "lib/trailer.ts"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")
    expect(code.match(/TRAILER_RE/g)).toEqual(["TRAILER_RE"]) // its declaration, and no use
  })

  it("reads \\s as the engine does, on all 65,536 code units", () => {
    const wrong: string[] = []
    for (let c = 0; c < 0x10000; c++) {
      if (isWhitespace(c) !== /\s/.test(String.fromCharCode(c))) wrong.push(c.toString(16))
    }
    expect(wrong).toEqual([])
  })

  it("matches the keywords under the non-unicode /i rule: ASCII case only, on all 65,536 code units", () => {
    // Every code unit in place of each letter the keywords use, in a trailer that is otherwise good:
    // the reader finds the same trailer as the expression, or none (and, in "formal", the same openings).
    const wrong: string[] = []
    const seen = new Set<string>()
    for (const key of KEYS) {
      const at = GOOD.indexOf(key)
      for (const letter of key) {
        if (seen.has(letter)) continue
        seen.add(letter)
        const i = at + key.indexOf(letter)
        for (let c = 0; c < 0x10000; c++) {
          const body = GOOD.slice(0, i) + String.fromCharCode(c) + GOOD.slice(i + 1)
          if ((matchTrailer(body) === null) !== (TRAILER_RE.exec(body) === null)) wrong.push(`${key}/${letter}:${c.toString(16)}`)
          if (key === "formal" && trailerOpenings(body) !== referenceOpenings(body)) wrong.push(`opening ${letter}:${c.toString(16)}`)
        }
      }
    }
    expect(seen.size).toBe(18)
    expect(wrong).toEqual([])
  }, 60_000)

  it(`agrees on all ${bodies.length} bodies: match, position, the five fields, refusal text, openings, carving`, () => {
    // the four fields read or not, as a reader asks (lib/trailer.ts readsFourFields): not asked is release 50's reading
    expect(compare(bodies, false).wrong).toEqual([])
    const { wrong, outcomes } = compare(bodies, true)
    expect(wrong).toEqual([])
    // The corpus exercises every outcome in volume, not a handful of lucky cases.
    expect(bodies.length).toBeGreaterThan(40_000)
    expect(outcomes.accepted).toBeGreaterThan(3_000)
    expect(outcomes.refusedField).toBeGreaterThan(2_500)
    expect(outcomes.noTrailer).toBeGreaterThan(30_000)
    expect(outcomes.laterStart).toBeGreaterThan(1_000)
    expect(outcomes.multiOpening).toBeGreaterThan(5_000)
  }, 60_000)

  it("agrees on bodies grown from Amendment 17's four-field trailer and its near-misses", () => {
    const random = rng(20261016)
    const bodies: string[] = []
    for (let i = 0; i < 6_000; i++) bodies.push(bounded(structured(random, KEYS_A17)))
    for (let i = 0; i < 6_000; i++) bodies.push(mutated(random, KEYS_A17))
    expect(compare(bodies, false).wrong).toEqual([])
    const { wrong, outcomes } = compare(bodies, true)
    expect(wrong).toEqual([])
    // four-field trailers in volume: ones the four-field door accepts, and ones it refuses for a field
    expect(outcomes.fourFields).toBeGreaterThan(2_000)
    expect(outcomes.fourAccepted).toBeGreaterThan(1_000)
    expect(outcomes.fourFields - outcomes.fourAccepted).toBeGreaterThan(1_000)
  }, 60_000)

  it("agrees on random bodies grown around many trailer openings", () => {
    const random = rng(6)
    const pick = picker(random)
    const parts = ["[formal:", "[ FORMAL :", "[formal", "| substrate:", "|substrate :", "| horizon:", "| explicit:", "| epoch:", "]", "|", "[", " ", "\u3000", "a", "mind", "hours", "yes", "0.12"]
    const bodies: string[] = []
    for (let i = 0; i < 20_000; i++) {
      let s = ""
      const n = 4 + Math.floor(random() * 22)
      for (let k = 0; k < n; k++) s += pick(parts)
      bodies.push(bounded(s))
    }
    expect(compare(bodies, false).wrong).toEqual([])
    expect(compare(bodies, true).wrong).toEqual([])
  }, 60_000)

  it("reads a trailer the door accepts in any case, which the old display parser dropped", () => {
    expect(coreTrailerError("[Formal: Res | Substrate: Mind | Horizon: Hours | Explicit: Yes | Epoch: 0.12]")).toBeNull()
    expect(parseTrailer("[Formal: Res | Substrate: Mind | Horizon: Hours | Explicit: Yes | Epoch: 0.12]")).toMatchObject({
      start: 0, formal: "Res", substrate: "mind", horizon: "hours", explicit: true, epoch: 0.12, error: null,
    })
  })

  it("reads the trailer at the end, never a trailer-shaped bracket quoted earlier", () => {
    const body = "quoted [formal: alia | substrate: matter | horizon: centuries | explicit: no | epoch: 0.30] mid-body, then\n[formal: forma | substrate: mind | horizon: hours | explicit: yes | epoch: 0.01]"
    expect(parseTrailer(body)).toMatchObject({ formal: "forma", substrate: "mind", explicit: true, epoch: 0.01 })
    expect(bodyWithoutTrailer(body)).toBe("quoted [formal: alia | substrate: matter | horizon: centuries | explicit: no | epoch: 0.30] mid-body, then")
    expect(parseTrailer("quoted [formal: alia | substrate: matter | horizon: centuries | explicit: no | epoch: 0.30] mid-body only.")).toBeNull()
  })

  it("takes the leftmost opening from which the whole trailer matches, as exec does", () => {
    expect(matchTrailer("[formal: [formal: inner | substrate: mind | horizon: hours | explicit: yes | epoch: 0.01]"))
      .toMatchObject({ index: 0, formal: "[formal: inner" })
    expect(matchTrailer(`[formal: a | substrate: mind] ${GOOD}`)).toMatchObject({ index: 30, formal: "forma" })
  })

  it("gives a standing trailer's field only where the door's rule for that field accepts it", () => {
    expect(parseTrailer("x [formal: forma | substrate: language | horizon: a day | explicit: yes | epoch: 1.00]")).toMatchObject({
      formal: "forma", substrate: null, horizon: null, explicit: true, epoch: null,
      raw: { substrate: "language", horizon: "a day", epoch: "1.00" },
      error: 'Law 6 substrate is mind, behavior or matter — not "language"',
    })
    expect(parseTrailer("x [formal: | substrate: mind | horizon: hours | explicit: no | epoch: 0.05]")).toMatchObject({
      formal: null, substrate: "mind", horizon: "hours", explicit: false, epoch: 0.05,
    })
  })
})

// ── Amendment 17's four-field trailer ───────────────────────────────────────────────────────────

// Part G item 5 (keeper's decision 27): a definition filed from the amendment's activation ends with four fields, the
// epoch gone, and /api/graph and /api/entries/:id read their trailer fields with parseTrailer. Asked for them (from the
// amendment's dial on, readsFourFields), it reads the four as the core's finder (findTrailerA17) does, and only where the
// five do not end the body, so every body the five-field reading parses is parsed as before; not asked, it reads as
// release 50 did. The differential above holds both readings on the whole corpus.
describe("parseTrailer reads Amendment 17's four-field trailer as the core finds it, once the record holds it", () => {
  const FOUR = "[formal: nucleus systematis | substrate: matter | horizon: centuries | explicit: yes]"

  it("reads the four fields, and no epoch, from a body that ends with them", () => {
    const body = `An operating-system kernel mediates access.\ne.g.: the Linux kernel; XNU\n${FOUR}\n`
    expect(parseTrailer(body, true)).toEqual({
      start: body.indexOf("[formal"), text: FOUR,
      raw: { formal: "nucleus systematis", substrate: "matter", horizon: "centuries", explicit: "yes" },
      formal: "nucleus systematis", substrate: "matter", horizon: "centuries", explicit: true, epoch: null, error: null,
    })
    expect(findTrailerA17(body)).toMatchObject({ index: body.indexOf("[formal") })
    // and the carving is what comes before that trailer, the examples clause with it
    expect(bodyWithoutTrailer(body, true)).toBe("An operating-system kernel mediates access.\ne.g.: the Linux kernel; XNU")
    expect(bodyWithoutTrailer(`quoted ${FOUR} mid-body only.`, true)).toBe(`quoted ${FOUR} mid-body only.`)
  })

  it("reads them not at all with the amendment's dial absent: release 50's reading, no trailer and the body whole", () => {
    const body = `An operating-system kernel mediates access.\n${FOUR}\n`
    expect(parseTrailer(body)).toBeNull()
    expect(bodyWithoutTrailer(body)).toBe(body.trim())
    expect(readsFourFields({ dials: GENESIS_DIALS })).toBe(false)
    expect(readsFourFields(null)).toBe(false)
    expect(readsFourFields({ dials: { ...GENESIS_DIALS, AMENDMENT_17_VERSION: 1 } })).toBe(true)
  })

  it("gives a field only where the four-field door's rule accepts it, with that door's refusal", () => {
    const body = "x [Formal: Res | Substrate: Language | Horizon: HOURS | Explicit: maybe]"
    expect(parseTrailer(body, true)).toMatchObject({
      formal: "Res", substrate: null, horizon: "hours", explicit: null, epoch: null,
      error: 'Law 6 substrate is mind, behavior or matter — not "Language"',
    })
    expect(parseTrailer(body, true)!.error).toBe(coreTrailerError(body, 4))
  })

  it("keeps the five-field reading wherever the five fields end the body, epoch and all", () => {
    const five = "x [formal: forma | substrate: mind | horizon: hours | explicit: yes | epoch: 0.01]"
    expect(findTrailerA17(five)).toBeNull()
    for (const fourFields of [false, true]) {
      expect(parseTrailer(five, fourFields)).toMatchObject({ raw: { epoch: "0.01" }, epoch: 0.01, error: null })
    }
  })

  it("reads no trailer quoted mid-body, or cut short, in either shape", () => {
    expect(parseTrailer(`quoted ${FOUR} mid-body only.`, true)).toBeNull()
    expect(parseTrailer("x [formal: a | substrate: mind | horizon: hours]", true)).toBeNull()
    expect(parseTrailer("x [formal: a | substrate: mind | horizon: hours | epoch: 0.01]", true)).toBeNull()
  })
})

// ── linear time ────────────────────────────────────────────────────────────────────────────────

/** The bodies that freeze the door's expression (seconds to minutes), at the 8,000-character limit. */
function pathologicalBodies(size = 8000): Array<[string, string]> {
  const fill = (unit: string, head = "", tail = "") => head + unit.repeat(Math.max(0, Math.floor((size - head.length - tail.length) / unit.length))) + tail
  const ws16 = " ".repeat(16)
  const crafted = `[formal:${ws16}a${ws16}|${ws16}substrate${ws16}:${ws16}mind${ws16}|${ws16}horizon${ws16}:${ws16}hours${ws16}|${ws16}explicit${ws16}:${ws16}yes${ws16}|${ws16}epoch${ws16}:${ws16}0.01${ws16}x`
  return [
    ["one field of spaces that never closes", fill(" ", "[formal: a | substrate: ")],
    ["a formal field of spaces that never closes", fill(" ", "[formal:")],
    ["whitespace runs of 16 in every field, then no ']'", fill(crafted)],
    ["the same, Unicode whitespace", fill(crafted.replace(/ /g, "\u3000"))],
    ["openings, each followed by spaces", fill(`[formal:${" ".repeat(40)}`)],
    ["openings and pipes", fill("[formal: a | substrate: b | horizon: c | ")],
    ["four good fields over and over, no epoch", fill("[formal: a | substrate: mind | horizon: hours | explicit: yes | ")],
    ["only '['", fill("[")],
    ["only '|'", fill("|")],
    ["only ']'", fill("]")],
    ["only spaces", fill(" ")],
    ["a good trailer after a sea of broken openings", fill("[formal: a | substrate:   ", "", GOOD)],
    ["a good trailer whose formal name is mostly spaces", fill(" ", "[formal: a", "b | substrate: mind | horizon: hours | explicit: yes | epoch: 0.01]")],
    ["a good trailer with every field padded", `[formal:${" ".repeat(1700)}a${" ".repeat(1700)}|substrate:${" ".repeat(1300)}mind${" ".repeat(1300)}| horizon: hours | explicit: yes | epoch: 0.01${" ".repeat(1700)}]`],
  ]
}

function fastest(run: () => unknown, times = 3): number {
  let best = Infinity
  for (let i = 0; i < times; i++) {
    const t0 = performance.now()
    run()
    best = Math.min(best, performance.now() - t0)
  }
  return best
}

describe("the reader runs in linear time", () => {
  it("reads every pathological body at the 8,000-character limit in well under 50 ms", () => {
    const slow: string[] = []
    for (const [name, body] of pathologicalBodies()) {
      expect(body.length, name).toBeGreaterThan(7500)
      const ms = fastest(() => { trailerError(body); parseTrailer(body, true); bodyWithoutTrailer(body, true); trailerOpenings(body) })
      if (ms >= 10) slow.push(`${name}: ${ms.toFixed(2)} ms`)
    }
    expect(slow).toEqual([])
  })

  it("reads a body at the whole request ceiling (256 KiB) in well under 50 ms", () => {
    for (const [name, body] of pathologicalBodies(262_144)) {
      const ms = fastest(() => { trailerError(body); trailerOpenings(body) })
      expect(ms, name).toBeLessThan(50)
    }
  })
})
