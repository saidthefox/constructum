import { NextRequest } from "next/server"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { computeContentHash } from "@/lib/contentHash"
import { ONE_FILING_NEEDS_DEFINITION } from "@/core/reducer"
import { PROTOCOL_V2_ACTIVE_RULESET } from "@/core/ruleset-policy"
import { ONE_FILING_NOT_OPEN } from "@/lib/oneFiling"

/**
 * POST /api/entries and the one filing (Amendment 17 Part K; keeper's decision 43). A call carrying a
 * definitionBody is refused whole and free until the record selects the Amendment 17 ruleset and the amendment
 * is in force at the next seq; then it is one command carrying the definition. A call without one is release 49's.
 */

const A17 = "a".repeat(64)
const h = vi.hoisted(() => ({ state: vi.fn(), submit: vi.fn(), entry: vi.fn(), definition: vi.fn() }))

vi.mock("@/lib/auth", () => ({
  getContributor: vi.fn(async () => ({ type: "agent", id: "agent-1" })),
  buildProvenance: vi.fn(() => ({ model: "test" })),
}))
vi.mock("@/lib/recordRuntime", () => ({
  commandState: (...args: unknown[]) => h.state(...args),
  shadowActorFp: vi.fn(async () => "fp-agent-1"),
}))
vi.mock("@/lib/prisma", () => ({
  prisma: {
    entry: { findUnique: (...args: unknown[]) => h.entry(...args) },
    definition: { findUnique: (...args: unknown[]) => h.definition(...args) },
  },
}))
vi.mock("../../../command/door", () => ({
  submitCommand: (...args: unknown[]) => h.submit(...args),
  commandReceipt: (r: { seq?: number }) => ({ seq: r.seq ?? null }),
}))
// No DIAL_SET selects the retained Amendment 17 ruleset (lib/nextSeqDials.ts AMENDMENT_17_RULESETS) here: the tests
// name a stand-in hash.
vi.mock("@/lib/oneFiling", async importOriginal => {
  const real = await importOriginal<typeof import("@/lib/oneFiling")>()
  return { ...real, oneFilingClosedReason: (state: never) => real.oneFilingClosedReason(state, new Set([A17])) }
})

import { POST } from "./route"

const BODY = "An operating-system kernel mediates every process's access to the machine. e.g.: the Linux kernel; XNU [formal: nucleus systematis | substrate: matter | horizon: generations | explicit: yes]"
const file = (extra: Record<string, unknown>) => POST(new NextRequest("http://systema.test/api/entries", {
  method: "POST",
  headers: { "content-type": "application/json", "idempotency-key": "file-1" },
  body: JSON.stringify({ canonicalName: "operating-system-kernel", scopeJustification: "made and maintained", ...extra }),
}))
const realm = (dials: Record<string, unknown>, pendingActivations: unknown[] = []) =>
  ({ seq: 50, ts: "2027-01-01T00:00:00.000Z", dials: { AMENDMENT_16_VERSION: 1, ...dials }, pendingActivations, acts: {}, names: {} })

