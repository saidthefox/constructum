import { createHash } from "node:crypto"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"

const h = vi.hoisted(() => ({
  identity: vi.fn(),
  signer: vi.fn(),
  submit: vi.fn(),
  state: {
    seq: 12,
    ts: "2026-09-13T00:00:00.000Z",
    acts: {
      "entry-1": { id: "entry-1", kind: "ENTRY", status: "PROVISIONAL" },
      "entry-2": { id: "entry-2", kind: "ENTRY", status: "PROVISIONAL" },
    },
    gallery: {} as Record<string, Record<string, "ADVANCE" | "STRIKE">>,
    keys: { court: "court-fp", governance: "governance-fp", sequencer: "sequencer-fp" },
  },
}))

vi.mock("@/command/http-idempotency", async importOriginal => {
  const actual = await importOriginal<typeof import("@/command/http-idempotency")>()
  return { ...actual, commandId: (request: Request) => actual.commandId(request) ?? "gallery-request" }
})
vi.mock("@/lib/gallery", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/gallery")>()
  return { ...actual, humanIdentity: (...args: unknown[]) => h.identity(...args) }
})
vi.mock("@/lib/humanRecordSigner", () => ({
  humanRecordSigner: (...args: unknown[]) => h.signer(...args),
}))
vi.mock("@/lib/recordRuntime", () => ({ commandState: () => h.state }))
vi.mock("../../../command/door", () => ({
  submitCommand: (...args: unknown[]) => h.submit(...args),
}))

import { POST } from "./route"

const galleryHash = (identity: string) =>
  createHash("sha256").update(`gallery:${identity}`).digest("hex")

function request(targetId = "entry-1") {
  return new NextRequest("http://systema.test/api/gallery", {
    method: "POST",
    headers: { "content-type": "application/json", "x-world-session": "token" },
    body: JSON.stringify({ targetType: "ENTRY", targetId, verdict: "STRIKE" }),
  })
}

describe("POST /api/gallery canonical human identity", () => {
  beforeEach(() => {
    h.state.gallery = {}
    h.identity.mockReset().mockResolvedValue({
      identity: "house:house-1",
      aliases: ["house:house-1", "current-world", "old-world"],
      signer: "house-fp",
      basis: "house",
    })
    h.signer.mockReset().mockResolvedValue("governance-fp")
    h.submit.mockReset().mockImplementation(async (_kind, _actor, payload) => {
      const p = payload as { targetId: string; identityHash: string; verdict: "ADVANCE" | "STRIKE" }
      ;(h.state.gallery[p.targetId] ??= {})[p.identityHash] = p.verdict
      return { accepted: true, notes: ["recorded"] }
    })
  })

  it("records a new linked-human verdict under the canonical House identity", async () => {
    const response = await POST(request("entry-2"))

    expect(response.status).toBe(201)
    expect(h.signer).not.toHaveBeenCalled()
    expect(h.submit).toHaveBeenCalledWith(
      "GALLERY_VERDICT",
      "house-fp",
      expect.objectContaining({ identityHash: galleryHash("house:house-1") }),
      "gallery-request",
    )
  })

  it("updates a known credential-era verdict instead of adding a second apparent human", async () => {
    h.state.gallery["entry-1"] = { [galleryHash("old-world")]: "ADVANCE" }

    const response = await POST(request())

    expect(response.status).toBe(201)
    expect(h.submit).toHaveBeenCalledWith(
      "GALLERY_VERDICT",
      "house-fp",
      expect.objectContaining({ identityHash: galleryHash("old-world"), verdict: "STRIKE" }),
      "gallery-request",
    )
    expect(Object.keys(h.state.gallery["entry-1"])).toHaveLength(1)
  })

  it("fails loud without writing when two historical aliases already occupy the same act", async () => {
    h.state.gallery["entry-1"] = {
      [galleryHash("current-world")]: "ADVANCE",
      [galleryHash("old-world")]: "STRIKE",
    }

    const response = await POST(request())

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({
      error: expect.stringContaining("multiple historical gallery identities"),
    })
    expect(h.submit).not.toHaveBeenCalled()
  })

  // 2026-12-14 security pass, A4: command ids are unique per signing actor, and an unseated visitor is
  // sealed for by governance. Their idempotency key used verbatim sat in governance's own namespace.
  it("never passes an unseated visitor's idempotency key into governance's id namespace", async () => {
    h.identity.mockResolvedValue({ identity: "unseated-poh", aliases: ["unseated-poh"], signer: null, basis: "proof-of-human" })
    const squat = "governance-ceremony:" + "a".repeat(64)
    const response = await POST(new NextRequest("http://systema.test/api/gallery", {
      method: "POST",
      headers: { "content-type": "application/json", "x-world-session": "token", "idempotency-key": squat },
      body: JSON.stringify({ targetType: "ENTRY", targetId: "entry-1", verdict: "STRIKE" }),
    }))

    expect(response.status).toBe(201)
    const [, actor, payload, id] = h.submit.mock.calls[0] as [string, string, { identityHash: string }, string]
    expect(actor).toBe("governance-fp")
    expect(id).toBe(`human:${createHash("sha256").update(`${payload.identityHash}\0${squat}`).digest("hex")}`)
    expect(id).not.toContain("governance-ceremony")
  })

  it("keeps a seated human's own idempotency key: the id sits in their House's namespace", async () => {
    const response = await POST(new NextRequest("http://systema.test/api/gallery", {
      method: "POST",
      headers: { "content-type": "application/json", "x-world-session": "token", "idempotency-key": "my-retry-1" },
      body: JSON.stringify({ targetType: "ENTRY", targetId: "entry-1", verdict: "STRIKE" }),
    }))

    expect(response.status).toBe(201)
    expect(h.submit.mock.calls[0][1]).toBe("house-fp")
    expect(h.submit.mock.calls[0][3]).toBe("my-retry-1")
  })

  it("does not fall through when a valid sign-in lacks unique-human authority", async () => {
    h.identity.mockResolvedValue({ error: "not one unique human", status: 403 })
    const response = await POST(request())

    expect(response.status).toBe(403)
    expect(h.submit).not.toHaveBeenCalled()
  })
})
