import { protocolForNextCommand } from "../core/activation"
import { commandForFactV2, type V2SubmitResult } from "../core/protocol-v2"
import type { CommandEnvelopeV2, CoreState, LegacyCommandEnvelope } from "../core/types"

export interface ProtocolDoorResult {
  accepted: boolean
  reason?: string
  seq?: number
  notes: string[]
  protocol: 1 | 2
  charged?: boolean
  replayed?: boolean
}

export interface ProtocolDoorInput {
  kind: string
  actor: string
  payload: Record<string, unknown>
  /** Required at/after v2 activation. The HTTP boundary must obtain this from the caller. */
  id?: string
  /**
   * A v2 decision can be authorized by a different actor than the fact it emits. Ceremony
   * routes use this narrow seam for a House-signed command that births a child-key fact. V1
   * has no decision envelope, so it deliberately keeps the original fact actor and payload.
   */
  v2Authority?: {
    actor: string
    payload: Record<string, unknown>
  }
}

export interface DormantProtocolDoorConfig {
  state: () => CoreState
  signV1: (command: Omit<LegacyCommandEnvelope, "sig">) => Promise<string>
  signV2: (command: Omit<CommandEnvelopeV2, "sig">) => Promise<string>
  submitV1: (command: LegacyCommandEnvelope) => Promise<{
    accepted: boolean
    reason?: string
    seq?: number
    notes?: string[]
    projectionError?: string
  }>
  submitV2: (command: CommandEnvelopeV2) => Promise<V2SubmitResult & { projectionError?: string }>
}

/**
 * Active route-era adapter (the historical class name is retained for compatibility).
 * `src/lib/recordRuntime.ts` constructs it for every custodially signed live command.
 *
 * Before the recorded sequence it frames the frozen v1 fact-shaped command. At and after the
 * boundary it requires a caller idempotency key, maps the route's legacy fact name to imperative
 * v2 intent, and submits only to the v2 backend. A missing or failed v2 backend never falls back
 * to v1: once activation is in the record, rollback means repair/restore, not protocol regression.
 */
export class DormantProtocolDoor {
  constructor(private readonly cfg: DormantProtocolDoorConfig) {}

  async submit(input: ProtocolDoorInput): Promise<ProtocolDoorResult> {
    let protocol: 1 | 2
    try {
      protocol = protocolForNextCommand(this.cfg.state())
    } catch (err) {
      return {
        accepted: false,
        reason: `protocol policy invalid: ${err instanceof Error ? err.message : String(err)}`,
        notes: [],
        protocol: 1,
      }
    }

    if (protocol === 1) {
      const unsigned: Omit<LegacyCommandEnvelope, "sig"> = {
        kind: input.kind, v: 1, actor: input.actor, payload: input.payload,
      }
      try {
        const result = await this.cfg.submitV1({ ...unsigned, sig: await this.cfg.signV1(unsigned) })
        return {
          accepted: result.accepted,
          ...(result.projectionError
            ? { reason: `accepted; projection deferred (${result.projectionError.slice(0, 120)})` }
            : result.reason !== undefined ? { reason: result.reason } : {}),
          ...(result.seq !== undefined ? { seq: result.seq } : {}),
          notes: result.notes ?? [],
          protocol,
        }
      } catch (err) {
        return { accepted: false, reason: `v1 command door failed: ${err instanceof Error ? err.message : String(err)}`, notes: [], protocol }
      }
    }

    if (!input.id) {
      return { accepted: false, reason: "protocol v2 requires a caller-supplied idempotency key", notes: [], protocol }
    }
    if (!/^[A-Za-z0-9._:-]{1,128}$/.test(input.id)) {
      return { accepted: false, reason: "v2 command id must be 1-128 safe ASCII characters", notes: [], protocol }
    }
    const command = commandForFactV2(input.kind)
    if (!command) {
      return { accepted: false, reason: `${input.kind} is not a client-submittable protocol-v2 command`, notes: [], protocol }
    }
    const v2 = input.v2Authority ?? { actor: input.actor, payload: input.payload }
    const unsigned: Omit<CommandEnvelopeV2, "sig"> = {
      protocol: 2,
      id: input.id,
      command,
      v: 1,
      actor: v2.actor,
      payload: v2.payload,
    }
    try {
      const result = await this.cfg.submitV2({ ...unsigned, sig: await this.cfg.signV2(unsigned) })
      const last = result.events[result.events.length - 1]
      return {
        accepted: result.accepted,
        ...(result.projectionError
          ? { reason: `${result.reason ? `${result.reason}; ` : ""}projection deferred (${result.projectionError.slice(0, 120)})` }
          : result.reason !== undefined ? { reason: result.reason } : {}),
        ...(last ? { seq: last.seq } : {}),
        notes: [],
        protocol,
        ...(result.charged !== undefined ? { charged: result.charged } : {}),
        replayed: result.replayed,
      }
    } catch (err) {
      return {
        accepted: false,
        reason: `v2 command door failed closed: ${err instanceof Error ? err.message : String(err)}`,
        notes: [],
        protocol,
      }
    }
  }
}
