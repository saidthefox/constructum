import { NextRequest } from "next/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({ state: vi.fn(), submit: vi.fn(), challenge: vi.fn() }))

vi.mock("@/lib/auth", () => ({ getContributor: vi.fn(async () => ({ type: "user", id: "user-1" })) }))
vi.mock("@/lib/prisma", () => ({ prisma: { challenge: { findUnique: (...args: unknown[]) => h.challenge(...args) } } }))
vi.mock("@/lib/recordRuntime", () => ({
  commandState: (...args: unknown[]) => h.state(...args),
  shadowActorFp: vi.fn(async () => "fp-user-1"),
}))
vi.mock("@/lib/challengeStaleness", () => ({ staleDefinitionTarget: vi.fn(() => "definition-2") }))
vi.mock("@/command/door", () => ({ submitCommand: (...args: unknown[]) => h.submit(...args) }))

import { POST } from "./route"

const GOOD = "[formal: res melior | substrate: matter | horizon: generations | explicit: yes | epoch: 0.02]"
const rebase = (body: unknown) => POST(new NextRequest("http://systema.test/api/contest/rebase", {
  method: "POST",
  headers: { "content-type": "application/json", "idempotency-key": "rebase-1" },
  body: JSON.stringify({ challengeId: "challenge-1", reasoning: "the head moved", replacementSpec: { body } }),
}))

describe("POST /api/contest/rebase — the new successor's trailer is decided before the command is built", () => {
  beforeEach(() => {
    const screen = { id: "challenge-1", status: "PENDING", targetType: "DEFINITION", targetId: "definition-1", mode: "REPLACE" }
    h.challenge.mockReset().mockResolvedValue({ ...screen, challengeType: "DEFINITION_FAILS_TO_CARVE" })
    h.state.mockReset().mockReturnValue({ seq: 50, dials: { AMENDMENT_16_VERSION: 1 }, pendingActivations: [], acts: {}, challenges: { "challenge-1": screen } })
    h.submit.mockReset().mockResolvedValue({ accepted: true, seq: 51, notes: [] })
  })

  it("refuses a successor the door would refuse, with its words, 409, and files nothing", async () => {
    const res = await rebase(`carves ${GOOD.replace("0.02", "0.2")}`)
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'REPLACE successor refused: Law 6 epoch is 0.NN — not "0.2" — a successor passes the same door as any filing (Amendment 16, Part D)' })
    const frozen = await rebase(`[formal: a | substrate: ${" ".repeat(7970)}x`)
    expect(frozen.status).toBe(409)
    expect(h.submit).not.toHaveBeenCalled()
  })

  it("refuses a second trailer opening as the guard's own rule (400)", async () => {
    const res = await rebase(`[formal: alia] ${GOOD}`)
    expect(res.status).toBe(400)
    expect((await res.json()).error).toMatch(/^REPLACE successor refused: one Law 6 trailer per definition/)
    expect(h.submit).not.toHaveBeenCalled()
  })

  it("rebases with a good successor", async () => {
    const res = await rebase(`carves ${GOOD}`)
    expect(res.status).toBe(200)
    expect(h.submit).toHaveBeenCalledTimes(1)
    expect(h.submit.mock.calls[0].slice(0, 3)).toEqual(["CONTEST_REBASED", "fp-user-1", {
      challengeId: "challenge-1", targetId: "definition-2", defect: "DEFINITION_FAILS_TO_CARVE", reasoning: "the head moved",
      replacementSpec: { body: `carves ${GOOD}` },
    }])
  })
})
