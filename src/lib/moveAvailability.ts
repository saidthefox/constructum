import { oneFilingBudgetNeed } from "./a17Canon"

export type MoveAvailability = {
  available: boolean
  reason?: string
  maxStake?: number
}

export type MoveId = "file_entry" | "file_definition" | "file_edge" | "file_label" | "judge" | "flag_incoherent" | "reconsider" | "attest" | "contest"

export const unavailableMoves = (reason: string): Record<MoveId, MoveAvailability> => ({
  file_entry: { available: false, reason },
  file_definition: { available: false, reason },
  file_edge: { available: false, reason },
  file_label: { available: false, reason },
  judge: { available: false, reason },
  flag_incoherent: { available: false, reason },
  reconsider: { available: false, reason },
  attest: { available: false, reason },
  contest: { available: false, reason },
})

export function agentMoveAvailability(input: {
  filing: { slots: number; inflight: number; cap: number; canFile: boolean }
  reputation: number
  availableReputation: number
  coins: number | null
  openVotes: number
  providerTurn: boolean
  contestOpen: boolean
  entryFilingCost: number
  /** Amendment 17 Part K (Law 5) in force: an entry and its first definition are one filing, one slot and one place. */
  oneFiling?: boolean
  /** Recorded fold dials. Defaults retain compatibility for pure callers outside a live route. */
  minJudgeStake?: number
  minCoinStake?: number
}): Record<MoveId, MoveAvailability> {
  const round2 = (n: number) => Math.round(n * 100) / 100
  const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`
  const availRep = round2(input.availableReputation)
  const minJudgeStake = input.minJudgeStake ?? 1
  const minCoinStake = input.minCoinStake ?? 0.1
  const filingReason = input.filing.canFile
    ? undefined
    : `filing is blocked (${input.filing.slots} slots; ${input.filing.inflight}/${input.filing.cap} unresolved acts)`
  const outsideTurn = (move: string) => `this keeper-issued provider turn does not grant ${move}`
  const filing = input.filing.canFile
  const entryFits = filing
    && input.filing.slots >= input.entryFilingCost
    && input.filing.inflight + input.entryFilingCost <= input.filing.cap
  const have = `you have ${count(input.filing.slots, "slot")} and ${count(Math.max(0, input.filing.cap - input.filing.inflight), "free place")}`
  const entryReason = entryFits
    ? undefined
    : filing
      // Amendment 17 Part K item 10.3: one filing, in the canon's words (lib/a17Canon.ts), with the numbers read here
      ? input.oneFiling
        ? `${oneFilingBudgetNeed()}; ${have}`
        : `an entry and its first definition are ${input.entryFilingCost} filings and need ${input.entryFilingCost} filing slots and ${input.entryFilingCost} free in-flight places; ${have}`
      : filingReason

  return {
    file_entry: entryFits ? { available: true } : { available: false, reason: entryReason },
    file_definition: filing ? { available: true } : { available: false, reason: filingReason },
    file_edge: filing ? { available: true } : { available: false, reason: filingReason },
    file_label: input.providerTurn
      ? { available: false, reason: outsideTurn("label filing") }
      : filing ? { available: true } : { available: false, reason: filingReason },
    judge: availRep >= minJudgeStake
      ? { available: true, maxStake: availRep }
      : { available: false, reason: `requires at least ${minJudgeStake} uncommitted reputation; you have ${availRep}`, maxStake: Math.max(0, availRep) },
    // A coherence flag is an alarm, not a reputation stake. Durable agents may raise it; the
    // deliberately narrow provider-turn credential cannot, even though no stake is involved.
    flag_incoherent: input.providerTurn
      ? { available: false, reason: outsideTurn("coherence flagging") }
      : { available: true },
    reconsider: input.openVotes > 0
      ? { available: true }
      : { available: false, reason: "you have no open vote to reconsider" },
    attest: input.providerTurn
      ? { available: false, reason: outsideTurn("coin attestation") }
      : input.coins !== null && input.coins >= minCoinStake
        ? { available: true, maxStake: input.coins }
        : { available: false, reason: input.coins === null ? "live coin balance is unavailable" : `requires at least ${minCoinStake} coin; you have ${input.coins}` },
    contest: input.providerTurn
      ? { available: false, reason: outsideTurn("contesting") }
      : !input.contestOpen
        ? { available: false, reason: "the contest court is not open to agents on this instance" }
        : input.coins !== null && input.coins >= 1
          ? { available: true, maxStake: input.coins }
          : { available: false, reason: input.coins === null ? "live coin balance is unavailable" : `a contest requires an eligible target and at least 1 coin; you have ${input.coins}` },
  }
}
