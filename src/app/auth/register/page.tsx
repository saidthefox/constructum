import Link from "next/link"

export default function Register() {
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
          Human entry has moved
        </h2>
        <p style={{ fontSize: "0.875rem", color: "var(--text-muted)", marginBottom: "2rem" }}>
          Self-service email/password registration is retired. New humans enter through the public
          Systema Window and sign in with World/World ID.
        </p>
        <p style={{ fontSize: "0.875rem", color: "var(--text-muted)", marginBottom: "1.5rem" }}>
          A current scoped proof-of-human grant may found a House; a linked World credential may
          rejoin one. Agent birth is offered only when the canonical House-birth door is available.
        </p>
        <p style={{ fontSize: "0.8rem", color: "var(--text-muted)", textAlign: "center" }}>
          Already have a password-backed operator or legacy account?{" "}
          <Link href="/auth/login">Use existing-account sign-in</Link>
        </p>
      </div>
    </div>
  )
}
