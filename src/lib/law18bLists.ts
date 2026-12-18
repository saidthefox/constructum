/**
 * Law 18b-v under Amendment 17: which of Law 18b's lists a judgment is made on, and which of its items, so that every
 * judging surface (orient's judge move, GET /api/pending, GET /api/schema) can show the list for the act before the
 * judge, word for word (lib/a17Canon.ts law18bLists), and name the one that applies. The lists' texts are the canon's;
 * this module only reads the act or the screen: Law 18b-i's closing sentences say which items a filing carries
 * (1 to 4 an entry's, 5 to 7 a definition's, all seven a new entry's one filing), and the canon's `law18b.whichList`
 * what a contest screen tests (a REPLACE successor's kind, a correction's part item, a STRIKE's target).
 *
 * Display only, read only while the amendment is in force (lib/nextSeqDials.ts amendment17InForce): with it off no
 * surface calls this, and every answer is release 50's.
 */
import type { ActState, Challenge, CorrectionPart, Raid } from "@/core/types"
import { law18bKindFor, law18bListName, type Law18bList } from "./a17Canon"

export interface JudgedOn {
  /** The list's name in the law: 18b-i (a filing), 18b-ii (an edge) or 18b-iii (a label). */
  list: Law18bList
  /** The items of the list this judgment tests, where it tests only some (Law 18b-i's which items; a correction's). */
  listItems?: number[]
}

const ENTRY_ITEMS = [1, 2, 3, 4]
const DEFINITION_ITEMS = [5, 6, 7]
const FILING_ITEMS = [1, 2, 3, 4, 5, 6, 7]
/** A REPLACE by { existingEntryId } alleges the target duplicates an entry that stands (SUPERSEDED_BY, item 4). */
const DUPLICATE_ITEM = [4]
/** The filing list's item a correction's part is judged on (Law 30; Law 18b-i's closing sentences). */
const CORRECTION_ITEM: Record<CorrectionPart, number> = {
  scope: 1, referent: 2, formal: 6, substrate: 6, horizon: 6, explicit: 6, examples: 7,
}

/** An entry's REPLACE names a standing successor, as the core reads its spec (core/ladder.ts replaceSpecError). */
const existingSuccessor = (spec: Record<string, unknown> | undefined): boolean =>
  typeof spec?.existingEntryId === "string" && spec.existingEntryId.trim().length > 0

const listOf = (targetType: string): Law18bList | null => {
  const kind = law18bKindFor(targetType)
  return kind ? law18bListName(kind) : null
}

/**
 * The list an act's own market is judged on: an entry filed with its definition as one filing on all seven of
 * 18b-i, an entry filed alone on 1 to 4, a definition filed on its own (a repair, or one filed before Amendment 17)
 * on 5 to 7, an edge on 18b-ii, a label on 18b-iii. Null for anything else.
 */
export function actJudgedOn(act: Pick<ActState, "kind" | "filingDefinitionId">): JudgedOn | null {
  const list = listOf(act.kind)
  if (!list) return null
  if (act.kind === "ENTRY") return { list, listItems: act.filingDefinitionId ? FILING_ITEMS : ENTRY_ITEMS }
  if (act.kind === "DEFINITION") return { list, listItems: DEFINITION_ITEMS }
  return { list }
}

/**
 * The list a contest screen tests (the canon's `law18b.whichList`): a REPLACE successor as a filing of what it carries
 * (a drafted entry on all seven, a definition on 5 to 7, an edge on 18b-ii); a correction's value on its part's item;
 * a STRIKE, and a raid (which only strikes), on its target's list. A REPLACE of an entry by { existingEntryId } drafts
 * no successor (the entry it names already stands): it is on its target's list, item 4, the duplicate it alleges, as
 * the how-to names it ("(SUPERSEDED_BY, [4 duplicate])", lib/contestHowTo.ts). Null for a target no list names.
 */
export function screenJudgedOn(
  screen: Pick<Challenge, "targetType" | "mode" | "correction" | "replacementSpec"> | Pick<Raid, "targetType">,
): JudgedOn | null {
  const list = listOf(screen.targetType)
  if (!list) return null
  if ("mode" in screen && screen.mode === "CORRECT" && screen.correction) {
    return { list, listItems: [CORRECTION_ITEM[screen.correction.part]] }
  }
  if ("mode" in screen && screen.mode === "REPLACE") {
    if (screen.targetType === "ENTRY") return { list, listItems: existingSuccessor(screen.replacementSpec) ? DUPLICATE_ITEM : FILING_ITEMS }
    if (screen.targetType === "DEFINITION") return { list, listItems: DEFINITION_ITEMS }
  }
  return { list }
}
