/**
 * Amendment 17 Part K — the one filing, outside the core.
 *
 * The core (src/core/reducer.ts) files an entry with its first definition as one act: ACT_FILED ENTRY carries
 * `definition: { actId, contentHash, body }`, and under AMENDMENT_17_VERSION the fold seats the definition as a
 * dependent act (`filingDefinitionId` on the entry, `filingParentId` on the definition). This module holds what
 * the app needs to read and gate it:
 *
 *  - `oneFilingDefinition`: the definition an ENTRY fact carried, for the projectors (one fact, two rows).
 *  - `oneFilingMark`: the mark a reader serves on that definition, so a surface points at its entry.
 *  - `oneFilingClosedReason`: when the app refuses a `POST /api/entries` that carries a definition body, whole and
 *    free (keeper's decision 43; Part K item 8). It is refused unless Amendment 17 is in force for the selected
 *    ruleset (lib/nextSeqDials.ts `amendment17InForce`): while the record's PROTOCOL_V2_ACTIVE_RULESET is not a
 *    ruleset that carries the one filing, which cannot take one command as two acts, and, from the `DIAL_SET` that
 *    selects it, until the amendment's dial is in force at the next seq — the core refuses the call itself until
 *    then (decideV2; play is paused through the ceremony, decisions 45 and 51, so no player meets it).
 *
 * Pure: no Prisma, no Next, relative imports only, so the record writer and the projectors can use it.
 */
import type { ActState, CoreState } from "../core/types"
import { AMENDMENT_17_RULESETS, amendment17InForce } from "./nextSeqDials"

/**
 * The retained rulesets that carry the one filing: the Amendment 17 roster (lib/nextSeqDials.ts). The gate opens
 * only while the record selects one of them (decision 43 names "this amendment's ruleset"; a later ruleset that
 * keeps the one filing must not shut the entries door, since the core then refuses a bare entry).
 *
 * The tripwire in oneFiling.test.ts fails while a retained ruleset carries the one filing and is missing from the
 * roster, because an app that left it out would refuse every new entry after activation: the core refuses an entry
 * without its definition, and this gate the entry with one.
 */
export const ONE_FILING_RULESETS: ReadonlySet<string> = AMENDMENT_17_RULESETS

type GateState = Pick<CoreState, "seq" | "dials" | "pendingActivations">

export const ONE_FILING_NOT_OPEN =
  "the one filing is not open yet: this record's ruleset cannot take an entry and its definition in one call " +
  "(Amendment 17 Part K item 8; keeper's decision 43) — file the entry with POST /api/entries (no definitionBody), " +
  "then its definition with POST /api/definitions; nothing was recorded or charged"

/** Null when the app may submit an entry carrying its definition; else the refusal, free (decision 43). */
export function oneFilingClosedReason(
  state: GateState | null | undefined,
  rulesets: ReadonlySet<string> = ONE_FILING_RULESETS,
): string | null {
  return amendment17InForce(state, rulesets) ? null : ONE_FILING_NOT_OPEN
}

/** Does this v2 command carry the one filing's shape (an entry with a definition)? */
export const carriesOneFiling = (command: { command: string; payload: Record<string, unknown> }): boolean =>
  command.command === "FileAct" && command.payload.actKind === "ENTRY" && command.payload.definition !== undefined

/**
 * The definition an ENTRY fact's one filing carried, when the fold seated it (Amendment 17 in force at the fact's
 * seq), else null. Its text is in the fact; its id and version are the fold's. A fact and fold that disagree is a
 * projector bug, and throws.
 */
export function oneFilingDefinition(
  state: Pick<CoreState, "acts">, entryId: string, p: Record<string, unknown>,
): { id: string; body: string; contentHash: string } | null {
  const id = state.acts[entryId]?.filingDefinitionId
  if (!id) return null
  const d = p.definition as Record<string, unknown> | undefined
  const folded = state.acts[id]
  if (!d || d.actId !== id || typeof d.body !== "string" || typeof d.contentHash !== "string" ||
      folded?.kind !== "DEFINITION" || folded.filingParentId !== entryId || folded.version !== 1) {
    throw new Error(`ENTRY ${entryId}: its one filing's definition ${id} disagrees with the fact that carried it`)
  }
  return { id, body: d.body, contentHash: d.contentHash }
}

/**
 * The mark a reader serves on a definition an entry's one filing carried (Part K item 2): `oneFiling: { entryId }`, the
 * entry whose filing it is, as /api/pending marks the entry with its `definitionId`. While the filing is judged the
 * definition is no target of its own: a flag counts on the entry, and the core refuses a nudge on it (reducer.ts, "a
 * nudge on the one filing points at its entry"), so a surface reads the mark to offer those at the entry instead. A
 * definition filed on its own carries none. Served by the predicate (`a17`), as every Amendment 17 reading is: with it
 * off, nothing, and no act carries the fold's mark before the activation in any case.
 */
export function oneFilingMark(
  act: Pick<ActState, "kind" | "filingParentId"> | undefined, a17: boolean,
): { oneFiling: { entryId: string } } | Record<string, never> {
  return a17 && act?.kind === "DEFINITION" && act.filingParentId ? { oneFiling: { entryId: act.filingParentId } } : {}
}
