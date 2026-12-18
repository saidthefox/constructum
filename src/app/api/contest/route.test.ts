import { NextRequest } from "next/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({ state: vi.fn(), submit: vi.fn(), definition: vi.fn(async (..._args: unknown[]) => null as unknown), a17Roster: true }))
// No DIAL_SET selects the retained Amendment 17 ruleset (lib/nextSeqDials.ts AMENDMENT_17_RULESETS) here: these realms
// select the legacy ruleset hash, which the test names as the stand-in that carries the amendment — unless a test
// clears `h.a17Roster` to stand for the DIAL_SET back (the dial recorded, the ruleset in force without it).
vi.mock("@/lib/nextSeqDials", async importOriginal => {
  const real = await importOriginal<typeof import("@/lib/nextSeqDials")>()
  const { LEGACY_PROTOCOL_V2_RULESET_HASH } = await import("@/core/ruleset-policy")
  return { ...real, amendment17InForce: (state: never) => real.amendment17InForce(state, h.a17Roster ? new Set([LEGACY_PROTOCOL_V2_RULESET_HASH]) : new Set()) }
})

vi.mock("@/lib/auth", () => ({ getContributor: vi.fn(async () => ({ type: "user", id: "user-1" })) }))
vi.mock("@/lib/prisma", () => ({ prisma: { definition: { findUnique: (...args: unknown[]) => h.definition(...args) } } }))
vi.mock("@/lib/recordRuntime", () => ({ shadowActorFp: vi.fn(async () => "fp-user-1") }))
vi.mock("../../../command/door", () => ({
  submitCommand: (...args: unknown[]) => h.submit(...args),
  foldState: () => h.state(),
  // the door's own receipt and refusal body (command/door.ts), which the module mock would otherwise drop
  commandReceipt: (r: { seq?: number; protocol?: number; replayed?: boolean }) => ({ seq: r.seq ?? null, protocol: r.protocol ?? null, replayed: r.replayed ?? false }),
  commandRefusal: (r: { reason?: string; seq?: number; protocol?: number; replayed?: boolean }) => ({ error: r.reason, ...(r.replayed ? { record: { seq: r.seq ?? null, protocol: r.protocol ?? null, replayed: true } } : {}) }),
}))

import { POST } from "./route"

const GOOD = "[formal: res melior | substrate: matter | horizon: generations | explicit: yes | epoch: 0.02]"
const BAD = GOOD.replace("generations", "a day")
const PART_D = (why: string) => `REPLACE successor refused: ${why} — a successor passes the same door as any filing (Amendment 16, Part D)`

const contest = (fields: Record<string, unknown>) => POST(new NextRequest("http://systema.test/api/contest", {
  method: "POST",
  headers: { "content-type": "application/json", "idempotency-key": "contest-1" },
  body: JSON.stringify({ targetId: "target-1", defect: "DEFINITION_FAILS_TO_CARVE", reasoning: "it does not carve", ...fields }),
}))

