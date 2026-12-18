import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"

const h = vi.hoisted(() => ({
  resolveHouse: vi.fn(),
  userFind: vi.fn(),
  keyCreate: vi.fn(),
  keyDelete: vi.fn(),
  ensureKey: vi.fn(),
}))

vi.mock("@/lib/house", () => ({ resolveHouse: (...args: unknown[]) => h.resolveHouse(...args) }))
vi.mock("@/lib/chain", () => ({ ensureChainKey: (...args: unknown[]) => h.ensureKey(...args) }))
vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findFirst: (...args: unknown[]) => h.userFind(...args) },
    apiKey: {
      create: (...args: unknown[]) => h.keyCreate(...args),
      deleteMany: (...args: unknown[]) => h.keyDelete(...args),
    },
  },
}))

let POST: typeof import("./route").POST

function request() {
  return new NextRequest("http://systema.test/api/auth/eve", {
    method: "POST",
    headers: { "content-type": "application/json", "x-auth-secret": "broker-secret" },
    body: JSON.stringify({ characterId: "123", characterName: "Pilot" }),
  })
}

describe("EVE credential lifecycle", () => {
  beforeAll(async () => {
    vi.stubEnv("EVE_ALLOWED_CHARACTER_IDS", "123")
    vi.stubEnv("EVE_AUTH_SHARED_SECRET", "broker-secret")
    ;({ POST } = await import("./route"))
  })

  beforeEach(() => {
    h.resolveHouse.mockReset().mockResolvedValue({ id: "house-1", label: "One", fingerprint: "house-fp" })
    h.userFind.mockReset().mockResolvedValue({ id: "seat-1", displayName: "Seat" })
    h.ensureKey.mockReset().mockResolvedValue({ fingerprint: "seat-fp" })
    h.keyCreate.mockReset().mockResolvedValue({ id: "eve-key" })
    h.keyDelete.mockReset().mockResolvedValue({ count: 0 })
  })

  it("uses canonical credential lifecycle, not retained raw-alias presence", async () => {
    h.resolveHouse.mockResolvedValue(null) // revoked, absent, or incoherent all fail closed

    const response = await POST(request())

    expect(response.status).toBe(409)
    expect(h.resolveHouse).toHaveBeenCalledWith("eve:123")
    expect(h.userFind).not.toHaveBeenCalled()
    expect(h.keyCreate).not.toHaveBeenCalled()
  })

  it("opens only the recorded House seat for an active credential", async () => {
    const response = await POST(request())

    expect(response.status).toBe(200)
    expect(h.userFind).toHaveBeenCalledWith(expect.objectContaining({
      where: { houseId: "house-1", role: "USER" },
    }))
    expect(h.keyCreate).toHaveBeenCalledOnce()
  })
})
