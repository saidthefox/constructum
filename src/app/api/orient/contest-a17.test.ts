import { NextRequest } from "next/server"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { LogSim } from "@/core/sequencer"
import type { Candidate, CoreState } from "@/core/types"
import {
  CONFIRMED_RECORD, CONFIRMED_RECORD_A17, CONTEST_MOVE_LAW, SCREEN_BUTTONS_SUMMARY, SCREEN_BUTTONS_SUMMARY_A17, contestMoveLawA17,
} from "@/lib/contestHowTo"
import { examplesClauseForContests } from "@/lib/typeSpecimens"

/**
 * Orient's contest move, its judge move's button summary, its account of how a confirmed act falls and the contest's
 * terms (Amendment 17 build spec 2.1 and 2.5): release 50's while the amendment is not in force, the amendment's from the
 * sequence the door takes the correction, the eve of it included (a command at the next seq meets the amendment).
 */

const h = vi.hoisted(() => ({ fold: null as CoreState | null }))
vi.mock("@/lib/recordRuntime", () => ({ commandState: () => h.fold, commandEvents: () => [] }))
vi.mock("@/lib/auth", () => ({ getContributor: async () => null }))
// No DIAL_SET selects the retained Amendment 17 ruleset (lib/nextSeqDials.ts AMENDMENT_17_RULESETS) here: these realms
// select the legacy ruleset hash, which the test names as the stand-in that carries the amendment.
vi.mock("@/lib/nextSeqDials", async importOriginal => {
  const real = await importOriginal<typeof import("@/lib/nextSeqDials")>()
  const { LEGACY_PROTOCOL_V2_RULESET_HASH } = await import("@/core/ruleset-policy")
  return { ...real, amendment17InForce: (state: never) => real.amendment17InForce(state, new Set([LEGACY_PROTOCOL_V2_RULESET_HASH])) }
})
vi.mock("@/lib/prisma", () => ({
  prisma: {
    apiKey: { findMany: async () => [] },
    agent: { findMany: async () => [] },
    chainKey: { findMany: async () => [] },
  },
}))

import { GET } from "./route"

const KEYS = { court: "fp-court", governance: "fp-gov", sequencer: "fp-seq" }
const cand = (kind: string, actor: string, payload: Record<string, unknown>): Candidate => ({ kind, v: 1, actor, payload, sig: "t" })
function realm(through: 16 | 17, pendingOnly = false): CoreState {
  const sim = new LogSim({ ts: "2027-03-01T00:00:00.000Z", keys: KEYS, dials: { CONTEST_AGENTS_OPEN: true, HUMAN_RESET_LIMIT: 1 } })
  let now = Date.parse("2027-03-01T00:00:00.000Z")
  const at = () => new Date((now += 60_000)).toISOString()
  const ratify = (id: string, dials: Record<string, unknown>) => {
    expect(sim.submit(cand("AMENDMENT_RATIFIED", KEYS.governance, { id, docHash: "d".repeat(64), activationSeq: sim.state.seq + 2, dials }), at()).accepted).toBe(true)
  }
  ratify("amendment-16", { PAYOFF_RULE_VERSION: 2, CONCURRENCE_BONUS_MILLI: 0, SOFT_FORFEIT_PERMILLE: 500, REJECTION_DEBIT_MILLI: 1000, CHALLENGE_TTL_MS: 604_800_000, AMENDMENT_16_VERSION: 1, ATTESTATIONS_PER_DAY: 24 })
  sim.tick(at())
  if (through === 17) {
    ratify("amendment-17", { AMENDMENT_17_VERSION: 1, CORRECT_AWARD_BASE: 100_000_000, CORRECT_AWARD_REP_MILLI: 1000 })
    if (!pendingOnly) sim.tick(at())
  }
  return sim.state
}
const orient = async () => (await GET(new NextRequest("http://systema.test/api/orient"))).json()
const move = (body: { moves: Array<{ id: string }> }, id: string) => body.moves.find(m => m.id === id) as unknown as Record<string, string>

describe("orient's contest texts and Amendment 17 (build spec 2.1, 2.5)", () => {
  beforeEach(() => { h.fold = null })

  it("with the amendment absent: release 50's move, summary and account, and no correction anywhere", async () => {
    h.fold = realm(16)
    const body = await orient()
    expect(move(body, "contest").law).toBe(CONTEST_MOVE_LAW)
    expect(move(body, "contest").call).toBe("POST /api/contest { targetType, targetId, defect, reasoning, mode?, replacementSpec?, coins? }")
    expect(move(body, "judge").law).toContain(SCREEN_BUTTONS_SUMMARY)
    expect(body.judgment.confirmedRecord).toBe(CONFIRMED_RECORD)
    expect(body.economy).not.toHaveProperty("upheldCorrection")
    expect(move(body, "attest").law).toContain("and set the pool a contester must match to force the court")
    expect(JSON.stringify(body)).not.toMatch(/CORRECT|correction|18b|31f/)
  })

  for (const pendingOnly of [false, true]) {
    it(`with the amendment in force${pendingOnly ? " at the next seq" : ""}: the correction, its call, its buttons, its award`, async () => {
      h.fold = realm(17, pendingOnly)
      const body = await orient()
      const contest = move(body, "contest")
      expect(contest.law).toBe(contestMoveLawA17(h.fold!, examplesClauseForContests(true)))
      expect(contest.law).toContain("your 2 coins come back and it pays +1 coin and +1 reputation")
      expect(contest.call).toBe(
        "POST /api/contest { targetType, targetId, mode: CORRECT, correction: { part, value }, reasoning } — or { targetType, targetId, defect, reasoning, mode?: STRIKE|REPLACE, replacementSpec?, coins? }",
      )
      expect(contest.costs).toContain("and the same for a correction of any target")
      expect(contest.earns).toContain("a correction pays its own award instead: upheld, its 2-coin burn refunded and +1 coin and +1 reputation")
      expect(body.economy.upheldCorrection).toBe("the 2-coin burn refunded and +1 coin and +1 reputation; on your own act, the burn alone (Laws 14, 30)")
      expect(move(body, "judge").law).toContain(SCREEN_BUTTONS_SUMMARY_A17)
      expect(body.judgment.confirmedRecord).toBe(CONFIRMED_RECORD_A17)
      // an author's own attestation alone routes nothing to a raid (Laws 22-i, 32), as the contest move says
      expect(move(body, "attest").law).toContain("they release nothing and alone route no contest to a raid")
      expect(move(body, "attest").law).not.toContain("set the pool a contester must match")
      // the keys sit where release 50's do
      expect(Object.keys(contest)).toEqual(["id", "availability", "act", "call", "costs", "earns", "law"])
      expect(Object.keys(body.judgment)).toEqual(["lands", "ruledBy", "quorum", "confirmedRecord", "note"])
    })
  }
})
