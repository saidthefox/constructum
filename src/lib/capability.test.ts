import { describe, expect, it } from "vitest"
import { createHash } from "node:crypto"
import { matchesCapability } from "./capability"
import { nudgeIdentityAliases, nudgeIdentityHashOf } from "./nudge"

describe("matchesCapability", () => {
  const secret = "a sufficiently independent capability value"

  it("accepts only the exact configured capability", () => {
    expect(matchesCapability(secret, secret)).toBe(true)
    expect(matchesCapability(`${secret}!`, secret)).toBe(false)
    expect(matchesCapability(secret.slice(0, -1), secret)).toBe(false)
  })

  it("fails closed for missing, non-string, or undersized configuration", () => {
    expect(matchesCapability(secret, undefined)).toBe(false)
    expect(matchesCapability(undefined, secret)).toBe(false)
    expect(matchesCapability(123, secret)).toBe(false)
    expect(matchesCapability("short", "short")).toBe(false)
  })
})

describe("nudge identity compatibility", () => {
  it("writes a domain-separated digest while retaining exact legacy read aliases", () => {
    const identity = "world-session-subject"
    const legacy = "00ced1c4b69b520af5df2bc2998a83022979479233db588cf43e988f9895a7e6"
    expect(createHash("sha256").update(identity).digest("hex")).toBe(legacy)
    expect(nudgeIdentityHashOf(identity)).toMatch(/^[0-9a-f]{64}$/)
    expect(nudgeIdentityAliases(identity)).toEqual([
      nudgeIdentityHashOf(identity), identity, legacy, `human:${legacy.slice(0, 16)}`,
    ])
    expect(nudgeIdentityAliases(identity, "registered-house-fp")).toEqual([
      "registered-house-fp", nudgeIdentityHashOf(identity), identity, legacy, `human:${legacy.slice(0, 16)}`,
    ])
  })
})
