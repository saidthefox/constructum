// Test vectors for Amendment 17's correction (CONTEST_FILED mode CORRECT, Part O item 2), computed by the
// core itself, so the toolbox (Python), the MCP (JavaScript) and any other surface that checks a correction
// before it sends one is held to answers the door gave, byte for byte (Part O item 7.3; Part P rider 2 item 6).
//
//   APP_ROOT=<app checkout> <app>/node_modules/.bin/tsx make_correction_vectors.mjs > correction-vectors.json   (Node 24)
//
// APP_ROOT is a checkout of systema-constructum carrying Amendment 17's core (src/core/corrections.ts); APP_COMMIT,
// when given, is recorded with the file hashes. Nothing here re-implements the door: every answer is the core's
// (correctionValueError, canonicalPartValue, partHash, validate, replaceOnlyCorrects, correctedDefinitionBody). The
// one exception is `route`, the contest route's own checks on a correction's value before it builds the command
// (src/app/api/contest/route.ts, fileCorrection), restated below in its words; the run stops if the route's source
// no longer carries those words, as make_trailer_vectors.mjs restates the definitions route.
//
// Sections (every string is JSON; a lone surrogate is written \udXXX):
//   messages     the door's and the route's fixed refusals, by name
//   limits       the bounds a value meets (UTF-16 code units, as JavaScript's .length counts; ITEM_CHARS in code points)
//   parts        the parts a correction may name, by target kind
//   jsSpaces     every code point JavaScript's \s matches (what folds and trims)
//   defaultIgnorables  [first, last] ranges of every code point \p{Default_Ignorable_Code_Point} matches here
//   door         [part, value, door, route, sent]: door = correctionValueError(part, value) (null = admitted);
//                route = what POST /api/contest answers the value before the command (null = it is sent);
//                sent = the value the route sends (a scope is sent trimmed), null when refused
//   kinds        [targetType, part, value, answer]: the door on a standing, unattested act filed after activation
//   same         [part, value, canonical, hash]: the reading of the same value (decisions 54 and 55):
//                canonical = canonicalPartValue(part, value), hash = partHash(part, value)
//   pairs        [part, a, b, same]: whether the door reads a and b as one value (canonical(a) === canonical(b))
//                Some same and pairs values hold code points Unicode assigned after 13.0 (the Mac Mini's Python 3.9)
//                or 15.0 (the hub's Python 3.12): U+A7C0, U+A7DC, U+113C2. A surface on a runtime that does not
//                assign one reads such a row as undecided and sends (spec.md 0.2): it never claims "the same".
//   refusals     [case, targetType, part, history, value, door, client]: the door on an act whose part was filed as
//                history.filed (null: an entry filed before activation, whose scope the core never hashed, its scope
//                as filed then in history.scopeAsFiled, read by a surface and never by the core; its referent THING)
//                and then corrected, upheld, to each of history.corrected in turn; client = what a surface that reads the
//                act's text (as filed, and each correction's value) refuses by the same reading, where it differs
//                from the door only because the door cannot see a value it never hashed (decision 53's limit)
//   states       [case, targetType, targetId, part, value, answer]: the door's other refusals (target, status,
//                head, filed before activation, a live contest, the balance, a defect named, the dial absent)
//   rider2       [targetBody, successorBody, targetFiledAfter, refused]: Part P rider 2 (replaceOnlyCorrects) on a
//                definition filed after activation (targetFiledAfter true: it carries a prose hash) or before it
//                (false: never refused); refused = the REPLACE is refused with messages.REPLACE_ONLY_CORRECTS
//   shown        [body, corrections, shown, doorOk, routeTooLong]: correctedDefinitionBody(body, corrections), and
//                whether that shown body passes the amended door's Law 6 and Law 6b checks; routeTooLong is the
//                contest route's refusal of a correction whose shown body would pass 8,000 code units (or null)

import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

const APP = resolve(process.env.APP_ROOT || process.cwd())
const load = rel => import(pathToFileURL(join(APP, rel)).href)
const corrections = await load("src/core/corrections.ts")
const ladder = await load("src/core/ladder.ts")
const reducer = await load("src/core/reducer.ts")
const definitions = await load("src/core/definitions.ts")
const { LIMITS, firstTooLong } = await load("src/core/limits.ts")
const { correctionValueError, canonicalPartValue, partHash, entryPartHashes, definitionPartHashes, correctedDefinitionBody } = corrections

// ── the contest route's own checks on the value (src/app/api/contest/route.ts, fileCorrection) ─────────────────
const ROUTE_FILE = "src/app/api/contest/route.ts"
const routeSource = readFileSync(join(APP, ROUTE_FILE), "utf8")
const guardSource = readFileSync(join(APP, "src/lib/trailerGuard.ts"), "utf8")
const TRAILER_FORMAL_MAX = Number(/export const TRAILER_FORMAL_MAX = (\d+)/.exec(guardSource)?.[1])
const SCOPE_BLANK = "a corrected scope is one sentence asserting why the construct is human-made and structured to persist — not blank"
const FORMAL_TOO_LONG = (n) => `the Law 6 trailer's formal name is ${n} characters; the limit is ${TRAILER_FORMAL_MAX} — a formal name is a name, not a description`
const SHOWN_TOO_LONG = (big) => `the definition as it would show once corrected is too long: ${big}`
for (const words of [
  SCOPE_BLANK,
  "the Law 6 trailer's formal name is ${value.trim().length} characters; the limit is ${TRAILER_FORMAL_MAX} — a formal name is a name, not a description",
  "the definition as it would show once corrected is too long: ${big}",
  'firstTooLong([["definition body, as corrected", shown, LIMITS.DEFINITION_BODY]])',
  'part === "scope" && typeof raw === "string" && !raw.trim()',
  'const value = part === "scope" && typeof raw === "string" ? raw.trim() : raw',
  'part === "formal" && typeof value === "string" && value.trim().length > TRAILER_FORMAL_MAX',
]) {
  if (!routeSource.includes(words)) {
    process.stderr.write(`${ROUTE_FILE} no longer carries: ${words}\nrestate the route's checks here before generating\n`)
    process.exit(1)
  }
}
if (!Number.isSafeInteger(TRAILER_FORMAL_MAX)) { process.stderr.write("TRAILER_FORMAL_MAX not found\n"); process.exit(1) }

