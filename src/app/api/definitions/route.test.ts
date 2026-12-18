import { NextRequest } from "next/server"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { TRAILER_SHAPE } from "@/lib/trailer"
import { TRAILER_FORMAL_MAX } from "@/lib/trailerGuard"

const h = vi.hoisted(() => ({ state: vi.fn(), submit: vi.fn(), definition: vi.fn() }))

vi.mock("@/lib/auth", () => ({
  getContributor: vi.fn(async () => ({ type: "agent", id: "agent-1" })),
  buildProvenance: vi.fn(() => ({})),
}))
vi.mock("@/lib/recordRuntime", () => ({
  commandState: (...args: unknown[]) => h.state(...args),
  shadowActorFp: vi.fn(async () => "fp-agent-1"),
}))
vi.mock("@/lib/prisma", () => ({ prisma: { definition: { findUnique: (...args: unknown[]) => h.definition(...args) } } }))
vi.mock("../../../command/door", () => ({
  submitCommand: (...args: unknown[]) => h.submit(...args),
  foldState: () => h.state(),
  commandReceipt: (r: { seq?: number }) => ({ seq: r.seq ?? null }),
}))

import { POST } from "./route"

const GOOD = "[formal: res melior | substrate: matter | horizon: generations | explicit: yes | epoch: 0.02]"
const file = (body: unknown) => POST(new NextRequest("http://systema.test/api/definitions", {
  method: "POST",
  headers: { "content-type": "application/json", "idempotency-key": "file-1" },
  body: JSON.stringify({ entryId: "entry-1", body }),
}))

describe("POST /api/definitions — the Law 6 trailer is decided before the command is built", () => {
  beforeEach(() => {
    h.state.mockReset().mockReturnValue({ seq: 50, dials: { AMENDMENT_16_VERSION: 1 }, pendingActivations: [], acts: {} })
    h.submit.mockReset().mockResolvedValue({ accepted: true, seq: 51, notes: [] })
    h.definition.mockReset().mockResolvedValue({ id: "d1" })
  })

  it("refuses a trailer the door refuses, with the door's words and status, and files nothing", async () => {
    const res = await file(`carves ${GOOD.replace("matter", "language")}`)
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'Law 6 substrate is mind, behavior or matter — not "language" (Law 6, Amendment 16)' })
    expect(h.submit).not.toHaveBeenCalled()

    const none = await file("carves, and has no trailer")
    expect(none.status).toBe(409)
    expect(await none.json()).toEqual({ error: `a definition ends with the Law 6 trailer: ${TRAILER_SHAPE} (Law 6, Amendment 16)` })
    expect(h.submit).not.toHaveBeenCalled()
  })

  it("answers the status the route gives that refusal from the door, even when the words say 'slots'", async () => {
    const body = `carves ${GOOD.replace("matter", "slots")}`
    const res = await file(body)
    const guarded = { status: res.status, body: await res.json() }
    expect(h.submit).not.toHaveBeenCalled()
    // the same refusal arriving from the door
    h.state.mockReturnValue({ seq: 50, dials: {}, pendingActivations: [], acts: {} })
    h.submit.mockResolvedValue({ accepted: false, reason: guarded.body.error, notes: [] })
    const fromDoor = await file(body)
    expect({ status: fromDoor.status, body: await fromDoor.json() }).toEqual(guarded)
    expect(guarded.status).toBe(429)
  })

  it("refuses the body that froze the door, at once, without reaching it", async () => {
    const body = `[formal: a | substrate: ${" ".repeat(7970)}x`
    const t0 = performance.now()
    const res = await file(body)
    expect(performance.now() - t0).toBeLessThan(1000)
    expect(res.status).toBe(409)
    expect((await res.json()).error).toMatch(/^a definition ends with the Law 6 trailer/)
    expect(h.submit).not.toHaveBeenCalled()
  })

  it("refuses a second trailer opening, and an overlong formal name, as the guard's own rules (400)", async () => {
    const twice = await file(`quotes ${GOOD} and ends ${GOOD}`)
    expect(twice.status).toBe(400)
    expect((await twice.json()).error).toMatch(/^one Law 6 trailer per definition, at its end — this text opens a trailer \("\[formal:"\) 2 times/)
    const long = await file(GOOD.replace("res melior", "r".repeat(TRAILER_FORMAL_MAX + 1)))
    expect(long.status).toBe(400)
    expect((await long.json()).error).toMatch(/^the Law 6 trailer's formal name is 201 characters; the limit is 200/)
    expect(h.submit).not.toHaveBeenCalled()
  })

  it("files a good trailer, trimmed, exactly as before", async () => {
    const res = await file(`  carves ${GOOD}\n`)
    expect(res.status).toBe(201)
    expect(h.submit).toHaveBeenCalledTimes(1)
    const [kind, fp, payload] = h.submit.mock.calls[0]
    expect([kind, fp]).toEqual(["ACT_FILED", "fp-agent-1"])
    expect(payload).toMatchObject({ actKind: "DEFINITION", entryId: "entry-1", version: 1, body: `carves ${GOOD}` })
  })

  it("leaves the trailer to the door where the door does not read it (before Amendment 16)", async () => {
    h.state.mockReturnValue({ seq: 50, dials: {}, pendingActivations: [], acts: {} })
    const res = await file("carves, and has no trailer")
    expect(res.status).toBe(201)
    expect(h.submit).toHaveBeenCalledTimes(1)
  })

  it("keeps the length bound first", async () => {
    const res = await file(`${"x".repeat(8001)} ${GOOD.replace("matter", "language")}`)
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/^body is 80\d\d characters; the limit is 8000/)
    expect(h.submit).not.toHaveBeenCalled()
  })
})
