import { readFileSync } from "node:fs"
import { join } from "node:path"
import { NextRequest } from "next/server"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { TRAILER_FORMAL_MAX } from "@/lib/trailerGuard"

/**
 * The formal bound in four-field mode (the lead's decision, 2026-10-17; CHECKLIST A10, A11): with Amendment 17 in
 * force a definition's formal name is held to TRAILER_FORMAL_MAX on every route a definition body reaches the core
 * by, the one filing included, as a correction's formal already is; refused free, before a command exists, in the
 * canon's words. And the rebase route, which reaches the guard's four-field branch: an epoch refused with its fix, a
 * four-field successor passing. Without the amendment each route is release 50's (their own tests).
 */

const h = vi.hoisted(() => ({ state: vi.fn(), submit: vi.fn(), challenge: vi.fn(), inForce: true }))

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
    entry: { findUnique: async () => ({ id: "entry" }) },
    definition: { findUnique: async () => ({ id: "definition" }) },
    challenge: { findUnique: (...args: unknown[]) => h.challenge(...args) },
  },
}))
vi.mock("@/command/door", () => ({
  submitCommand: (...args: unknown[]) => h.submit(...args),
  foldState: () => h.state(),
  commandReceipt: (r: { seq?: number }) => ({ seq: r.seq ?? null }),
}))
vi.mock("@/lib/challengeStaleness", () => ({ staleDefinitionTarget: vi.fn(() => "definition-2") }))
// No DIAL_SET selects the retained Amendment 17 ruleset (lib/nextSeqDials.ts AMENDMENT_17_RULESETS) here: these realms
// select the legacy ruleset hash, which the test names as the stand-in that carries the amendment. `inForce: false`
// reads the same realm as an application where it is not in force.
vi.mock("@/lib/nextSeqDials", async importOriginal => {
  const real = await importOriginal<typeof import("@/lib/nextSeqDials")>()
  const { LEGACY_PROTOCOL_V2_RULESET_HASH } = await import("@/core/ruleset-policy")
  return { ...real, amendment17InForce: (state: never) => h.inForce && real.amendment17InForce(state, new Set([LEGACY_PROTOCOL_V2_RULESET_HASH])) }
})

import { POST as fileDefinition } from "../definitions/route"
import { POST as fileEntry } from "../entries/route"
import { POST as rebase } from "../contest/rebase/route"

/** A text of the canon (src/lib/a17-canon.json), read from the file, never retyped. */
const CANON = JSON.parse(readFileSync(join(process.cwd(), "src/lib/a17-canon.json"), "utf8"))
const bound = (n: number) => String(CANON.leadDecisions.formalBound.text).replace("{n}", String(n))

const CLAUSE = "e.g.: the Linux kernel; XNU"
const four = (formal: string) => `An operating-system kernel mediates every process's access to the machine.\n${CLAUSE}\n[formal: ${formal} | substrate: matter | horizon: generations | explicit: yes]`
const FIVE = `An operating-system kernel mediates every process's access to the machine.\n${CLAUSE}\n[formal: nucleus | substrate: matter | horizon: generations | explicit: yes | epoch: 0.88]`
const AT_BOUND = four("r".repeat(TRAILER_FORMAL_MAX))
const PAST_BOUND = four("r".repeat(TRAILER_FORMAL_MAX + 1))

const post = (path: string, body: Record<string, unknown>) => new NextRequest(`http://systema.test${path}`, {
  method: "POST",
  headers: { "content-type": "application/json", "idempotency-key": "call-1" },
  body: JSON.stringify(body),
})
const screen = { id: "challenge-1", status: "PENDING", targetType: "DEFINITION", targetId: "definition-1", mode: "REPLACE" }
const realm = () => ({
  seq: 50, ts: "2027-01-01T00:00:00.000Z", dials: { AMENDMENT_16_VERSION: 1, AMENDMENT_17_VERSION: 1 },
  pendingActivations: [], acts: {}, names: {}, challenges: { "challenge-1": screen },
})
const calls = {
  definition: (body: string) => fileDefinition(post("/api/definitions", { entryId: "entry-1", body })),
  oneFiling: (definitionBody: string) => fileEntry(post("/api/entries", { canonicalName: "operating-system-kernel", scopeJustification: "made and maintained", definitionBody })),
  rebase: (body: string) => rebase(post("/api/contest/rebase", { challengeId: "challenge-1", reasoning: "the head moved", replacementSpec: { body } })),
}

