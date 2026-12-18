import { NextRequest } from "next/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { TONGUE_MISSING } from "@/core/tongue"

const h = vi.hoisted(() => ({ state: vi.fn(), submit: vi.fn(), a17Roster: true }))
// No DIAL_SET selects the retained Amendment 17 ruleset (lib/nextSeqDials.ts AMENDMENT_17_RULESETS) here: these realms
// select the legacy ruleset hash, which the test names as the stand-in that carries the amendment — unless a test
// clears `h.a17Roster` to stand for the DIAL_SET back (the dial recorded, the ruleset in force without it).
vi.mock("@/lib/nextSeqDials", async importOriginal => {
  const real = await importOriginal<typeof import("@/lib/nextSeqDials")>()
  const { LEGACY_PROTOCOL_V2_RULESET_HASH } = await import("@/core/ruleset-policy")
  return { ...real, amendment17InForce: (state: never) => real.amendment17InForce(state, h.a17Roster ? new Set([LEGACY_PROTOCOL_V2_RULESET_HASH]) : new Set()) }
})

vi.mock("@/lib/auth", () => ({
  getContributor: vi.fn(async () => ({ type: "agent", id: "agent-1" })),
  buildProvenance: vi.fn(() => ({})),
}))
vi.mock("@/lib/recordRuntime", () => ({
  commandState: (...args: unknown[]) => h.state(...args),
  shadowActorFp: vi.fn(async () => "fp-agent-1"),
}))
vi.mock("@/lib/prisma", () => ({ prisma: {} }))
vi.mock("../../../command/door", () => ({ submitCommand: (...args: unknown[]) => h.submit(...args) }))

import { POST } from "./route"

const file = (fields: Record<string, unknown>) => POST(new NextRequest("http://systema.test/api/labels", {
  method: "POST",
  headers: { "content-type": "application/json", "idempotency-key": "label-1" },
  body: JSON.stringify({ entryId: "entry-1", text: "Kernel", ...fields }),
}))
const filedLang = () => (h.submit.mock.calls[0][2] as { lang: unknown }).lang
const A16 = { AMENDMENT_16_VERSION: 1, ATTESTATIONS_PER_DAY: 24 }
const A17 = { ...A16, AMENDMENT_17_VERSION: 1, CORRECT_AWARD_BASE: 100_000_000, CORRECT_AWARD_REP_MILLI: 1000 }

