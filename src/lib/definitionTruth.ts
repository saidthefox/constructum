/**
 * Public read-model policy for the definition that currently describes an entry.
 *
 * Definition rows are append-only history.  A later filing is not automatically the entry's
 * current carving: rejected and superseded text must never become public truth, and an accepted
 * definition outranks every provisional proposal regardless of version.  Only when no accepted
 * definition exists may a provisional definition be shown, and the display names the carving it
 * shows (its id and version) so a reader can look up where that carving stands.
 *
 * This is deliberately outside `src/core`: it selects a display row from an already-projected or
 * historically-folded status view; it does not decide constitutional state.
 */
import { parseTrailer } from "@/lib/trailer"

export interface DefinitionTruthCandidate {
  id: string
  version: number
  body: string
  status: string
  filedSeq?: number
  createdAt?: Date
}

function later<T extends DefinitionTruthCandidate>(left: T, right: T): T {
  if (right.version !== left.version) return right.version > left.version ? right : left
  const leftSeq = left.filedSeq ?? Number.MIN_SAFE_INTEGER
  const rightSeq = right.filedSeq ?? Number.MIN_SAFE_INTEGER
  if (rightSeq !== leftSeq) return rightSeq > leftSeq ? right : left
  const leftTime = left.createdAt?.getTime() ?? Number.MIN_SAFE_INTEGER
  const rightTime = right.createdAt?.getTime() ?? Number.MIN_SAFE_INTEGER
  if (rightTime !== leftTime) return rightTime > leftTime ? right : left
  return right.id > left.id ? right : left
}

function latest<T extends DefinitionTruthCandidate>(rows: readonly T[]): T | null {
  return rows.reduce<T | null>((head, row) => head ? later(head, row) : row, null)
}

export function canonicalDefinition<T extends DefinitionTruthCandidate>(rows: readonly T[]): T | null {
  return latest(rows.filter(row => row.status === "ACCEPTED"))
    ?? latest(rows.filter(row => row.status === "PROVISIONAL"))
}

/** How long the graph's definition excerpt runs, after the trailer is taken off. */
export const DEFINITION_EXCERPT_CHARS = 280

/**
 * The display a graph node carries for its entry's selected carving.
 *
 * The Law 6 trailer is read with the door's own parser (lib/trailer.ts): case-insensitive,
 * anchored at the end of the body, five fields in order (four, the epoch gone, on a body that
 * ends with Amendment 17's trailer, once the record holds the amendment: `fourFields`, from
 * lib/trailer.ts readsFourFields), and a field shown only where the door's rule for it accepts
 * the value. A body with no trailer has no trailer fields: substrate is null, not an invented
 * "mind", and the retired classification facets no longer stand in for it (Law 39a and the
 * keeper's A+A ruling deleted them from the rulebook). The trailer's epoch is not displayed:
 * since 2026-10-14 the graph places epoch by accepted lineage (lib/graphEpoch.ts).
 */
export function definitionDisplay(definition: DefinitionTruthCandidate | null, fourFields = false) {
  // Stay fail-closed even if a future caller forgets to run `canonicalDefinition` first.
  const eligible = definition?.status === "ACCEPTED" || definition?.status === "PROVISIONAL"
    ? definition
    : null
  const body = eligible?.body ?? ""
  const trailer = parseTrailer(body, fourFields)
  return {
    definition: (trailer ? body.slice(0, trailer.start) : body).trim().slice(0, DEFINITION_EXCERPT_CHARS),
    definitionId: eligible?.id ?? null,
    definitionVersion: eligible?.version ?? null,
    formal: trailer?.formal ?? null,
    substrate: trailer?.substrate ?? null,
    horizon: trailer?.horizon ?? null,
    explicit: trailer?.explicit ?? null,
  }
}
