import { acceptedDefinitionHead } from "@/core/definitions"
import type { CoreState } from "@/core/types"
import type { DefinitionHeads } from "@/lib/definitionHeads"

type ChallengeRef = { targetType: string; targetId: string; mode: string }

/** Public/write-door visibility for the reducer's definition-head stale check.
 *
 * This used to reimplement the rule with a PostgreSQL `status = ACCEPTED` query. That made the
 * rebase button and preflight capable of disagreeing with the command door during projection lag.
 * Derive the head from the same fold and helper as the reducer instead. Callers judging many
 * challenges pass one `indexDefinitionHeads(state)` so each lookup does not re-sort the fold.
 */
export function staleDefinitionTarget(challenge: ChallengeRef, state: CoreState, heads?: DefinitionHeads): string | null {
  if (challenge.targetType !== "DEFINITION" || challenge.mode !== "REPLACE") return null
  const target = state.acts[challenge.targetId]
  if (!target || target.kind !== "DEFINITION" || !target.entryId) return null
  const head = heads ? heads.acceptedHead(target.entryId) : acceptedDefinitionHead(state, target.entryId)
  return head && head.id !== challenge.targetId ? head.id : null
}
