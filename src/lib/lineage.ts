import { foldState } from "@/command/door"
import { lineageOnlyAgentFps } from "@/core/math"
import type { CoreState } from "@/core/types"

export const LINEAGE_ASSURANCE = "KEEPER_CHARTERED" as const

/**
 * The instance-level Lineage door. The fold separately requires the recorded `LINEAGES_OPEN` dial
 * and the court key, so an accidentally exposed route still cannot smuggle an unrecorded admission
 * into the state.
 *
 * `LINEAGES_DOOR` is the current name. `LINEAGES_STAGING` is its deprecated alias from the staging
 * pilot and is still honored when the new name is absent. Conflicting values fail closed.
 */
export function lineageDoorEnabled(env: Record<string, string | undefined> = process.env): boolean {
  const door = env.LINEAGES_DOOR
  const legacy = env.LINEAGES_STAGING
  if (door !== undefined && legacy !== undefined && door !== legacy) return false
  return (door ?? legacy) === "1"
}

export function lineageSlug(label: string, provider: string) {
  const stem = label.trim().toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 64)
  return `${provider}-${stem || "lineage"}`
}

export async function ensureLineagePilotOpen(byUserId: string, id?: string) {
  // Keep the ceremony call signature stable while making this guard purely observational.
  // Opening the venue requires a separately reviewed DIAL_SET outside the HTTP process.
  void byUserId
  void id
  if (!lineageDoorEnabled()) return { accepted: false, reason: "the Lineage door is not enabled on this instance", notes: [] }
  let state: ReturnType<typeof foldState>
  try {
    state = foldState()
  } catch {
    return { accepted: false, reason: "canonical fold state is unavailable", notes: [] }
  }
  if (!state) return { accepted: false, reason: "canonical fold state is unavailable", notes: [] }
  if (state.dials.LINEAGES_OPEN === true) return { accepted: true, notes: [] }
  return {
    accepted: false,
    reason: "LINEAGES_OPEN is closed in canonical governance; a reviewed DIAL_SET is required",
    notes: [],
  }
}

/**
 * Proposed Law 38c-iii at the court's own door: a Lineage holds exactly one Lineage-only agent.
 * The retained ruleset enforces this once selected; checking the canonical fold here keeps the
 * ceremony from allocating a second local identity under the legacy fallback in the meantime.
 */
export function lineageAgentSlotError(state: Pick<CoreState, "lineages" | "houses"> | null | undefined, lineageId: string): string | null {
  if (!state) return "canonical fold state is unavailable"
  const lineage = state.lineages?.[lineageId]
  if (!lineage) return "the Lineage is not in the canonical record"
  const outside = lineageOnlyAgentFps(state)
  return lineage.agentFps.some(fp => outside.has(fp))
    ? "a Lineage holds exactly one Lineage-only agent (proposed Law 38c); this Lineage already has one"
    : null
}
