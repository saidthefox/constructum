import { afterEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"
import { requestUsesHttps, sessionCookieName, sessionCookieOptions } from "./sessionCookie"

describe("instance-bound browser sessions", () => {
  afterEach(() => vi.unstubAllEnvs())

  it("uses the deployment-specific cookie name", () => {
    vi.stubEnv("SYSTEMA_COOKIE_NAME", "systema_token_staging")
    expect(sessionCookieName()).toBe("systema_token_staging")
  })

  it("keeps the legacy name only as an explicit fallback", () => {
    vi.stubEnv("SYSTEMA_COOKIE_NAME", "")
    expect(sessionCookieName()).toBe("systema_token")
  })

  it("allows the LAN HTTP dashboard to retain its cookie", () => {
    const request = new NextRequest("http://192.0.2.197:3019/api/auth/login")
    expect(requestUsesHttps(request)).toBe(false)
    expect(sessionCookieOptions(request, 60).secure).toBe(false)
  })

  it("keeps cookies Secure on direct HTTPS", () => {
    const request = new NextRequest("https://systema.quartermachines.website/api/auth/login")
    expect(requestUsesHttps(request)).toBe(true)
  })

  it("keeps cookies Secure behind a TLS-terminating proxy", () => {
    const request = new NextRequest("http://systema-app:3000/api/auth/login", {
      headers: { "x-forwarded-proto": "https" },
    })
    expect(requestUsesHttps(request)).toBe(true)
  })
})
