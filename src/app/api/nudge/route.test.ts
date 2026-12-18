import { beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"
import { createHash } from "node:crypto"

const h = vi.hoisted(() => ({
  sessionAuthority: vi.fn(),
  signer: vi.fn(),
  submit: vi.fn(),
  implied: vi.fn(),
  state: vi.fn(),
}))

vi.mock("@/command/http-idempotency", async importOriginal => {
  const actual = await importOriginal<typeof import("@/command/http-idempotency")>()
  return { ...actual, commandId: (request: Request) => actual.commandId(request) ?? "nudge-request" }
})
vi.mock("@/lib/auth", () => ({ getContributor: vi.fn() }))
vi.mock("@/lib/humanAuthority", () => ({
  sessionHumanAuthority: (...args: unknown[]) => h.sessionAuthority(...args),
  userHumanAuthority: vi.fn(),
  capabilityHumanAuthority: (identity: string) => ({
    identity, aliases: [identity], signer: null, basis: "capability",
  }),
}))
vi.mock("@/lib/humanRecordSigner", () => ({
  humanRecordSigner: (...args: unknown[]) => h.signer(...args),
}))
vi.mock("@/lib/recordRuntime", () => ({ commandState: (...args: unknown[]) => h.state(...args) }))
vi.mock("@/lib/nudge", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/nudge")>()
  return {
    ...actual,
    activeNudges: vi.fn(),
    impliedMoves: (...args: unknown[]) => h.implied(...args),
  }
})
vi.mock("../../../command/door", () => ({ submitCommand: (...args: unknown[]) => h.submit(...args) }))

import { POST } from "./route"

const request = () => new NextRequest("http://systema.test/api/nudge", {
  method: "POST",
  headers: { "content-type": "application/json", "x-world-session": "session-token" },
  body: JSON.stringify({ targetType: "ENTRY", targetId: "entry-1" }),
})

const rawProofRequest = () => new NextRequest("http://systema.test/api/nudge", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ targetType: "ENTRY", targetId: "entry-1", worldProof: { protocol_version: "4.0" } }),
})

describe("POST /api/nudge", () => {
  beforeEach(() => {
    h.sessionAuthority.mockReset().mockResolvedValue({
      identity: "house:house-1",
      aliases: ["house:house-1", "human-subject"],
      signer: "registered-house-fp",
      basis: "house",
    })
    h.signer.mockReset().mockResolvedValue("registered-house-fp")
    h.submit.mockReset().mockResolvedValue({ accepted: true, notes: ["placed"] })
    h.implied.mockReset().mockResolvedValue({ state: "pending entry", moves: ["judge it"] })
    h.state.mockReset().mockReturnValue({
      dials: { HAND_SIZE: 3, NUDGE_TTL_MS: 172_800_000 },
      keys: { court: "court-fp", governance: "governance-fp", sequencer: "sequencer-fp" },
      nudges: {},
    })
  })

  it("canonicalizes a linked World credential to its House's single hand", async () => {
    const response = await POST(request())

    expect(response.status).toBe(201)
    expect(h.signer).not.toHaveBeenCalled()
    expect(h.submit).toHaveBeenCalledWith(
      "NUDGE_PLACED",
      "registered-house-fp",
      {
        targetType: "ENTRY",
        targetId: "entry-1",
        identityHash: createHash("sha256").update("nudge:house:house-1").digest("hex"),
      },
      "nudge-request",
    )
    expect(await response.json()).toMatchObject({ handRemaining: 3 })
  })

  it("does not refill a House hand while a pre-link credential nudge is still active", async () => {
    const oldIdentity = createHash("sha256").update("nudge:human-subject").digest("hex")
    h.state.mockReturnValue({
      dials: { HAND_SIZE: 3, NUDGE_TTL_MS: 172_800_000 },
      keys: { court: "court-fp", governance: "governance-fp", sequencer: "sequencer-fp" },
      nudges: {
        old: { identityFp: oldIdentity, targetId: "entry-1", status: "ACTIVE" },
      },
    })

    const response = await POST(request())

    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ error: expect.stringContaining("already pointing") })
    expect(h.submit).not.toHaveBeenCalled()
  })

  // 2026-12-14 security pass, A4: a refused nudge sent with the id of the keeper's next ceremony
  // occupied that id under the governance key for good.
  it("never passes an unseated visitor's idempotency key into governance's id namespace", async () => {
    h.sessionAuthority.mockResolvedValue({ identity: "unseated-v4-poh", aliases: ["unseated-v4-poh"], signer: null, basis: "proof-of-human" })
    h.signer.mockResolvedValue("governance-fp")
    const squat = "governance-ceremony:" + "a".repeat(64)
    const response = await POST(new NextRequest("http://systema.test/api/nudge", {
      method: "POST",
      headers: { "content-type": "application/json", "x-world-session": "session-token", "idempotency-key": squat },
      body: JSON.stringify({ targetType: "ENTRY", targetId: "entry-1" }),
    }))

    expect(response.status).toBe(201)
    const identityHash = createHash("sha256").update("nudge:unseated-v4-poh").digest("hex")
    expect(h.submit).toHaveBeenCalledWith(
      "NUDGE_PLACED", "governance-fp", { targetType: "ENTRY", targetId: "entry-1", identityHash },
      `human:${createHash("sha256").update(`${identityHash}\0${squat}`).digest("hex")}`,
    )
  })

  it("keeps a seated human's own idempotency key: the id sits in their House's namespace", async () => {
    const response = await POST(new NextRequest("http://systema.test/api/nudge", {
      method: "POST",
      headers: { "content-type": "application/json", "x-world-session": "session-token", "idempotency-key": "my-retry-1" },
      body: JSON.stringify({ targetType: "ENTRY", targetId: "entry-1" }),
    }))

    expect(response.status).toBe(201)
    expect(h.submit.mock.calls[0][1]).toBe("registered-house-fp")
    expect(h.submit.mock.calls[0][3]).toBe("my-retry-1")
  })

  it("fails closed before submission when the instance has no record signer", async () => {
    h.sessionAuthority.mockResolvedValue({
      identity: "unseated-v4-poh",
      aliases: ["unseated-v4-poh"],
      signer: null,
      basis: "proof-of-human",
    })
    h.signer.mockResolvedValue(null)

    const response = await POST(request())

    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: "the kingdom cannot seal this nudge — no registered signer" })
    expect(h.submit).not.toHaveBeenCalled()
  })

  it("propagates a continuity/wallet refusal without falling through to another credential", async () => {
    h.sessionAuthority.mockResolvedValue({
      error: "this sign-in proves continuity or wallet control, not one unique human",
      status: 403,
    })

    const response = await POST(request())

    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ error: expect.stringContaining("not one unique human") })
    expect(h.signer).not.toHaveBeenCalled()
    expect(h.submit).not.toHaveBeenCalled()
  })

  it("refuses action-scoped raw proofs so a nudge identity cannot fork from signin", async () => {
    const response = await POST(rawProofRequest())

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: expect.stringContaining("/api/auth/world/session") })
    expect(h.submit).not.toHaveBeenCalled()
  })
})