/** What POST /api/contest answers a correction's value before it builds the command, or null; and what it sends. */
function routeAnswer(part, raw) {
  if (part === "scope" && typeof raw === "string" && !raw.trim()) return [SCOPE_BLANK, null]
  const value = part === "scope" && typeof raw === "string" ? raw.trim() : raw
  const why = correctionValueError(part, value)
  if (why) return [why, null]
  if (part === "formal" && typeof value === "string" && value.trim().length > TRAILER_FORMAL_MAX) return [FORMAL_TOO_LONG(value.trim().length), null]
  return [null, value]
}

// ── Unicode as the core reads it ──────────────────────────────────────────────────────────────────────────────
const jsSpaces = []
for (let code = 0; code < 0x10000; code++) if (/\s/.test(String.fromCharCode(code))) jsSpaces.push(code)
const defaultIgnorables = []
{
  const di = /^\p{Default_Ignorable_Code_Point}$/u
  let start = -1
  for (let code = 0; code <= 0x110000; code++) {
    const hit = code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) && di.test(String.fromCodePoint(code))
    if (hit && start < 0) start = code
    if (!hit && start >= 0) { defaultIgnorables.push([start, code - 1]); start = -1 }
  }
}

// ── values ────────────────────────────────────────────────────────────────────────────────────────────────────
const SCOPE = "People made the kernel to share one machine among many programs, and keep it so by maintaining its source."
const ZW = { ZWSP: "​", ZWNJ: "‌", ZWJ: "‍", WJ: "⁠", SHY: "­", BOM: "﻿", LRM: "‎", RLM: "‏",
  VS16: "️", CGJ: "͏", MVS: "᠎", TAG: "\u{e0041}", HF: "ㅤ" }
const x = n => "x".repeat(n)
const astral = "\u{1d400}" // MATHEMATICAL BOLD CAPITAL A: one code point, two UTF-16 code units
const VALUES = {
  scope: [
    SCOPE, `  ${SCOPE}\n`, SCOPE.toUpperCase(), SCOPE.replace("kernel", "ker​nel"), SCOPE.replace("source", "sou­rce"),
    "Café owners made it.", "Café owners made it.", "People made it | for ] reasons [formal: x].",
    "", " ", "\t\n", "　", "﻿", "​", `${ZW.ZWJ}${ZW.WJ}`, " x ",
    x(LIMITS.SCOPE), x(LIMITS.SCOPE + 1), x(LIMITS.SCOPE - 1) + astral, `  ${x(LIMITS.SCOPE)}  `, ` ${x(LIMITS.SCOPE - 1)}${astral} `,
    "\ud800 a lone surrogate", 42, null, true,
  ],
  referent: [
    "THING", "CONCEPT", "WORD", "thing", "Concept", " WORD", "WORD ", `WORD${ZW.ZWSP}`, "ＷＯＲＤ", "PERSON", "",
    "THINGS", x(LIMITS.DEFINITION_BODY + 1), 3, null,
  ],
  formal: [
    "nucleus systematis", "Nucleus Systematis", "  nucleus systematis  ", "res", "a [b", "x [formal: y", "e.g.: a; b", "a\nb",
    "rés", "rés", "​", `nucleus${ZW.ZWJ}systematis`, "", "   ", "\t", "a | b", "a ] b", "a]", "|",
    x(TRAILER_FORMAL_MAX), x(TRAILER_FORMAL_MAX + 1), ` ${x(TRAILER_FORMAL_MAX)} `, astral.repeat(TRAILER_FORMAL_MAX / 2),
    astral.repeat(TRAILER_FORMAL_MAX / 2 + 1), x(LIMITS.DEFINITION_BODY), x(LIMITS.DEFINITION_BODY + 1), "\ud800", 7, null,
  ],
  substrate: [
    "mind", "behavior", "matter", "Matter", "BEHAVIOR", " mind ", "mind\n", "language", "behaviour", "mind|behavior", "mind]",
    "", "  ", `mind${ZW.ZWSP}`, "ｍｉｎｄ", "mınd", "MİND", "mind mind",
  ],
  horizon: [
    "a moment", "hours", "a life", "generations", "centuries", "as-long-as-us", "A Life", " generations ", "AS-LONG-AS-US",
    "a  life", "a life", "forever", "century", "", `hours${ZW.SHY}`, "hours | a life",
  ],
  explicit: ["yes", "no", "Yes", "NO", " yes ", "maybe", "yeſ", "y", "true", "", "yes]", `no${ZW.WJ}`, "nо"],
  examples: [
    "e.g.: the Linux kernel; FreeBSD's kernel", "e.g.: the Linux kernel; FreeBSD's kernel; XNU | not: the Mach microkernel's user-space servers",
    "E.G. : A; B", "  e.g.: A; B  \n", "e.g.:A;B", "e.g.: knot: a tie; B", "e.g.: A; B]", "e.g.: café; café",
    `e.g.: ${x(120)}; B`, `e.g.: ${x(121)}; B`, `e.g.: ${astral.repeat(120)}; B`, `e.g.: ${astral.repeat(121)}; B`,
    "e.g.: A; B; C; D; E; F", "e.g.: A; B | not: C; D; E",
    "A; B", "the kernels e.g.: A; B", "xe.g.: A; B", "e.g.: A", "e.g.: A; B; C; D; E; F; G", "e.g.: A; B | not: C; D; E; F",
    "e.g.: A; B; not: C", "e.g.: A; NOT : B", "e.g.: A; B | C", "e.g.: A; B | not: C | not: D", "e.g.: A; a", "e.g.: A; B | not: a",
    "e.g.: A;  ; B", "e.g.: A; B;", "e.g.: A; B | not:", "e.g.: A; B | not: ;", `e.g.: ${ZW.ZWSP}; B`, "e.g.: A; B e.g.: C; D",
    "e.g.: A; B; e.g.: C", "e.g.: A; B [formal: x | substrate: mind | horizon: hours | explicit: no]", "", "   ",
    `e.g.: A; B${" ".repeat(LIMITS.DEFINITION_BODY)}`, 1, null,
  ],
}
const BAD_PARTS = ["name", "prose", "Scope", "EXAMPLES", "", null]

