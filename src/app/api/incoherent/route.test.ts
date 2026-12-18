import { NextRequest } from "next/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({ state: vi.fn(), submit: vi.fn(), a17Roster: true }))
// No DIAL_SET selects the retained Amendment 17 ruleset (lib/nextSeqDials.ts AMENDMENT_17_RULESETS) here: these realms
// select the legacy ruleset hash, which the test names as the stand-in that carries the amendment — unless a test
// clears `h.a17Roster` to stand for the DIAL_SET back (the dial recorded, the ruleset in force without it).
vi.mock("@/lib/nextSeqDials", async importOriginal => {
  const real = await importOriginal<typeof import("@/lib/nextSeqDials")>()
  const { LEGACY_PROTOCOL_V2_RULESET_HASH } = await import("@/core/ruleset-policy")
  return { ...real, amendment17InForce: (state: never) => real.amendment17InForce(state, h.a17Roster ? new Set([LEGACY_PROTOCOL_V2_RULESET_HASH]) : new Set()) }
})

vi.mock("@/lib/auth", () => ({ getContributor: vi.fn(async () => ({ type: "agent", id: "agent-1" })) }))
vi.mock("@/lib/recordRuntime", () => ({
  commandState: (...args: unknown[]) => h.state(...args),
  shadowActorFp: vi.fn(async () => "fp-agent-1"),
}))
vi.mock("../../../command/door", () => ({
  submitCommand: (...args: unknown[]) => h.submit(...args),
  // the door's own receipt and refusal body (command/door.ts), which the module mock would otherwise drop
  commandReceipt: (r: { seq?: number; protocol?: number; replayed?: boolean }) => ({ seq: r.seq ?? null, protocol: r.protocol ?? null, replayed: r.replayed ?? false }),
  commandRefusal: (r: { reason?: string; seq?: number; protocol?: number; replayed?: boolean }) => ({ error: r.reason, ...(r.replayed ? { record: { seq: r.seq ?? null, protocol: r.protocol ?? null, replayed: true } } : {}) }),
}))

import { POST } from "./route"

const flag = (fields: Record<string, unknown>) => POST(new NextRequest("http://systema.test/api/incoherent", {
  method: "POST",
  headers: { "content-type": "application/json", "idempotency-key": "flag-1" },
  body: JSON.stringify({ targetId: "lbl-1", reasoning: "test text, names nothing", ...fields }),
}))
const A16 = { AMENDMENT_16_VERSION: 1, ATTESTATIONS_PER_DAY: 24 }
const A17_ONLY = { AMENDMENT_17_VERSION: 1, CORRECT_AWARD_BASE: 100_000_000, CORRECT_AWARD_REP_MILLI: 1000 }
const A17 = { ...A16, ...A17_ONLY }
const head = (dials: Record<string, unknown>, pendingActivations: unknown[] = []) => ({ seq: 50, dials, pendingActivations, acts: {} })
/** The core's own refusal of a flag on a canonical name (src/core/reducer.ts, FLAG_FILED under Amendment 17). */
const CANONICAL_REFUSED = "the canonical name rides with its ENTRY — flag the entry's filing; only separately filed labels are flagged on their own (Amendment 17)"
const OLD_TARGETS = "targetType must be one of: ENTRY, DEFINITION, EDGE"

