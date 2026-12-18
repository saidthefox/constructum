import { canonical } from "../core/canonical"
import type { AnyEventEnvelope } from "../core/types"
import { commandEvents } from "../lib/recordRuntime"
import { submitCommand, type CommandResult } from "./door"
import type { ProtocolDoorInput } from "./protocol-door"

function exactRecordedEvent(
  kind: string,
  actor: string,
  payload: Record<string, unknown>,
): AnyEventEnvelope | undefined {
  const events = commandEvents()
  if (!events) return undefined
  const intended = canonical(payload)
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]
    if (!("protocol" in event) && event.kind === kind && event.actor === actor && canonical(event.payload) === intended) {
      return event
    }
  }
  return undefined
}

/**
 * Submit the record half of a generated-ID ceremony.
 *
 * V2 natively replays an actor-scoped command id. V1 does not carry that id, so a process death
 * after its event append but before the encrypted HTTP receipt would otherwise turn the retry
 * into a duplicate refusal and let route cleanup delete an identity already present in the log.
 * A keyed ceremony may instead accept only an exact existing event: same kind, signer, and
 * canonical payload. The deterministic plan makes those bytes unique to this request.
 */
export async function submitCeremonyCommand(
  kind: string,
  actor: string,
  payload: Record<string, unknown>,
  id?: string,
  v2Authority?: ProtocolDoorInput["v2Authority"],
): Promise<CommandResult> {
  if (id) {
    const existing = exactRecordedEvent(kind, actor, payload)
    if (existing) {
      return { accepted: true, seq: existing.seq, notes: [], protocol: 1, replayed: true }
    }
  }

  const result = await submitCommand(kind, actor, payload, id, v2Authority)
  if (result.accepted || !id) return result

  // A different process can append the exact v1 event after the preflight but before our
  // submission reaches the serialized writer. Reconcile that narrow race after refusal too.
  const existing = exactRecordedEvent(kind, actor, payload)
  return existing
    ? { accepted: true, seq: existing.seq, notes: [], protocol: 1, replayed: true }
    : result
}
