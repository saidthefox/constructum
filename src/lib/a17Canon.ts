/**
 * Amendment 17 — the texts every surface shows identically, read from the one canon (`a17-canon.json` beside this
 * file, a byte copy of the finish pass's canon.json; its sha256 is pinned in a17Canon.test.ts). The app retypes none of
 * them: each surface that shows one (orient, /api/pending, /api/schema, the doors' messages and the readers) takes it
 * from a getter here, and the toolbox, the MCP, the window and the fleet text compare their own copies with the same
 * file. A change to the canon is one pass: regenerate it, then replace every copy and every pin in the same sitting.
 *
 * Every text here is Amendment 17's: a surface shows one only while the amendment is in force for the ruleset the
 * record selects (lib/nextSeqDials.ts amendment17InForce), so with it off every answer stays release 50's.
 */
import canon from "./a17-canon.json"

/** The canon's version and the sha256 of its bytes (a17Canon.test.ts pins the file against it). */
export const A17_CANON_VERSION = canon.version
export const A17_CANON_SHA256 = "241b82fa76309d9b445d7e67eee99247584f2c4a66d9489e38693cdcab45f6e5"

// ---- Law 18b: what a judge tests (Part I items 6 and 8; Part J) ----

export type Law18bKind = "filing" | "edge" | "label"
export type Law18bList = "18b-i" | "18b-ii" | "18b-iii"
const LISTS = canon.law18b.lists

/** One list of Law 18b, word for word: its head, its items and its closing sentences, one per line. */
export function law18bBlock(kind: Law18bKind): string {
  return LISTS[kind].block.text
}
/** The list's own name in the law: 18b-i, 18b-ii or 18b-iii. */
export function law18bListName(kind: Law18bKind): Law18bList {
  return LISTS[kind].law as Law18bList
}
/** Law 18b-iv: a STRIKE names what failed. */
export function law18bStrike(): string {
  return canon.law18b.strike.law.text
}
/** The three lists and 18b-iv, keyed by their names in the law: what every judging surface shows (Law 18b-v). */
export function law18bLists(): Record<Law18bList | "18b-iv", string> {
  return {
    [law18bListName("filing")]: law18bBlock("filing"),
    [law18bListName("edge")]: law18bBlock("edge"),
    [law18bListName("label")]: law18bBlock("label"),
    "18b-iv": law18bStrike(),
  } as Record<Law18bList | "18b-iv", string>
}
/** Which list an act's own market is judged on: an entry or a definition the filing's, an edge's, a label's. */
export function law18bKindFor(targetType: string): Law18bKind | null {
  const which = (canon.law18b.whichList as Record<string, string>)[targetType]
  return which === "filing" || which === "edge" || which === "label" ? which : null
}
/** What a contest screen tests: the canon's reading of Law 18b-i, Part I items 2 and 8.1, and Law 31f. */
export function law18bWhichList(): Record<string, string> {
  const { from: _from, note: _note, ...which } = canon.law18b.whichList
  return which
}
/** A STRIKE's item word for one item of a list (Law 18b-iv): `[5 carving]`. */
export function law18bItemWord(kind: Law18bKind, n: number): string | null {
  return (canon.law18b.strike.words[kind] as Record<string, string>)[String(n)] ?? null
}

// ---- Law 6: the trailer (Parts G item 5 and H) ----

/** The four-field trailer's shape (= the core's TRAILER_SHAPE_A17). */
export function trailerShape(): string {
  return canon.trailer.shape.text
}
/** What the trailer's four fields mean, as a filer is shown it (Law 6; Part H item 5.1). */
export function trailerForFilers(): string {
  return canon.trailer.forFilers.text
}
/** What the judges own of the trailer: its defect, a reason to STRIKE (Law 6; Part H item 2). */
export function trailerDefect(): string {
  return canon.trailer.forJudges.defect.text
}
/** Law 6: an epoch is refused, at no cost, with its fix. */
export function trailerEpochLaw(): string {
  return canon.trailer.epochLaw.text
}
/** Orient's paragraph on the map: the trailer's epoch is no longer read for it (before epochLaw). */
export function trailerEpochNotRead(): string {
  return canon.trailer.epochNotRead.text
}
/** The door's refusal of a trailer that still carries an epoch (the core's TRAILER_EPOCH_DROPPED, as wrapped). */
export function trailerEpochRefused(): string {
  return canon.trailer.epochRefused.text
}

// ---- Law 6b: the examples clause (Parts A, C, E) ----

/** The clause's shape (= the core's EXAMPLES_SHAPE). */
export function examplesShape(): string {
  return canon.examplesClause.shape.text
}
/** The one rule every filing surface shows (Law 6b-i and 6b-ii). */
export function examplesRule(): string {
  return canon.examplesClause.rule.text
}
/** Law 6b-iv: the items' limits. */
export function examplesLimits(): string {
  return canon.examplesClause.limits.text
}
/** Law 6b-iii: the judges own the substance. */
export function examplesJudges(): string {
  return canon.examplesClause.judges.text
}
/** Law 6b-v: standing definitions are untouched. */
export function examplesStanding(): string {
  return canon.examplesClause.standing.text
}

// ---- Law 5 and Law 28: the one filing (Part K) ----