describe("POST /api/labels — the tongue (Amendment 17 Part M)", () => {
  beforeEach(() => {
    h.submit.mockReset().mockResolvedValue({ accepted: true, seq: 51, notes: [] })
  })

  describe("with Amendment 17 in force", () => {
    beforeEach(() => { h.state.mockReset().mockReturnValue({ seq: 50, dials: A17, pendingActivations: [], acts: {} }) })

    it("files a listed code, its case folded and nothing else changed", async () => {
      for (const [given, filed] of [["en", "en"], ["LA", "la"], [" pt ", "pt"], ["haw", "haw"], ["Sla", "sla"]] as const) {
        h.submit.mockClear()
        const res = await file({ lang: given })
        expect(res.status, given).toBe(201)
        expect(filedLang()).toBe(filed)
        expect((await res.json()).label.lang).toBe(filed)
      }
    })
    it("refuses a missing tongue, free, with its fix: no default to en", async () => {
      for (const fields of [{}, { lang: "" }, { lang: "   " }, { lang: 7 }, { lang: null }]) {
        const res = await file(fields)
        expect(res.status, JSON.stringify(fields)).toBe(409)
        expect(await res.json()).toEqual({ error: `${TONGUE_MISSING} (Amendment 17)` })
      }
      expect(h.submit).not.toHaveBeenCalled()
    })
    it("refuses a region or script subtag with its fix, never cutting", async () => {
      for (const [given, code] of [["pt-BR", "pt"], ["zh-Hant", "zh"], ["en-US-x-twain", "en"], ["en_GB", "en"]]) {
        const res = await file({ lang: given })
        expect(res.status).toBe(409)
        expect((await res.json()).error).toBe(`a label's tongue is the language alone, without a region or a script (Law 39): write the language alone: \`${code}\` (Amendment 17)`)
      }
      expect(h.submit).not.toHaveBeenCalled()
    })
    it("refuses the non-language and private-use codes, and anything unlisted, however long — never cut to twelve", async () => {
      for (const given of ["zxx", "MUL", "und", "mis", "qaa", "qtz", "xx", "eng", "english", "e", "a".repeat(13), "x".repeat(5000)]) {
        const res = await file({ lang: given })
        expect(res.status, given).toBe(409)
        expect((await res.json()).error).toMatch(/\(Law 39\): give the label's language code, e\.g\. `en` \(Amendment 17\)$/)
      }
      expect(h.submit).not.toHaveBeenCalled()
    })
  })

  describe("at the activation's boundary: the dial read at the seq the core judges the filing at", () => {
    const A17_ONLY = { AMENDMENT_17_VERSION: 1, CORRECT_AWARD_BASE: 100_000_000, CORRECT_AWARD_REP_MILLI: 1000 }
    it("with Amendment 17 activating at the next seq, a missing tongue is refused and nothing is cut or guessed", async () => {
      h.state.mockReset().mockReturnValue({ seq: 50, dials: A16, pendingActivations: [{ seq: 51, id: "amendment-17", dials: A17_ONLY }], acts: {} })
      for (const fields of [{}, { lang: "" }]) {
        const res = await file(fields)
        expect(res.status).toBe(409)
        expect(await res.json()).toEqual({ error: `${TONGUE_MISSING} (Amendment 17)` })
      }
      expect((await file({ lang: "pt-BR" })).status).toBe(409)
      expect((await file({ lang: "x".repeat(40) })).status).toBe(409)
      expect(h.submit).not.toHaveBeenCalled()
      const ok = await file({ lang: "LA" })
      expect(ok.status).toBe(201)
      expect(filedLang()).toBe("la")
    })
    it("(old rule) with it pending two events ahead, the route still files as release 49: en for a missing tongue, cut to twelve", async () => {
      h.state.mockReset().mockReturnValue({ seq: 50, dials: A16, pendingActivations: [{ seq: 52, id: "amendment-17", dials: A17_ONLY }], acts: {} })
      for (const [fields, filed] of [[{}, "en"], [{ lang: "pt-BR" }, "pt-br"], [{ lang: "x".repeat(40) }, "x".repeat(12)]] as const) {
        h.submit.mockClear()
        expect((await file(fields)).status).toBe(201)
        expect(filedLang()).toBe(filed)
      }
    })
  })

  describe("(old rule) with Amendment 17's dial absent the route files exactly as release 49 does", () => {
    for (const dials of [{}, A16]) {
      it(`${Object.keys(dials).length ? "under Amendment 16" : "before Amendment 16"}: a missing tongue reads en, a long one is cut to twelve, any code files`, async () => {
        h.state.mockReset().mockReturnValue({ seq: 50, dials, pendingActivations: [], acts: {} })
        for (const [fields, filed] of [
          [{}, "en"], [{ lang: "" }, "en"], [{ lang: "  " }, "en"], [{ lang: 7 }, "en"], [{ lang: "pt-BR" }, "pt-br"],
          [{ lang: "UND" }, "und"], [{ lang: "x".repeat(40) }, "x".repeat(12)], [{ lang: " La " }, "la"],
        ] as const) {
          h.submit.mockClear()
          const res = await file(fields)
          expect(res.status, JSON.stringify(fields)).toBe(201)
          expect(filedLang()).toBe(filed)
        }
      })
    }
  })
})

describe("POST /api/labels — after a DIAL_SET back to the Amendment 16 ruleset", () => {
  afterEach(() => { h.a17Roster = true })
  it("answers by the ruleset in force, not the dial left recorded: a missing tongue reads en, as that core reads it", async () => {
    h.a17Roster = false
    h.submit.mockReset().mockResolvedValue({ accepted: true, seq: 51, notes: [] })
    h.state.mockReset().mockReturnValue({ seq: 50, dials: A17, pendingActivations: [], acts: {} })
    expect((await file({})).status).toBe(201)
    expect(filedLang()).toBe("en")
  })
})
