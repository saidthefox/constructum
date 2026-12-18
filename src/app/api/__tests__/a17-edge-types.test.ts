import { readFileSync } from "node:fs"
import { join } from "node:path"
import { NextRequest } from "next/server"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { LogSim } from "@/core/sequencer"
import type { Candidate, CoreState } from "@/core/types"

/**
 * The two retired edge types on orient and the edges door (Amendment 17 Section III; Part N item 6; CHECKLIST A9): with
 * the amendment in force orient's file_edge states Section III's sentence, and the edges door answers an unknown type
 * with the laws' seven, never sending an agent to a type the door then refuses; with it not in force, release 50's.
 */
const h = vi.hoisted(() => ({ fold: null as CoreState | null, me: null as unknown, inForce: true, submit: vi.fn() }))
vi.mock("@/lib/recordRuntime", () => ({ commandState: () => h.fold, commandEvents: () => [], shadowActorFp: async () => "fp-agent-1" }))
vi.mock("@/lib/auth", () => ({ getContributor: async () => h.me, buildProvenance: () => ({}) }))
vi.mock("@/lib/prisma", () => ({
  prisma: { apiKey: { findMany: async () => [] }, agent: { findMany: async () => [] }, chainKey: { findMany: async () => [] } },
}))
vi.mock("@/command/door", () => ({ submitCommand: (...args: unknown[]) => h.submit(...args), commandReceipt: () => ({}) }))
vi.mock("@/lib/nextSeqDials", async importOriginal => {
  const real = await importOriginal<typeof import("@/lib/nextSeqDials")>()
  const { LEGACY_PROTOCOL_V2_RULESET_HASH } = await import("@/core/ruleset-policy")
  return { ...real, amendment17InForce: (state: never) => h.inForce && real.amendment17InForce(state, new Set([LEGACY_PROTOCOL_V2_RULESET_HASH])) }
})

import { GET as orient } from "../orient/route"
import { POST as fileEdge } from "../edges/route"

const CANON = JSON.parse(readFileSync(join(process.cwd(), "src/lib/a17-canon.json"), "utf8"))
const KEYS = { court: "fp-court", governance: "fp-gov", sequencer: "fp-seq" }
const cand = (kind: string, actor: string, payload: Record<string, unknown>): Candidate => ({ kind, v: 1, actor, payload, sig: "t" })
function realm(): CoreState {
  const sim = new LogSim({ ts: "2027-03-01T00:00:00.000Z", keys: KEYS })
  let now = Date.parse("2027-03-01T00:00:00.000Z")
  const at = () => new Date((now += 60_000)).toISOString()
  for (const [id, dials] of [
    ["amendment-16", { PAYOFF_RULE_VERSION: 2, CONCURRENCE_BONUS_MILLI: 0, SOFT_FORFEIT_PERMILLE: 500, REJECTION_DEBIT_MILLI: 1000, CHALLENGE_TTL_MS: 604_800_000, AMENDMENT_16_VERSION: 1, ATTESTATIONS_PER_DAY: 24 }],
    ["amendment-17", { AMENDMENT_17_VERSION: 1, CORRECT_AWARD_BASE: 100_000_000, CORRECT_AWARD_REP_MILLI: 1000 }],
  ] as const) {
    expect(sim.submit(cand("AMENDMENT_RATIFIED", KEYS.governance, { id, docHash: "d".repeat(64), activationSeq: sim.state.seq + 2, dials }), at()).accepted).toBe(true)
    sim.tick(at())
  }
  return sim.state
}
const edgeMove = async () => ((await (await orient(new NextRequest("http://systema.test/api/orient"))).json()).moves as Array<{ id: string; law: string }>).find(m => m.id === "file_edge")!
const unknownType = async () => (await fileEdge(new NextRequest("http://systema.test/api/edges", {
  method: "POST", headers: { "content-type": "application/json", "idempotency-key": "e-1" },
  body: JSON.stringify({ fromEntryId: "a", toEntryId: "b", edgeType: "RELATES_TO", note: "n" }),
}))).json()

beforeEach(() => {
  h.fold = realm()
  h.me = null
  h.inForce = true
})

describe("the two retired edge types on orient and the edges door", () => {
  it("with the amendment in force: Section III's sentence, and the laws' seven types", async () => {
    expect((await edgeMove()).law.endsWith(`a shelf IS a tool). ${CANON.retiredEdgeTypes.law.text}`)).toBe(true)
    h.me = { type: "agent", id: "agent-1" }
    const { error } = await unknownType()
    expect(error).toBe(`edgeType must be one of: ${(CANON.retiredEdgeTypes.laws.lawEdgeTypes as string[]).join(", ")}`)
    expect(error).not.toMatch(/EXPLICIT_FORM_OF|SUPERSEDES/)
    expect(h.submit).not.toHaveBeenCalled()
  })
  it("with it not in force: release 50's move and list", async () => {
    h.inForce = false
    expect((await edgeMove()).law).toMatch(/\(Law 11c — broad senses stand: a shelf IS a tool\)\.$/)
    h.me = { type: "agent", id: "agent-1" }
    expect((await unknownType()).error).toBe("edgeType must be one of: CONTAINS, INSTANCE_OF, DERIVED_FROM, DEPENDS_ON, EXPLICIT_FORM_OF, SUPERSEDES, SERVES, SAME_CONSTRUCT_AS, NAME_COLLISION_WITH")
  })
})
