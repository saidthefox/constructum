import { beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  house: vi.fn(),
  key: vi.fn(),
  state: vi.fn(),
}))

vi.mock("./house", () => ({ resolveHouse: (...args: unknown[]) => h.house(...args) }))
vi.mock("./prisma", () => ({
  prisma: { chainKey: { findUnique: (...args: unknown[]) => h.key(...args) } },
}))
vi.mock("./recordRuntime", () => ({ commandState: () => h.state() }))

import { humanRecordSigner } from "./humanRecordSigner"

describe("humanRecordSigner", () => {
  beforeEach(() => {
    h.house.mockReset().mockResolvedValue(null)
    h.key.mockReset().mockResolvedValue(null)
    h.state.mockReset().mockReturnValue({ keys: { governance: "governance-fp" } })
  })

  it("uses the seated human's house signer", async () => {
    h.house.mockResolvedValue({ id: "house-1", fingerprint: "house-fp" })
    await expect(humanRecordSigner("world-subject")).resolves.toBe("house-fp")
    expect(h.key).not.toHaveBeenCalled()
  })

  it("uses a registered application user's own key", async () => {
    h.key.mockResolvedValue({ fingerprint: "user-fp" })
    await expect(humanRecordSigner("user:u1")).resolves.toBe("user-fp")
    expect(h.key).toHaveBeenCalledWith({
      where: { ownerType_ownerId: { ownerType: "user", ownerId: "u1" } },
      select: { fingerprint: true },
    })
  })

  it("uses governance only for an authenticated human without a registered signer", async () => {
    await expect(humanRecordSigner("unseated-world-subject")).resolves.toBe("governance-fp")
  })

  it("fails closed when even the governance signer is unavailable", async () => {
    h.state.mockReturnValue(null)
    await expect(humanRecordSigner("unseated-world-subject")).resolves.toBeNull()
  })
})
