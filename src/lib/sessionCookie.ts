import type { NextRequest } from "next/server"

const LEGACY_COOKIE_NAME = "systema_token"

/**
 * Cookies are scoped by host + path, not port. Production and staging are both commonly opened
 * through one local host on different ports, so they MUST be given distinct names by deployment.
 */
export function sessionCookieName(): string {
  return process.env.SYSTEMA_COOKIE_NAME?.trim() || LEGACY_COOKIE_NAME
}

/**
 * NODE_ENV describes how Next was built, not how the browser reached it. Both LAN instances run
 * production builds over plain HTTP; marking those cookies Secure makes the browser discard them.
 * Preserve Secure on HTTPS (including a TLS-terminating proxy) and permit the explicitly local
 * HTTP dashboard to retain its session.
 */
export function requestUsesHttps(request: NextRequest): boolean {
  const forwardedProto = request.headers.get("x-forwarded-proto")
    ?.split(",", 1)[0]
    ?.trim()
    .toLowerCase()
  return request.nextUrl.protocol === "https:" || forwardedProto === "https"
}

export function sessionCookieOptions(request: NextRequest, maxAge: number) {
  return {
    httpOnly: true,
    sameSite: "strict" as const,
    secure: requestUsesHttps(request),
    maxAge,
    path: "/",
  }
}

export { LEGACY_COOKIE_NAME }