// ── the door, stateless ───────────────────────────────────────────────────────────────────────────────────────
const door = []
for (const [part, values] of Object.entries(VALUES)) {
  for (const value of values) {
    const [route, sent] = routeAnswer(part, value)
    door.push([part, value, correctionValueError(part, value), route, sent])
  }
}
for (const part of BAD_PARTS) {
  const [route, sent] = routeAnswer(part, SCOPE)
  door.push([part, SCOPE, correctionValueError(part, SCOPE), route, sent])
}

// ── a world the door reads: one GENESIS with Amendments 15, 16 and 17 in force, acts set beside it ───────────────
const COIN = 100_000_000n
const DAY = 86_400_000
const T0 = "2027-03-01T00:00:00.000Z"
const KEYS = { court: "fp-court", governance: "fp-gov", sequencer: "fp-seq" }
const DIALS_A16 = {
  A7_ACTIVE: false, CONTEST_AGENTS_OPEN: true, HUMAN_RESET_LIMIT: 1, CONTEST_DEFECT_REQUIRED: true,
  PAYOFF_RULE_VERSION: 2, CONCURRENCE_BONUS_MILLI: 0, SOFT_FORFEIT_PERMILLE: 500, REJECTION_DEBIT_MILLI: 1000, CHALLENGE_TTL_MS: 7 * DAY,
  AMENDMENT_16_VERSION: 1, ATTESTATIONS_PER_DAY: 24,
}
const DIALS_A17 = { ...DIALS_A16, AMENDMENT_17_VERSION: 1, CORRECT_AWARD_BASE: 100_000_000, CORRECT_AWARD_REP_MILLI: 1000 }

const CARVE = "An operating-system kernel is the privileged program that mediates every process's access to the processor, memory and devices; it persists as maintained source and the system-call interface programs are written against."
const CLAUSE = "e.g.: the Linux kernel; FreeBSD's kernel; XNU | not: the Mach microkernel's user-space servers"
const TRAILER = "[formal: nucleus systematis | substrate: matter | horizon: generations | explicit: yes]"
const BODY = `${CARVE}\n${CLAUSE}\n${TRAILER}`
const BODY_V1 = `${CARVE}\ne.g.: the Linux kernel; XNU\n${TRAILER}`

function world(dials = DIALS_A17) {
  const genesis = { seq: 0, ts: T0, kind: "GENESIS", v: 1, actor: KEYS.governance, payload: { keys: { ...KEYS }, dials: { ...dials } }, sig: "g" }
  const state = reducer.initState(genesis)
  state.seq = 100
  const actor = (fp, entityType, coins) => {
    state.actors[fp] = { fp, entityType, entityId: fp.slice(3), label: fp, publicKey: "pk", repMilli: 10_000n, balanceBase: coins * COIN,
      openStakeMilli: 0n, lastVoteTs: null, filing: null }
  }
  actor("fp-author", "agent", 10n)
  actor("fp-corrector", "agent", 10n)
  actor("fp-poor", "agent", 1n)
  return state
}
const ENTRY = (state, id, extra = {}) => (state.acts[id] = {
  id, kind: "ENTRY", authorFp: "fp-author", status: "ACCEPTED", filedSeq: 50, contentHash: "c".repeat(64), nameNorm: id, ...extra,
})
const DEFINITION = (state, id, entryId, extra = {}) => (state.acts[id] = {
  id, kind: "DEFINITION", authorFp: "fp-author", status: "ACCEPTED", filedSeq: 51, contentHash: "d".repeat(64), entryId, version: 1, ...extra,
})
const filedAfter = {
  entry: (scope, referent) => ({ partHashes: entryPartHashes(scope, referent), ...(referent && referent !== "THING" ? { referent } : {}) }),
  definition: body => ({ partHashes: definitionPartHashes(body) }),
}

