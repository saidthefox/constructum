/**
 * Law 6 — the display trailer, read exactly as the door reads it, in linear time.
 *
 *   [formal: <latin> | substrate: mind|behavior|matter | horizon: a moment|hours|a life|generations|centuries|as-long-as-us | explicit: yes|no | epoch: 0.NN]
 *
 * The door (`trailerError` in src/core/definitions.ts, enforced since Amendment 16) reads the
 * trailer with one regular expression, kept below as TRAILER_RE. On a body that expression
 * matches, every reader here returns exactly what it returns: the same match or no match, the
 * same five captured fields, the same match position, and therefore the same refusal text and the
 * same carving. Asked to (`fourFields`), `parseTrailer` and `bodyWithoutTrailer` read Amendment 17's
 * four fields as well, on a body the expression does not match (below).
 * `src/lib/trailer.test.ts` proves it with a differential against the core's own `trailerError`
 * and TRAILER_RE, and checks that TRAILER_RE is still the core's text, so a future ruleset that
 * changes the door fails that test until this reader follows.
 *
 * WHY NOT RUN THE EXPRESSION. It backtracks super-linearly: every field is `\s*([^|\]]*?)\s*`, so
 * a run of whitespace can be split between the three parts in quadratically many ways, a failure
 * late in the trailer retries every split of every earlier field, and a trailer that fails to
 * close after one field of 1,500 spaces costs seconds. Run on a stored or submitted body on the
 * app's one event loop, that freezes every request. This module never executes TRAILER_RE; it is
 * exported only as the reference the proof runs against.
 *
 * THE SAME SEMANTICS, DERIVED (see the test for the evidence):
 *  - Without the g/y/m flags, exec returns the leftmost start ('[') from which the whole pattern
 *    matches to the end of the input; `\s*$` lets only whitespace follow the closing ']'.
 *  - A field's text, `[^|\]]*`, cannot cross '|' or ']'. So every field runs from its ':' to the
 *    next '|' or ']' (a "stop"), the closing ']' of any match is the last non-whitespace character
 *    of the body, and the four '|' of any match are the four stops immediately before it. Every
 *    match therefore shares its last four fields, and the formal field ends at the fourth-last '|';
 *    the match starts at the leftmost '[' between the stop before that '|' and that '|' whose
 *    `[\s*formal\s*:` prefix matches.
 *  - Captures: the leading `\s*` is greedy, the group lazy and the trailing `\s*` greedy, so each
 *    field captures its text with whitespace trimmed at both ends (a whitespace-only field
 *    captures ""). `\s` is the ECMAScript WhiteSpace + LineTerminator set (isWhitespace below).
 *  - The keywords match under the non-unicode /i rule: a character folds to an ASCII letter only
 *    from ASCII, so 'ſ' (long s) and 'ı' (dotless i) are not 's' and 'i'. ASCII case only.
 *
 * Each character is examined a bounded number of times, so a read is O(length of the body).
 *
 * Mirrored rather than imported because the core keeps its expression private and any change
 * under src/core is a new ruleset; this module decides nothing, it only reads.
 *
 * AMENDMENT 17 (Part G item 5; keeper's decision 27). A definition filed from the amendment's
 * activation ends with a FOUR-field trailer, the epoch gone. The core reads it with its one-pass
 * finder, `findTrailerA17`, which it exports; `parseTrailer` reads it with that finder when asked
 * (`fourFields`), and only on a body that does not end with the five fields (no body ends with
 * both: the four-field trailer's last field is `explicit`, the five-field one's `epoch`). So a body
 * the five-field reading parses is parsed exactly as before, and a four-field trailer is no longer
 * read as none; the carving `bodyWithoutTrailer` gives is the one before the trailer `parseTrailer`
 * reads. A reader asks once the record holds the amendment's dial (`readsFourFields`): that is when
 * a four-field trailer can first reach the record, the five-field door refusing one before it. Not
 * asked, both read exactly as release 50 did, so a standing body from before the record that happens
 * to end with four fields reads no differently until then. `matchTrailer`, `trailerError` and
 * `trailerOpenings` stay the five-field expression's: the guard's reference for Amendment 16's door.
 */
import { amendment17Version } from "@/core/dials"
import { findTrailerA17, trailerError as coreTrailerError } from "@/core/definitions"

export const TRAILER_SHAPE =
  "[formal: <latin> | substrate: mind|behavior|matter | horizon: a moment|hours|a life|generations|centuries|as-long-as-us | explicit: yes|no | epoch: 0.NN]"

/** The core's TRAILER, character for character: the reference the proof runs against. Never
 *  execute it on a live path (it backtracks super-linearly); use the readers below. */
export const TRAILER_RE = /\[\s*formal\s*:\s*([^|\]]*?)\s*\|\s*substrate\s*:\s*([^|\]]*?)\s*\|\s*horizon\s*:\s*([^|\]]*?)\s*\|\s*explicit\s*:\s*([^|\]]*?)\s*\|\s*epoch\s*:\s*([^|\]]*?)\s*\]\s*$/i

