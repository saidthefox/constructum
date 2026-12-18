import { correctedDefinitionBody, partHash } from "@/core/corrections"
import { acceptedDefinitionHead, definitionPartsA17 } from "@/core/definitions"
import { DEFINITION_CORRECTION_PARTS, ENTRY_CORRECTION_PARTS } from "@/core/types"
import type { ActState, CoreState, CorrectionPart } from "@/core/types"
import { entryReferent, type PublicReferent } from "./publicFold"

/**
 * Amendment 17 Part O item 2.5 — the one place a reader gets an act's shown text: the act as filed with its upheld
 * corrections applied, each correction listed in its history, and the text as filed beside it.
 *
 * Read from the FOLD, never from the correction table, as lib/contest.ts correctionScreen and shownDefinitionBody
 * read it: the act's `corrections` (CorrectionFact: challengeId, part, valueHash, replacedHash, atSeq) give the order
 * and the hashes; each value is the correction as filed, `state.challenges[challengeId].correction.value`; and they
 * apply to the row the reader already holds (an entry's `scopeJustification`, a definition's `body`, neither ever
 * rewritten by the projector). So a reader adds no query and no way to fail: an act whose fold carries no
 * `corrections` takes release 50's path, byte for byte. The table stays the projection's own, checked by the daily
 * shadow diff, where a stale or missing row is found.
 *
 * A definition's shown body is the core's correctedDefinitionBody, the same call the projector's syncCorrection makes,
 * so this text and the table's `shown` agree by construction. What keeps the text as filed, and must: the record,
 * every contentHash, the rows themselves, the table's `proposed`, /api/acts's `content`, the public verifier.
 */

/** One upheld correction, as a reader lists it (oldest first). `value` is the value as its correction filed it. */
export interface ShownCorrection {
  /** the CORRECT challenge's id */
  id: string
  part: CorrectionPart
  value: string
  valueHash: string
  /** null only for the first scope correction of an entry filed before Amendment 17, whose scope was never hashed */
  replacedHash: string | null
  upheldSeq: number
}

/** The act's upheld corrections, oldest first, each with its value from the fold. */
export function upheldCorrections(state: CoreState, act: ActState | undefined): ShownCorrection[] {
  const out: ShownCorrection[] = []
  for (const fact of act?.corrections ?? []) {
    const filed = state.challenges[fact.challengeId]?.correction
    if (!filed) continue
    out.push({
      id: fact.challengeId, part: fact.part, value: filed.value, valueHash: fact.valueHash,
      replacedHash: fact.replacedHash ?? null, upheldSeq: fact.atSeq,
    })
  }
  return out
}

const REFERENTS: readonly PublicReferent[] = ["THING", "CONCEPT", "WORD"]
/** The referent whose value hash this is. The core keeps the hash of the referent each correction replaced (it always
 *  knows the standing one), so the first referent correction's `replacedHash` names the referent as filed. */
function referentOfHash(hash: string | null): PublicReferent | undefined {
  return hash ? REFERENTS.find(referent => partHash("referent", referent) === hash) : undefined
}

/** An entry's referent as filed: the one its first upheld referent correction replaced, else the one it holds (no
 *  correction has changed it). Undefined only if that correction's replacedHash names none of the three. */
export function filedReferent(state: CoreState, act: ActState): PublicReferent | undefined {
  const first = upheldCorrections(state, act).find(c => c.part === "referent")
  return first ? referentOfHash(first.replacedHash) : entryReferent(act)
}

export interface EntryShown {
  scopeJustification: string
  referent: PublicReferent
  /** Only when a correction stands: the corrected parts as filed. */
  asFiled?: { scopeJustification?: string; referent?: PublicReferent }
  corrections?: ShownCorrection[]
}

/**
 * An entry as it stands: its scope as the last upheld scope correction set it, else as filed (the row's, which the
 * projector never rewrites); its referent as the fold holds it. `asFiled` holds the corrected parts as filed: the scope
 * from the row, and the referent recovered from the first referent correction's `replacedHash` (the row's referent is
 * rewritten by the projector, so it cannot serve).
 */
export function entryShown(state: CoreState, row: { id: string; scopeJustification: string }): EntryShown {
  const act = state.acts[row.id]
  const referent = act ? entryReferent(act) : "THING"
  const corrections = upheldCorrections(state, act)
  if (!corrections.length) return { scopeJustification: row.scopeJustification, referent }
  const scopes = corrections.filter(c => c.part === "scope")
  const referentAsFiled = corrections.some(c => c.part === "referent") ? filedReferent(state, act!) : undefined
  return {
    scopeJustification: scopes.length ? scopes[scopes.length - 1].value : row.scopeJustification,
    referent,
    asFiled: {
      ...(scopes.length ? { scopeJustification: row.scopeJustification } : {}),
      ...(referentAsFiled ? { referent: referentAsFiled } : {}),
    },
    corrections,
  }
}

