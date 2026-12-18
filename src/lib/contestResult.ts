import type { CoreState } from "@/core/types"
import { RAID_LIVE } from "@/core/types"

export interface ContestReference {
  kind: "CHALLENGE" | "RAID"
  id: string
}

/** Name the live screen created or joined by a successful contest command.
 *
 * v1 exposes the reducer note directly. v2 intentionally does not, so the canonical post-command
 * fold is the common source of truth. This stays read-only and deterministic: one-live-contest
 * validation guarantees at most one matching challenge/raid for a target.
 */
export function contestReference(
  state: Pick<CoreState, "challenges" | "raids"> | null | undefined,
  targetId: string,
  notes: string[],
): ContestReference | null {
  const noted = notes.join("\n").match(/(challenge|raid) (?:opened|joined) (\S+)/)
  if (noted) return { kind: noted[1].toUpperCase() as ContestReference["kind"], id: noted[2] }
  if (!state) return null

  const challenge = Object.values(state.challenges)
    .filter(c => c.targetId === targetId && c.status === "PENDING")
    .sort((a, b) => a.id.localeCompare(b.id))[0]
  if (challenge) return { kind: "CHALLENGE", id: challenge.id }

  const raid = Object.values(state.raids)
    .filter(r => r.targetId === targetId && RAID_LIVE.includes(r.status))
    .sort((a, b) => a.id.localeCompare(b.id))[0]
  return raid ? { kind: "RAID", id: raid.id } : null
}
