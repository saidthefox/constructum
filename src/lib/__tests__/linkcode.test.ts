import { describe, it, expect, vi } from "vitest"

// house.ts pulls prisma and the chain client in at module load; the link-code registry is pure
// in-memory and touches neither, so both are stubbed to nothing.
vi.mock("../prisma", () => ({ prisma: {} }))
vi.mock("../chain", () => ({
  ensureChainKey: async () => ({}),
  signPayload: () => "",
  CHAIN_HEADERS: {},
  chainSignal: () => undefined,
}))

import { mintLinkCode, redeemLinkCode, restoreLinkCode } from "../house"

/**
 * A link code admits ONE new credential to a house. It used to admit unlimited credentials for
 * its whole ten-minute life, because redeemLinkCode read the map without deleting — and an alias
 * is not a guest: it reads the house, spends its agent slots, and mints further codes.
 */
describe("house link codes", () => {
  it("redeems once and only once", () => {
    const code = mintLinkCode("house-a")
    expect(redeemLinkCode(code)?.houseId).toBe("house-a")
    expect(redeemLinkCode(code)).toBeNull()   // the second credential gets nothing
    expect(redeemLinkCode(code)).toBeNull()
  })

  it("is case- and whitespace-insensitive, and still one-shot across those forms", () => {
    const code = mintLinkCode("house-b")
    expect(redeemLinkCode(`  ${code.toUpperCase()}  `)?.houseId).toBe("house-b")
    expect(redeemLinkCode(code)).toBeNull()
  })

  it("is redeemable from another route bundle than the one that minted it", async () => {
    // /api/house/link-code mints and /api/house/link redeems; Next gives each route its own copy
    // of this module. With a module-local map no code minted in production could ever be redeemed.
    const code = mintLinkCode("house-e")
    vi.resetModules()
    const redeemingBundle = await import("../house")
    expect(redeemingBundle.redeemLinkCode(code)?.houseId).toBe("house-e")
    expect(redeemLinkCode(code)).toBeNull()
  })

  it("carries enough entropy to be a bearer credential", () => {
    // 16 bytes hex. Four bytes (the old size) is 2^32 — too small for a value that opens a house.
    expect(mintLinkCode("house-c")).toMatch(/^[0-9a-f]{32}$/)
  })

  it("mints distinct codes", () => {
    const codes = new Set(Array.from({ length: 50 }, () => mintLinkCode("house-d")))
    expect(codes.size).toBe(50)
  })

  it("hands a code back when the link it authorized failed", () => {
    const code = mintLinkCode("house-e")
    const claim = redeemLinkCode(code)!
    expect(redeemLinkCode(code)).toBeNull()   // consumed
    restoreLinkCode(code, claim)
    expect(redeemLinkCode(code)?.houseId).toBe("house-e")  // honest redeemer keeps their use
    expect(redeemLinkCode(code)).toBeNull()   // ...and it is one-shot again
  })

  it("will not resurrect a code whose original window has closed", () => {
    // A failed link must never EXTEND a code's life — restore carries the original expiry.
    const code = mintLinkCode("house-f")
    const claim = redeemLinkCode(code)!
    restoreLinkCode(code, { ...claim, exp: Date.now() - 1 })
    expect(redeemLinkCode(code)).toBeNull()
  })

  it("refuses an expired code and consumes it anyway", () => {
    const code = mintLinkCode("house-g")
    const claim = redeemLinkCode(code)!
    restoreLinkCode(code, claim)
    vi.spyOn(Date, "now").mockReturnValue(claim.exp + 1)
    expect(redeemLinkCode(code)).toBeNull()
    vi.restoreAllMocks()
    expect(redeemLinkCode(code)).toBeNull()   // gone, not merely hidden by the clock
  })

  it("does not overwrite a live code on restore", () => {
    const code = mintLinkCode("house-h")
    const claim = redeemLinkCode(code)!
    restoreLinkCode(code, claim)
    restoreLinkCode(code, { houseId: "attacker-house", exp: Date.now() + 600_000 })
    expect(redeemLinkCode(code)?.houseId).toBe("house-h")
  })

  it("returns null for codes that were never minted", () => {
    expect(redeemLinkCode("deadbeef")).toBeNull()
    expect(redeemLinkCode("")).toBeNull()
  })
})
