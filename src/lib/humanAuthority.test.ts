import { createHash } from "node:crypto"
import { beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  state: {
    value: {
      credentialToHouse: {} as Record<string, string>,
      revokedCredentials: {} as Record<string, { houseId: string }>,
      actors: {} as Record<string, { fp: string; entityType: string; entityId: string; houseId?: string }>,
    } as null | {
      credentialToHouse: Record<string, string>
      revokedCredentials: Record<string, { houseId: string }>
      actors: Record<string, { fp: string; entityType: string; entityId: string; houseId?: string }>
    },
  },
  resolveHouse: vi.fn(),
  resolveRecordedHouse: vi.fn(),
  verifySession: vi.fn(),
  canFoundHouse: vi.fn(),
  aliases: vi.fn(),
  user: vi.fn(),
}))

vi.mock("./recordRuntime", () => ({ commandState: () => h.state.value }))
vi.mock("./house", () => ({
  resolveHouse: (...args: unknown[]) => h.resolveHouse(...args),
  resolveRecordedHouse: (...args: unknown[]) => h.resolveRecordedHouse(...args),
}))
vi.mock("./worldSession", () => ({
  verifySession: (...args: unknown[]) => h.verifySession(...args),
  canFoundHouse: (...args: unknown[]) => h.canFoundHouse(...args),
}))
vi.mock("./prisma", () => ({
  prisma: {
    houseAlias: { findMany: (...args: unknown[]) => h.aliases(...args) },
    user: { findUnique: (...args: unknown[]) => h.user(...args) },
  },
}))

import {
  sessionHumanAuthority,
  userHumanAuthority,
} from "./humanAuthority"

const hash = (value: string) => createHash("sha256").update(value).digest("hex")
const house = { id: "house-1", label: "One", fingerprint: "house-fp" }

beforeEach(() => {
  h.state.value = { credentialToHouse: {}, revokedCredentials: {}, actors: {} }
  h.resolveHouse.mockReset().mockResolvedValue(null)
  h.resolveRecordedHouse.mockReset().mockResolvedValue(house)
  h.verifySession.mockReset().mockReturnValue("world-subject")
  h.canFoundHouse.mockReset().mockReturnValue(false)
  h.aliases.mockReset().mockResolvedValue([])
  h.user.mockReset().mockResolvedValue({ houseId: null })
  delete process.env.FLIP_WRITES
})

