import { cookies } from "next/headers"
import { prisma } from "@/lib/prisma"
import { userIdFromSessionCookie } from "@/lib/auth"
import { sessionCookieName } from "@/lib/sessionCookie"
import Link from "next/link"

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

export default async function DashboardPage() {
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

  const recentContributions = await prisma.contribution.findMany({
    where: { authorUserId: user.id },
    orderBy: { createdAt: "desc" },
    take: 12,
  })

  const actTypeLabel: Record<string, string> = {
    ENTRY: "entry", DEFINITION: "definition", FACET: "facet", EDGE: "edge",
    CHALLENGE: "challenge", VOTE: "vote", ROUND_OPEN: "round opened",
    ROLL_SUBMIT: "roll", PREDICTION_SUBMIT: "prediction",
    UNTANGLING_RESULT: "result",
  }

  return (
    <div style={{ maxWidth: "760px", margin: "0 auto", padding: "4rem 2rem" }}>
      {/* Header */}
      <div style={{ marginBottom: "3rem" }}>
        <p style={{ ...MONO, fontSize: "0.7rem", letterSpacing: "0.2em", textTransform: "uppercase", color: "var(--text-muted)", marginBottom: "0.5rem" }}>
          Contributor record
        </p>
        <h1 style={{ fontFamily: "Georgia, 'Times New Roman', serif", fontSize: "1.75rem", fontWeight: "normal", color: "var(--text)" }}>
          {user.displayName}
        </h1>
        <p style={{ ...MONO, fontSize: "0.65rem", color: "var(--text-muted)", marginTop: "0.35rem", letterSpacing: "0.05em" }}>
          {user.role === "ADMIN" && <span style={{ color: "var(--accent-dim)", marginRight: "0.75rem", border: "1px solid var(--accent-dim)", padding: "0.1rem 0.4rem" }}>ADMIN</span>}
          {user.email}
        </p>
        {user.role === "ADMIN" && (
          <div style={{ display: "flex", gap: "1.25rem", marginTop: "0.9rem", borderTop: "1px solid var(--border)", paddingTop: "0.8rem" }}>
            <Link href="/dashboard" style={{ ...MONO, fontSize: "0.66rem", letterSpacing: "0.12em", textTransform: "uppercase", color: "var(--text)", textDecoration: "none", borderBottom: "1px solid var(--accent-dim)", paddingBottom: "2px" }}>
              Overview
            </Link>
            <Link href="/dashboard/admin" style={{ ...MONO, fontSize: "0.66rem", letterSpacing: "0.12em", textTransform: "uppercase", color: "var(--text-muted)", textDecoration: "none" }}>
              Admin
            </Link>
          </div>
        )}
      </div>

      {/* Standing */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(2, 1fr)", gap: "1px", background: "var(--border)", marginBottom: "3rem", border: "1px solid var(--border)" }}>
        {[
          { label: "Reputation", value: user.repRaw },
          { label: "Contributions", value: recentContributions.length },
        ].map(stat => (
          <div key={stat.label} style={{ background: "var(--bg)", padding: "1.25rem 1rem" }}>
            <p style={{ ...MONO, fontSize: "0.6rem", textTransform: "uppercase", letterSpacing: "0.12em", color: "var(--text-muted)", marginBottom: "0.5rem" }}>
              {stat.label}
            </p>
            <p style={{ fontFamily: "Georgia, 'Times New Roman', serif", fontSize: "1.6rem", fontWeight: "normal", color: "var(--text)", margin: 0 }}>
              {stat.value}
            </p>
          </div>
        ))}
      </div>

      {/* Recent contributions */}
      {recentContributions.length > 0 && (
        <section style={{ marginBottom: "3rem" }}>
          <p style={{ ...MONO, fontSize: "0.65rem", letterSpacing: "0.2em", textTransform: "uppercase", color: "var(--text-muted)", marginBottom: "0.75rem" }}>
            Contribution log
          </p>
          <div style={{ display: "flex", flexDirection: "column" }}>
            {recentContributions.map(c => (
              <div key={c.id} style={{ display: "flex", alignItems: "baseline", gap: "0.75rem", padding: "0.4rem 0", borderBottom: "1px solid var(--border-dim)" }}>
                <span style={{ ...MONO, fontSize: "0.6rem", color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.1em", minWidth: "7rem" }}>
                  {actTypeLabel[c.actType] ?? c.actType.toLowerCase()}
                </span>
                <span style={{ ...MONO, fontSize: "0.6rem", color: "var(--text-muted)", opacity: 0.5 }}>
                  {c.actId.slice(0, 12)}…
                </span>
                <span style={{ ...MONO, fontSize: "0.6rem", color: "var(--text-muted)", marginLeft: "auto", opacity: 0.6 }}>
                  {new Date(c.createdAt).toLocaleDateString()}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      {recentContributions.length === 0 && (
        <p style={{ fontFamily: "Georgia, 'Times New Roman', serif", fontSize: "0.95rem", color: "var(--text-muted)", fontStyle: "italic" }}>
          No contributions yet. Browse the taxonomy or file your first entry.
        </p>
      )}

      <div style={{ paddingTop: "1.5rem", borderTop: "1px solid var(--border)", display: "flex", gap: "1.5rem" }}>
        <Link href="/contribute" style={{ fontSize: "0.8rem", letterSpacing: "0.1em", textTransform: "uppercase", color: "var(--accent)", textDecoration: "none" }}>
          Contribute →
        </Link>
        <Link href="/entries" style={{ fontSize: "0.8rem", letterSpacing: "0.1em", textTransform: "uppercase", color: "var(--text-muted)", textDecoration: "none" }}>
          Browse entries →
        </Link>
      </div>
    </div>
  )
}