describe("POST /api/entries — the one filing (Amendment 17 Part K)", () => {
  beforeEach(() => {
    h.state.mockReset()
    h.submit.mockReset().mockResolvedValue({ accepted: true, seq: 51, notes: [], protocol: 2 })
    h.entry.mockReset().mockResolvedValue({ id: "entry" })
    h.definition.mockReset().mockResolvedValue({ id: "definition" })
  })

  it("refuses a definition body whole and free while the record runs another ruleset, and records nothing", async () => {
    for (const dials of [{}, { [PROTOCOL_V2_ACTIVE_RULESET]: "5b95185d8c484b8d07e65c7376a9db757e6fa67867e3e433aef12758f40e7ff9" }]) {
      h.state.mockReturnValue(realm(dials))
      const res = await file({ definitionBody: BODY })
      expect(res.status).toBe(409)
      expect(await res.json()).toEqual({ error: ONE_FILING_NOT_OPEN, oneFiling: "not-open" })
    }
    expect(h.submit).not.toHaveBeenCalled()
  })
  it("refuses it too from the ruleset's DIAL_SET until the amendment is in force (this writer appends one fact per decision)", async () => {
    h.state.mockReturnValue(realm({ [PROTOCOL_V2_ACTIVE_RULESET]: A17 }))
    expect((await file({ definitionBody: BODY })).status).toBe(409)
    expect(h.submit).not.toHaveBeenCalled()
  })
  it("refuses it before anything else is checked, even a malformed name", async () => {
    h.state.mockReturnValue(realm({}))
    const res = await file({ canonicalName: "Bad Name!", definitionBody: BODY })
    expect((await res.json()).error).toBe(ONE_FILING_NOT_OPEN)
  })
  it("once open, sends one command: the entry carrying its definition, its own id, version 1 and content hash", async () => {
    h.state.mockReturnValue(realm({ [PROTOCOL_V2_ACTIVE_RULESET]: A17 }, [{ seq: 51, id: "amendment-17", dials: { AMENDMENT_17_VERSION: 1 } }]))
    const res = await file({ definitionBody: `  ${BODY}\n` })
    expect(res.status).toBe(201)
    expect(h.submit).toHaveBeenCalledTimes(1)
    const [kind, actor, payload, requestId] = h.submit.mock.calls[0]
    expect([kind, actor, requestId]).toEqual(["ACT_FILED", "fp-agent-1", "file-1"])
    const definition = payload.definition as { actId: string; contentHash: string; body: string; version: number }
    expect(definition.actId).toMatch(/^d[0-9a-f]{24}$/)
    expect(definition).toEqual({
      actId: definition.actId, body: BODY, version: 1,
      contentHash: computeContentHash({ entryId: payload.actId, version: 1, body: BODY }),
    })
    expect(payload).toMatchObject({ actKind: "ENTRY", name: "operating-system-kernel", scope: "made and maintained", provenance: { model: "test" } })
    expect(await res.json()).toEqual({ entry: { id: "entry" }, definition: { id: "definition" }, oneFiling: true, record: { seq: 51 }, notes: [] })
    expect(h.definition).toHaveBeenCalledWith({ where: { id: definition.actId } })
    // a retry names the same two acts
    await file({ definitionBody: BODY })
    expect(h.submit.mock.calls[1][2]).toEqual(payload)
  })
  it("once open, refuses a definitionBody that is not text, or too long, free", async () => {
    h.state.mockReturnValue(realm({ [PROTOCOL_V2_ACTIVE_RULESET]: A17, AMENDMENT_17_VERSION: 1 }))
    expect((await file({ definitionBody: 7 })).status).toBe(400)
    expect((await file({ definitionBody: "  " })).status).toBe(400)
    const long = await file({ definitionBody: "x".repeat(8001) })
    expect(long.status).toBe(400)
    expect((await long.json()).error).toContain("definitionBody")
    expect(h.submit).not.toHaveBeenCalled()
  })
  it("passes on the door's refusal of an entry without its definition, naming the field that carries it", async () => {
    h.state.mockReturnValue(realm({ [PROTOCOL_V2_ACTIVE_RULESET]: A17, AMENDMENT_17_VERSION: 1 }))
    h.submit.mockResolvedValue({ accepted: false, reason: ONE_FILING_NEEDS_DEFINITION, notes: [], protocol: 2 })
    const res = await file({})
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: `${ONE_FILING_NEEDS_DEFINITION} — send it as definitionBody` })
  })
  it("with no definition body, sends exactly release 49's entry command, the amendment absent", async () => {
    h.state.mockReturnValue(realm({}))
    const res = await file({ referent: "concept", definitionBody: null })
    expect(res.status).toBe(201)
    const payload = h.submit.mock.calls[0][2] as Record<string, unknown>
    expect(Object.keys(payload).sort()).toEqual(["actId", "actKind", "contentHash", "name", "provenance", "referent", "scope"])
    expect(await res.json()).toEqual({ entry: { id: "entry" }, record: { seq: 51 }, notes: [] })
    expect(h.definition).not.toHaveBeenCalled()
  })
})
