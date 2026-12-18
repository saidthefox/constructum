import { createHash } from "node:crypto"
import { beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  state: vi.fn(),
  aliasFind: vi.fn(),
  aliasCreate: vi.fn(),
  aliasDelete: vi.fn(),
  houseFind: vi.fn(),
  houseCreate: vi.fn(),
  houseDelete: vi.fn(),
  keyFind: vi.fn(),
  keyFindUnique: vi.fn(),
  keyDelete: vi.fn(),
  claimFind: vi.fn(),
  submit: vi.fn(),
  submitCeremony: vi.fn(),
  ensureChainKey: vi.fn(),
}))

vi.mock("./recordRuntime", () => ({ commandState: (...args: unknown[]) => h.state(...args) }))
vi.mock("./prisma", () => ({
  prisma: {
    houseAlias: {
      findUnique: (...args: unknown[]) => h.aliasFind(...args),
      create: (...args: unknown[]) => h.aliasCreate(...args),
      deleteMany: (...args: unknown[]) => h.aliasDelete(...args),
    },
    house: {
      findUnique: (...args: unknown[]) => h.houseFind(...args),
      create: (...args: unknown[]) => h.houseCreate(...args),
      delete: (...args: unknown[]) => h.houseDelete(...args),
    },
    houseCredential: { findUnique: (...args: unknown[]) => h.claimFind(...args) },
    chainKey: {
      findFirst: (...args: unknown[]) => h.keyFind(...args),
      findUnique: (...args: unknown[]) => h.keyFindUnique(...args),
      deleteMany: (...args: unknown[]) => h.keyDelete(...args),
    },
  },
}))
vi.mock("./chain", () => ({ ensureChainKey: (...args: unknown[]) => h.ensureChainKey(...args) }))
vi.mock("../command/door", () => ({ submitCommand: (...args: unknown[]) => h.submit(...args) }))
vi.mock("../command/ceremony-command", () => ({ submitCeremonyCommand: (...args: unknown[]) => h.submitCeremony(...args) }))

import { foundHouse, linkNullifier, resolveHouse, resolveRecordedHouse, withHouseCredentialLock } from "./house"

const nullifier = "credential-nullifier"
const credentialHash = createHash("sha256").update(nullifier).digest("hex")
const house = { id: "house-1", label: "House One", keyFp: "house-fp", agentFps: [], credentialHashes: [credentialHash] }

const folded = (revoked = false) => ({
  credentialToHouse: { [credentialHash]: house.id },
  revokedCredentials: revoked ? { [credentialHash]: { houseId: house.id, atSeq: 8 } } : {},
  houses: { [house.id]: house },
  actors: { "house-fp": { fp: "house-fp", entityType: "house", entityId: house.id } },
})