beforeEach(() => {
  h.inForce = true
  h.state.mockReset().mockReturnValue(realm())
  h.submit.mockReset().mockResolvedValue({ accepted: true, seq: 51, notes: [], protocol: 2 })
  h.challenge.mockReset().mockResolvedValue({ ...screen, challengeType: "DEFINITION_FAILS_TO_CARVE" })
})

describe("the formal bound with Amendment 17 in force (the lead's decision; CHECKLIST A11)", () => {
  it("refuses a formal name one past TRAILER_FORMAL_MAX on a definition, free, in the canon's words", async () => {
    const res = await calls.definition(PAST_BOUND)
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: bound(TRAILER_FORMAL_MAX + 1) })
    expect(h.submit).not.toHaveBeenCalled()
    expect((await calls.definition(AT_BOUND)).status).toBe(201)
    expect(h.submit).toHaveBeenCalledTimes(1)
  })

  it("refuses it on the one filing's definition too, before the entry's name is read, and files nothing", async () => {
    const res = await calls.oneFiling(PAST_BOUND)
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: bound(TRAILER_FORMAL_MAX + 1) })
    expect(h.submit).not.toHaveBeenCalled()
    const ok = await calls.oneFiling(AT_BOUND)
    expect(ok.status).toBe(201)
    expect(h.submit).toHaveBeenCalledTimes(1)
    expect((h.submit.mock.calls[0][2] as { definition: { body: string } }).definition.body).toBe(AT_BOUND)
  })

  it("leaves every other refusal of the one filing's trailer to the door, in its order and words", async () => {
    h.submit.mockResolvedValue({ accepted: false, reason: "the door's own words", notes: [], protocol: 2 })
    const res = await calls.oneFiling(FIVE)
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: "the door's own words" })
    expect(h.submit).toHaveBeenCalledTimes(1)
  })

  it("is the bound a correction's formal name meets (POST /api/contest), word for word", () => {
    const route = readFileSync(join(process.cwd(), "src/app/api/contest/route.ts"), "utf8")
    const said = "`the Law 6 trailer's formal name is ${value.trim().length} characters; the limit is ${TRAILER_FORMAL_MAX} — a formal name is a name, not a description`"
    expect(route).toContain(said)
    expect(bound(TRAILER_FORMAL_MAX + 1)).toBe(`the Law 6 trailer's formal name is ${TRAILER_FORMAL_MAX + 1} characters; the limit is ${TRAILER_FORMAL_MAX} — a formal name is a name, not a description`)
  })

  it("is not applied while the amendment is not in force, where the guard's five-field mode keeps its own", async () => {
    h.inForce = false
    // the four-field trailer is no trailer to Amendment 16's door, so it refuses it before any bound
    const res = await calls.definition(PAST_BOUND)
    expect(res.status).toBe(409)
    expect((await res.json()).error).toMatch(/^a definition ends with the Law 6 trailer: /)
    // and the one filing is not open at all
    expect((await calls.oneFiling(AT_BOUND)).status).toBe(409)
    expect(h.submit).not.toHaveBeenCalled()
  })
})

describe("POST /api/contest/rebase with Amendment 17 in force (CHECKLIST A10)", () => {
  it("refuses a successor whose trailer still carries an epoch, with the door's fix (409), and files nothing", async () => {
    const res = await calls.rebase(FIVE)
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({
      error: `REPLACE successor refused: ${CANON.trailer.epochRefused.text} — a successor passes the same door as any filing (Amendment 16, Part D)`,
    })
    expect(h.submit).not.toHaveBeenCalled()
  })

  it("refuses a formal name past the bound as the guard's own rule (400)", async () => {
    const res = await calls.rebase(PAST_BOUND)
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: `REPLACE successor refused: ${bound(TRAILER_FORMAL_MAX + 1)}` })
    expect(h.submit).not.toHaveBeenCalled()
  })

  it("rebases a four-field successor, at the bound", async () => {
    for (const body of [four("res melior"), AT_BOUND]) {
      h.submit.mockClear()
      const res = await calls.rebase(body)
      expect(res.status).toBe(200)
      expect(h.submit).toHaveBeenCalledTimes(1)
      expect(h.submit.mock.calls[0].slice(0, 3)).toEqual(["CONTEST_REBASED", "fp-agent-1", {
        challengeId: "challenge-1", targetId: "definition-2", defect: "DEFINITION_FAILS_TO_CARVE", reasoning: "the head moved",
        replacementSpec: { body },
      }])
    }
  })
})
