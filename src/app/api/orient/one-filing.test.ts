import { NextRequest } from "next/server"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { LogSim } from "@/core/sequencer"
import type { Candidate, CoreState } from "@/core/types"

/**
 * Orient's filing moves and the one filing (Amendment 17 Part K item 10.3): from the sequence the door takes
 * the one filing, file_entry is one call, one slot and one in-flight place, and file_definition a repair;
 * before it the moves read exactly as release 49's.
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
  const sim = new LogSim({ ts: "2027-03-01T00:00:00.000Z", keys: KEYS })
  let now = Date.parse("2027-03-01T00:00:00.000Z")
  const at = () => new Date((now += 60_000)).toISOString()
  const ratify = (id: string, dials: Record<string, unknown>, ahead = 2) => {
    expect(sim.submit(cand("AMENDMENT_RATIFIED", KEYS.governance, { id, docHash: "d".repeat(64), activationSeq: sim.state.seq + ahead, dials }), at()).accepted).toBe(true)
  }
  ratify("amendment-16", { PAYOFF_RULE_VERSION: 2, CONCURRENCE_BONUS_MILLI: 0, SOFT_FORFEIT_PERMILLE: 500, REJECTION_DEBIT_MILLI: 1000, CHALLENGE_TTL_MS: 604_800_000, AMENDMENT_16_VERSION: 1, ATTESTATIONS_PER_DAY: 24 })
  sim.tick(at())
  if (through === 17) {
    ratify("amendment-17", { AMENDMENT_17_VERSION: 1, CORRECT_AWARD_BASE: 100_000_000, CORRECT_AWARD_REP_MILLI: 1000 })
    if (!pendingOnly) sim.tick(at()) // else: the amendment activates at the NEXT seq, which is what a command meets
  }
  return sim.state
}
const moves = async () => {
  const body = await (await GET(new NextRequest("http://systema.test/api/orient"))).json()
  return Object.fromEntries((body.moves as Array<{ id: string }>).map(m => [m.id, m])) as Record<string, Record<string, string>>
}

describe("orient's filing moves (Amendment 17 Part K item 10.3)", () => {
  beforeEach(() => { h.fold = null })

  it("with the amendment absent: today's two calls, two filings, the five-field trailer", async () => {
    h.fold = realm(16)
    const m = await moves()
    expect(m.file_entry.call).toBe("POST /api/entries then POST /api/definitions")
    expect(m.file_entry.costs).toMatch(/^two filings today/)
    expect(m.file_entry.law).toContain("epoch: 0.NN]")
    expect(m.file_definition.law).toMatch(/^File the FIRST carving/)
    expect(m.judge.law).not.toContain("ONE filing")
    expect(m.flag_incoherent.law).not.toContain("one filing")
    expect(m.flag_incoherent.law).toMatch(/charges its flagger the false-flag cost\.$/)
  })
  for (const pendingOnly of [false, true]) {
    it(`with the amendment in force${pendingOnly ? " at the next seq" : ""}: one call, one slot and place, define a repair`, async () => {
      h.fold = realm(17, pendingOnly)
      const m = await moves()
      expect(m.file_entry.call).toBe("POST /api/entries { canonicalName, scopeJustification, referent?, collisionSense?, collisionDistinction?, definitionBody }")
      expect(m.file_entry.act).toBe("entry with its definition — one filing")
      expect(m.file_entry.costs).toMatch(/^one filing: one slot, and one in-flight place until the filing is ruled \(Law 28\)/)
      expect(m.file_entry.earns).toContain("the entry 0.5 coin at acceptance and 1.5 held, its definition 1 coin at acceptance and 3 held")
      expect(m.file_entry.earns).toContain("you lose 1 reputation, once (Law 25a)")
      expect(m.file_entry.law).toContain("| explicit: yes|no]")
      expect(m.file_entry.law).not.toContain("epoch: 0.NN]")
      expect(m.file_definition.act).toBe("definition — a repair")
      expect(m.file_definition.law).toMatch(/^Define is a repair \(Law 5, Amendment 17\)/)
      // the judge move shows a filing as one item judged on all seven; a flag on either part counts on the filing
      expect(m.judge.law).toContain("are ONE filing with one verdict (Law 5; Amendment 17): judge it as one item, at the entry (targetType ENTRY)")
      expect(m.judge.law).toContain("on all seven checklist items")
      expect(m.judge.law).toContain("strikes the whole filing, both parts")
      expect(m.flag_incoherent.law).toContain("a flag on either part is a flag on the filing, and a void removes both")
    })
  }
})
