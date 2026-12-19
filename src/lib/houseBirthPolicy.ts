import { dialBool, dialNum } from "@/core/dials"
import { houseAgentMintsUsed } from "@/core/founding-fleet"
import {
  protocolV2RulesetSelection,
  type ProtocolV2RulesetSelection,
} from "@/core/ruleset-policy"
import type { CoreState } from "@/core/types"

/**
 * These retained artifacts implement the House-authorized child ceremonies emitted by the current
 * HTTP routes. A recorded selector is necessary but not sufficient: selecting an older or unknown
 * retained reducer must never make a button look usable merely because a dial is present.
 *
 * Update this closed roster only with an intentionally retained and fully rehearsed ruleset.
 */
export const HOUSE_AUTHORIZED_BIRTH_RULESETS = [
  "77b338bd5cd602ac729d041860991122d5b38855c2e8ecdf4dfa76da25f921fe",
  "5c529ff6cdc2cfd656fc3b9d70939f975146a5d248e06fa11285ba25797e10b6", // Amendment 15 (payoff.v2): births and Lineage bounds unchanged
  "5b95185d8c484b8d07e65c7376a9db757e6fa67867e3e433aef12758f40e7ff9", // Amendment 16 (draft): births and Lineage bounds unchanged; its parts sleep until AMENDMENT_16_VERSION
  "4482e35e9efcd9ed2f6462108ae83138c0b5c82c8049a605937de7b9e8afbaaf", // Amendment 17 (draft): births and Lineage bounds unchanged; its parts sleep until AMENDMENT_17_VERSION
  "db8c6f501402fbb3ae14a63f9632331a3b2cf9021516a5452cd980541cfd57b2", // Amendment 18 (draft): carries Amendment 17; births and Lineage bounds unchanged; its parts sleep until AMENDMENT_18_VERSION
  "48c5702b860c799196945d6b1ba186154a27404afd44273facf5bc4183246c8b", // Amendment 19 (draft): carries Amendments 17 and 18; births and Lineage bounds unchanged; its one part sleeps until AMENDMENT_19_VERSION
  "ac5d1943041015a373178aceca6d7f19c2be88df576bffcd25a515ee5a6f6691", // Amendment 21 (draft): carries Amendments 17-19; births and Lineage bounds unchanged; its two parts sleep until AMENDMENT_21_VERSION
] as const

const supported = new Set<string>(HOUSE_AUTHORIZED_BIRTH_RULESETS)

export type BirthAvailability = {
  available: boolean
  reason: string | null
  slots: { used: number; of: number; remaining: number }
}

export type HouseBirthPolicy = {
  source: "canonical-fold"
  atSeq: number
  ruleset: ProtocolV2RulesetSelection & {
    supported: boolean
    supportedRulesets: readonly string[]
  }
  agent: BirthAvailability
  humanSeat: BirthAvailability
}

const unavailable = (reason: string, used = 0, slots = 0): BirthAvailability => ({
  available: false,
  reason,
  slots: { used, of: slots, remaining: Math.max(slots - used, 0) },
})

function safeSlots(state: Pick<CoreState, "dials">, key: "HOUSE_AGENT_SLOTS" | "HOUSE_HUMAN_SLOTS"): number {
  const slots = dialNum(state.dials, key)
  if (!Number.isSafeInteger(slots) || slots < 0) throw new Error(`dial ${key} must be a nonnegative safe integer`)
  return slots
}

export function houseBirthRulesetStatus(state: Pick<CoreState, "dials">): {
  selection: ProtocolV2RulesetSelection
  supported: boolean
  reason: string | null
} {
  const selection = protocolV2RulesetSelection(state)
  const isSupported = supported.has(selection.rulesetHash)
  return {
    selection,
    supported: isSupported,
    reason: isSupported
      ? null
      : "House-authorized agent and seat births are unavailable until the canonical record selects a release-supported ruleset",
  }
}

export function houseBirthPolicy(state: CoreState, houseId: string): HouseBirthPolicy {
  const status = houseBirthRulesetStatus(state)
  const house = state.houses[houseId]
  if (!house) throw new Error("birth policy requires a canonical House")

  const agentSlots = safeSlots(state, "HOUSE_AGENT_SLOTS")
  const humanSlots = safeSlots(state, "HOUSE_HUMAN_SLOTS")
  const agentsUsed = houseAgentMintsUsed(house)
  const humansUsed = Object.values(state.actors)
    .filter(actor => actor.entityType === "user" && actor.houseId === houseId)
    .length

  let agent = unavailable(status.reason ?? "House-authorized agent birth is unavailable", agentsUsed, agentSlots)
  let humanSeat = unavailable(status.reason ?? "House-authorized seat birth is unavailable", humansUsed, humanSlots)
  if (status.supported) {
    agent = !dialBool(state.dials, "MINT_AGENTS_OPEN")
      ? unavailable("The canonical MINT_AGENTS_OPEN dial is closed", agentsUsed, agentSlots)
      : agentsUsed >= agentSlots
        ? unavailable("This House has spent its recorded agent-mint grant", agentsUsed, agentSlots)
        : {
            available: true,
            reason: null,
            slots: { used: agentsUsed, of: agentSlots, remaining: agentSlots - agentsUsed },
          }
    humanSeat = humansUsed >= humanSlots
      ? unavailable("This House has spent its optional human-seat grant", humansUsed, humanSlots)
      : {
          available: true,
          reason: null,
          slots: { used: humansUsed, of: humanSlots, remaining: humanSlots - humansUsed },
        }
  }

  return {
    source: "canonical-fold",
    atSeq: state.seq,
    ruleset: {
      ...status.selection,
      supported: status.supported,
      supportedRulesets: HOUSE_AUTHORIZED_BIRTH_RULESETS,
    },
    agent,
    humanSeat,
  }
}