/** Law 5: a new entry and its first definition are one filing. */
export function oneFilingLaw(): string {
  return canon.oneFiling.law.oneFiling.text
}
/** Law 28: a slot per filing, the one filing one slot. */
export function oneFilingSlot(): string {
  return canon.oneFiling.law.slot.text
}
/** Law 28: a new entry's filing counts once toward the in-flight cap. */
export function oneFilingInflight(): string {
  return canon.oneFiling.law.inflight.text
}
/** The room an entry needs under the one filing (each surface adds the numbers it read). */
export function oneFilingBudgetNeed(): string {
  return canon.oneFiling.budget.need.text
}
/** define is a repair, in the toolbox's words. */
export function defineRepair(): string {
  return canon.oneFiling.calls.toolbox.define.text
}
/** file_definition is a repair, in the MCP's words. */
export function fileDefinitionRepair(): string {
  return canon.oneFiling.calls.mcp.fileDefinition.text
}

// ---- Law 39: the label's tongue and flag (Part M) ----

/** A separately filed label declares its tongue (Law 39). */
export function labelTongueRule(): string {
  return canon.labels.rule.text
}
/** The registry's codes Law 39 refuses. */
export function labelRefusedCodes(): string {
  return canon.labels.refusedCodes.text
}
/** The one wording of the label's lang field. */
export function labelLangField(): string {
  return canon.labels.field.text
}
/** Decision 37: a canonical name is served with "lang": null. */
export function canonicalNameServed(): string {
  return canon.labels.canonicalNameServed.text
}
/** Law 39: the canonical name declares no tongue. */
export function canonicalNameTongue(): string {
  return canon.labels.canonicalName.text
}
/** Part M item 3: a provisional label may be flagged INCOHERENT. */
export function labelFlag(): string {
  return canon.labels.flagDraft.text
}

// ---- Law 15: one status word, and the cascade's words (Part N item 2) ----

export type ShownAs = "voided with its entry" | "struck with its entry" | "no verdict"
/** PROVISIONAL: every act awaiting judgment. */
export function provisionalWord(): "PROVISIONAL" {
  return canon.status.provisional.text as "PROVISIONAL"
}
/** An act voided because its entry fell. */
export function voidedWithItsEntry(): ShownAs {
  return canon.status.voidedWithItsEntry.text as ShownAs
}
/** An accepted act struck as an orphan when its entry fell. */
export function struckWithItsEntry(): ShownAs {
  return canon.status.struckWithItsEntry.text as ShownAs
}
/** Law 15 as it states the status words. */
export function statusLaw(): string {
  return canon.status.law.text
}
/**
 * Amendment 18 decision 66 (Law 18a): an act REJECTED without a verdict, its sealed market having reached the recorded
 * MARKET_ROUND_CAP without ruling (every stake returned, no debit, its name free to refile). Amendment 18's wording is
 * not in the 2026-10-17.3 canon, so this one text is held here beside the canon's two until a later canon carries it.
 */
export function noVerdict(): ShownAs {
  return "no verdict"
}

// ---- Law 3c, Law 33 and the sweep (Part N items 1, 4 and 7) ----

/** Law 3c's one wording of the scope. */
export function scopeOneWording(): string {
  return canon.scope.oneWording.text
}
/** Law 3c from its first sentence: what a scope is, and what it is not. */
export function scopeLaw3c(): string {
  return canon.scope.law3c.text
}
/** The entries door's message for a missing scope, in Law 3c's wording. */
export function scopeDoorMessage(): string {
  return canon.scope.doorMessage.text
}
/** Law 33: an accepted entry with no live definition is "confirmed, uncarved". */
export function law33Uncarved(): string {
  return canon.law33.uncarved.text
}
/** Orient's judgment.lands: "a confirmed block" becomes "a confirmed act". */
export function sweepLands(): { from: string; to: string } {
  return { from: canon.sweep.lands.from, to: canon.sweep.lands.to }
}

// ---- Section III: the two retired edge types (Part N item 5) ----

/** Section III's preamble: the types the laws define, and the two retired. */
export function edgeTypesLaw(): string {
  return canon.retiredEdgeTypes.law.text
}
/** The seven edge types the laws define. */
export function lawEdgeTypes(): readonly string[] {
  return canon.retiredEdgeTypes.laws.lawEdgeTypes
}
/** /api/schema's word for a retired edge type. */
export function retiredEdgeTypeSchema(edgeType: "EXPLICIT_FORM_OF" | "SUPERSEDES"): string {
  return canon.retiredEdgeTypes.schema[edgeType].text
}

// ---- The lead's decisions for this pass ----

const fill = (template: string, values: Record<string, string | number>): string =>
  template.replace(/\{(\w+)\}/g, (whole, key: string) => key in values ? String(values[key]) : whole)

/** The formal bound, in four-field mode too: the words the correction route and the guard's five-field mode give. */
export function formalBound(n: number): string {
  return fill(canon.leadDecisions.formalBound.text, { n })
}
/** orientPayoff's contest costs under Amendment 17 ("a target no other player has attested"). */
export function contestCostsA17(challengeStake: string, raidMin: string): string {
  return fill(canon.leadDecisions.contestCostsA17.text, { challengeStake, raidMin })
}
/** The anchor the toolbox reads the challenge stake by. */
export function contestCostsAnchor(): string {
  return canon.leadDecisions.contestCostsAnchor.text
}
