import { EXAMPLES_SHAPE } from "@/core/definitions"
import { amendment17Version } from "@/core/dials"
import { examplesJudges, examplesLimits, examplesRule, examplesStanding } from "./a17Canon"

/**
 * Amendment 17 (draft) — what the app tells players about a definition's examples clause (Law 6b), read
 * from the dials the fold records, so the surfaces describe the clause from the sequence the door starts
 * checking it and never before. Every function returns "" while AMENDMENT_17_VERSION is absent, so the
 * text served today is unchanged byte for byte. The shape comes from the core, the one place the door reads
 * it; the clause's rule and limits, as every surface states them, from the canon (lib/a17Canon.ts), whose
 * figures typeSpecimens.test.ts holds to the core's.
 */
export function typeSpecimensInForce(dials: Record<string, unknown> | boolean): boolean {
  // A caller that has already asked whether Amendment 17 is in force for the selected ruleset (orient, through
  // lib/nextSeqDials.ts amendment17InForce) passes the answer; the others pass the dials they read.
  return typeof dials === "boolean" ? dials : amendment17Version(dials) >= 1
}

/**
 * Appended to the filing moves' law (file_entry, file_definition), after the Law 6 trailer sentence. It opens with the
 * canon's one rule of the clause and Law 6b-iv's limits (lib/a17Canon.ts), word for word as every filing surface shows
 * them; orient's own sentences follow, on abstract constructs, the layout, the near-miss fix and the judges.
 */
export function examplesClauseForFilers(dials: Record<string, unknown> | boolean): string {
  if (!typeSpecimensInForce(dials)) return ""
  return ` Law 6b (Amendment 17): ${examplesRule()} ${examplesLimits()} ` +
    "For an abstract construct such as a measure or a concept, name real uses of it: a standard that specifies it, an implementation that computes it. " +
    "The clause may be one paragraph or a line of its own, either is fine. " +
    "A near-miss written after `;` instead of `| not:` is refused with the fix; the refused definition costs no filing slot. " +
    "The door checks only this form. The judges own the substance: an example that is not a genuine member of the definition's own carve, " +
    "in the sense it pins, or a near-miss that falls inside it, is a defect of the definition (Law 11d). Examples anchor a sense; they do not prove a definition right."
}

/**
 * Appended to the judge move's law. What a judge of a definition tests of its clause is item 7 of Law 18b-i, which the
 * move now shows word for word (Part I item 8.1), so the sentences that stood in for it give way to Law 6b-iii; Law
 * 6b-v's sentence stays, for a definition filed before activation (Part I item 9).
 */
export function examplesClauseForJudges(dials: Record<string, unknown> | boolean): string {
  if (!typeSpecimensInForce(dials)) return ""
  return ` ${examplesJudges()} ${examplesStanding()}`
}

/** Appended to the contest move's law: a successor's definition passes the same door. */
export function examplesClauseForContests(dials: Record<string, unknown> | boolean): string {
  if (!typeSpecimensInForce(dials)) return ""
  return " A successor's definition body (an ENTRY draft's definitionBody, or a DEFINITION's body) carries the Law 6b examples clause before its trailer, " +
    "as any filing does (Amendment 17); on a confirmed definition, an example that is not a genuine member of its carve is a defect to contest. " +
    "A definition confirmed before Amendment 17 that has no clause is not a defect for that alone (keeper, 2026-10-14): contest it only for a defect of its carve."
}

/** Appended to the definitions door's description of a well-formed body. */
export function examplesClauseForBody(dials: Record<string, unknown> | boolean): string {
  if (!typeSpecimensInForce(dials)) return ""
  return `, with the Law 6b examples clause immediately before it: ${EXAMPLES_SHAPE}`
}