export const TRAILER_SUBSTRATES = ["mind", "behavior", "matter"] as const
export const TRAILER_HORIZONS = ["a moment", "hours", "a life", "generations", "centuries", "as-long-as-us"] as const
export type TrailerSubstrate = typeof TRAILER_SUBSTRATES[number]
export type TrailerHorizon = typeof TRAILER_HORIZONS[number]

const SUBSTRATES: ReadonlySet<string> = new Set(TRAILER_SUBSTRATES)
const HORIZONS: ReadonlySet<string> = new Set(TRAILER_HORIZONS)
const EXPLICIT = /^(yes|no)$/i
const EPOCH = /^0\.\d\d$/

const CLOSE = 0x5d // ]
const BAR = 0x7c // |
const COLON = 0x3a // :

/** ECMAScript `\s` (WhiteSpace + LineTerminator) on one UTF-16 code unit. The test compares this
 *  with /\s/ over all 65,536 code units. */
export function isWhitespace(c: number): boolean {
  if (c <= 0x20) return c === 0x20 || (c >= 0x09 && c <= 0x0d)
  if (c < 0xa0) return false
  return c === 0xa0 || c === 0x1680 || (c >= 0x2000 && c <= 0x200a) || c === 0x2028 || c === 0x2029 ||
    c === 0x202f || c === 0x205f || c === 0x3000 || c === 0xfeff
}

const isStop = (c: number) => c === BAR || c === CLOSE

function skipWhitespace(s: string, p: number): number {
  while (p < s.length && isWhitespace(s.charCodeAt(p))) p++
  return p
}

/** `\s*<keyword>\s*:` from p (keyword lowercase ASCII, matched in ASCII case only): the index
 *  after the ':' or -1. `(c | 0x20) === k` holds for a lowercase ASCII letter k exactly when c is k
 *  or its uppercase; every code unit at or above 0x80 stays above it. */
function labelEnd(s: string, p: number, keyword: string): number {
  p = skipWhitespace(s, p)
  if (p + keyword.length > s.length) return -1
  for (let k = 0; k < keyword.length; k++) {
    if ((s.charCodeAt(p + k) | 0x20) !== keyword.charCodeAt(k)) return -1
  }
  p = skipWhitespace(s, p + keyword.length)
  return s.charCodeAt(p) === COLON ? p + 1 : -1
}

/** s.slice(from, to) without the whitespace at either end: the group's capture. */
function field(s: string, from: number, to: number): string {
  while (from < to && isWhitespace(s.charCodeAt(from))) from++
  while (to > from && isWhitespace(s.charCodeAt(to - 1))) to--
  return s.slice(from, to)
}

export interface TrailerMatch {
  /** Where TRAILER_RE.exec's match starts (its `index`); the match runs to the end of the body. */
  index: number
  formal: string
  substrate: string
  horizon: string
  explicit: string
  epoch: string
}

/** What TRAILER_RE.exec(body) returns — index and the five captures — or null when it does not
 *  match. Linear in the length of the body. */
export function matchTrailer(body: string): TrailerMatch | null {
  // The closing ']' is the last non-whitespace character.
  let close = body.length - 1
  while (close >= 0 && isWhitespace(body.charCodeAt(close))) close--
  if (close < 0 || body.charCodeAt(close) !== CLOSE) return null
  // The four stops before it are the four '|' (nearest first: epoch's, explicit's, horizon's, formal's).
  const bars: number[] = []
  let q = close - 1
  while (bars.length < 4) {
    while (q >= 0 && !isStop(body.charCodeAt(q))) q--
    if (q < 0 || body.charCodeAt(q) !== BAR) return null
    bars.push(q--)
  }
  while (q >= 0 && !isStop(body.charCodeAt(q))) q--
  const before = q // the stop before the formal field's '|', or -1
  const [epochBar, explicitBar, horizonBar, formalBar] = bars
  const substrateFrom = labelEnd(body, formalBar + 1, "substrate")
  if (substrateFrom < 0) return null
  const horizonFrom = labelEnd(body, horizonBar + 1, "horizon")
  if (horizonFrom < 0) return null
  const explicitFrom = labelEnd(body, explicitBar + 1, "explicit")
  if (explicitFrom < 0) return null
  const epochFrom = labelEnd(body, epochBar + 1, "epoch")
  if (epochFrom < 0) return null
  // The leftmost '[' whose prefix matches; no stop lies between it and the formal field's '|'.
  for (let i = body.indexOf("[", before + 1); i >= 0 && i < formalBar; i = body.indexOf("[", i + 1)) {
    const formalFrom = labelEnd(body, i + 1, "formal")
    if (formalFrom < 0) continue
    return {
      index: i,
      formal: field(body, formalFrom, formalBar),
      substrate: field(body, substrateFrom, horizonBar),
      horizon: field(body, horizonFrom, explicitBar),
      explicit: field(body, explicitFrom, epochBar),
      epoch: field(body, epochFrom, close),
    }
  }
  return null
}

