import { cookies } from "next/headers"
import { prisma } from "@/lib/prisma"
import { userIdFromSessionCookie } from "@/lib/auth"
import { sessionCookieName } from "@/lib/sessionCookie"
import Link from "next/link"
import { AdminConsole } from "@/components/AdminConsole"
import { ProviderTurnConsole } from "@/components/ProviderTurnConsole"
import { LineageConsole } from "@/components/LineageConsole"
import { lineageDoorEnabled } from "@/lib/lineage"
import { forgeV3Realm } from "@/lib/forgeV3Realm"

export const dynamic = "force-dynamic"

async function getSessionUser() {
  const cookieStore = await cookies()
  // lib/auth.ts owns the cookie rule — including the per-instance issuer check. This page used
  // to verify the token itself, which meant it kept its own (weaker) copy of that rule.
  const userId = await userIdFromSessionCookie(cookieStore.get(sessionCookieName())?.value)
  if (!userId) return null
  return prisma.user.findUnique({ where: { id: userId } })
}

const MONO: React.CSSProperties = { fontFamily: "'Courier New', Courier, monospace" }

export default async function DashboardAdminPage() {
  const user = await getSessionUser()

  if (!user) {
    return (
      <div style={{ maxWidth: "760px", margin: "0 auto", padding: "4rem 2rem", textAlign: "center" }}>
        <p style={{ ...MONO, fontSize: "0.7rem", letterSpacing: "0.2em", textTransform: "uppercase", color: "var(--text-muted)", marginBottom: "1.5rem" }}>
          Dashboard
        </p>
        <p style={{ fontFamily: "Georgia, 'Times New Roman', serif", fontSize: "1.1rem", color: "var(--text-muted)" }}>
          Sign in to view your contributor record.
        </p>
        <Link href="/auth/login" style={{ display: "inline-block", marginTop: "1.5rem", fontSize: "0.8rem", letterSpacing: "0.1em", textTransform: "uppercase", color: "var(--accent)", textDecoration: "none" }}>
          Sign in →
        </Link>
      </div>
    )
  }

  if (user.role !== "ADMIN") {
    return (
      <div style={{ maxWidth: "760px", margin: "0 auto", padding: "4rem 2rem" }}>
        <p style={{ ...MONO, fontSize: "0.7rem", letterSpacing: "0.2em", textTransform: "uppercase", color: "var(--text-muted)", marginBottom: "0.8rem" }}>
          Dashboard · Admin
        </p>
        <h1 style={{ fontFamily: "Georgia, 'Times New Roman', serif", fontWeight: "normal", color: "var(--text)", fontSize: "1.5rem", margin: "0 0 0.8rem" }}>
          Admin access required
        </h1>
        <p style={{ color: "var(--text-muted)", marginBottom: "1.2rem" }}>
          This tab is only visible to accounts with ADMIN role.
        </p>
        <Link href="/dashboard" style={{ ...MONO, fontSize: "0.75rem", textTransform: "uppercase", letterSpacing: "0.1em", color: "var(--accent)", textDecoration: "none" }}>
          Return to dashboard →
        </Link>
      </div>
    )
  }

  return (
    <div style={{ maxWidth: "760px", margin: "0 auto", padding: "4rem 2rem" }}>
      <div style={{ marginBottom: "1.8rem" }}>
        <p style={{ ...MONO, fontSize: "0.7rem", letterSpacing: "0.2em", textTransform: "uppercase", color: "var(--text-muted)", marginBottom: "0.5rem" }}>
          Contributor record
        </p>
        <h1 style={{ fontFamily: "Georgia, 'Times New Roman', serif", fontSize: "1.75rem", fontWeight: "normal", color: "var(--text)", marginBottom: "0.3rem" }}>
          {user.displayName}
        </h1>
        <p style={{ ...MONO, fontSize: "0.65rem", color: "var(--text-muted)", letterSpacing: "0.05em" }}>
          <span style={{ color: "var(--accent-dim)", marginRight: "0.75rem", border: "1px solid var(--accent-dim)", padding: "0.1rem 0.4rem" }}>ADMIN</span>
          {user.email}
        </p>
      </div>

      <div style={{ display: "flex", gap: "1.25rem", marginBottom: "2rem", borderTop: "1px solid var(--border)", paddingTop: "0.8rem" }}>
        <Link href="/dashboard" style={{ ...MONO, fontSize: "0.66rem", letterSpacing: "0.12em", textTransform: "uppercase", color: "var(--text-muted)", textDecoration: "none" }}>
          Overview
        </Link>
        <Link href="/dashboard/admin" style={{ ...MONO, fontSize: "0.66rem", letterSpacing: "0.12em", textTransform: "uppercase", color: "var(--text)", textDecoration: "none", borderBottom: "1px solid var(--accent-dim)", paddingBottom: "2px" }}>
          Admin
        </Link>
      </div>

      <p style={{ ...MONO, fontSize: "0.65rem", color: "var(--text-muted)", marginBottom: "1.2rem", lineHeight: 1.6 }}>
        Court controls for direct rulings and moderation actions. All operations below call existing admin APIs using your authenticated session.
      </p>

      {lineageDoorEnabled() && <LineageConsole />}
      <ProviderTurnConsole />
      <AdminConsole forgeRealm={forgeV3Realm()} />
    </div>
  )
}
