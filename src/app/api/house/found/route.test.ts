import { beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"

const harness = vi.hoisted(() => ({
  verifySession: vi.fn(),
  sessionKind: vi.fn(),
  canFoundHouse: vi.fn(),
  verifyWorldProof: vi.fn(),
  resolveHouse: vi.fn(),
  resolveRecordedHouse: vi.fn(),
  foundHouse: vi.fn(),
  linkCredential: vi.fn(),
  issueIntent: vi.fn(),
  verifyIntent: vi.fn(),
  WorldVerificationUnavailable: class WorldVerificationUnavailable extends Error {},
  withCredentialLock: vi.fn(),
  isHouseFoundingProof: vi.fn(),
}))

vi.mock("@/lib/worldSession", () => ({
  verifySession: (...args: unknown[]) => harness.verifySession(...args),
  sessionKind: (...args: unknown[]) => harness.sessionKind(...args),
  canFoundHouse: (...args: unknown[]) => harness.canFoundHouse(...args),
}))
vi.mock("@/lib/worldVerify", () => ({
  verifyWorldProof: (...args: unknown[]) => harness.verifyWorldProof(...args),
  WorldVerificationUnavailable: harness.WorldVerificationUnavailable,
  isHouseFoundingProof: (...args: unknown[]) => harness.isHouseFoundingProof(...args),
}))
vi.mock("@/lib/house", () => ({
  resolveHouse: (...args: unknown[]) => harness.resolveHouse(...args),
  resolveRecordedHouse: (...args: unknown[]) => harness.resolveRecordedHouse(...args),
  foundHouse: (...args: unknown[]) => harness.foundHouse(...args),
  linkNullifier: (...args: unknown[]) => harness.linkCredential(...args),
  labelRefusal: () => null,
  sanitizeLabel: (label: string) => label.trim(),
  withHouseCredentialLock: (...args: unknown[]) => harness.withCredentialLock(...args),
}))
vi.mock("@/lib/worldIntent", () => ({
  issueFoundingIntent: (...args: unknown[]) => harness.issueIntent(...args),
  verifyFoundingIntent: (...args: unknown[]) => harness.verifyIntent(...args),
}))
vi.mock("@/command/http-idempotency", () => ({
  commandId: () => "request-1",
  commandResourceId: () => "h_planned",
  childCommandId: (_parent: string, child: string) => `request-1:${child}`,
}))
vi.mock("@/command/ceremony-receipt", () => ({
  withCeremonyReceipt: async (options: {
    makePlan: () => unknown
    execute: (plan: unknown) => Promise<unknown>
  }) => options.execute(options.makePlan()),
}))

import { POST } from "./route"

const request = (body: Record<string, unknown> = {}) => new NextRequest(
  "http://systema.test/api/house/found",
  {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: "signed-session", ...body }),
  },
)

