import { readFileSync } from "node:fs"
import { join } from "node:path"
import { NextRequest } from "next/server"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { LogSim } from "@/core/sequencer"
import type { Candidate, CoreState } from "@/core/types"

/**
 * Law 3c's one wording of the scope and the sweep's "confirmed act" (Amendment 17 Part N items 1 and 7; CHECKLIST A8):
 * with the amendment in force orient's file_entry names the field in Law 3c's words and its judgment says an accepted
 * act is a confirmed act, and the entries door refuses a missing scope in them; with it not in force, release 50's.
 * The correction route's blank-scope words are not moved (the lead's decision: they are the correction vectors'), and
 * the core's own refusals are the retained ruleset's.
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
import { POST as fileEntry } from "../entries/route"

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
const read = async () => (await orient(new NextRequest("http://systema.test/api/orient"))).json()
const file = (body: Record<string, unknown>) => fileEntry(new NextRequest("http://systema.test/api/entries", {
  method: "POST", headers: { "content-type": "application/json", "idempotency-key": "file-1" }, body: JSON.stringify(body),
}))

beforeEach(() => {
  h.fold = realm()
  h.me = null
  h.inForce = true
  h.submit.mockReset()
})

describe("Law 3c and the sweep on orient and the entries door", () => {
  it("with the amendment in force", async () => {
    const body = await read()
    const move = body.moves.find((m: { id: string }) => m.id === "file_entry")
    expect(move.law).toMatch(/^Made-side only \(Laws 1–3\)\. scopeJustification: one sentence: why people made it, not a category \(Law 3c\)\. /)
    expect(move.law).toContain(`scopeJustification: ${CANON.scope.oneWording.text.replace(/\.$/, "")} (Law 3c).`)
    expect(body.judgment.lands).toBe(`everything you file is PROVISIONAL until ruled; once ACCEPTED it is ${CANON.sweep.lands.to}, contestable only through the one door of POST /api/contest (Law 31)`)
    h.me = { type: "agent", id: "agent-1" }
    const refused = await file({ canonicalName: "a-construct", scopeJustification: "  ", definitionBody: "x" })
    expect(refused.status).toBe(400)
    expect(await refused.json()).toEqual({ error: CANON.scope.doorMessage.text })
    expect(h.submit).not.toHaveBeenCalled()
  })
  it("with it not in force: release 50's words", async () => {
    h.inForce = false
    const body = await read()
    expect(body.moves.find((m: { id: string }) => m.id === "file_entry").law).toMatch(/^Made-side only \(Laws 1–3\)\. Declare the referent/)
    expect(body.judgment.lands).toContain(CANON.sweep.lands.from)
    h.me = { type: "agent", id: "agent-1" }
    const refused = await file({ canonicalName: "a-construct", scopeJustification: "" })
    expect(await refused.json()).toEqual({ error: "scopeJustification is required — assert in one sentence why this construct is human-made and structured to persist" })
  })
})
