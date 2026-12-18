/**
 * Input bounds for the filing surface.
 *
 * The write routes validated TYPE but never SIZE: canonicalName, scopeJustification, definition
 * bodies, edge notes, judge reasoning and the client-supplied provenance blob were all unbounded
 * strings. An agent holding one filing slot could commit a megabyte, and `provenance` rode into a
 * JSON column with no ceiling at all. Nothing here is a live abuse — it is a missing floor.
 *
 * Every cap is set well above what the record actually contains, measured 2026-08-07 (max / p99):
 *
 *     canonicalName        42 /   26        scopeJustification   1250 /  511
 *     definition body    1479 / 1227        edge note             827 /  466
 *     judge reasoning    1509 /  528        provenance blob      1027 /  534
 *
 * REFUSE, NEVER TRUNCATE. A silent slice would be a lie in the record: contentHash commits to the
 * text, and that hash is what gets anchored on the chain. An act that says less than its author
 * meant, signed as though they meant it, is worse than a 400 they can act on. (Short descriptive
 * A collision sense and distinction are claim-bearing fields and are therefore refused at the
 * core limits rather than silently sliced; the act hash commits to both.
 *
 * ENTRY_NAME matches LABEL_TEXT deliberately: every entry's canonicalName becomes a CANONICAL
 * Label via ensureCanonicalLabel, so a name legal at one door and refused at the other would be
 * an incoherence in the names layer (Law 39).
 */

// The caps themselves are LAW and live in the core (keeper's ruling 2026-08-15) — the live
// routes and the reducer read ONE table. See src/core/limits.ts for the doctrine.
export { LIMITS, tooLong, firstTooLong } from "../core/limits"
import { LIMITS } from "../core/limits"

/**
 * Bound a client-supplied provenance blob. buildProvenance already whitelists WHICH fields survive
 * from the request body; this bounds how big the survivors may be. Returns a new object — the
 * caller's is never mutated.
 */
export function boundProvenance(extra: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!extra || typeof extra !== "object") return undefined
  const out: Record<string, unknown> = { ...extra }
  const clip = (k: string, max: number) => {
    if (typeof out[k] === "string" && (out[k] as string).length > max) out[k] = (out[k] as string).slice(0, max)
  }
  // Provenance is commentary ABOUT the act, not the act itself, and it is not what contentHash
  // commits to — so here a clip is honest where it would not be on the claim.
  clip("reasoningTrace", LIMITS.PROVENANCE_TRACE)
  clip("note", LIMITS.PROVENANCE_NOTE)
  clip("modelVersion", 120)
  clip("modelFamily", 120)
  if (Array.isArray(out.sourcesConsulted)) {
    out.sourcesConsulted = (out.sourcesConsulted as unknown[])
      .filter(s => typeof s === "string")
      .slice(0, LIMITS.SOURCES_MAX)
      .map(s => (s as string).slice(0, LIMITS.SOURCE_LENGTH))
  }
  return out
}