const contest = (state, targetType, targetId, part, value, extra = {}) => reducer.validate(state, {
  kind: "CONTEST_FILED", v: 1, actor: extra.actor ?? "fp-corrector", ts: "2027-03-02T00:00:00.000Z",
  payload: { targetType, targetId, mode: "CORRECT", correction: { part, value }, reasoning: `[${part}] the value is wrong`, ...(extra.payload ?? {}) },
})

// Each door vector's value is put to the whole door too, on a target that holds the part: a value the value door
// refuses must be refused by validate in the same words, so `door` is what the record's door says.
{
  const state = world()
  ENTRY(state, "e1", filedAfter.entry(SCOPE, null))
  DEFINITION(state, "d1", "e1", filedAfter.definition(BODY))
  for (const [part, value, said] of door) {
    const target = part === "scope" || part === "referent" || !Object.keys(VALUES).includes(part) ? ["ENTRY", "e1"] : ["DEFINITION", "d1"]
    const whole = contest(state, target[0], target[1], part, value)
    // admitted by the value door, the whole door admits it too, unless it is the value the part holds now
    const agrees = said === null ? whole === null || whole === ladder.CORRECT_NO_CHANGE : whole === said
    if (!agrees) {
      process.stderr.write(`the door's answer differs from the value door's on ${part} ${JSON.stringify(value)}: ${whole} / ${said}\n`)
      process.exit(1)
    }
  }
}

// ── every part on every kind of target ──────────────────────────────────────────────────────────────────────────
const NEW_VALUE = {
  scope: "People made the kernel so that programs share one machine safely; it is kept by its maintainers' releases.",
  referent: "CONCEPT", formal: "nucleus operandi", substrate: "behavior", horizon: "centuries", explicit: "no",
  examples: "e.g.: the Linux kernel; XNU",
}
const kinds = []
{
  const state = world()
  ENTRY(state, "e1", filedAfter.entry(SCOPE, null))
  ENTRY(state, "e2")
  DEFINITION(state, "d1", "e1", filedAfter.definition(BODY))
  state.acts.g1 = { id: "g1", kind: "EDGE", authorFp: "fp-author", status: "ACCEPTED", filedSeq: 52, contentHash: "e".repeat(64), fromEntryId: "e1", toEntryId: "e2", edgeType: "DEPENDS_ON" }
  state.acts.l1 = { id: "l1", kind: "LABEL", authorFp: "fp-author", status: "ACCEPTED", filedSeq: 53, contentHash: "f".repeat(64), entryId: "e1", nameNorm: "noyau" }
  const ids = { ENTRY: "e1", DEFINITION: "d1", EDGE: "g1", LABEL: "l1" }
  for (const [targetType, targetId] of Object.entries(ids)) {
    for (const [part, value] of Object.entries(NEW_VALUE)) kinds.push([targetType, part, value, contest(state, targetType, targetId, part, value)])
  }
}

// ── the same value ────────────────────────────────────────────────────────────────────────────────────────────
const SAME = {
  scope: [SCOPE, `  ${SCOPE}  `, SCOPE.replace(/ /g, "\n\t "), SCOPE.toUpperCase(), SCOPE.replace("kernel", "ker​nel"),
    SCOPE.replace("kernel", "ker­nel"), SCOPE.replace("kernel", "ker‍nel"), SCOPE.replace("kernel", "ker‌nel"),
    SCOPE.replace("kernel", "ker⁠nel"), `﻿${SCOPE}`, SCOPE.replace("People", "‎People"), SCOPE.replace(".", "️."),
    SCOPE.replace("kernel", "ker\u{e0041}nel"), SCOPE.replace(",", ""), "Café owners made it.", "Café owners made it.",
    "Cafe​́ owners made it.", "Ångström made it.", "Ångström made it.", "가 made it.", "가 made it.",
    "a b", "a b", "a　b", "a b", "a\u0085b", "a᠎b", "aㅤb", "\ud800", "",
    "\u{113c2}\u{113c2} made it.", "\u{113c5} made it."],
  referent: ["THING", "CONCEPT", "WORD", "thing"],
  formal: ["nucleus systematis", "Nucleus Systematis", "NUCLEUS  SYSTEMATIS", " nucleus systematis ", "nucleus​systematis",
    "nucleus​ systematis", "rés", "rés", "RÉS", "İstanbul", "i̇stanbul", "istanbul", "ΣΟΦΟΣ",
    "σοφος", "σοφοσ", "STRASSE", "straße", "STRAẞE", "Kelvin", "kelvin", "\ua7c0", "\ua7c1", "\ua7dc", "\u019b"],
  substrate: ["matter", "Matter", " MATTER ", "matter​", "behavior"],
  horizon: ["generations", "Generations", " generations ", "a life", "A  Life", "a life"],
  explicit: ["yes", "YES", " Yes ", "no"],
  examples: [CLAUSE, "e.g.: XNU; the Linux kernel; FreeBSD's kernel | not: the Mach microkernel's user-space servers",
    "E.G. :  xnu ;THE LINUX KERNEL;freebsd's kernel|NOT: The Mach microkernel's user-space servers",
    "e.g.: the Linux kernel; FreeBSD's kernel; XNU", "e.g.: the Linux kernel; FreeBSD's kernel; XNU | not: the Mach microkernel's user-space servers; Minix",
    "e.g.: the Linux kernel; XNU | not: FreeBSD's kernel; the Mach microkernel's user-space servers",
    "e.g.: the Linux​ kernel; FreeBSD’s kernel; XNU | not: the Mach microkernel's user-space servers",
    "e.g.: café; b", "e.g.: café; B", "e.g.: Ａ; \u{1d400}", "e.g.: \u{1d400}; Ａ", "e.g.: b; a; a", "e.g.: a; b"],
  prose: [`${CARVE}\n`, `${CARVE} `, CARVE.replace(/ /g, "  "), CARVE.replace("kernel", "ker­nel"), CARVE.replace("kernel", "Kernel"),
    CARVE.replace(";", ","), CARVE.normalize("NFD")],
}
const same = []
for (const [part, values] of Object.entries(SAME)) for (const value of values) same.push([part, value, canonicalPartValue(part, value), partHash(part, value)])
const pairs = []
for (const [part, values] of Object.entries(SAME)) {
  for (let i = 0; i < values.length; i++) for (let j = i + 1; j < values.length; j++) {
    pairs.push([part, values[i], values[j], canonicalPartValue(part, values[i]) === canonicalPartValue(part, values[j])])
  }
}

