import { commandState, protocolSubmit } from "../lib/recordRuntime"
import type { ProtocolDoorInput } from "./protocol-door"

/**
 * THE COMMAND DOOR (DECOSTUME Phase 3 — the flip).
 *
 * When FLIP_WRITES=1, write routes stop touching Postgres imperatively and submit COMMANDS
 * here instead: the writer validates with the reducer (refusal = the HTTP error), appends to
 * the log (the log IS the system), and the projector transcribes the event's rows so every
 * read path keeps working unchanged. Coins and reputation are fold state — the chain is not
 * consulted and not written on this path.
 *
 * Production rollback is no longer a mode switch. A server with FLIP_WRITES=0 fails readiness:
 * recover by fixing/replaying the projection or by restoring a stopped, mutually consistent
 * record + database cut. The legacy branches remain executable only in non-production tests and
 * historical reconstruction so they cannot become a second live authority by configuration.
 */

export const flipped = () => process.env.FLIP_WRITES === "1"

/** The writer's fold state, for doors that must ASK the law something before they can frame
 *  their command — today only the definition door, which cannot hash an act without the
 *  version the fold will give it. Read-only by contract: mutating this is mutating the
 *  kingdom behind the log's back. */
export function foldState() {
  return commandState()
}

export interface CommandResult {
  accepted: boolean
  reason?: string
  seq?: number
  notes: string[]
  protocol?: 1 | 2
  charged?: boolean
  replayed?: boolean
}

/** A small, stable receipt safe to expose at every command-backed HTTP door. */
export function commandReceipt(result: CommandResult) {
  return {
    seq: result.seq ?? null,
    protocol: result.protocol ?? null,
    replayed: result.replayed ?? false,
  }
}

/**
 * The body of a refusal. A command with no timestamp in it (a contest, a flag, a stake) sent again is the same
 * command, and the writer answers it with its first decision for good, a refusal included. The receipt is carried
 * only then, so a caller can tell the record's old answer, replayed, from a refusal decided now (2026-11-15 review).
 */
export function commandRefusal(result: CommandResult) {
  return { error: result.reason, ...(result.replayed ? { record: commandReceipt(result) } : {}) }
}

/** Submit a command; on acceptance, project its rows. The writer serializes internally, so
 *  two concurrent commands cannot interleave their folds — the single-writer guarantee that
 *  makes the settlement-race bug class unrepresentable. */
export async function submitCommand(
  kind: string,
  actorFp: string,
  payload: Record<string, unknown>,
  id?: string,
  v2Authority?: ProtocolDoorInput["v2Authority"],
): Promise<CommandResult> {
  if (!flipped() || !foldState()) return { accepted: false, reason: "the command door is closed (FLIP_WRITES unset or writer halted)", notes: [] }
  const r = await protocolSubmit(kind, actorFp, payload, id, v2Authority)
  return {
    accepted: r.accepted,
    ...(r.reason !== undefined ? { reason: r.reason } : {}),
    ...(r.seq !== undefined ? { seq: r.seq } : {}),
    notes: r.notes,
    protocol: r.protocol,
    ...(r.charged !== undefined ? { charged: r.charged } : {}),
    ...(r.replayed !== undefined ? { replayed: r.replayed } : {}),
  }
}
