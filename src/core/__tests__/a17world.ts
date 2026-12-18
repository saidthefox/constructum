import { expect } from "vitest"
import { LogSim } from "../sequencer"
import { checkInvariants } from "../invariants"
import { amendment17Version } from "../dials"
import type { Candidate, CoreState } from "../types"

/**
 * The Amendment 17 test world, shared by the tests of its later parts (CORRECT, Part P's riders): the same world
 * amendment17.test.ts builds — a controllable clock, in-world wealth, invariants after every accepted fold — with a
 * snapshot seam for entries that stand from the genesis (seq 0).
 */

export const T0 = "2027-03-01T00:00:00.000Z"
export const KEYS = { court: "fp-court", governance: "fp-gov", sequencer: "fp-seq" }
export const DAY = 24 * 3600 * 1000
export const COIN = 100_000_000n
export const AMENDMENT_15 = {
  PAYOFF_RULE_VERSION: 2, CONCURRENCE_BONUS_MILLI: 0, SOFT_FORFEIT_PERMILLE: 500,
  REJECTION_DEBIT_MILLI: 1000, CHALLENGE_TTL_MS: 7 * DAY,
}
/** Production's dials when Amendment 17 was drafted: 15 and 16 in force. */
export const AMENDMENT_16 = { ...AMENDMENT_15, AMENDMENT_16_VERSION: 1, ATTESTATIONS_PER_DAY: 24 }
/** Amendment 17's dials as the draft records them: the version and what an upheld correction pays. */
export const AMENDMENT_17 = { AMENDMENT_17_VERSION: 1, CORRECT_AWARD_BASE: 100_000_000, CORRECT_AWARD_REP_MILLI: 1000 }
/** Amendment 18's dials as the draft records them: the version and the sealed market's round cap (decision 66). */
export const AMENDMENT_18 = { AMENDMENT_18_VERSION: 1, MARKET_ROUND_CAP: 3 }
/** Amendment 19's one dial, as the draft records it: the version (decision 67; it brings no other). */
export const AMENDMENT_19 = { AMENDMENT_19_VERSION: 1 }

export const CARVE = "An operating-system kernel is the privileged program that mediates every process's access to the processor, memory and devices; it persists as maintained source and the system-call interface programs are written against."
export const CLAUSE = "e.g.: the Linux kernel; FreeBSD's kernel; XNU | not: the Mach microkernel's user-space servers"
export const TRAILER = "[formal: nucleus systematis | substrate: matter | horizon: generations | explicit: yes | epoch: 0.88]"
export const TRAILER_A17 = "[formal: nucleus systematis | substrate: matter | horizon: generations | explicit: yes]"
export const GOOD = `${CARVE}\n${CLAUSE}\n${TRAILER}`
export const GOOD_A17 = `${CARVE}\n${CLAUSE}\n${TRAILER_A17}`

export const cand = (kind: string, actor: string, payload: Record<string, unknown>): Candidate =>
  ({ kind, v: 1, actor, payload, sig: "test" })

