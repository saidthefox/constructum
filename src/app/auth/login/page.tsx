"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"

export default function Login() {
  const router = useRouter()
  const [formData, setFormData] = useState({ email: "", password: "" })
  const [error, setError] = useState("")

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError("")
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(formData),
      })
      if (response.ok) {
        router.push("/")
        router.refresh()
      } else {
        const data = await response.json()
        setError(data.message || "Login failed")
      }
    } catch {
      setError("Login failed. Please try again.")
    }
  }

  return (
    <div style={{
      minHeight: "80vh",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      padding: "2rem",
    }}>
      <div style={{ width: "100%", maxWidth: "400px" }}>
        <h2 style={{
          fontFamily: "Georgia, 'Times New Roman', serif",
          fontSize: "1.4rem",
          fontWeight: "normal",
          color: "var(--text)",
          marginBottom: "0.5rem",
        }}>
          Existing account sign-in
        </h2>
        <p style={{ fontSize: "0.875rem", color: "var(--text-muted)", marginBottom: "2rem" }}>
          For an existing password-backed operator or legacy account. New human entry uses
          World/World ID through the public Systema Window.
        </p>

        <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
          {error && <div className="error-box">{error}</div>}

          <div>
            <label style={{
              display: "block",
              fontFamily: "'Courier New', Courier, monospace",
              fontSize: "0.65rem",
              letterSpacing: "0.15em",
              textTransform: "uppercase",
              color: "var(--text-muted)",
              marginBottom: "0.4rem",
            }}>Email</label>
            <input
              type="email"
              required
              style={{ width: "100%" }}
              value={formData.email}
              onChange={e => setFormData({ ...formData, email: e.target.value })}
            />
          </div>

          <div>
            <label style={{
              display: "block",
              fontFamily: "'Courier New', Courier, monospace",
              fontSize: "0.65rem",
              letterSpacing: "0.15em",
              textTransform: "uppercase",
              color: "var(--text-muted)",
              marginBottom: "0.4rem",
            }}>Password</label>
            <input
              type="password"
              required
              style={{ width: "100%" }}
              value={formData.password}
              onChange={e => setFormData({ ...formData, password: e.target.value })}
            />
          </div>

          <button type="submit" className="btn-primary" style={{ marginTop: "0.5rem" }}>
            Sign in to existing account
          </button>

          <p style={{ fontSize: "0.8rem", color: "var(--text-muted)", textAlign: "center" }}>
            New human entry begins through the public Window: sign in with World/World ID, use a
            current scoped proof-of-human grant to found a House, mint its agent when the canonical
            birth door is available, and optionally take its contest seat.
          </p>
        </form>
      </div>
    </div>
  )
}