// ── the no-change and reversion refusals, with the history a surface reads ───────────────────────────────────────
// history: { filed, corrected: [...] } — the value the part was filed with (null: an entry filed before activation,
// whose scope the core never hashed; its referent the core always knows) and each upheld correction's value in order.
const S = [SCOPE, NEW_VALUE.scope, "People made the kernel to arbitrate a machine among programs; maintainers keep it in releases."]
const CASES = [
  ["no change: the scope as filed", "ENTRY", "scope", { filed: S[0], corrected: [] }, S[0]],
  ["no change: the scope re-spaced", "ENTRY", "scope", { filed: S[0], corrected: [] }, `${S[0].replace(/ /g, "  ")}\n`],
  ["no change: the scope with a zero-width space", "ENTRY", "scope", { filed: S[0], corrected: [] }, S[0].replace("kernel", "ker​nel")],
  ["no change: the scope with a joiner (decision 54's side effect)", "ENTRY", "scope", { filed: S[0], corrected: [] }, S[0].replace("kernel", "ker‍nel")],
  ["a change: the scope recased", "ENTRY", "scope", { filed: S[0], corrected: [] }, S[0].toUpperCase()],
  ["no change: the scope as last corrected", "ENTRY", "scope", { filed: S[0], corrected: [S[1]] }, S[1]],
  ["reversion: the scope as filed, once corrected", "ENTRY", "scope", { filed: S[0], corrected: [S[1]] }, S[0]],
  ["reversion: the scope as filed, decomposed", "ENTRY", "scope", { filed: "Café owners made it.", corrected: [S[1]] }, "Café owners made it."],
  ["reversion: an earlier correction", "ENTRY", "scope", { filed: S[0], corrected: [S[1], S[2]] }, S[1]],
  ["a change: a third value", "ENTRY", "scope", { filed: S[0], corrected: [S[1]] }, S[2]],
  ["old entry: its scope as filed (the door cannot see it)", "ENTRY", "scope", { filed: null, scopeAsFiled: S[0], corrected: [] }, S[0]],
  ["old entry: its scope as filed, once corrected (the door cannot see it)", "ENTRY", "scope", { filed: null, scopeAsFiled: S[0], corrected: [S[1]] }, S[0]],
  ["old entry: its scope as last corrected", "ENTRY", "scope", { filed: null, scopeAsFiled: S[0], corrected: [S[1]] }, S[1]],
  ["old entry: an earlier correction", "ENTRY", "scope", { filed: null, scopeAsFiled: S[0], corrected: [S[1], S[2]] }, S[1]],
  ["no change: the referent THING by default", "ENTRY", "referent", { filed: "THING", corrected: [] }, "THING"],
  ["old entry: no change, its referent THING", "ENTRY", "referent", { filed: null, corrected: [] }, "THING"],
  ["old entry: a change, THING to CONCEPT", "ENTRY", "referent", { filed: null, corrected: [] }, "CONCEPT"],
  ["old entry: reversion, back to THING", "ENTRY", "referent", { filed: null, corrected: ["CONCEPT"] }, "THING"],
  ["old entry: CONCEPT then WORD", "ENTRY", "referent", { filed: null, corrected: ["CONCEPT"] }, "WORD"],
  ["no change: the referent as last corrected", "ENTRY", "referent", { filed: "THING", corrected: ["WORD"] }, "WORD"],
  ["no change: formal recased", "DEFINITION", "formal", { filed: "nucleus systematis", corrected: [] }, "Nucleus Systematis"],
  ["reversion: formal recased", "DEFINITION", "formal", { filed: "nucleus systematis", corrected: ["nucleus operandi"] }, "NUCLEUS SYSTEMATIS"],
  ["a change: formal", "DEFINITION", "formal", { filed: "nucleus systematis", corrected: [] }, "nucleus operandi"],
  ["no change: substrate in capitals", "DEFINITION", "substrate", { filed: "matter", corrected: [] }, "MATTER"],
  ["reversion: substrate", "DEFINITION", "substrate", { filed: "matter", corrected: ["behavior"] }, "Matter"],
  ["no change: horizon spaced", "DEFINITION", "horizon", { filed: "generations", corrected: [] }, " generations "],
  ["no change: explicit", "DEFINITION", "explicit", { filed: "yes", corrected: [] }, "Yes"],
  ["a change: explicit", "DEFINITION", "explicit", { filed: "yes", corrected: [] }, "no"],
  ["no change: examples reordered", "DEFINITION", "examples", { filed: CLAUSE, corrected: [] }, "e.g.: XNU; the Linux kernel; FreeBSD's kernel | not: the Mach microkernel's user-space servers"],
  ["no change: examples recased and re-spaced", "DEFINITION", "examples", { filed: CLAUSE, corrected: [] }, "E.G.: xnu;THE LINUX KERNEL ;freebsd's kernel | NOT:the mach microkernel's user-space servers"],
  ["a change: a near-miss dropped", "DEFINITION", "examples", { filed: CLAUSE, corrected: [] }, "e.g.: the Linux kernel; FreeBSD's kernel; XNU"],
  ["a change: an example moved to the near-misses", "DEFINITION", "examples", { filed: CLAUSE, corrected: [] }, "e.g.: the Linux kernel; XNU | not: FreeBSD's kernel; the Mach microkernel's user-space servers"],
  ["reversion: examples reordered", "DEFINITION", "examples", { filed: CLAUSE, corrected: ["e.g.: the Linux kernel; XNU"] }, "e.g.: XNU; FreeBSD's kernel; the Linux kernel | not: the Mach microkernel's user-space servers"],
]
const refusals = []
for (const [name, targetType, part, history, value] of CASES) {
  const state = world()
  const scope = history.filed === null ? (history.scopeAsFiled ?? SCOPE) : (part === "scope" ? history.filed : SCOPE)
  const referent = part === "referent" && history.filed ? history.filed : null
  ENTRY(state, "e1", history.filed === null ? {} : filedAfter.entry(scope, referent))
  let target = "e1"
  if (targetType === "DEFINITION") {
    const fields = { formal: "nucleus systematis", substrate: "matter", horizon: "generations", explicit: "yes", [part]: history.filed }
    const clause = part === "examples" ? history.filed : CLAUSE
    const body = `${CARVE}\n${clause}\n[formal: ${fields.formal} | substrate: ${fields.substrate} | horizon: ${fields.horizon} | explicit: ${fields.explicit}]`
    DEFINITION(state, "d1", "e1", filedAfter.definition(body))
    target = "d1"
  }
  // each upheld correction as applyUpheldCorrection records it: the new value's hash and the hash it replaced
  const act = state.acts[target]
  history.corrected.forEach((v, i) => {
    const replacedHash = corrections.standingPartHash(act, part)
    act.corrections = [...(act.corrections ?? []), { challengeId: `c${i}`, part, valueHash: partHash(part, v), ...(replacedHash ? { replacedHash } : {}), atSeq: 60 + i }]
    if (part === "referent") { if (v === "THING") delete act.referent; else act.referent = v }
  })
  const said = contest(state, targetType, target, part, value)
  // what a surface reading the act's text refuses by the core's reading: the value standing, then the values replaced
  const asFiled = history.filed ?? (part === "scope" ? (history.scopeAsFiled ?? SCOPE) : "THING")
  const values = [asFiled, ...history.corrected]
  const c = v => canonicalPartValue(part, v)
  const client = c(values[values.length - 1]) === c(value) ? ladder.CORRECT_NO_CHANGE
    : values.slice(0, -1).some(v => c(v) === c(value)) ? ladder.CORRECT_NO_REVERSION : null
  // the core checks reversion before no-change: a value both replaced and standing cannot occur, as an upheld
  // correction never names the value standing; so the two orders agree on every history a record can hold
  refusals.push([name, targetType, part, history, value, said, client])
  if (said !== client && !(history.filed === null && part === "scope")) {
    process.stderr.write(`a surface's reading differs from the door's beyond decision 53's limit: ${name}: ${said} / ${client}\n`)
    process.exit(1)
  }
}