describe("POST /api/house/found", () => {
  const intent = {
    challenge: "signed-founding-challenge",
    signal: `systema.house.found.v1:${"7".repeat(64)}`,
    expiresAt: "2026-09-13T16:10:00.000Z",
  }

  beforeEach(() => {
    vi.unstubAllEnvs()
    harness.verifySession.mockReset().mockReturnValue("session:one")
    harness.sessionKind.mockReset().mockReturnValue("session")
    harness.canFoundHouse.mockReset().mockReturnValue(false)
    harness.verifyWorldProof.mockReset()
    harness.resolveHouse.mockReset().mockResolvedValue(null)
    harness.resolveRecordedHouse.mockReset().mockResolvedValue(null)
    harness.foundHouse.mockReset().mockResolvedValue({
      id: "house-1", label: "house-one", fingerprint: "f".repeat(64), vouched: true,
    })
    harness.linkCredential.mockReset().mockResolvedValue({ ok: true, vouched: true })
    harness.issueIntent.mockReset().mockReturnValue(intent)
    harness.verifyIntent.mockReset().mockReturnValue(intent)
    harness.withCredentialLock.mockReset().mockImplementation(
      async (_credential: string, work: () => Promise<unknown>) => work(),
    )
    harness.isHouseFoundingProof.mockReset().mockImplementation((proof: {
      kind?: string
      protocol?: string
      credential?: string
    }) => proof?.kind === "uniqueness" && (
      proof.protocol === "simulation" ||
      (proof.protocol === "4.0" && proof.credential === "proof_of_human")
    ))
  })

  it("challenges a desktop/QR continuity session for one-person uniqueness", async () => {
    const response = await POST(request())

    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ needs: "worldProof", ...intent })
    expect(harness.issueIntent).toHaveBeenCalledWith("session:one", undefined, "request-1")
    expect(harness.verifyWorldProof).not.toHaveBeenCalled()
    expect(harness.foundHouse).not.toHaveBeenCalled()
    expect(harness.withCredentialLock).not.toHaveBeenCalled()
  })

  it("founds on the verified nullifier and links the continuity credential", async () => {
    const worldProof = { protocol_version: "4", responses: [{ proof: "test" }] }
    harness.verifyWorldProof.mockResolvedValue({
      id: "nullifier:one", kind: "uniqueness", protocol: "4.0", credential: "proof_of_human",
    })

    const response = await POST(request({ worldProof, worldChallenge: intent.challenge }))

    expect(response.status).toBe(201)
    expect(await response.json()).toMatchObject({
      ok: true, anchoredOn: "uniqueness", credentialLinked: true,
    })
    expect(harness.verifyIntent).toHaveBeenCalledWith(
      intent.challenge, "session:one", undefined, "request-1",
    )
    expect(harness.verifyWorldProof).toHaveBeenCalledWith(worldProof, "signin", null, intent.signal)
    expect(harness.foundHouse).toHaveBeenCalledWith(
      "nullifier:one", undefined, "uniqueness", "request-1:found-house", "h_planned",
    )
    expect(harness.linkCredential).toHaveBeenCalledWith(
      "session:one", "house-1", "request-1:link-founding-credential",
    )
    expect(harness.withCredentialLock).toHaveBeenCalledWith("session:one", expect.any(Function))
  })

  it("joins the House already anchored by the same uniqueness nullifier", async () => {
    const anchored = { id: "house-existing", label: "home", fingerprint: "e".repeat(64) }
    harness.verifyWorldProof.mockResolvedValue({
      id: "nullifier:one", kind: "uniqueness", protocol: "4.0", credential: "proof_of_human",
    })
    harness.resolveHouse
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(anchored)

    const response = await POST(request({
      worldProof: { proof: "valid" }, worldChallenge: intent.challenge,
    }))

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ ok: true, joined: true, house: anchored })
    expect(harness.foundHouse).not.toHaveBeenCalled()
    expect(harness.linkCredential).toHaveBeenCalledWith(
      "session:one", "house-existing", "request-1:link-existing-house",
    )
  })

  it("finishes a recorded planned House after a long crash without replaying the proof", async () => {
    const recorded = { id: "h_planned", label: "house-one", fingerprint: "e".repeat(64) }
    harness.resolveRecordedHouse.mockResolvedValue(recorded)
    harness.verifyIntent.mockReturnValue(null) // the signed ten-minute challenge expired while down

    const response = await POST(request({
      label: "house-one",
      worldProof: { proof: "already-spent" },
      worldChallenge: intent.challenge,
    }))

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      ok: true, joined: true, recovered: true, house: recorded, credentialLinked: true,
    })
    expect(harness.resolveRecordedHouse).toHaveBeenCalledWith("h_planned")
    expect(harness.verifyIntent).toHaveBeenCalled()
    expect(harness.verifyWorldProof).not.toHaveBeenCalled()
    expect(harness.foundHouse).not.toHaveBeenCalled()
    expect(harness.linkCredential).toHaveBeenCalledWith(
      "session:one", "h_planned", "request-1:link-founding-credential",
    )
  })

  it("does not recover a local-only or mismatched planned House", async () => {
    harness.resolveRecordedHouse.mockResolvedValue({
      id: "h_planned", label: "different-house", fingerprint: "e".repeat(64),
    })

    const response = await POST(request({
      label: "house-one",
      worldProof: { proof: "already-spent" },
      worldChallenge: intent.challenge,
    }))

    expect(response.status).toBe(409)
    expect((await response.json()).error).toContain("disagrees")
    expect(harness.verifyWorldProof).not.toHaveBeenCalled()
    expect(harness.linkCredential).not.toHaveBeenCalled()
  })

  it("never treats another continuity proof as authority to found", async () => {
    harness.verifyWorldProof.mockResolvedValue({
      id: "session:two", kind: "session", protocol: "4.0", credential: "proof_of_human",
    })

    const response = await POST(request({
      worldProof: { proof: "continuity-only" }, worldChallenge: intent.challenge,
    }))

    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ needs: "worldProof" })
    expect(harness.foundHouse).not.toHaveBeenCalled()
    expect(harness.linkCredential).not.toHaveBeenCalled()
  })

  it("lets a verified legacy nullifier join its existing House but never found a new one", async () => {
    const legacy = {
      id: "legacy:nullifier", kind: "uniqueness", protocol: "3.0", credential: "orb",
    }
    harness.verifyWorldProof.mockResolvedValue(legacy)

    const refused = await POST(request({
      worldProof: { protocol_version: "3.0", responses: [{ identifier: "orb" }] },
      worldChallenge: intent.challenge,
    }))
    expect(refused.status).toBe(403)
    expect(await refused.json()).toMatchObject({
      needs: "worldProof", requiresProtocol: "4.0", requiresCredential: "proof_of_human",
    })
    expect(harness.foundHouse).not.toHaveBeenCalled()

    const anchored = { id: "house-legacy", label: "old-home", fingerprint: "e".repeat(64) }
    harness.resolveHouse
      .mockReset()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(anchored)
    const joined = await POST(request({
      worldProof: { protocol_version: "3.0", responses: [{ identifier: "orb" }] },
      worldChallenge: intent.challenge,
    }))
    expect(joined.status).toBe(200)
    expect(await joined.json()).toMatchObject({ ok: true, joined: true, house: anchored })
    expect(harness.linkCredential).toHaveBeenLastCalledWith(
      "session:one", "house-legacy", "request-1:link-existing-house",
    )
  })

  it("rejects a malicious v4 label whose verified credential is not proof_of_human", async () => {
    harness.verifyWorldProof.mockResolvedValue({
      id: "document:nullifier", kind: "uniqueness", protocol: "4.0", credential: "passport",
    })

    const response = await POST(request({
      worldProof: { protocol_version: "4.0", responses: [{ identifier: "passport" }] },
      worldChallenge: intent.challenge,
    }))

    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ requiresCredential: "proof_of_human" })
    expect(harness.foundHouse).not.toHaveBeenCalled()
  })

  it("preserves direct founding for an already-unique World ID session", async () => {
    harness.sessionKind.mockReturnValue("uniqueness")
    harness.canFoundHouse.mockReturnValue(true)

    const response = await POST(request())

    expect(response.status).toBe(201)
    expect(harness.foundHouse).toHaveBeenCalledWith(
      "session:one", undefined, "uniqueness", "request-1:found-house", "h_planned",
    )
  })

  it("makes an ambiguous pre-cutover uniqueness token prove v4 before founding", async () => {
    harness.sessionKind.mockReturnValue("uniqueness")
    harness.canFoundHouse.mockReturnValue(false)

    const response = await POST(request())

    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ needs: "worldProof" })
    expect(harness.issueIntent).toHaveBeenCalled()
    expect(harness.foundHouse).not.toHaveBeenCalled()
  })

  it("lets an ambiguous pre-cutover token upgrade with a fresh v4 founding proof", async () => {
    harness.sessionKind.mockReturnValue("uniqueness")
    harness.canFoundHouse.mockReturnValue(false)
    harness.verifyWorldProof.mockResolvedValue({
      id: "v4:nullifier", kind: "uniqueness", protocol: "4.0", credential: "proof_of_human",
    })

    const response = await POST(request({
      worldProof: { protocol_version: "4.0", responses: [{ identifier: "proof_of_human" }] },
      worldChallenge: intent.challenge,
    }))

    expect(response.status).toBe(201)
    expect(await response.json()).toMatchObject({
      ok: true, anchoredOn: "uniqueness", credentialLinked: true,
    })
    expect(harness.verifyWorldProof).toHaveBeenCalledWith(
      expect.any(Object), "signin", null, intent.signal,
    )
    expect(harness.foundHouse).toHaveBeenCalledWith(
      "v4:nullifier", undefined, "uniqueness", "request-1:found-house", "h_planned",
    )
    expect(harness.linkCredential).toHaveBeenCalledWith(
      "session:one", "house-1", "request-1:link-founding-credential",
    )
  })

  it("never lets a wallet token found directly even if a caller marks it foundable", async () => {
    harness.sessionKind.mockReturnValue("wallet")
    harness.canFoundHouse.mockReturnValue(true)

    const response = await POST(request())

    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ needs: "worldProof" })
    expect(harness.issueIntent).toHaveBeenCalled()
    expect(harness.foundHouse).not.toHaveBeenCalled()
  })

  it("rejects a proof whose signed founding intent is missing or mismatched", async () => {
    harness.verifyIntent.mockReturnValue(null)

    const response = await POST(request({ worldProof: { proof: "valid" } }))

    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ needs: "worldProof" })
    expect(harness.verifyWorldProof).not.toHaveBeenCalled()
    expect(harness.foundHouse).not.toHaveBeenCalled()
  })

  it("keeps a verifier outage retryable instead of sealing a constitutional refusal", async () => {
    harness.verifyWorldProof.mockRejectedValue(
      new harness.WorldVerificationUnavailable("World ID verification is temporarily unavailable — try again"),
    )

    const response = await POST(request({
      worldProof: { proof: "valid" }, worldChallenge: intent.challenge,
    }))

    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ retryable: true })
    expect(harness.foundHouse).not.toHaveBeenCalled()
  })
})
