import type { AnyEventEnvelope, CoreState, Outcome } from "../core/types"
import { projectionStakeFromMilli } from "../lib/integerProjection"

export {
  MAX_FLOAT_INJECTIVE_MILLI,
  exactProjectionNumber,
  projectionSignedAmountFromMilli,
  projectionStakeFromMilli,
} from "../lib/integerProjection"

export interface FoldedVotePosition {
  vote: string
  stake: number
  /** Undefined only at the snapshot seam: the folded genesis state never retained prose. */
  reasoning?: string | null
}

export interface ProjectionEventContext {
  /** The canonical standing position immediately before this cast or sealed reveal. */
  voteBefore: FoldedVotePosition | null
}

const firstColon = (value: string): [string, string] => {
  const at = value.indexOf(":")
  if (at < 1) throw new Error(`invalid folded vote target ${value}`)
  return [value.slice(0, at), value.slice(at + 1)]
}

export const votePositionKey = (actor: string, targetType: string, targetId: string): string =>
  JSON.stringify([actor, targetType, targetId])

/**
 * The core intentionally keeps only the standing direction/stake, not judgment prose. Replay
 * still needs the position that existed *before* each VOTE_CAST/VOTE_REVEAL in order to reconstruct the
 * append-only JudgeVoteRevision projection. This small companion fold retains that prose from
 * event payloads without becoming a second implementation of any voting rule.
 */
export class VoteRevisionHistory {
  private readonly positions = new Map<string, FoldedVotePosition>()

  constructor(snapshot: CoreState, snapshotReasons: ReadonlyMap<string, string | null> = new Map()) {
    for (const [target, market] of Object.entries(snapshot.votes)) {
      const [targetType, targetId] = firstColon(target)
      for (const [actor, vote] of Object.entries(market)) {
        const key = votePositionKey(actor, targetType, targetId)
        this.positions.set(key, {
          vote: vote.dir,
          stake: projectionStakeFromMilli(vote.stakeMilli, `snapshot vote ${target}/${actor}`),
          // Snapshot genesis did not retain prose. A verified reconstruction baseline may supply
          // the exact standing row that accompanied the snapshot; otherwise omission remains an
          // explicit ambiguity rather than an invented null.
          ...(snapshotReasons.has(key) ? { reasoning: snapshotReasons.get(key)! } : {}),
        })
      }
    }
  }

  before(event: AnyEventEnvelope): ProjectionEventContext | undefined {
    if (event.kind !== "VOTE_CAST" && event.kind !== "VOTE_REVEAL") return undefined
    const targetType = String(event.payload.targetType ?? "")
    const targetId = String(event.payload.targetId ?? "")
    if (!targetType || !targetId) throw new Error(`${event.kind} at seq ${event.seq} has no target identity`)
    return {
      voteBefore: this.positions.get(votePositionKey(event.actor, targetType, targetId)) ?? null,
    }
  }

  /** Advance from the already-proved fact; never decide whether it was legal.
   *
   * A settled/voided market removes its position from `CoreState`, but PostgreSQL deliberately
   * retains and later reuses the JudgeVote row. Keep the last recorded position here as audit
   * context so a rebase -> recast cannot overwrite that evidence without a revision row. */
  observe(event: AnyEventEnvelope, _outcome: Outcome, stateAfter: CoreState): void {
    if (event.kind === "VOTE_CAST" || event.kind === "VOTE_REVEAL") {
      const targetType = String(event.payload.targetType)
      const targetId = String(event.payload.targetId)
      const key = votePositionKey(event.actor, targetType, targetId)
      const standing = stateAfter.votes[`${targetType}:${targetId}`]?.[event.actor]
      this.positions.set(key, {
        vote: standing?.dir ?? String(event.payload.vote),
        stake: standing
          ? projectionStakeFromMilli(standing.stakeMilli, `${event.kind} at seq ${event.seq}`)
          : projectionStakeFromMilli(String(event.payload.stakeMilli), `${event.kind} at seq ${event.seq}`),
        reasoning: typeof event.payload.reasoning === "string" ? event.payload.reasoning : null,
      })
    }
  }
}
