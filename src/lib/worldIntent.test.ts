import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { issueFoundingIntent, verifyFoundingIntent } from "./worldIntent"

describe("World House-founding intent", () => {
  beforeEach(() => {
    process.env.WORLD_SESSION_SECRET = "test-session-secret-with-enough-entropy-for-the-fixture"
  })

  afterEach(() => {
    delete process.env.WORLD_SESSION_SECRET
    vi.restoreAllMocks()
  })

  it("binds an expiring signal to subject, normalized label, and command identity", () => {
    vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000)
    const intent = issueFoundingIntent("session:one", "House One", "window:session:1:found-house")

    expect(intent.signal).toMatch(/^systema\.house\.found\.v1:[0-9a-f]{64}$/)
    expect(intent.expiresAt).toBe("2027-01-15T08:10:00.000Z")
    expect(verifyFoundingIntent(
      intent.challenge, "session:one", "House One", "window:session:1:found-house",
    )).toEqual(intent)
    expect(verifyFoundingIntent(
      intent.challenge, "session:two", "House One", "window:session:1:found-house",
    )).toBeNull()
    expect(verifyFoundingIntent(
      intent.challenge, "session:one", "Other House", "window:session:1:found-house",
    )).toBeNull()
    expect(verifyFoundingIntent(
      intent.challenge, "session:one", "House One", "window:session:2:found-house",
    )).toBeNull()
  })

  it("refuses expiry, malformed command ids, mutation, and cross-instance signatures", () => {
    const issuedAt = 1_800_000_000_000
    const intent = issueFoundingIntent("session:one", undefined, "request-1", issuedAt)

    expect(verifyFoundingIntent(
      intent.challenge, "session:one", undefined, "request-1", issuedAt + 600_001,
    )).toBeNull()
    expect(() => issueFoundingIntent("session:one", undefined, "unsafe id", issuedAt)).toThrow(
      "safe idempotency key",
    )
    expect(verifyFoundingIntent(
      `${intent.challenge.slice(0, -1)}x`, "session:one", undefined, "request-1", issuedAt,
    )).toBeNull()
    process.env.WORLD_SESSION_SECRET = "a-different-instance-secret-with-enough-entropy-here"
    expect(verifyFoundingIntent(
      intent.challenge, "session:one", undefined, "request-1", issuedAt,
    )).toBeNull()
  })
})