describe("POST /api/contest — a REPLACE successor's trailer is decided before the command is built", () => {
  beforeEach(() => {
    h.state.mockReset().mockReturnValue({ seq: 50, dials: { AMENDMENT_16_VERSION: 1, CONTEST_AGENTS_OPEN: true }, pendingActivations: [], acts: {}, challenges: {}, raids: {} })
    h.submit.mockReset().mockResolvedValue({ accepted: true, seq: 51, notes: [] })
  })

  it("refuses a successor definition the door would refuse, with its words, 409, and files nothing", async () => {
    const res = await contest({ targetType: "DEFINITION", mode: "REPLACE", replacementSpec: { body: `carves ${BAD}` } })
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: PART_D(`Law 6 horizon is one of: a moment, hours, a life, generations, centuries, as-long-as-us — not "a day"`) })
    const draft = await contest({ targetType: "ENTRY", mode: "replace", replacementSpec: { canonicalName: "better", scopeJustification: "s", definitionBody: "no trailer" } })
    expect(draft.status).toBe(409)
    expect((await draft.json()).error).toMatch(/^REPLACE successor refused: a definition ends with the Law 6 trailer: \[formal:/)
    expect(h.submit).not.toHaveBeenCalled()
  })

  it("refuses the successor body that froze the door, at once", async () => {
    const t0 = performance.now()
    const res = await contest({ targetType: "DEFINITION", mode: "REPLACE", replacementSpec: { body: `[formal: a | substrate: ${" ".repeat(7970)}x` } })
    expect(performance.now() - t0).toBeLessThan(1000)
    expect(res.status).toBe(409)
    expect(h.submit).not.toHaveBeenCalled()
  })

  it("refuses a second trailer opening as the guard's own rule (400)", async () => {
    const res = await contest({ targetType: "DEFINITION", mode: "REPLACE", replacementSpec: { body: `quotes ${GOOD} then ${GOOD}` } })
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/^REPLACE successor refused: one Law 6 trailer per definition/)
    expect(h.submit).not.toHaveBeenCalled()
  })

  it("files a good successor, and leaves to the door what the door decides before the trailer", async () => {
    expect((await contest({ targetType: "DEFINITION", mode: "REPLACE", replacementSpec: { body: `carves ${GOOD}` } })).status).toBe(201)
    // an existing entry takes the place: there is no successor definition to read
    expect((await contest({ targetType: "ENTRY", mode: "REPLACE", replacementSpec: { existingEntryId: "e2", definitionBody: "anything" } })).status).toBe(201)
    // the successor's name is refused before its trailer is read: the door names the name
    h.submit.mockResolvedValueOnce({ accepted: false, reason: "REPLACE successor refused: lowercase where the script has case (Law 12-ii)", notes: [] })
    const named = await contest({ targetType: "ENTRY", mode: "REPLACE", replacementSpec: { canonicalName: "Better", scopeJustification: "s", definitionBody: "no trailer" } })
    expect(named.status).toBe(409)
    expect((await named.json()).error).toMatch(/lowercase/)
    // a STRIKE carries no successor
    expect((await contest({ targetType: "DEFINITION", mode: "STRIKE" })).status).toBe(201)
    expect(h.submit).toHaveBeenCalledTimes(4)
    expect(h.submit.mock.calls[0][2]).toMatchObject({ mode: "REPLACE", replacementSpec: { body: `carves ${GOOD}` } })
  })
})