describe("fold-owned House credential resolution", () => {
  beforeEach(() => {
    h.state.mockReset().mockReturnValue(folded())
    h.aliasFind.mockReset().mockResolvedValue({
      nullifier, houseId: house.id, house: { id: house.id, label: house.label },
    })
    h.aliasCreate.mockReset().mockResolvedValue({})
    h.aliasDelete.mockReset().mockResolvedValue({ count: 1 })
    h.houseFind.mockReset().mockResolvedValue({ id: house.id, label: house.label })
    h.houseCreate.mockReset().mockResolvedValue({ id: house.id, label: house.label })
    h.houseDelete.mockReset().mockResolvedValue({ id: house.id })
    h.keyFind.mockReset().mockResolvedValue({ fingerprint: house.keyFp })
    h.keyFindUnique.mockReset().mockResolvedValue({ fingerprint: house.keyFp })
    h.keyDelete.mockReset().mockResolvedValue({ count: 0 })
    h.claimFind.mockReset().mockResolvedValue({ credentialHash, houseId: house.id, status: "ACTIVE" })
    h.submit.mockReset().mockResolvedValue({ accepted: true })
    h.submitCeremony.mockReset().mockResolvedValue({ accepted: true })
    h.ensureChainKey.mockReset().mockResolvedValue({ fingerprint: house.keyFp, publicKey: "public-key" })
  })

  it("does not let a stale PostgreSQL alias reopen a revoked credential", async () => {
    h.state.mockReturnValue(folded(true))
    await expect(resolveHouse(nullifier)).resolves.toBeNull()
    expect(h.aliasFind).not.toHaveBeenCalled()
  })

  it("resolves the House and signing identity from the fold", async () => {
    await expect(resolveHouse(nullifier)).resolves.toEqual({
      id: house.id, label: house.label, fingerprint: house.keyFp,
    })
    expect(h.aliasFind).not.toHaveBeenCalled()
  })

  it("does not let retained raw alias presence reopen a revoked credential in the legacy fallback", async () => {
    h.state.mockReturnValue(null)
    h.claimFind.mockResolvedValue({ credentialHash, houseId: house.id, status: "REVOKED" })
    await expect(resolveHouse(nullifier)).resolves.toBeNull()
    expect(h.aliasFind).toHaveBeenCalled()
    expect(h.keyFindUnique).not.toHaveBeenCalled()

    h.claimFind.mockResolvedValue({ credentialHash, houseId: house.id, status: "ACTIVE" })
    await expect(resolveHouse(nullifier)).resolves.toEqual({
      id: house.id, label: house.label, fingerprint: house.keyFp,
    })
  })

  it("does not treat a retained raw alias as access when its public lifecycle claim is absent", async () => {
    h.state.mockReturnValue(null)
    h.claimFind.mockResolvedValue(null)

    await expect(resolveHouse(nullifier)).resolves.toBeNull()
    expect(h.aliasFind).toHaveBeenCalled()
    expect(h.keyFindUnique).not.toHaveBeenCalled()
  })

  it("recovers a planned House only when record and local signing projection agree", async () => {
    await expect(resolveRecordedHouse(house.id)).resolves.toEqual({
      id: house.id, label: house.label, fingerprint: house.keyFp,
    })
    expect(h.houseFind).toHaveBeenCalledWith({ where: { id: house.id } })
    expect(h.keyFindUnique).toHaveBeenCalledWith({
      where: { ownerType_ownerId: { ownerType: "house", ownerId: house.id } },
    })

    h.keyFindUnique.mockResolvedValue({ fingerprint: "different-key" })
    await expect(resolveRecordedHouse(house.id)).resolves.toBeNull()

    h.state.mockReturnValue({ ...folded(), houses: {} })
    h.houseFind.mockClear()
    await expect(resolveRecordedHouse(house.id)).resolves.toBeNull()
    expect(h.houseFind).not.toHaveBeenCalled()
  })

  it("re-records a revoked credential without deleting its retained local alias on failure", async () => {
    h.state.mockReturnValue(folded(true))
    h.keyFind.mockResolvedValue(null)
    await expect(linkNullifier(nullifier, house.id, "link-1")).resolves.toEqual({
      ok: false, error: "house has no signing identity — alias was not added",
    })
    expect(h.aliasCreate).not.toHaveBeenCalled()
    expect(h.aliasDelete).not.toHaveBeenCalled()
  })

  it("uses the recorded House key when restoring a revoked credential", async () => {
    h.state.mockReturnValue(folded(true))
    await expect(linkNullifier(nullifier, house.id, "link-2")).resolves.toEqual({ ok: true, vouched: true })
    expect(h.submit).toHaveBeenCalledWith("HOUSE_ALIAS_ADDED", house.keyFp, {
      houseId: house.id, credentialHash, source: "link",
    }, "link-2")
    expect(h.aliasCreate).not.toHaveBeenCalled()
  })

  it("does not compensate a House when a refusal follows a canonical founding append", async () => {
    h.submitCeremony.mockResolvedValue({ accepted: false, reason: "writer acknowledgement lost" })

    await expect(foundHouse(nullifier, house.label, "uniqueness", "found-1", house.id)).resolves.toEqual({
      id: house.id, label: house.label, fingerprint: house.keyFp, vouched: true,
    })
    expect(h.houseDelete).not.toHaveBeenCalled()
    expect(h.keyDelete).not.toHaveBeenCalled()
    expect(h.aliasDelete).not.toHaveBeenCalled()
  })

  it("preserves a canonically recorded House when retry-time local key access fails", async () => {
    h.ensureChainKey.mockRejectedValue(new Error("key store temporarily unavailable"))

    await expect(foundHouse(nullifier, house.label, "uniqueness", "found-1", house.id))
      .rejects.toThrow("key store temporarily unavailable")
    expect(h.houseDelete).not.toHaveBeenCalled()
    expect(h.keyDelete).not.toHaveBeenCalled()
    expect(h.aliasDelete).not.toHaveBeenCalled()
  })

  it("serializes mutations for one credential without blocking a different credential", async () => {
    const order: string[] = []
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const first = withHouseCredentialLock("session:shared", async () => {
      order.push("first:start")
      await gate
      order.push("first:end")
    })
    await vi.waitFor(() => expect(order).toEqual(["first:start"]))

    const second = withHouseCredentialLock("session:shared", async () => { order.push("second") })
    await withHouseCredentialLock("session:other", async () => { order.push("other") })
    expect(order).toEqual(["first:start", "other"])

    release()
    await Promise.all([first, second])
    expect(order).toEqual(["first:start", "other", "first:end", "second"])
  })
})
