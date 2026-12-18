import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { randomBytes } from "node:crypto"
import { compare, hash } from "@/lib/password"
import { loginRetryAfter, recordLoginFailure, recordLoginSuccess } from "@/lib/loginThrottle"
import { signUserToken } from "@/lib/auth"
import { sessionCookieName, sessionCookieOptions } from "@/lib/sessionCookie"

const COOKIE_MAX_AGE = 7 * 24 * 60 * 60 // 7 days in seconds

// An unknown email used to answer before any scrypt ran, so response time told a caller which
// emails hold accounts. Unknown and password-less accounts now pay for one comparison against a
// throwaway hash, so every refusal costs the same.
let decoyHash: Promise<string> | null = null
const decoy = () => (decoyHash ??= hash(randomBytes(32).toString("hex")))

export async function POST(request: NextRequest) {
  try {
    const { email, password } = await request.json()

    const retryAfter = loginRetryAfter(email)
    if (retryAfter) {
      return NextResponse.json(
        { message: "Too many failed sign-ins; try again later" },
        { status: 429, headers: { "retry-after": String(retryAfter) } },
      )
    }

    const user = typeof email === "string" ? await prisma.user.findUnique({ where: { email } }) : null
    const stored = user?.hashedPassword || await decoy()
    const isValid = typeof password === "string" && await compare(password, stored) && !!user?.hashedPassword
    if (!user || !isValid) {
      recordLoginFailure(email)
      return NextResponse.json({ message: "Invalid email or password" }, { status: 401 })
    }
    recordLoginSuccess(email)

    const token = await signUserToken(user.id, user.role)

    const response = NextResponse.json({
      message: "Login successful",
      user: {
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        role: user.role,
        repRaw: user.repRaw,
      },
    })

    response.cookies.set(sessionCookieName(), token, sessionCookieOptions(request, COOKIE_MAX_AGE))

    return response
  } catch (error) {
    console.error("Login error:", error)
    return NextResponse.json({ message: "Internal server error" }, { status: 500 })
  }
}