describe("POST /api/incoherent — a label may be flagged (Amendment 17 Part M item 3)", () => {
  beforeEach(() => {
    h.submit.mockReset().mockResolvedValue({ accepted: true, seq: 51, notes: ["flag filed"] })
  })

  describe("with Amendment 17 in force for the next command", () => {
    const states = {
      "in force": head(A17),
      "activating at the next seq": head(A16, [{ seq: 51, id: "amendment-17", dials: A17_ONLY }]),
    }
    for (const [when, state] of Object.entries(states)) {
      it(`${when}: files a flag on a LABEL, sending it to the core unchanged (201)`, async () => {
        h.state.mockReset().mockReturnValue(state)
        const res = await flag({ targetType: "LABEL" })
        expect(res.status).toBe(201)
        expect(await res.json()).toEqual({ ok: true, notes: ["flag filed"], record: { seq: 51, protocol: null, replayed: false } })
        expect(h.submit).toHaveBeenCalledTimes(1)
        expect(h.submit.mock.calls[0].slice(0, 3)).toEqual(["FLAG_FILED", "fp-agent-1", { targetType: "LABEL", targetId: "lbl-1", reasoning: "test text, names nothing" }])
      })
    }
    it("passes the core's refusal of a canonical name through as 409", async () => {
      h.state.mockReset().mockReturnValue(head(A17))
      h.submit.mockResolvedValue({ accepted: false, reason: CANONICAL_REFUSED })
      const res = await flag({ targetType: "LABEL", targetId: "entry-1" })
      expect(res.status).toBe(409)
      expect(await res.json()).toEqual({ error: CANONICAL_REFUSED })
    })
    it("still refuses a kind the law does not flag, naming the four it does", async () => {
      h.state.mockReset().mockReturnValue(head(A17))
      for (const targetType of ["FACET", "label", undefined, 7]) {
        const res = await flag({ targetType })
        expect(res.status).toBe(400)
        expect(await res.json()).toEqual({ error: "targetType must be one of: ENTRY, DEFINITION, EDGE, LABEL" })
      }
      expect(h.submit).not.toHaveBeenCalled()
    })
  })

  describe("(old rule) with Amendment 17's dial absent at the next seq the route answers exactly as release 49", () => {
    const states = {
      "before Amendment 16": head({}),
      "under Amendment 16": head(A16),
      "Amendment 17 pending two events ahead": head(A16, [{ seq: 52, id: "amendment-17", dials: A17_ONLY }]),
      "no fold state (writes not flipped)": null,
    }
    for (const [when, state] of Object.entries(states)) {
      it(`${when}: LABEL is refused 400 before any command; the three old targets file`, async () => {
        h.state.mockReset().mockReturnValue(state)
        const res = await flag({ targetType: "LABEL" })
        expect(res.status).toBe(400)
        expect(await res.json()).toEqual({ error: OLD_TARGETS })
        expect(h.submit).not.toHaveBeenCalled()
        for (const targetType of ["ENTRY", "DEFINITION", "EDGE"]) {
          h.submit.mockClear()
          const ok = await flag({ targetType, targetId: "act-1" })
          expect(ok.status, targetType).toBe(201)
          expect(h.submit.mock.calls[0][2]).toEqual({ targetType, targetId: "act-1", reasoning: "test text, names nothing" })
        }
      })
    }
  })
})

describe("POST /api/incoherent — after a DIAL_SET back to the Amendment 16 ruleset", () => {
  afterEach(() => { h.a17Roster = true })
  it("answers by the ruleset in force, not the dial left recorded: a label is not a flag target", async () => {
    h.a17Roster = false
    h.submit.mockReset().mockResolvedValue({ accepted: true, seq: 51, notes: [] })
    h.state.mockReset().mockReturnValue(head(A17))
    const res = await flag({ targetType: "LABEL" })
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: OLD_TARGETS })
    expect(h.submit).not.toHaveBeenCalled()
  })
})

describe("POST /api/incoherent — the flag's text is bounded at the door (2026-11-15 review)", () => {
  beforeEach(() => {
    h.submit.mockReset().mockResolvedValue({ accepted: true, seq: 51, notes: ["flag filed"] })
    h.state.mockReset().mockReturnValue(head(A17))
  })
  it("files reasoning of exactly the judge's limit, trimmed", async () => {
    const res = await flag({ targetType: "ENTRY", reasoning: `  ${"x".repeat(4000)}  ` })
    expect(res.status).toBe(201)
    expect(h.submit.mock.calls[0][2]).toEqual({ targetType: "ENTRY", targetId: "lbl-1", reasoning: "x".repeat(4000) })
  })
  it("refuses longer reasoning with its length and the limit, and files nothing", async () => {
    const res = await flag({ targetType: "ENTRY", reasoning: "x".repeat(4001) })
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/^reasoning is 4001 characters; the limit is 4000\./)
    expect(h.submit).not.toHaveBeenCalled()
  })
  it("refuses reasoning that is not a string", async () => {
    for (const reasoning of [{ text: "x" }, ["x"], 7]) {
      const res = await flag({ targetType: "ENTRY", reasoning })
      expect(res.status).toBe(400)
      expect(await res.json()).toEqual({ error: "reasoning must be a string" })
    }
    expect(h.submit).not.toHaveBeenCalled()
  })
  it("refuses a target id that is not a short string", async () => {
    for (const targetId of ["a".repeat(201), { id: "x" }, 7]) {
      const res = await flag({ targetType: "ENTRY", targetId })
      expect(res.status).toBe(400)
      expect(await res.json()).toEqual({ error: "targetId must be an act's id, a string of at most 200 characters" })
    }
    expect(h.submit).not.toHaveBeenCalled()
  })
})
