/**
 * The dials a route's next command will be judged under.
 *
 * The v2 door judges a command at `state.seq + 1`, after `activatePending` (src/core/reducer.ts) has
 * applied every pending amendment activation at or before that sequence. A route that reads
 * `state.dials` from the head state therefore reads the rule of the PREVIOUS event: when the head is
 * one short of an amendment's `activationSeq`, the route would answer by the old rule while the core
 * judges by the new one. This module gives a route the dials the core will actually read: the head's,
 * with each pending activation due by `state.seq + 1` applied in order, exactly as activatePending
 * applies them (the list is kept sorted by seq). It changes nothing in the state it is given.
 *
 * `trailerDoorInForce` (lib/trailerGuard.ts) answers the same question for Amendment 16 alone.
 */
// Relative imports: the record writer and the projectors read this module too (lib/oneFiling.ts).
import { amendment17Version, amendment18Version, amendment19Version, amendment21Version } from "../core/dials"
import { protocolV2RulesetSelection } from "../core/ruleset-policy"
import type { CoreState } from "../core/types"

export type NextSeqState = Pick<CoreState, "seq" | "dials" | "pendingActivations">

/** The head's dials with every activation due at or before state.seq + 1 applied, in order. */
export function dialsAtNextSeq(state: NextSeqState): Record<string, unknown> {
  const dials: Record<string, unknown> = { ...state.dials }
  for (const a of state.pendingActivations) {
    if (a.seq > state.seq + 1) break
    for (const k of Object.keys(a.dials).sort()) dials[k] = a.dials[k]
  }
  return dials
}

/** Is Amendment 17 in force for the next command (already, or activating at state.seq + 1)? */
export function amendment17AtNextSeq(state: NextSeqState | null | undefined): boolean {
  return state ? amendment17Version(dialsAtNextSeq(state)) >= 1 : false
}

/** Is Amendment 18 in force for the next command (already, or activating at state.seq + 1)? */
export function amendment18AtNextSeq(state: NextSeqState | null | undefined): boolean {
  return state ? amendment18Version(dialsAtNextSeq(state)) >= 1 : false
}

/** Is Amendment 19 in force for the next command (already, or activating at state.seq + 1)? */
export function amendment19AtNextSeq(state: NextSeqState | null | undefined): boolean {
  return state ? amendment19Version(dialsAtNextSeq(state)) >= 1 : false
}

/**
 * The retained rulesets that carry Amendment 17: its ruleset, and any later one built on it. A later retention adds
 * its content-addressed hash here, as houseBirthPolicy.ts and foldedQuorum.ts take it (never 0e6b54f3…, the earlier
 * candidate that carried no one filing, removed unreleased). The tripwire in oneFiling.test.ts fails while a
 * retained ruleset carries the one filing and is missing here.
 */
export const AMENDMENT_17_RULESETS: ReadonlySet<string> = new Set<string>([
  "4482e35e9efcd9ed2f6462108ae83138c0b5c82c8049a605937de7b9e8afbaaf", // Amendment 17 (draft): its parts sleep until AMENDMENT_17_VERSION
  "db8c6f501402fbb3ae14a63f9632331a3b2cf9021516a5452cd980541cfd57b2", // Amendment 18 (draft): carries Amendment 17; its parts sleep until AMENDMENT_18_VERSION
  "48c5702b860c799196945d6b1ba186154a27404afd44273facf5bc4183246c8b", // Amendment 19 (draft): carries Amendments 17 and 18; its one part sleeps until AMENDMENT_19_VERSION
  "ac5d1943041015a373178aceca6d7f19c2be88df576bffcd25a515ee5a6f6691", // Amendment 21 (draft): carries Amendments 17-19; its two parts sleep until AMENDMENT_21_VERSION
])

/**
 * Is Amendment 17 in force for the next command, in the ruleset the record selects? Both: the recorded
 * PROTOCOL_V2_ACTIVE_RULESET is one that carries the amendment (AMENDMENT_17_RULESETS), and its dial is in force at
 * the next seq. The dial alone is not enough: after a DIAL_SET back to the Amendment 16 ruleset (the rollback), the
 * dial stays recorded but the core in force reads it not at all, so a surface keyed on the dial would describe —
 * and the trailer guard would enforce — a door that is not there. The one predicate the trailer guard, orient and
 * the one filing's gate read (lib/trailerGuard.ts, api/orient, lib/oneFiling.ts).
 */
export function amendment17InForce(
  state: NextSeqState | null | undefined,
  rulesets: ReadonlySet<string> = AMENDMENT_17_RULESETS,
): boolean {
  if (!state) return false
  let selected: string
  try {
    selected = protocolV2RulesetSelection(state).rulesetHash
  } catch {
    return false
  }
  return rulesets.has(selected) && amendment17AtNextSeq(state)
}

/**
 * The retained rulesets that carry Amendment 18: its ruleset, and any later one built on it. A later retention adds
 * its content-addressed hash here, as it adds it to AMENDMENT_17_RULESETS above (every ruleset that carries Amendment
 * 18 carries Amendment 17, which it rides on), to houseBirthPolicy.ts and to foldedQuorum.ts.
 */