// ── the door's other refusals ───────────────────────────────────────────────────────────────────────────────────
const states = []
{
  const state = world()
  ENTRY(state, "e1", filedAfter.entry(SCOPE, null))
  ENTRY(state, "e-old")
  ENTRY(state, "e-prov", { status: "PROVISIONAL" })
  ENTRY(state, "e-live", filedAfter.entry(SCOPE, null))
  ENTRY(state, "e-raid", filedAfter.entry(SCOPE, null))
  ENTRY(state, "e-stale", filedAfter.entry(SCOPE, null))
  DEFINITION(state, "d-prev", "e1", { ...filedAfter.definition(BODY_V1), version: 1, filedSeq: 51 })
  DEFINITION(state, "d1", "e1", { ...filedAfter.definition(BODY), version: 2, filedSeq: 54 })
  DEFINITION(state, "d-old", "e-old", { version: 1 })
  state.challenges["challenge:ENTRY:e-live:70"] = { id: "challenge:ENTRY:e-live:70", targetType: "ENTRY", targetId: "e-live", mode: "STRIKE", authorFp: "fp-author", status: "PENDING", filedSeq: 70 }
  state.raids["raid:ENTRY:e-raid:71"] = { id: "raid:ENTRY:e-raid:71", targetType: "ENTRY", targetId: "e-raid", status: "SCREEN", openedByFp: "fp-author", frozenAttestBase: null, advancedTs: null }
  state.raids["raid:ENTRY:e-stale:72"] = { id: "raid:ENTRY:e-stale:72", targetType: "ENTRY", targetId: "e-stale", status: "COALITION", openedByFp: "fp-author", frozenAttestBase: 1n, advancedTs: "2026-01-01T00:00:00.000Z" }
  // the attestations a correction ignores: an author's own and another's (Laws 22, 24, 31: never a raid)
  state.stakes["ENTRY:e1"] = [{ fp: "fp-author", side: "ATTEST", amountBase: COIN, status: "OPEN", payoutBase: 0n, placedSeq: 55 },
    { fp: "fp-corrector", side: "ATTEST", amountBase: COIN, status: "OPEN", payoutBase: 0n, placedSeq: 56 }]
  const push = (name, targetType, targetId, part, value, extra) => states.push([name, targetType, targetId, part, value, contest(state, targetType, targetId, part, value, extra)])
  push("admitted: an entry attested by others and its author (a correction takes the challenge screen)", "ENTRY", "e1", "scope", NEW_VALUE.scope)
  push("admitted: an entry from the genesis era, its referent", "ENTRY", "e-old", "referent", "WORD")
  push("admitted: an entry from the genesis era, its scope", "ENTRY", "e-old", "scope", NEW_VALUE.scope)
  push("a defect named", "ENTRY", "e1", "scope", NEW_VALUE.scope, { payload: { defect: "OUT_OF_SCOPE" } })
  push("a defect named, even blank", "ENTRY", "e1", "scope", NEW_VALUE.scope, { payload: { defect: "" } })
  push("no such target", "ENTRY", "e-none", "scope", NEW_VALUE.scope)
  push("a definition's part named on its entry", "ENTRY", "e1", "horizon", "centuries")
  push("an entry's id given as a DEFINITION", "DEFINITION", "e1", "horizon", "centuries")
  push("a provisional entry", "ENTRY", "e-prov", "scope", NEW_VALUE.scope)
  push("a definition that is not the head", "DEFINITION", "d-prev", "horizon", "centuries")
  push("the head", "DEFINITION", "d1", "horizon", "centuries")
  push("a definition filed before activation", "DEFINITION", "d-old", "horizon", "centuries")
  push("a challenge live on the target", "ENTRY", "e-live", "scope", NEW_VALUE.scope)
  push("a raid live on the target", "ENTRY", "e-raid", "scope", NEW_VALUE.scope)
  push("a raid's coalition past its clock (the sweep expires it)", "ENTRY", "e-stale", "scope", NEW_VALUE.scope)
  push("under 2 coins", "ENTRY", "e1", "scope", NEW_VALUE.scope, { actor: "fp-poor" })
  push("its own act (admitted: refunded, no award)", "ENTRY", "e1", "scope", NEW_VALUE.scope, { actor: "fp-author" })
  push("no reasoning", "ENTRY", "e1", "scope", NEW_VALUE.scope, { payload: { reasoning: "" } })
  push("a contest id already used", "ENTRY", "e1", "scope", NEW_VALUE.scope, { payload: { contestId: "challenge:ENTRY:e-live:70" } })
  push("no correction object", "ENTRY", "e1", "scope", NEW_VALUE.scope, { payload: { correction: undefined } })
}
{
  const state = world(DIALS_A16) // Amendment 17 not in force: CORRECT is any unknown mode
  ENTRY(state, "e1")
  states.push(["the dial absent", "ENTRY", "e1", "scope", NEW_VALUE.scope, contest(state, "ENTRY", "e1", "scope", NEW_VALUE.scope)])
  states.push(["the dial absent, a defect named", "ENTRY", "e1", "scope", NEW_VALUE.scope,
    contest(state, "ENTRY", "e1", "scope", NEW_VALUE.scope, { payload: { defect: "MISCLASSIFICATION" } })])
}

