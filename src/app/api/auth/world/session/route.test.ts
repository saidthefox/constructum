import { beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"

const harness = vi.hoisted(() => ({
  verifyWorldProof: vi.fn(),
  mintSession: vi.fn(),
  resolveHouse: vi.fn(),
  nudgeHand: vi.fn(),
  sessionHumanAuthority: vi.fn(),
  state: vi.fn(),
  WorldVerificationUnavailable: class WorldVerificationUnavailable extends Error {},
}))

vi.mock("@/lib/worldVerify", () => ({
  verifyWorldProof: (...args: unknown[]) => harness.verifyWorldProof(...args),
  WorldVerificationUnavailable: harness.WorldVerificationUnavailable,
  isHouseFoundingProof: (proof: { kind?: string; protocol?: string; credential?: string }) =>
    proof.kind === "uniqueness" && (
      proof.protocol === "simulation" ||
      (proof.protocol === "4.0" && proof.credential === "proof_of_human")
    ),
}))
vi.mock("@/lib/worldSession", () => ({
  mintSession: (...args: unknown[]) => harness.mintSession(...args),
  verifySession: vi.fn(),
}))
vi.mock("@/lib/nudge", () => ({
  nudgeHand: (...args: unknown[]) => harness.nudgeHand(...args),
  nudgeIdentityAliases: () => [],
}))
vi.mock("@/lib/house", () => ({
  resolveHouse: (...args: unknown[]) => harness.resolveHouse(...args),
  legacyAnchor: (subject: string) => `legacy:${subject}`,
}))
vi.mock("@/lib/humanAuthority", () => ({
  sessionHumanAuthority: (...args: unknown[]) => harness.sessionHumanAuthority(...args),
}))
vi.mock("@/command/door", () => ({ foldState: () => harness.state() }))

import { POST } from "./route"

const request = (worldProof: Record<string, unknown>) => new NextRequest(
  "http://systema.test/api/auth/world/session",
  {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ worldProof }),
  },
)

describe("POST /api/auth/world/session founding authority", () => {
  beforeEach(() => {
    vi.stubEnv("WORLD_SESSION_SECRET", "test-secret")
    harness.verifyWorldProof.mockReset()
    harness.mintSession.mockReset().mockReturnValue("signed-token")
    harness.resolveHouse.mockReset().mockResolvedValue(null)
    harness.nudgeHand.mockReset().mockReturnValue({ remaining: 1, size: 1 })
    harness.sessionHumanAuthority.mockReset().mockResolvedValue({
      error: "this sign-in proves continuity, not one unique human", status: 403,
    })
    harness.state.mockReset().mockReturnValue({ seq: 10, ts: "2026-09-13T00:00:00.000Z" })
  })

  it("signs in a v3 uniqueness proof without granting House founding", async () => {
    harness.verifyWorldProof.mockResolvedValue({
      id: "legacy-nullifier", kind: "uniqueness", protocol: "3.0", credential: "orb",
    })

    const response = await POST(request({ protocol_version: "3.0" }))

    expect(response.status).toBe(201)
    expect(harness.mintSession).toHaveBeenCalledWith("legacy-nullifier", "uniqueness", false)
    expect(await response.json()).toMatchObject({ canExerciseHumanPowers: false, hand: null })
  })

  it("binds founding authority into a session only for v4 proof-of-human", async () => {
    harness.verifyWorldProof.mockResolvedValue({
      id: "v4-nullifier", kind: "uniqueness", protocol: "4.0", credential: "proof_of_human",
    })
    harness.sessionHumanAuthority.mockResolvedValue({
      identity: "v4-nullifier", aliases: ["v4-nullifier"], signer: null, basis: "proof-of-human",
    })

    const response = await POST(request({ protocol_version: "4.0" }))

    expect(response.status).toBe(201)
    expect(harness.mintSession).toHaveBeenCalledWith("v4-nullifier", "uniqueness", true)
    expect(await response.json()).toMatchObject({ canExerciseHumanPowers: true, hand: { remaining: 1 } })
  })
})