describe("POST /api/contest — mode CORRECT (Amendment 17 Part O item 2)", () => {
  const realm = (dials: Record<string, unknown>, pendingActivations: unknown[] = []) =>
    ({ seq: 50, dials: { AMENDMENT_16_VERSION: 1, CONTEST_AGENTS_OPEN: true, ...dials }, pendingActivations, acts: {}, challenges: {}, raids: {} })
  const A17 = { AMENDMENT_17_VERSION: 1, CORRECT_AWARD_BASE: 100_000_000, CORRECT_AWARD_REP_MILLI: 1000 }
  const correct = (fields: Record<string, unknown>) => POST(new NextRequest("http://systema.test/api/contest", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": "correct-1" },
    body: JSON.stringify({ targetType: "ENTRY", targetId: "target-1", mode: "CORRECT", reasoning: "[2 referent] a construct of the mind", ...fields }),
  }))
  beforeEach(() => {
    h.submit.mockReset().mockResolvedValue({ accepted: true, seq: 51, notes: [] })
  })

  it("(old rule) with the dial absent it is refused exactly as an unknown mode is today, and files nothing", async () => {
    h.state.mockReset().mockReturnValue(realm({}))
    const bare = await correct({ part: "referent", value: "CONCEPT" })
    expect(bare.status).toBe(400)
    expect((await bare.json()).error).toMatch(/^defect must be one of: /)
    const withDefect = await correct({ part: "referent", value: "CONCEPT", defect: "MISCLASSIFICATION" })
    expect(withDefect.status).toBe(400)
    expect(await withDefect.json()).toEqual({ error: "mode must be STRIKE (remove the target) or REPLACE (seat a successor)" })
    // activating after the next seq is still absent for the command the route builds now
    h.state.mockReturnValue(realm({}, [{ seq: 52, id: "amendment-17", dials: A17 }]))
    expect((await correct({ part: "referent", value: "CONCEPT", defect: "MISCLASSIFICATION" })).status).toBe(400)
    expect(h.submit).not.toHaveBeenCalled()
  })

  it("says when the record replayed an earlier contest and filed nothing (2026-11-15 review)", async () => {
    h.state.mockReset().mockReturnValue(realm(A17))
    h.submit.mockReset().mockResolvedValueOnce({ accepted: true, seq: 51, notes: [], protocol: 2, replayed: false })
    expect((await (await correct({ part: "referent", value: "CONCEPT" })).json()).record).toEqual({ seq: 51, protocol: 2, replayed: false })
    h.submit.mockResolvedValueOnce({ accepted: true, seq: 51, notes: [], protocol: 2, replayed: true })
    const again = await correct({ part: "referent", value: "CONCEPT" })
    expect(again.status).toBe(201)
    expect((await again.json()).record).toEqual({ seq: 51, protocol: 2, replayed: true })
  })

  it("marks a replayed refusal, so the record's old answer is not read as decided now", async () => {
    h.state.mockReset().mockReturnValue(realm(A17))
    h.submit.mockReset().mockResolvedValueOnce({ accepted: false, reason: "this act already has a live contest", notes: [] })
    const fresh = await correct({ part: "referent", value: "CONCEPT" })
    expect(fresh.status).toBe(409)
    expect(await fresh.json()).toEqual({ error: "this act already has a live contest" })
    h.submit.mockResolvedValueOnce({ accepted: false, reason: "this act already has a live contest", notes: [], seq: undefined, protocol: 2, replayed: true })
    const again = await correct({ part: "referent", value: "CONCEPT" })
    expect(again.status).toBe(409)
    expect(await again.json()).toEqual({ error: "this act already has a live contest", record: { seq: null, protocol: 2, replayed: true } })
  })

  it("files one part and its value, with no defect, from the seq the amendment is in force", async () => {
    for (const state of [realm(A17), realm({}, [{ seq: 51, id: "amendment-17", dials: A17 }])]) {
      h.state.mockReset().mockReturnValue(state)
      h.submit.mockClear()
      const res = await correct({ part: "referent", value: "CONCEPT" })
      expect(res.status).toBe(201)
      expect((await res.json()).contest).toMatchObject({ mode: "CORRECT", seq: 51 })
      expect(h.submit).toHaveBeenCalledTimes(1)
      expect(h.submit.mock.calls[0].slice(0, 3)).toEqual(["CONTEST_FILED", "fp-user-1", {
        targetType: "ENTRY", targetId: "target-1", mode: "CORRECT", correction: { part: "referent", value: "CONCEPT" }, reasoning: "[2 referent] a construct of the mind",
      }])
    }
    // the correction object is read as well
    h.submit.mockClear()
    expect((await correct({ targetType: "DEFINITION", correction: { part: "horizon", value: "centuries" } })).status).toBe(201)
    expect(h.submit.mock.calls[0][2]).toMatchObject({ mode: "CORRECT", correction: { part: "horizon", value: "centuries" } })
  })

  it("refuses, free, a named defect, a part it does not know, a value the door would refuse; the door's own refusal is a 409", async () => {
    h.state.mockReset().mockReturnValue(realm(A17))
    const named = await correct({ part: "referent", value: "CONCEPT", defect: "MISCLASSIFICATION" })
    expect(named.status).toBe(400)
    expect(await named.json()).toEqual({ error: "a correction names no defect — the part it names is the allegation (Law 30; Amendment 17)" })
    expect((await (await correct({ part: "name", value: "kernel" })).json()).error).toMatch(/^a correction names its part/)
    expect((await (await correct({ part: "referent", value: "IDEA" })).json()).error).toContain("referent must be THING, CONCEPT, or WORD (Law 3b)")
    expect((await (await correct({ targetType: "DEFINITION", part: "horizon", value: "forever" })).json()).error).toContain("Law 6 horizon is one of")
    expect((await correct({ part: "referent", value: "CONCEPT", reasoning: "  " })).status).toBe(400)
    expect(h.submit).not.toHaveBeenCalled()
    h.submit.mockResolvedValueOnce({ accepted: false, reason: "another contest is live on this act — a correction is refused while it runs, one live contest per target (Law 30; Amendment 17)", notes: [] })
    const live = await correct({ part: "referent", value: "CONCEPT" })
    expect(live.status).toBe(409)
    expect((await live.json()).error).toMatch(/^another contest is live/)
  })

  it("applies the filing routes' own bounds: a scope trimmed and never blank, a formal name within its limit, a shown body within the body's", async () => {
    h.state.mockReset().mockReturnValue(realm(A17))
    const blank = await correct({ part: "scope", value: "   \t " })
    expect(blank.status).toBe(400)
    expect((await blank.json()).error).toMatch(/not blank/)
    expect((await correct({ part: "scope", value: "  made and maintained  " })).status).toBe(201)
    expect(h.submit.mock.calls[0][2]).toMatchObject({ correction: { part: "scope", value: "made and maintained" } })
    const long = await correct({ targetType: "DEFINITION", part: "formal", value: "x".repeat(201) })
    expect(long.status).toBe(400)
    expect((await long.json()).error).toMatch(/formal name is 201 characters; the limit is 200/)
    // the definition as it would show once corrected: its row's body with this examples clause in place
    const state = realm(A17)
    ;(state.acts as Record<string, unknown>)["def-1"] = { id: "def-1", kind: "DEFINITION", authorFp: "a", status: "ACCEPTED", filedSeq: 3, contentHash: "d", entryId: "e", version: 1 }
    h.state.mockReturnValue(state)
    h.definition.mockResolvedValue({ body: `${"carves ".repeat(1050)}e.g.: one; two\n[formal: res | substrate: mind | horizon: a life | explicit: yes]` })
    // six examples near the item limit: a clause the examples door admits, which grows a 7,450-character body past 8,000
    const clause = `e.g.: ${Array.from({ length: 6 }, (_, i) => `example ${i} ${"y".repeat(100)}`).join("; ")}`
    const grown = await correct({ targetType: "DEFINITION", targetId: "def-1", part: "examples", value: clause })
    expect(grown.status).toBe(400)
    expect((await grown.json()).error).toMatch(/^the definition as it would show once corrected is too long/)
    expect((await correct({ targetType: "DEFINITION", targetId: "def-1", part: "examples", value: "e.g.: one; three" })).status).toBe(201)
    expect(h.submit).toHaveBeenCalledTimes(2)
  })
})

describe("POST /api/contest — CORRECT after a DIAL_SET back to the Amendment 16 ruleset", () => {
  afterEach(() => { h.a17Roster = true })
  it("answers by the ruleset in force, not the dial left recorded: CORRECT is an unknown mode there, and nothing is filed", async () => {
    h.a17Roster = false
    h.submit.mockReset().mockResolvedValue({ accepted: true, seq: 51, notes: [] })
    h.state.mockReset().mockReturnValue({ seq: 50, dials: { AMENDMENT_16_VERSION: 1, CONTEST_AGENTS_OPEN: true, AMENDMENT_17_VERSION: 1 }, pendingActivations: [], acts: {}, challenges: {}, raids: {} })
    const res = await contest({ targetType: "ENTRY", mode: "CORRECT", defect: undefined, part: "referent", value: "CONCEPT" })
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/^defect must be one of: /)
    expect(h.submit).not.toHaveBeenCalled()
  })
})
