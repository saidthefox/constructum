import { isDead, type ActState, type CoreState } from "@/core/types"

/** Definition heads for many entries, read from one fold state.
 *
 * `acceptedDefinitionHead` and `liveDefinitionFor` in `src/core/definitions.ts` sort every act
 * key on each call. That is right for the reducer's single lookups, but a catalogue read that
 * asks once per entry sorted ~20,000 keys thousands of times: `GET /api/entries` took 40 s and
 * held the app's only request thread for all of it.
 *
 * This walks the acts once, in the same sorted-id order, and applies the same replacement rules
 * per entry, so each answer is the one the core helper would give — including for acts whose
 * seq or version the comparisons cannot order. `src/core` is deliberately left unchanged.
 */
export interface DefinitionHeads {
  acceptedHead(entryId: string): ActState | null
  live(entryId: string): ActState | null
}

export function indexDefinitionHeads(state: CoreState): DefinitionHeads {
  const accepted = new Map<string, ActState>()
  const live = new Map<string, ActState>()
  for (const id of Object.keys(state.acts).sort()) {
    const a = state.acts[id]
    if (a.kind !== "DEFINITION" || a.entryId === undefined) continue
    const entryId = a.entryId

    if (a.status === "ACCEPTED") {
      const head = accepted.get(entryId)
      if (!head || (a.version ?? 0) > (head.version ?? 0) ||
          ((a.version ?? 0) === (head.version ?? 0) && a.filedSeq > head.filedSeq) ||
          ((a.version ?? 0) === (head.version ?? 0) && a.filedSeq === head.filedSeq && a.id > head.id)) {
        accepted.set(entryId, a)
      }
    }

    if (!isDead(a.status)) {
      const current = live.get(entryId)
      if (!current || a.filedSeq > current.filedSeq || (a.filedSeq === current.filedSeq && a.id > current.id)) {
        live.set(entryId, a)
      }
    }
  }
  return {
    acceptedHead: entryId => accepted.get(entryId) ?? null,
    live: entryId => live.get(entryId) ?? null,
  }
}
