"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { usePathname, useRouter } from "next/navigation"

type HeaderUser = {
  id: string
  displayName: string
  role?: "USER" | "ADMIN"
}

export function Header() {
  const pathname = usePathname()
  const router = useRouter()
  const [user, setUser] = useState<HeaderUser | null>(null)

  useEffect(() => {
    let current = true
    // Browser storage used to be a second, unsigned idea of who was logged in. The session API
    // reports the same verified cookie identity used by dashboards and every write route.
    localStorage.removeItem("systema_user")
    fetch("/api/auth/session", { cache: "no-store" })
      .then(async response => response.ok ? (await response.json()).user as HeaderUser : null)
      .then(next => { if (current) setUser(next) })
      .catch(() => { if (current) setUser(null) })
    return () => { current = false }
  }, [pathname])

  const handleLogout = async () => {
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => {})
    setUser(null)
    router.push("/")
    router.refresh()
  }

  const navLink = (href: string, label: string) => {
    const active = pathname === href || pathname.startsWith(href + "/")
    return (
      <Link key={href} href={href} style={{
        fontSize: "0.78rem", letterSpacing: "0.1em", textTransform: "uppercase",
        color: active ? "var(--text)" : "var(--text-muted)", textDecoration: "none",
        borderBottom: active ? "1px solid var(--accent-dim)" : "none",
        paddingBottom: active ? "2px" : "0",
      }}>
        {label}
      </Link>
    )
  }

  return (
    <header style={{ borderBottom: "1px solid var(--border)", backgroundColor: "var(--bg)", padding: "0.875rem 2rem" }}>
      <div style={{ maxWidth: "960px", margin: "0 auto", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <Link href="/" style={{
          fontFamily: "Georgia, 'Times New Roman', serif", fontSize: "0.9rem",
          letterSpacing: "0.15em", textTransform: "uppercase", color: "var(--text)", textDecoration: "none",
        }}>
          Systema Constructum
        </Link>

        <nav style={{ display: "flex", alignItems: "center", gap: "1.5rem" }}>
          {navLink("/taxonomy", "Taxonomy")}
          {navLink("/entries", "Browse")}
          {navLink("/verify", "Verify")}
          {navLink("/stream", "Stream")}
          {user ? (
            <>
              {navLink("/contribute", "Contribute")}
              {navLink("/dashboard", user.displayName)}
              {user.role === "ADMIN" && navLink("/dashboard/admin", "Admin")}
              <button
                onClick={handleLogout}
                style={{ background: "none", border: "none", cursor: "pointer", fontSize: "0.78rem", letterSpacing: "0.1em", textTransform: "uppercase", color: "var(--text-muted)", padding: 0 }}
              >
                Out
              </button>
            </>
          ) : (
            <>
              <Link href="/auth/login" style={{ fontSize: "0.78rem", letterSpacing: "0.1em", textTransform: "uppercase", color: "var(--text-muted)", textDecoration: "none" }}>
                Existing Account
              </Link>
            </>
          )}
        </nav>
      </div>
    </header>
  )
}