describe("World human authority", () => {
  it("keeps invalid sessions authoritative and fails with 401", async () => {
    h.verifySession.mockReturnValue(null)
    await expect(sessionHumanAuthority("bad")).resolves.toMatchObject({ status: 401 })
    expect(h.resolveHouse).not.toHaveBeenCalled()
  })

  it("refuses an unlinked wallet, continuity, or legacy session as a separate human", async () => {
    h.canFoundHouse.mockReturnValue(false)
    await expect(sessionHumanAuthority("continuity-token")).resolves.toMatchObject({
      status: 403,
      error: expect.stringContaining("not one unique human"),
    })
  })

  it("admits an unlinked session only when its signed claims carry v4 PoH authority", async () => {
    h.canFoundHouse.mockReturnValue(true)
    await expect(sessionHumanAuthority("v4-poh-token")).resolves.toEqual({
      identity: "world-subject",
      aliases: ["world-subject"],
      signer: null,
      basis: "proof-of-human",
    })
  })

  it("collapses every recorded linked credential, including revoked aliases, to one House identity and signer", async () => {
    const current = "wallet:0x1111111111111111111111111111111111111111"
    const legacy = "0x" + "2".repeat(64)
    const revoked = "session_" + "3".repeat(128)
    h.verifySession.mockReturnValue(current)
    h.resolveHouse.mockResolvedValue(house)
    h.aliases.mockResolvedValue([
      { nullifier: current }, { nullifier: legacy }, { nullifier: revoked },
    ])
    h.state.value = {
      credentialToHouse: {
        [hash(current)]: house.id,
        [hash(legacy)]: house.id,
        [hash(revoked)]: house.id,
      },
      revokedCredentials: { [hash(revoked)]: { houseId: house.id } },
      actors: {
        "seat-fp": { fp: "seat-fp", entityType: "user", entityId: "seat-1", houseId: house.id },
        "agent-fp": { fp: "agent-fp", entityType: "agent", entityId: "agent-1", houseId: house.id },
      },
    }

    await expect(sessionHumanAuthority("linked-token")).resolves.toEqual({
      identity: "house:house-1",
      aliases: ["house:house-1", current, legacy, revoked, "user:seat-1", "seat-fp"],
      signer: "house-fp",
      basis: "house",
    })
  })

  it("fails closed when a canonical historical credential has lost its private alias join", async () => {
    const current = "wallet:0x1111111111111111111111111111111111111111"
    const lostRevoked = "4".repeat(64)
    h.verifySession.mockReturnValue(current)
    h.resolveHouse.mockResolvedValue(house)
    h.aliases.mockResolvedValue([{ nullifier: current }])
    h.state.value = {
      credentialToHouse: {
        [hash(current)]: house.id,
        [lostRevoked]: house.id,
      },
      revokedCredentials: { [lostRevoked]: { houseId: house.id } },
      actors: {},
    }

    await expect(sessionHumanAuthority("linked-token")).resolves.toEqual({
      error: "House credential history is incomplete; human authority cannot be resolved",
      status: 503,
    })
  })

  it("fails closed when private alias material does not belong to the canonical House", async () => {
    const current = "wallet:0x1111111111111111111111111111111111111111"
    const unrecorded = "session_" + "5".repeat(128)
    h.verifySession.mockReturnValue(current)
    h.resolveHouse.mockResolvedValue(house)
    h.aliases.mockResolvedValue([{ nullifier: current }, { nullifier: unrecorded }])
    h.state.value = {
      credentialToHouse: { [hash(current)]: house.id },
      revokedCredentials: {},
      actors: {},
    }

    await expect(sessionHumanAuthority("linked-token")).resolves.toMatchObject({
      status: 503,
      error: expect.stringContaining("history is incomplete"),
    })
  })

  it("fails closed rather than minting an unlinked hand while the canonical fold is absent", async () => {
    process.env.FLIP_WRITES = "1"
    h.state.value = null
    h.canFoundHouse.mockReturnValue(true)
    await expect(sessionHumanAuthority("v4-poh-token")).resolves.toMatchObject({ status: 503 })
  })

  it("does not turn a revoked or incoherently projected House credential into a new hand", async () => {
    h.canFoundHouse.mockReturnValue(true)
    h.state.value = {
      credentialToHouse: { [hash("world-subject")]: house.id },
      revokedCredentials: { [hash("world-subject")]: { houseId: house.id } },
      actors: {},
    }
    await expect(sessionHumanAuthority("revoked-token")).resolves.toMatchObject({
      status: 403, error: expect.stringContaining("revoked"),
    })

    h.state.value.revokedCredentials = {}
    await expect(sessionHumanAuthority("incoherent-token")).resolves.toMatchObject({
      status: 503, error: expect.stringContaining("disagrees"),
    })
  })
})

describe("application human authority", () => {
  it("does not turn an unhoused legacy account into another prospective human", async () => {
    await expect(userHumanAuthority("u1")).resolves.toMatchObject({
      status: 403,
      error: expect.stringContaining("not a House-linked human seat"),
    })
  })

  it("canonicalizes a housed user and their World aliases to the House", async () => {
    const world = "0x" + "4".repeat(64)
    h.user.mockResolvedValue({ houseId: house.id })
    h.resolveRecordedHouse.mockResolvedValue(house)
    h.aliases.mockResolvedValue([{ nullifier: world }])
    h.state.value = {
      credentialToHouse: { [hash(world)]: house.id },
      revokedCredentials: {},
      actors: {
        "seat-fp": { fp: "seat-fp", entityType: "user", entityId: "u1", houseId: house.id },
      },
    }

    await expect(userHumanAuthority("u1")).resolves.toEqual({
      identity: "house:house-1",
      aliases: ["house:house-1", "user:u1", world, "seat-fp"],
      signer: "house-fp",
      basis: "house",
    })
  })

  it("does not fall back to a second user identity when its named House is incoherent", async () => {
    h.user.mockResolvedValue({ houseId: house.id })
    h.resolveRecordedHouse.mockResolvedValue(null)
    await expect(userHumanAuthority("u1")).resolves.toMatchObject({ status: 503 })
  })
})