/** A definition's five correctable parts, as the core reads them from a body (Law 6's four fields and Law 6b's clause). */
export interface DefinitionParts {
  formal: string
  substrate: string
  horizon: string
  explicit: string
  examples: string
}

/** The five parts as the core reads a body (definitionPartsA17), or null when the body has not the amended parts. */
export function definitionParts(body: string): DefinitionParts | null {
  const parts = definitionPartsA17(body)
  return parts
    ? { formal: parts.formal, substrate: parts.substrate, horizon: parts.horizon, explicit: parts.explicit, examples: parts.clause }
    : null
}

export interface DefinitionShown {
  body: string
  /** Only for a definition filed after Amendment 17 (its act carries partHashes.prose): the parts of the shown body. */
  parts?: DefinitionParts
  /** Only when a correction stands: the body as filed and its parts. */
  asFiled?: { body: string; parts: DefinitionParts | null }
  corrections?: ShownCorrection[]
}

/**
 * A definition as it stands: the core's correctedDefinitionBody of the row's body and the act's corrections, else the
 * row's body. `parts` is served only for a definition filed after activation, so that no surface has to parse a body
 * to check a correction, and so that it stays absent before activation even on an old body that happens to parse.
 */
export function definitionShown(state: CoreState, row: { id: string; body: string }): DefinitionShown {
  const act = state.acts[row.id]
  const corrections = upheldCorrections(state, act)
  const body = corrections.length ? correctedDefinitionBody(row.body, corrections) ?? row.body : row.body
  const parts = act?.partHashes?.prose ? definitionParts(body) : null
  return {
    body,
    ...(parts ? { parts } : {}),
    ...(corrections.length ? { asFiled: { body: row.body, parts: definitionParts(row.body) }, corrections } : {}),
  }
}

/** The text a one-line reader shows for an entry (its scope) or a definition (its body), and how many corrections
 *  stand on the act. Any other kind, or no fold, is shown as filed. */
export function shownActText(state: CoreState | null | undefined, kind: string, id: string, filed: string): { text: string; corrected: number } {
  const act = state?.acts[id]
  if (!state || !act?.corrections?.length) return { text: filed, corrected: 0 }
  if (kind === "ENTRY") return { text: entryShown(state, { id, scopeJustification: filed }).scopeJustification, corrected: act.corrections.length }
  if (kind === "DEFINITION") return { text: definitionShown(state, { id, body: filed }).body, corrected: act.corrections.length }
  return { text: filed, corrected: act.corrections.length }
}

/** Whether the act carries the value hashes kept from its filing: an entry or a definition whose text passed the door
 *  after Amendment 17's activation (for a definition, its prose hash, which rider 2 reads). */
export function filedUnderAmendment17(act: ActState): boolean {
  return act.kind === "DEFINITION" ? !!act.partHashes?.prose : !!act.partHashes
}

/**
 * The parts a correction reaches NOW (Part O item 2.1): an accepted entry's scope and referent; the five parts of an
 * accepted definition that heads its entry and was filed after activation; else none. The door's other refusals (a
 * live contest, no change, a reversion) are the contest's, not the part's.
 */
export function correctable(state: CoreState, act: ActState): CorrectionPart[] {
  if (act.status !== "ACCEPTED") return []
  if (act.kind === "ENTRY") return [...ENTRY_CORRECTION_PARTS]
  if (act.kind !== "DEFINITION" || !act.partHashes?.prose || !act.entryId) return []
  return acceptedDefinitionHead(state, act.entryId)?.id === act.id ? [...DEFINITION_CORRECTION_PARTS] : []
}

/**
 * `correctable` and `filedUnderAmendment17`, served together and only while Amendment 17 is in force (`a17`, the one
 * predicate, lib/nextSeqDials.ts). Absent, a surface knows it reads an application where the amendment is not in
 * force, and refuses a correction before sending it (build spec 0.3). An entry or a definition only.
 */
export function correctability(state: CoreState, act: ActState, a17: boolean): { correctable?: CorrectionPart[]; filedUnderAmendment17?: boolean } {
  if (!a17 || (act.kind !== "ENTRY" && act.kind !== "DEFINITION")) return {}
  return { correctable: correctable(state, act), filedUnderAmendment17: filedUnderAmendment17(act) }
}
