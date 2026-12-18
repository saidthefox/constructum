import type { CoreState } from "../core/types"

/**
 * Recognize a House-born entity only from canonical folded identity. DB-first birth ceremonies
 * use this before compensating local rows: once the event is recorded, deleting those rows would
 * turn a retryable projection/custody outage into corruption of a canonical birth.
 */
export function recordedHouseEntityFingerprint(
  state: CoreState | null,
  entityType: "agent" | "user",
  entityId: string,
  houseId: string,
): string | null {
  if (!state?.houses[houseId]) return null
  const matches = Object.values(state.actors).filter(actor =>
    actor.entityType === entityType && actor.entityId === entityId,
  )
  if (matches.length !== 1) return null
  const actor = matches[0]
  const belongs = entityType === "agent"
    ? state.houses[houseId].agentFps.includes(actor.fp)
    : actor.houseId === houseId
  return belongs ? actor.fp : null
}
