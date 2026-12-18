import { createHash } from "crypto"

/**
 * Content hash of a filed act's content: sha256 over a key-sorted (stable) JSON serialization.
 * The event log records it with each act, and the projection keeps it beside the text (it began
 * as the hash the archived chain anchored).
 */
function stable(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stable)
  if (v && typeof v === "object" && !(v instanceof Date)) {
    const o = v as Record<string, unknown>
    return Object.keys(o).sort().reduce((acc, k) => {
      acc[k] = stable(o[k])
      return acc
    }, {} as Record<string, unknown>)
  }
  return v
}

export function computeContentHash(content: unknown): string | null {
  if (content === undefined || content === null) return null
  return createHash("sha256").update(JSON.stringify(stable(content))).digest("hex")
}

export interface ChallengeContent {
  targetType: string
  targetId: string
  challengeType: string
  reasoning: string
  mode: string
  replacementSpec?: unknown
  /** Amendment 17 Part O item 2: a correction's part and value, the proposition a CORRECT contest puts to its screen. */
  correction?: { part: string; value: string }
}

/** One canonical record/projection hash for a challenge's current judged proposition. */
export function computeChallengeContentHash(challenge: ChallengeContent): string {
  return computeContentHash({
    targetType: challenge.targetType,
    targetId: challenge.targetId,
    challengeType: challenge.challengeType,
    reasoning: challenge.reasoning,
    ...(challenge.mode === "REPLACE"
      ? { mode: "REPLACE", replacementSpec: challenge.replacementSpec ?? null }
      : {}),
    ...(challenge.mode === "CORRECT"
      ? { mode: "CORRECT", correction: challenge.correction ? { part: challenge.correction.part, value: challenge.correction.value } : null }
      : {}),
  }) as string
}
