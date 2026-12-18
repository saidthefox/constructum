import { createHmac } from "node:crypto"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { canFoundHouse, mintSession, sessionKind, verifySession } from "./worldSession"

const previousSecret = process.env.WORLD_SESSION_SECRET

describe("signed World session founding authority", () => {
  beforeEach(() => {
    process.env.WORLD_SESSION_SECRET = "world-session-test-secret-that-is-at-least-32-bytes"
  })

  afterEach(() => {
    if (previousSecret === undefined) delete process.env.WORLD_SESSION_SECRET
    else process.env.WORLD_SESSION_SECRET = previousSecret
  })

  it("keeps an ambiguous/legacy uniqueness token usable for identity but not founding", () => {
    const token = mintSession("legacy-nullifier", "uniqueness")!

    expect(verifySession(token)).toBe("legacy-nullifier")
    expect(sessionKind(token)).toBe("uniqueness")
    expect(canFoundHouse(token)).toBe(false)
  })

  it("fails closed for a real pre-cutover token whose signed claims have no fnd field", () => {
    const secret = process.env.WORLD_SESSION_SECRET!
    const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url")
    const payload = Buffer.from(JSON.stringify({
      sub: "pre-cutover-nullifier",
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 3600,
      iss: "systema",
      knd: "uniqueness",
    })).toString("base64url")
    const signature = createHmac("sha256", secret).update(`${header}.${payload}`).digest("base64url")
    const token = `${header}.${payload}.${signature}`

    expect(verifySession(token)).toBe("pre-cutover-nullifier")
    expect(sessionKind(token)).toBe("uniqueness")
    expect(canFoundHouse(token)).toBe(false)
  })

  it("grants founding only when the verifier caller explicitly binds that authority", () => {
    const v4 = mintSession("v4-nullifier", "uniqueness", true)!
    const continuity = mintSession("session-id", "session", true)!
    const wallet = mintSession("wallet:0x1234", "wallet", true)!

    expect(canFoundHouse(v4)).toBe(true)
    expect(canFoundHouse(continuity)).toBe(false)
    expect(canFoundHouse(wallet)).toBe(false)
  })
})
