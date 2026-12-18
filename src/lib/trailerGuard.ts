/**
 * The guard in front of the Law 6 door: what keeps the core's trailer expression fast.
 *
 * The door (`trailerError` in src/core/definitions.ts, run by the reducer on every DEFINITION
 * filing and, through `replaceSpecDoorError` in src/core/ladder.ts, on every REPLACE successor's
 * definition) reads the trailer with a regular expression that backtracks super-linearly: a
 * refused body of a few thousand characters holds the application's one event loop for seconds
 * to minutes. The core is a retained ruleset and cannot change here, so every route through which
 * a definition body reaches the reducer asks this guard first, before it builds the command:
 *
 *  1. When the door would read the trailer (Amendment 16 in force, and none of the door's own
 *     stateless checks that run before the trailer — presence, length, the successor's name —
 *     would refuse first), the linear reader in lib/trailer.ts decides the trailer. A trailer the
 *     door would refuse is refused here with the door's own words (source "door"); the route
 *     answers with the status it gives that refusal from the door.
 *  2. A body the door would accept is refused (source "guard", 400) when it opens a trailer more
 *     than once — the expression's opening `[\s*formal\s*:` — or its formal name runs past
 *     TRAILER_FORMAL_MAX characters. These two rules are this application's, not the door's: an
 *     earlier opening sends the expression into its backtracking search even when the trailer at
 *     the end is good, and a long whitespace run inside the formal name costs it quadratic time
 *     on the way to a match (8,000 characters: ~70 ms). With both bounded, every body that reaches
 *     the core costs it linear time plus at most TRAILER_FORMAL_MAX² / 2 steps; the test measures
 *     the core on bodies built to defeat the guard. No definition filed on the event log breaks
 *     either rule (526 bodies, filings and REPLACE successors, to seq 24,922 on 2026-10-13: one
 *     opening each, formal names of at most 40 characters).
 *
 * Every refusal happens before a command exists, so nothing is charged and nothing is recorded.
 * The door still decides everything else; this module only refuses earlier what it would refuse,
 * plus the two shapes above.
 *
 * Amendment 17 (Part G item 5; Part F): from the sequence the amendment is in force for the selected ruleset at
 * the next command (lib/nextSeqDials.ts `amendment17InForce`: the ruleset the record selects carries it, and its
 * dial is in force), the door reads a FOUR-field trailer, an epoch refused with its fix, with the
 * one-pass finder the Amendment 17 ruleset carries. The guard then asks the core's own `trailerError`
 * in four-field mode and answers with the door's words, and keeps one rule of its own: the formal bound,
 * TRAILER_FORMAL_MAX, in the words of the lead's decision (lib/a17Canon.ts `formalBound`). The finder in
 * force is linear, so the bound no longer guards the event loop; it stays because the correction route
 * (api/contest, Amendment 17 Part O) refuses a corrected formal name past it, and a filing must not admit
 * what its correction refuses. The opening rule goes: the finder reads a body that opens a trailer twice in
 * one pass, and refusing it would refuse a body the door accepts. The one filing (POST /api/entries with a
 * definitionBody, which exists only in this mode) meets the same bound through `oneFilingTrailerRefusal`.
 * (The five-field mode keeps both of its rules: until the DIAL_SET that selects the Amendment 17 ruleset,
 * the door is 5b95185d's expression.)
 *
 * Precedence: the door runs some STATEFUL checks before the trailer (the filer's slots and
 * in-flight cap, whether a contester may contest, a rebase's challenger). Where one of those would
 * refuse and the trailer is also bad, the guard names the trailer rather than that check.
 */
import { nameShapeErrorV16 } from "@/core/canonical"
import { findTrailerA17, trailerError as coreTrailerError } from "@/core/definitions"
import { AMENDMENT_16_VERSION, amendment16Version } from "@/core/dials"
import { replaceSpecError } from "@/core/ladder"
import { LIMITS, firstTooLong } from "@/core/limits"
import type { CoreState } from "@/core/types"
import { formalBound } from "./a17Canon"
import { amendment17InForce } from "./nextSeqDials"
import { matchTrailer, trailerError, trailerOpenings } from "./trailer"

/** The longest formal name the guard lets reach the door (the record's longest: 40). */
export const TRAILER_FORMAL_MAX = 200

export interface TrailerRefusal {
  error: string
  /** "door": the reducer's own refusal, word for word. "guard": this module's rule (answer 400). */
  source: "door" | "guard"
}

type DoorState = Pick<CoreState, "seq" | "dials" | "pendingActivations">

/** Does the Law 6 door read trailers for the next command? Amendment 16 in force, or activating
 *  at the next sequence (the v2 door judges a command under the state at state.seq + 1). */
export function trailerDoorInForce(state: DoorState): boolean {
  if (amendment16Version(state.dials) >= 1) return true
  return state.pendingActivations.some(a => a.seq <= state.seq + 1 && a.dials[AMENDMENT_16_VERSION] !== undefined)
}

