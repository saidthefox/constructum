import { NextRequest, NextResponse } from "next/server"
import { LEGACY_COOKIE_NAME, sessionCookieName, sessionCookieOptions } from "@/lib/sessionCookie"

export async function POST(request: NextRequest) {
  const response = NextResponse.json({ message: "Logged out" })
  const name = sessionCookieName()
  const options = sessionCookieOptions(request, 0)
  response.cookies.set(name, "", options)
  // One release of cleanup for sessions minted before prod/staging received separate names.
  if (name !== LEGACY_COOKIE_NAME) response.cookies.set(LEGACY_COOKIE_NAME, "", options)
  return response
}