/** How many times the expression's opening, `[\s*formal\s*:` (ASCII case), occurs in the body.
 *  Linear: the scans from two different '[' share at most their end characters. */
export function trailerOpenings(body: string): number {
  let count = 0
  for (let i = body.indexOf("["); i >= 0; i = body.indexOf("[", i + 1)) {
    if (labelEnd(body, i + 1, "formal") >= 0) count++
  }
  return count
}

function fieldsError(m: TrailerMatch | null): string | null {
  if (!m) return `a definition ends with the Law 6 trailer: ${TRAILER_SHAPE}`
  const { formal, substrate, horizon, explicit, epoch } = m
  if (!formal) return "the Law 6 trailer's formal name is empty"
  if (!SUBSTRATES.has(substrate.toLowerCase())) return `Law 6 substrate is mind, behavior or matter — not "${substrate}"`
  if (!HORIZONS.has(horizon.toLowerCase())) return `Law 6 horizon is one of: ${[...HORIZONS].join(", ")} — not "${horizon}"`
  if (!EXPLICIT.test(explicit)) return `Law 6 explicit is yes or no — not "${explicit}"`
  if (!EPOCH.test(epoch)) return `Law 6 epoch is 0.NN — not "${epoch}"`
  return null
}

/** The door's refusal for this body, or null when the door accepts its trailer. Same text as core. */
export function trailerError(body: string): string | null {
  return fieldsError(matchTrailer(body))
}

export interface ParsedTrailer {
  /** Index in the body where the trailer's bracket opens: body.slice(0, start) is the carving. */
  start: number
  /** The trailer as written, from its bracket to the end of the body (trailing space trimmed). */
  text: string
  /** Each field exactly as captured, before any value rule. A four-field trailer (Amendment 17)
   *  has no epoch. */
  raw: { formal: string; substrate: string; horizon: string; explicit: string; epoch?: string }
  /** A field is given only when the door's own rule for that field accepts it; otherwise null.
   *  The three listed fields are lower-cased, as the door compares them. */
  formal: string | null
  substrate: TrailerSubstrate | null
  horizon: TrailerHorizon | null
  explicit: boolean | null
  /** Null too for a four-field trailer, which carries none. */
  epoch: number | null
  /** The door's refusal for this trailer (null: the door accepts it). Standing definitions that
   *  predate Amendment 16 can carry a trailer the door would now refuse (Law 6 leaves them stand).
   *  A four-field trailer is read by the door that reads four (Amendment 17). */
  error: string | null
}

/** The fields as the door's rule for each accepts them: the three listed ones lower-cased. */
function acceptedFields(formal: string, substrate: string, horizon: string, explicit: string) {
  const s = substrate.toLowerCase()
  const h = horizon.toLowerCase()
  return {
    formal: formal || null,
    substrate: SUBSTRATES.has(s) ? s as TrailerSubstrate : null,
    horizon: HORIZONS.has(h) ? h as TrailerHorizon : null,
    explicit: EXPLICIT.test(explicit) ? explicit.toLowerCase() === "yes" : null,
  }
}

/**
 * Does a reader of this record read Amendment 17's four-field trailer? From the amendment's dial on: it is recorded at
 * the activation, and a rollback to an earlier ruleset leaves it recorded, so a definition filed under the amendment
 * keeps its fields. With the dial absent, or no fold to read it from, release 50's reading.
 */
export function readsFourFields(state: { dials?: Record<string, unknown> } | null | undefined): boolean {
  return state?.dials ? amendment17Version(state.dials) >= 1 : false
}

/** The trailer the door reads, or null when the body does not end with one: Amendment 16's five
 *  fields, or, asked for `fourFields`, on a body that does not end with those, Amendment 17's four,
 *  as the core finds them. */
export function parseTrailer(body: string, fourFields = false): ParsedTrailer | null {
  const m = matchTrailer(body)
  if (m) {
    const { formal, substrate, horizon, explicit, epoch } = m
    return {
      start: m.index,
      text: body.slice(m.index).trimEnd(),
      raw: { formal, substrate, horizon, explicit, epoch },
      ...acceptedFields(formal, substrate, horizon, explicit),
      epoch: EPOCH.test(epoch) ? Number(epoch) : null,
      error: fieldsError(m),
    }
  }
  const four = fourFields ? findTrailerA17(body) : null
  if (!four) return null
  const { formal, substrate, horizon, explicit } = four
  return {
    start: four.index,
    text: body.slice(four.index).trimEnd(),
    raw: { formal, substrate, horizon, explicit },
    ...acceptedFields(formal, substrate, horizon, explicit),
    epoch: null,
    error: coreTrailerError(body, 4),
  }
}

/** The carving without its trailer, as `parseTrailer` reads it (five fields or, asked for `fourFields`
 *  and failing them, four): the whole body when there is none. */
export function bodyWithoutTrailer(body: string, fourFields = false): string {
  const trailer = parseTrailer(body, fourFields)
  return (trailer ? body.slice(0, trailer.start) : body).trim()
}