/** The reducer's payload reader: a non-empty string, else null. */
const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null)

function guard(body: string, door: (why: string) => string, guardPrefix: string): TrailerRefusal | null {
  const why = trailerError(body)
  if (why) return { error: door(why), source: "door" }
  const openings = trailerOpenings(body)
  if (openings > 1) {
    return {
      error: `${guardPrefix}one Law 6 trailer per definition, at its end — this text opens a trailer ("[formal:") ${openings} times; quote any other trailer without its "[formal:" opening`,
      source: "guard",
    }
  }
  const formal = matchTrailer(body)!.formal
  if (formal.length > TRAILER_FORMAL_MAX) {
    return {
      error: `${guardPrefix}the Law 6 trailer's formal name is ${formal.length} characters; the limit is ${TRAILER_FORMAL_MAX} — a formal name is a name, not a description`,
      source: "guard",
    }
  }
  return null
}

/** Amendment 17's four-field door accepted the trailer: the formal bound, the one rule the guard keeps there. */
function formalBoundA17(body: string, guardPrefix: string): TrailerRefusal | null {
  const formal = findTrailerA17(body)?.formal ?? ""
  return formal.length > TRAILER_FORMAL_MAX ? { error: `${guardPrefix}${formalBound(formal.length)}`, source: "guard" } : null
}

/**
 * ACT_FILED { actKind: DEFINITION, entryId, body } — the reducer's definition door
 * (validateFiling, src/core/reducer.ts) up to and including its trailer check.
 */
export function definitionTrailerRefusal(
  state: DoorState | null | undefined,
  payload: { entryId: unknown; body: unknown },
  rulesets?: ReadonlySet<string>,
): TrailerRefusal | null {
  if (!state || !trailerDoorInForce(state)) return null
  const body = str(payload.body)
  if (!str(payload.entryId) || !body) return null // "DEFINITION needs entryId and body"
  if (firstTooLong([["body", body, LIMITS.DEFINITION_BODY]])) return null
  if (amendment17InForce(state, rulesets)) {
    const why = coreTrailerError(body, 4)
    return why ? { error: `${why} (Amendment 17)`, source: "door" } : formalBoundA17(body, "")
  }
  return guard(body, why => `${why} (Law 6, Amendment 16)`, "")
}

/**
 * ACT_FILED { actKind: ENTRY, definition: { body } } — the one filing (Amendment 17 Part K), which the entries route
 * takes only while the amendment is in force. The door reads the definition's trailer after the budget and the
 * entry's form, and words its own refusals; this adds only the formal bound, on a trailer the door accepts, so a
 * one filing never admits the formal name its correction refuses.
 */
export function oneFilingTrailerRefusal(
  state: DoorState | null | undefined,
  definitionBody: unknown,
  rulesets?: ReadonlySet<string>,
): TrailerRefusal | null {
  if (!state || !amendment17InForce(state, rulesets)) return null
  const body = str(definitionBody)
  if (!body || firstTooLong([["definitionBody", body, LIMITS.DEFINITION_BODY]])) return null
  return coreTrailerError(body, 4) ? null : formalBoundA17(body, "")
}

/**
 * A Law 30 REPLACE successor (CONTEST_FILED, CONTEST_REBASED) — replaceSpecError then
 * replaceSpecDoorError (src/core/ladder.ts) up to and including the trailer check. `targetType`
 * is the contest's; a rebase replaces a DEFINITION.
 */
export function replaceSuccessorTrailerRefusal(
  state: DoorState | null | undefined,
  targetType: unknown,
  spec: unknown,
  rulesets?: ReadonlySet<string>,
): TrailerRefusal | null {
  if (!state || !trailerDoorInForce(state)) return null
  const tt = str(targetType) ?? ""
  const v17 = amendment17InForce(state, rulesets)
  if (replaceSpecError(tt, spec, v17)) return null
  const s = spec as Record<string, unknown>
  let body: string
  if (tt === "ENTRY") {
    if (typeof s.existingEntryId === "string" && s.existingEntryId.trim()) return null
    if (nameShapeErrorV16(String(s.canonicalName))) return null
    if (firstTooLong([["scopeJustification", s.scopeJustification, LIMITS.SCOPE], ["definitionBody", s.definitionBody, LIMITS.DEFINITION_BODY]])) return null
    body = String(s.definitionBody)
  } else if (tt === "DEFINITION") {
    if (firstTooLong([["body", s.body, LIMITS.DEFINITION_BODY]])) return null
    body = String(s.body)
  } else {
    return null
  }
  if (v17) {
    const why = coreTrailerError(body, 4)
    return why
      ? { error: `REPLACE successor refused: ${why} (Amendment 17) — a successor passes the same door as any filing (Amendment 16, Part D)`, source: "door" }
      : formalBoundA17(body, "REPLACE successor refused: ")
  }
  return guard(
    body,
    why => `REPLACE successor refused: ${why} — a successor passes the same door as any filing (Amendment 16, Part D)`,
    "REPLACE successor refused: ",
  )
}