// ── Part P rider 2 ────────────────────────────────────────────────────────────────────────────────────────────
const rider2 = []
{
  const variants = [
    BODY, BODY.replace("generations", "centuries"), BODY.replace("nucleus systematis", "nucleus operandi"),
    BODY.replace(CLAUSE, "e.g.: the Linux kernel; XNU"), BODY.replace(CLAUSE, "e.g.: the Linux kernel; XNU").replace("matter", "behavior"),
    BODY.replace("kernel is", "ker​nel is").replace("generations", "centuries"), BODY.replace("kernel is", "ker­nel is").replace("yes]", "no]"),
    BODY.normalize("NFD").replace("generations", "centuries"), BODY.replace(CARVE, `  ${CARVE.replace(/ /g, "\n")}  `).replace("generations", "centuries"),
    BODY.replace("kernel is", "Kernel is").replace("generations", "centuries"), BODY.replace("devices;", "devices,").replace("generations", "centuries"),
    BODY.replace("kernel is", "ker‍nel is").replace("generations", "centuries"),
    BODY.replace("\ne.g.:", " E.G. :").replace("generations", "centuries"), `${CARVE} e.g.: one; two [formal: a | substrate: mind | horizon: hours | explicit: no]`,
    `${CARVE}\n${CLAUSE}\n[formal: nucleus systematis | substrate: matter | horizon: generations | explicit: yes | epoch: 0.88]`,
    `${CARVE}\n[formal: nucleus systematis | substrate: matter | horizon: centuries | explicit: yes]`,
  ]
  for (const successor of variants) {
    rider2.push([BODY, successor, true, ladder.replaceOnlyCorrects({ id: "d1", kind: "DEFINITION", ...filedAfter.definition(BODY) }, successor)])
  }
  rider2.push([BODY, BODY.replace("generations", "centuries"), false, ladder.replaceOnlyCorrects({ id: "d-old", kind: "DEFINITION" }, BODY.replace("generations", "centuries"))])
}

