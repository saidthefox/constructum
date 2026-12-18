import { beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({ sign: vi.fn() }))
vi.mock("@worldcoin/idkit-server", () => ({
  signRequest: (...args: unknown[]) => h.sign(...args),
}))

import { POST } from "./route"

const request = (body: object) => new Request("https://systema.example/api/nudge/rp-context", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
})

beforeEach(() => {
  vi.stubEnv("WORLD_RP_ID", "rp_systema")
  vi.stubEnv("WORLD_RP_SIGNING_KEY", "a".repeat(64))
  vi.stubEnv("WORLD_ACTION", "nudge") // retained deployment value must not reopen that scope
  h.sign.mockReset().mockReturnValue({
    sig: "0xsig", nonce: "0xnonce", createdAt: 1, expiresAt: 2,
  })
})

describe("World relying-party context", () => {
  it("signs uniqueness requests only in the shared signin identity namespace", async () => {
    const response = await POST(request({ action: "nudge" }))

    expect(response.status).toBe(200)
    expect(h.sign).toHaveBeenCalledWith(expect.objectContaining({ action: "signin", ttl: 300 }))
    await expect(response.json()).resolves.toMatchObject({ action: "signin", rp_id: "rp_systema" })
  })

  it("keeps continuity-session requests actionless", async () => {
    const response = await POST(request({ session: true, action: "nudge" }))

    expect(response.status).toBe(200)
    expect(h.sign).toHaveBeenCalledWith({ signingKeyHex: "a".repeat(64), ttl: 300 })
    await expect(response.json()).resolves.not.toHaveProperty("action")
  })
})