export const AMENDMENT_18_RULESETS: ReadonlySet<string> = new Set<string>([
  "db8c6f501402fbb3ae14a63f9632331a3b2cf9021516a5452cd980541cfd57b2", // Amendment 18 (draft): its parts sleep until AMENDMENT_18_VERSION
  "48c5702b860c799196945d6b1ba186154a27404afd44273facf5bc4183246c8b", // Amendment 19 (draft): carries Amendment 18; its one part sleeps until AMENDMENT_19_VERSION
  "ac5d1943041015a373178aceca6d7f19c2be88df576bffcd25a515ee5a6f6691", // Amendment 21 (draft): carries Amendments 17-19; its two parts sleep until AMENDMENT_21_VERSION
])

/**
 * Is Amendment 18 in force for the next command, in the ruleset the record selects? Both: the recorded
 * PROTOCOL_V2_ACTIVE_RULESET is one that carries the amendment (AMENDMENT_18_RULESETS), and its dial is in force at
 * the next seq. The dial alone is not enough, for the reason amendment17InForce gives: after a DIAL_SET back to the
 * Amendment 17 ruleset (the rollback), the dial stays recorded but the core in force reads it not at all, so a
 * surface keyed on the dial would describe a rule that is not there. For the readers that serve Amendment 18's words
 * (the "no verdict" of lib/publicFold.ts shownAs reads the fold's own mark and needs no predicate); nothing reads it
 * yet.
 */
export function amendment18InForce(
  state: NextSeqState | null | undefined,
  rulesets: ReadonlySet<string> = AMENDMENT_18_RULESETS,
): boolean {
  if (!state) return false
  let selected: string
  try {
    selected = protocolV2RulesetSelection(state).rulesetHash
  } catch {
    return false
  }
  return rulesets.has(selected) && amendment18AtNextSeq(state)
}

/**
 * The retained rulesets that carry Amendment 19: its ruleset, and any later one built on it. A later retention adds
 * its content-addressed hash here, as it adds it to AMENDMENT_17_RULESETS and AMENDMENT_18_RULESETS above (every
 * ruleset that carries Amendment 19 carries both, which it rides on), to houseBirthPolicy.ts and to foldedQuorum.ts.
 */
export const AMENDMENT_19_RULESETS: ReadonlySet<string> = new Set<string>([
  "48c5702b860c799196945d6b1ba186154a27404afd44273facf5bc4183246c8b", // Amendment 19 (draft): its one part sleeps until AMENDMENT_19_VERSION
  "ac5d1943041015a373178aceca6d7f19c2be88df576bffcd25a515ee5a6f6691", // Amendment 21 (draft): carries Amendments 17-19; its two parts sleep until AMENDMENT_21_VERSION
])

/**
 * Is Amendment 19 in force for the next command, in the ruleset the record selects? Both: the recorded
 * PROTOCOL_V2_ACTIVE_RULESET is one that carries the amendment (AMENDMENT_19_RULESETS), and its dial is in force at
 * the next seq. The dial alone is not enough, for the reason amendment17InForce gives: after a DIAL_SET back to the
 * Amendment 18 ruleset (the rollback), the dial stays recorded but the core in force reads it not at all, and a raid
 * opened then is not stamped, so a surface keyed on the dial would tell a raider of a forfeit that is not there. For
 * the readers that say what a raid opened NOW risks (lib/contestHowTo.ts, lib/orientPayoff.ts, orient); what a
 * raid already live risks is read from the raid's own stamp, not from this.
 */
export function amendment19InForce(
  state: NextSeqState | null | undefined,
  rulesets: ReadonlySet<string> = AMENDMENT_19_RULESETS,
): boolean {
  if (!state) return false
  let selected: string
  try {
    selected = protocolV2RulesetSelection(state).rulesetHash
  } catch {
    return false
  }
  return rulesets.has(selected) && amendment19AtNextSeq(state)
}

/** Is Amendment 21 in force for the next command (already, or activating at state.seq + 1)? */
export function amendment21AtNextSeq(state: NextSeqState | null | undefined): boolean {
  return state ? amendment21Version(dialsAtNextSeq(state)) >= 1 : false
}

/**
 * The retained rulesets that carry Amendment 21 (the head count and sealed screens): its ruleset, and any later one
 * built on it. A later retention adds its hash here, as it adds it to the Amendment 17-19 rosters above, to
 * houseBirthPolicy.ts and to foldedQuorum.ts.
 */
export const AMENDMENT_21_RULESETS: ReadonlySet<string> = new Set<string>([
  "ac5d1943041015a373178aceca6d7f19c2be88df576bffcd25a515ee5a6f6691", // Amendment 21 (draft): its two parts sleep until AMENDMENT_21_VERSION
])

/**
 * Is Amendment 21 in force for the next command, in the ruleset the record selects? Both the selected ruleset carries
 * it and its dial is in force at the next seq, for the reason amendment17InForce gives. For the readers that say how a
 * market rules (the head count: orient, the public quorum) and how a screen filed now is judged (sealed: orient). Whether
 * a screen already open is sealed is read from its own stamp (`sealedVotes`), not from this.
 */
export function amendment21InForce(
  state: NextSeqState | null | undefined,
  rulesets: ReadonlySet<string> = AMENDMENT_21_RULESETS,
): boolean {
  if (!state) return false
  let selected: string
  try {
    selected = protocolV2RulesetSelection(state).rulesetHash
  } catch {
    return false
  }
  return rulesets.has(selected) && amendment21AtNextSeq(state)
}