// ── the shown text ────────────────────────────────────────────────────────────────────────────────────────────
const shown = []
{
  const corner = "A carving that quotes [formal: its own trailer and stops; it persists in use.\ne.g.: one; two | not: three\n[formal: res | substrate: mind | horizon: hours | explicit: no]"
  const cases = [
    [BODY, []], [BODY, [["horizon", "centuries"]]], [BODY, [["formal", " nucleus operandi "]]],
    [BODY, [["examples", "  e.g.: the Linux kernel; XNU  "]]], [BODY, [["horizon", "centuries"], ["substrate", "behavior"], ["horizon", "a life"]]],
    [BODY, [["examples", "e.g.: A; B"], ["explicit", "no"]]], [`${CARVE} ${CLAUSE} ${TRAILER}\n\n`, [["explicit", "no"]]],
    [`${CARVE}${CLAUSE}${TRAILER}`, [["examples", "e.g.: A; B"]]], [`${CARVE}\n${CLAUSE}\n[ FORMAL :nucleus systematis|substrate:matter|horizon:generations|explicit:yes ]`, [["horizon", "centuries"]]],
    [`${CARVE}\n${CLAUSE}\n[ FORMAL :nucleus systematis|substrate:matter|horizon:generations|explicit:yes ]`, [["examples", "e.g.: A; B"]]],
    [corner, [["examples", "e.g.: one; four"]]], [corner, [["horizon", "a life"]]],
    [`${x(LIMITS.DEFINITION_BODY - 200)}\n${CLAUSE}\n${TRAILER}`, [["examples", `e.g.: ${x(120)}; ${x(119)}y`]]],
    [`${CARVE}\n${TRAILER}`, [["horizon", "centuries"]]],
  ]
  for (const [body, applied] of cases) {
    const out = correctedDefinitionBody(body, applied.map(([part, value]) => ({ part, value })))
    const doorOk = out === null ? null : definitions.trailerError(out, 4) === null && definitions.examplesError(out, 4) === null
    const big = out === null ? null : firstTooLong([["definition body, as corrected", out, LIMITS.DEFINITION_BODY]])
    shown.push([body, applied, out, doorOk, big ? SHOWN_TOO_LONG(big) : null])
  }
}

// ── provenance ────────────────────────────────────────────────────────────────────────────────────────────────
const FILES = ["src/core/corrections.ts", "src/core/definitions.ts", "src/core/ladder.ts", "src/core/limits.ts", "src/core/reducer.ts",
  "src/core/types.ts", ROUTE_FILE, "src/lib/trailerGuard.ts"]
const files = Object.fromEntries(FILES.map(f => [f, createHash("sha256").update(readFileSync(join(APP, f))).digest("hex")]))
const messages = {
  CORRECT_NAMES_NO_DEFECT: ladder.CORRECT_NAMES_NO_DEFECT, CORRECT_WAITS: ladder.CORRECT_WAITS, CORRECT_NO_REVERSION: ladder.CORRECT_NO_REVERSION,
  CORRECT_NO_CHANGE: ladder.CORRECT_NO_CHANGE, CORRECT_OLD_DEFINITION: ladder.CORRECT_OLD_DEFINITION,
  ATTESTED_REPLACE_REFUSED: ladder.ATTESTED_REPLACE_REFUSED, REPLACE_ONLY_CORRECTS: ladder.REPLACE_ONLY_CORRECTS,
  ROUTE_SCOPE_BLANK: SCOPE_BLANK, ROUTE_FORMAL_TOO_LONG: FORMAL_TOO_LONG("<n>"), ROUTE_SHOWN_TOO_LONG: SHOWN_TOO_LONG("<the length refusal>"),
}
const limits = { SCOPE: LIMITS.SCOPE, DEFINITION_BODY: LIMITS.DEFINITION_BODY, REASONING: LIMITS.REASONING, TRAILER_FORMAL_MAX, ...definitions.EXAMPLES_CLAUSE }
const parts = { ENTRY: corrections.correctionPartsFor("ENTRY"), DEFINITION: corrections.correctionPartsFor("DEFINITION"), EDGE: [], LABEL: [] }
const section = rows => `[\n${rows.map(row => JSON.stringify(row)).join(",\n")}\n]`
process.stdout.write(`{"generator": "make_correction_vectors.mjs",
"app": ${JSON.stringify({ commit: process.env.APP_COMMIT ?? null, files })},
"runtime": ${JSON.stringify({ node: process.version, unicode: process.versions.unicode, icu: process.versions.icu })},
"messages": ${JSON.stringify(messages)},
"limits": ${JSON.stringify(limits)},
"parts": ${JSON.stringify(parts)},
"jsSpaces": ${JSON.stringify(jsSpaces)},
"defaultIgnorables": ${JSON.stringify(defaultIgnorables)},
"door": ${section(door)},
"kinds": ${section(kinds)},
"same": ${section(same)},
"pairs": ${section(pairs)},
"refusals": ${section(refusals)},
"states": ${section(states)},
"rider2": ${section(rider2)},
"shown": ${section(shown)}}
`)
process.stderr.write(`${door.length} door, ${kinds.length} kinds, ${same.length} same, ${pairs.length} pairs, ${refusals.length} refusals, ` +
  `${states.length} states, ${rider2.length} rider2, ${shown.length} shown vectors from ${APP}${process.env.APP_COMMIT ? ` at ${process.env.APP_COMMIT}` : ""}\n`)