export type Sim = Pick<LogSim, "state" | "events" | "submit" | "tick">
export function world(
  dials?: Record<string, number | string | boolean>,
  make: (g: ConstructorParameters<typeof LogSim>[0]) => Sim = g => new LogSim(g),
  snapshot?: CoreState,
) {
  const sim = make(snapshot
    ? { ts: snapshot.ts, snapshot }
    : { ts: T0, keys: KEYS, dials: { A7_ACTIVE: false, CONTEST_AGENTS_OPEN: true, HUMAN_RESET_LIMIT: 1, CHALLENGE_REBASE_ACTIVE: true, ...dials } })
  let nowMs = Date.parse(snapshot?.ts ?? T0)
  const clock = (plusMs = 0) => { nowMs += 60_000 + plusMs; return new Date(nowMs).toISOString() }
  const submit = (c: Candidate, plusMs = 0) => {
    const r = sim.submit(c, clock(plusMs))
    if (r.accepted) expect(checkInvariants(sim.state as never), c.kind).toEqual([])
    return r
  }
  const must = (c: Candidate, plusMs = 0) => {
    const r = submit(c, plusMs)
    expect(r.accepted, `${c.kind}: ${r.reason}`).toBe(true)
    return r
  }
  const tick = (plusMs = 0) => {
    const r = sim.tick(clock(plusMs))
    expect(r.accepted, `TICK: ${r.reason}`).toBe(true)
    return r
  }
  /** Ratify a dial set two events ahead, then reach it with a tick — the way the record activates one. */
  const activate = (id: string, amendmentDials: Record<string, number | string | boolean>) => {
    must(cand("AMENDMENT_RATIFIED", KEYS.governance, { id, docHash: "d".repeat(64), activationSeq: sim.state.seq + 2, dials: amendmentDials }))
    return tick()
  }
  let n = snapshot ? 1000 : 0
  const spawnAgent = () => {
    n++
    must(cand("HOUSE_FOUNDED", `fp-h${n}`, { houseId: `h${n}`, label: `house-${n}`, credentialHash: `cred-${n}`, credentialKind: "uniqueness", publicKey: "pk" }))
    must(cand("AGENT_MINTED", `fp-a${n}`, { agentId: `a${n}`, houseId: `h${n}`, label: `agent-${n}`, modelFamily: "test", publicKey: "pk" }))
    return `fp-a${n}`
  }
  const spawnUser = () => {
    n++
    must(cand("HOUSE_FOUNDED", `fp-uh${n}`, { houseId: `uh${n}`, label: `house-of-user-${n}`, credentialHash: `cred-u${n}`, credentialKind: "uniqueness", publicKey: "pk" }))
    must(cand("ENTITY_REGISTERED", `fp-u${n}`, { entityType: "user", entityId: `u${n}`, label: `user-${n}`, publicKey: "pk", houseId: `uh${n}` }))
    return `fp-u${n}`
  }
  let acts = snapshot ? 1000 : 0
  /** Is Amendment 17 in force for the next event (already, or activating at it)? */
  const v17Next = () => amendment17Version({
    ...sim.state.dials,
    ...Object.assign({}, ...sim.state.pendingActivations.filter(a => a.seq <= sim.state.seq + 1).map(a => a.dials)),
  }) >= 1
  /** An entry; under Amendment 17 the one filing, carrying its first definition (Part K item 1). */
  const fileEntry = (author: string, extra: Record<string, unknown> = {}, body = GOOD_A17) => {
    acts++
    const id = `act-${acts}`
    must(cand("ACT_FILED", author, {
      actKind: "ENTRY", actId: id, contentHash: "ch", name: `construct-${acts}`, scope: "s",
      ...(v17Next() ? { definition: { actId: `${id}-def`, contentHash: "dh", body } } : {}),
      ...extra,
    }))
    return id
  }
  const courtRule = (targetId: string, ruling: string, targetType?: string) =>
    must(cand("COURT_RULING", KEYS.court, { targetId, ruling, ...(targetType ? { targetType } : {}) }))
  const accept = (author: string, extra: Record<string, unknown> = {}, body = GOOD_A17) => {
    const id = fileEntry(author, extra, body)
    courtRule(id, "ACCEPTED")
    return id
  }
  const define = (author: string, entryId: string, body: string) => {
    acts++
    return submit(cand("ACT_FILED", author, { actKind: "DEFINITION", actId: `def-${acts}`, contentHash: "ch", entryId, body }))
  }
  const edge = (author: string, fromEntryId: string, toEntryId: string, edgeType: string) => {
    acts++
    return submit(cand("ACT_FILED", author, { actKind: "EDGE", actId: `edge-${acts}`, contentHash: "ch", fromEntryId, toEntryId, edgeType, note: "removal test passes" }))
  }
  return { sim, submit, must, tick, activate, spawnAgent, spawnUser, accept, fileEntry, courtRule, define, edge, clock }
}
export type World = ReturnType<typeof world>
export const inForce = (w: World, through: 16 | 17 | 18 | 19, a18: Record<string, number> = AMENDMENT_18) => {
  w.activate("amendment-16", AMENDMENT_16)
  if (through >= 17) w.activate("amendment-17", AMENDMENT_17)
  if (through >= 18) w.activate("amendment-18", a18)
  if (through === 19) w.activate("amendment-19", AMENDMENT_19)
}

/** The coins a set of actors hold, and the supply's three coin counters. */
export const money = (w: World, fps: string[]) => ({
  balances: fps.map(fp => w.sim.state.actors[fp].balanceBase),
  escrow: w.sim.state.supply.escrowPoolBase, minted: w.sim.state.supply.coinMintedBase, burned: w.sim.state.supply.coinBurnedBase,
})
/** Every coin the record holds — balances and escrow — against minted minus burned (exact conservation). */
export const coinsConserved = (s: CoreState): boolean => {
  let held = s.supply.escrowPoolBase
  for (const a of Object.values(s.actors)) held += a.balanceBase
  return held === s.supply.coinMintedBase - s.supply.coinBurnedBase
}
