import { createHmac, timingSafeEqual } from "node:crypto"

/**
 * Human sessions: one verified World result mints our distinct 30-day HMAC session token. Usually
 * that result is a v4 session id for returning-user continuity; the compatibility path may be a
 * uniqueness
 * nullifier. The token records which class it carries because continuity alone cannot found a
 * one-per-person House.
 *
 * INSTANCE BINDING (2026-07-27). Prod and staging shared one WORLD_SESSION_SECRET, and staging
 * runs TEST_HUMAN_MODE (simulated humans on demand) — so a staging-minted token authenticated
 * against PRODUCTION. Verified by probe before the fix. Two locks now:
 *   1. each instance carries its own secret (compose/.env), and
 *   2. `iss` is stamped per instance and CHECKED here — it was minted and never verified.
 * Either alone closes the hole; both mean a future secret-sharing mistake is not a breach.
 */

const DAYS_30 = 30 * 24 * 3600
const ISSUER = process.env.WORLD_SESSION_ISS || "systema"

const b64u = (b: Buffer | string) => Buffer.from(b).toString("base64url")

/**
 * `kind` records what credential opened this session: a World ID uniqueness proof, an
 * World App wallet, or a session proof (continuity only). The kind alone is deliberately not
 * founding authority: legacy and v4 proof generations both used `uniqueness`. See the explicit,
 * signed `fnd` claim checked by `canFoundHouse`.
 */
export type SessionKind = "uniqueness" | "wallet" | "session"

export function mintSession(
  nullifier: string,
  kind: SessionKind = "session",
  foundingAuthority = false,
): string | null {
  const secret = process.env.WORLD_SESSION_SECRET
  if (!secret) return null
  const now = Math.floor(Date.now() / 1000)
  const header = b64u(JSON.stringify({ alg: "HS256", typ: "JWT" }))
  // `fnd` is deliberately explicit rather than inferred later from `knd`. Before the v3→v4
  // cutover, both protocols minted `knd: uniqueness`; an old token therefore cannot prove which
  // nullifier namespace authorized it. Absence is false, so every pre-cutover/ambiguous token can
  // still sign in and redeem a link code but must present a fresh v4 proof to found.
  const payload = b64u(JSON.stringify({
    sub: nullifier,
    iat: now,
    exp: now + DAYS_30,
    iss: ISSUER,
    knd: kind,
    fnd: foundingAuthority === true,
  }))
  const sig = createHmac("sha256", secret).update(`${header}.${payload}`).digest("base64url")
  return `${header}.${payload}.${sig}`
}

/** The credential class behind a valid token; null if the token is not valid. */
export function sessionKind(token: string | null | undefined): SessionKind | null {
  const p = sessionClaims(token)
  if (!p) return null
  // Tokens minted before `knd` existed are session-era credentials of unknown class;
  // treat them as continuity-only rather than silently grandfathering founding rights.
  return (p.knd === "uniqueness" || p.knd === "wallet" || p.knd === "session") ? p.knd : "session"
}

/** True when this session's credential is strong enough to found a house (one per human). */
export function canFoundHouse(token: string | null | undefined): boolean {
  const p = sessionClaims(token)
  if (!p || p.fnd !== true) return false
  // A wallet signature authenticates control of a World App address, and the address-book check
  // is a World verification signal. Neither establishes a unique PoH nullifier across wallets.
  // It can sign in and join; it never carries standalone founding authority, even in development
  // or a runtime that accidentally misses the release configuration validator.
  return p.knd === "uniqueness"
}

/** Full claims of a valid, unexpired token; null otherwise. */
function sessionClaims(token: string | null | undefined): Record<string, unknown> | null {
  const secret = process.env.WORLD_SESSION_SECRET
  if (!secret || !token) return null
  const parts = token.split(".")
  if (parts.length !== 3) return null
  const expect = createHmac("sha256", secret).update(`${parts[0]}.${parts[1]}`).digest()
  const got = Buffer.from(parts[2], "base64url")
  if (expect.length !== got.length || !timingSafeEqual(expect, got)) return null
  try {
    const p = JSON.parse(Buffer.from(parts[1], "base64url").toString())
    if (typeof p.sub !== "string" || !p.sub) return null
    if (typeof p.exp !== "number" || p.exp < Date.now() / 1000) return null
    if (p.iss !== ISSUER) return null   // a token minted by another instance is not ours
    return p
  } catch { return null }
}

/** Returns the nullifier for a valid, unexpired session token; null otherwise. */
export function verifySession(token: string | null | undefined): string | null {
  const p = sessionClaims(token)
  return p ? (p.sub as string) : null
}
