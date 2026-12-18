import { describe, it, expect, vi, beforeEach } from "vitest"

/**
 * The gallery's ONE invariant: a human verdict is recorded and inert. These tests guard the
 * seam structurally — tallies are read straight from CoreState.gallery, so the helper cannot
 * accidentally reach a market table or any other ruling input.
 */
const h = vi.hoisted(() => {
  const state = { fold: { gallery: {} as Record<string, Record<string, "ADVANCE" | "STRIKE">> } }
  return {
    state,
    sessionAuthority: vi.fn(),
    userAuthority: vi.fn(),
  }
})
vi.mock("../recordRuntime", () => ({ commandState: () => h.state.fold }))
vi.mock("../humanAuthority", () => ({
  sessionHumanAuthority: (...args: unknown[]) => h.sessionAuthority(...args),
  userHumanAuthority: (...args: unknown[]) => h.userAuthority(...args),
  capabilityHumanAuthority: (identity: string) => ({
    identity, aliases: [identity], signer: null, basis: "capability",
  }),
}))
vi.mock("../auth", () => ({
  getContributor: async (req: any) =>
    req.__who === "agent" ? { type: "agent", id: "a1" }
    : req.__who === "user" ? { type: "user", id: "u1" }
    : null,
}))

import {
  GalleryIdentityConflict,
  galleryIdentityForTarget,
  humanIdentity,
  galleryTallies,
  identityHashOf,
} from "../gallery"

const req = (headers: Record<string, string> = {}, who?: string) =>
  ({ headers: { get: (k: string) => headers[k] ?? null }, __who: who }) as never

beforeEach(() => {
  h.state.fold.gallery = {}
  h.sessionAuthority.mockReset().mockImplementation(async (token: string) => token === "good"
    ? { identity: "human-abc", aliases: ["human-abc"], signer: null, basis: "proof-of-human" }
    : { error: "session invalid or expired — sign in again", status: 401 })
  h.userAuthority.mockReset().mockResolvedValue({
    identity: "user:u1", aliases: ["user:u1"], signer: "user-fp", basis: "user",
  })
  delete process.env.GALLERY_KEY
  delete process.env.NUDGE_KEY
})

describe("humanIdentity — who may sit in the gallery", () => {
  it("accepts a valid session", async () => {
    expect(await humanIdentity(req({ "x-world-session": "good" }), {})).toMatchObject({ identity: "human-abc" })
  })

  it("rejects an expired session with 401 rather than falling through to another door", async () => {
    const r = await humanIdentity(req({ "x-world-session": "stale" }), {})
    expect(r).toMatchObject({ status: 401 })
  })

  it("refuses a raw action-scoped proof and directs the human through sign-in", async () => {
    expect(await humanIdentity(req(), { worldProof: { nullifier_hash: "x" } })).toMatchObject({
      status: 400,
      error: expect.stringContaining("/api/auth/world/session"),
    })
  })

  it("REFUSES an agent — a machine's verdict belongs in the staked market", async () => {
    const r = await humanIdentity(req({}, "agent"), {})
    expect(r).toMatchObject({ status: 403 })
    expect(JSON.stringify(r)).toContain("/api/judge")
  })

  it("accepts a logged-in human user account", async () => {
    expect(await humanIdentity(req({}, "user"), {})).toMatchObject({ identity: "user:u1", signer: "user-fp" })
  })

  it("accepts only the dedicated gallery capability, never the nudge capability", async () => {
    const galleryKey = "gallery-capability-with-at-least-32-bytes"
    process.env.GALLERY_KEY = galleryKey
    process.env.NUDGE_KEY = "nudge-capability-with-at-least-32-bytes"
    expect(await humanIdentity(req({ "x-gallery-key": galleryKey }), {})).toMatchObject({ identity: "gallery-capability" })
    expect(await humanIdentity(req({ "x-nudge-key": process.env.NUDGE_KEY }), {})).toMatchObject({ status: 401 })
  })

  it("refuses an anonymous caller", async () => {
    expect(await humanIdentity(req(), {})).toMatchObject({ status: 401 })
  })
})

describe("galleryTallies — display only", () => {
  it("counts each verdict and marks the caller's own", async () => {
    // Identities are stored HASHED (the record never learns a person), so the rows must carry
    // what the route writes — identityHashOf(...) — or `you` silently never matches and the
    // test certifies nothing. That is exactly how this test went stale: it kept passing the
    // raw string after the write path started hashing.
    h.state.fold.gallery.t1 = {
      [identityHashOf("me")]: "ADVANCE",
      [identityHashOf("other")]: "ADVANCE",
      [identityHashOf("third")]: "STRIKE",
    }
    const t = (await galleryTallies(["t1"], "me")).t1
    expect(t).toMatchObject({ advance: 2, strike: 1, total: 3, you: "ADVANCE" })
  })

  it("recognizes the caller through any historical linked-credential alias", async () => {
    h.state.fold.gallery.t1 = { [identityHashOf("old-world-alias")]: "STRIKE" }
    expect((await galleryTallies(["t1"], ["house:h1", "new-world-alias", "old-world-alias"])).t1)
      .toMatchObject({ total: 1, you: "STRIKE" })
  })

  it("omits `you` for a caller who has not spoken", async () => {
    h.state.fold.gallery.t1 = { [identityHashOf("someone")]: "STRIKE" }
    expect((await galleryTallies(["t1"], "me")).t1.you).toBeUndefined()
  })

  it("returns nothing for acts nobody has weighed in on", async () => {
    expect(await galleryTallies(["quiet"])).toEqual({})
    expect(await galleryTallies([])).toEqual({})
  })
})

describe("gallery identity canonicalization", () => {
  const house = {
    identity: "house:h1",
    aliases: ["house:h1", "current-world-alias", "old-world-alias"],
  }

  it("writes the canonical House identity for a new verdict", () => {
    expect(galleryIdentityForTarget(house, undefined)).toBe("house:h1")
  })

  it("updates an existing credential-era verdict rather than creating a duplicate", () => {
    const existing = { [identityHashOf("old-world-alias")]: "ADVANCE" as const }
    expect(galleryIdentityForTarget(house, existing)).toBe("old-world-alias")
  })

  it("fails loud when two historical aliases already appear as separate humans", () => {
    const existing = {
      [identityHashOf("current-world-alias")]: "ADVANCE" as const,
      [identityHashOf("old-world-alias")]: "STRIKE" as const,
    }
    expect(() => galleryIdentityForTarget(house, existing)).toThrow(GalleryIdentityConflict)
  })
})
