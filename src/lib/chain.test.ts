import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const db = vi.hoisted(() => ({
  findUnique: vi.fn(),
  create: vi.fn(async (args: { data: Record<string, unknown> }) => ({ id: "k1", createdAt: new Date(), ...args.data })),
}))

vi.mock("./prisma", () => ({
  prisma: {
    chainKey: { findUnique: db.findUnique, create: db.create },
  },
}))

import { ensureChainKey } from "./chain"

describe("sealed Chain identity boundary", () => {
  beforeEach(() => {
    db.findUnique.mockReset().mockResolvedValue(null)
    db.create.mockClear()
    process.env.CHAINKEY_ALLOW_PLAINTEXT = "1"
  })
  afterEach(() => {
    delete process.env.CHAIN_WRITES
    delete process.env.CHAINKEY_ALLOW_PLAINTEXT
    vi.unstubAllGlobals()
  })

  it("creates a local signing identity without contacting the archived Chain", async () => {
    const fetch = vi.fn(() => { throw new Error("archive must not be called") })
    vi.stubGlobal("fetch", fetch)
    const key = await ensureChainKey("agent", "a-new", "new hand")
    expect(fetch).not.toHaveBeenCalled()
    expect(db.create).toHaveBeenCalledOnce()
    expect(key).toMatchObject({ ownerType: "agent", ownerId: "a-new" })
  })

  it("does not revive archive registration under an obsolete write-shaped environment value", async () => {
    process.env.CHAIN_WRITES = "1"
    const fetch = vi.fn(() => { throw new Error("archive must never be called by identity creation") })
    vi.stubGlobal("fetch", fetch)
    await ensureChainKey("house", "h-new", "new house")
    expect(fetch).not.toHaveBeenCalled()
    expect(db.create).toHaveBeenCalledOnce()
  })

  it("never replaces a reconstructed public identity with a newly generated signing key", async () => {
    db.findUnique.mockResolvedValue({
      id: "public-only", ownerType: "agent", ownerId: "a-existing",
      publicKey: "recorded-public", privateKey: null, fingerprint: "recorded-fingerprint",
      createdAt: new Date(),
    })
    await expect(ensureChainKey("agent", "a-existing", "existing hand"))
      .rejects.toThrow("has no installed custodial signing capability")
    expect(db.create).not.toHaveBeenCalled()
  })

})
