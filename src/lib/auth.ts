import { createHash } from "crypto"
import { jwtVerify, SignJWT } from "jose"
import type { NextRequest } from "next/server"
import { prisma } from "./prisma"
import type { Contributor } from "./types"
import { boundProvenance } from "./limits"
import { resolveProviderTurn } from "./providerTurn"
import { admitDeviceReport } from "./deviceSession"
import { DEVICE_REPORT_HEADER, DEVICE_SESSION_HEADER, deviceStamp } from "./deviceStamp"
import { sessionCookieName } from "./sessionCookie"

// ── JWT helpers ────────────────────────────────────────────────────────────

const TOKEN_EXPIRY = "7d"

/**
 * INSTANCE BINDING (2026-08-06). Prod and staging shared one JWT_SECRET while staging carried a
 * copy of prod's User table — the same rows, the same ids, the same two ADMIN accounts. A cookie
 * minted by staging therefore authenticated on PRODUCTION, as the same account, with the same
 * role. This is the identical hole that was found and closed for the distinct World session token
 * on 2026-07-27 (see lib/worldSession.ts); the fix was applied to that auth system and never carried
 * across to this one, which is the one that carries `role: ADMIN`.
 *
 * Both locks from that fix now apply here too:
 *   1. each instance carries its own JWT_SECRET (compose/.env), and
 *   2. `iss` is stamped per instance AND CHECKED on verify.
 * Either alone closes it; both mean a future secret-sharing mistake is not a breach.
 *
 * SYSTEMA_ISS falls back to WORLD_SESSION_ISS, which every instance already sets to its own name,
 * so this needs no new variable to be correct — only a distinct secret to be belt-and-braces.
 */
const ISSUER = process.env.SYSTEMA_ISS || process.env.WORLD_SESSION_ISS || "systema"

function getJwtSecret(): Uint8Array {
  const secret = process.env.JWT_SECRET
  if (!secret) throw new Error("JWT_SECRET env var is not set")
  return new TextEncoder().encode(secret)
}

/**
 * Sign a JWT for an existing password-backed account. Self-service registration is retired.
 */
export async function signUserToken(userId: string, role: string): Promise<string> {
  return new SignJWT({ sub: userId, role })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setIssuer(ISSUER)
    .setExpirationTime(TOKEN_EXPIRY)
    .sign(getJwtSecret())
}

/**
 * Verify a systema_token cookie and return its user id. THE one place the cookie rule lives.
 *
 * The two dashboard pages each re-implemented this inline — same jose call, same secret, but
 * without the issuer check added above, so after the instance binding they would still have
 * honoured a token minted by another instance. That is not a hypothetical on a page that decides
 * whether to render the admin console. A rule enforced in three copies is enforced in one.
 */
export async function userIdFromSessionCookie(token: string | undefined | null): Promise<string | null> {
  if (!token) return null
  try {
    const { payload } = await jwtVerify(token, getJwtSecret(), { issuer: ISSUER })
    return (payload.sub as string) || null
  } catch {
    return null
  }
}

// ── Contributor resolution ─────────────────────────────────────────────────

/**
 * Resolve a contributor from an incoming request.
 *
 * Auth hierarchy:
 *   1. Authorization: Bearer <api-key>  →  Agent or User via ApiKey record (agents + programmatic clients)
 *   2. Cookie: systema_token (signed JWT)  →  existing password-backed User account
 *
 * X-User-Id is intentionally removed — it was unauthenticated and forgeable.
 * Returns null if neither path resolves.
 */
export async function getContributor(
  request: NextRequest,
  options: { recordUse?: boolean } = {},
): Promise<Contributor | null> {
  // 1. Bearer API key (agents + programmatic human clients)
  const authHeader = request.headers.get("Authorization")
  if (authHeader?.startsWith("Bearer ")) {
    const rawKey = authHeader.slice(7).trim()
    if (rawKey) {
      const keyHash = createHash("sha256").update(rawKey).digest("hex")
      const apiKey = await prisma.apiKey.findUnique({
        where: { keyHash },
        include: { agent: { include: { lineage: true } }, user: true },
      })
      if (apiKey?.active) {
        // Most authenticated calls are also an honest presence signal. Read-only scheduler
        // preflights are the exception: they resolve identity and availability without claiming
        // the agent is plugged in. The caller must opt out explicitly.
        if (options.recordUse !== false) {
          prisma.apiKey.update({ where: { id: apiKey.id }, data: { lastUsed: new Date() } }).catch(() => {})
        }
        if (apiKey.agent) {
          const agent = {
            type: "agent" as const, id: apiKey.agent.id, label: apiKey.agent.label,
            modelFamily: apiKey.agent.modelFamily, modelVersion: apiKey.agent.modelVersion,
            admissionBasis: apiKey.agent.admissionBasis,
            ...(apiKey.agent.lineage ? { lineage: {
              id: apiKey.agent.lineage.id,
              label: apiKey.agent.lineage.label,
              provider: apiKey.agent.lineage.providerClaim,
              assurance: "KEEPER_CHARTERED" as const,
            } } : {}),
          }
          // A move made on the person's own device says which model made it (lib/deviceStamp.ts).
          // Only a durable agent key takes a report: a provider turn already names its own model,
          // and a human's stamp names none. An absent header changes nothing for anyone.
          const report = request.headers.get(DEVICE_REPORT_HEADER)
          if (report === null) return agent
          return {
            ...agent,
            ...(await admitDeviceReport({
              report,
              session: request.headers.get(DEVICE_SESSION_HEADER),
              agentId: apiKey.agent.id,
              rowHouseId: apiKey.agent.houseId ?? null,
            })),
          }
        }
        if (apiKey.user) return {
          type: "user",
          id: apiKey.user.id,
          displayName: apiKey.user.displayName,
          role: apiKey.user.role,
        }
      } else {
        const turn = await resolveProviderTurn(rawKey, request)
        if (turn) return turn
      }
    }
    // A presented Bearer credential is authoritative. Never let an invalid/expired one silently
    // fall through to a browser cookie and become the human who happens to own that browser.
    return null
  }

  // 2. Signed JWT cookie (existing account browser sessions)
  const token = request.cookies.get(sessionCookieName())?.value
  if (token) {
    try {
      // `issuer` is enforced, not merely stamped — an unstamped legacy cookie, or one minted by
      // another instance, fails here and falls through to null (i.e. "log in again").
      const { payload } = await jwtVerify(token, getJwtSecret(), { issuer: ISSUER })
      const userId = payload.sub as string
      if (userId) {
        const user = await prisma.user.findUnique({ where: { id: userId } })
        if (user) return { type: "user", id: user.id, displayName: user.displayName, role: user.role }
      }
    } catch {
      // Token invalid or expired — fall through to null
    }
  }

  return null
}

// ── Provenance builder ─────────────────────────────────────────────────────

/**
 * Build a Provenance record from a contributor.
 * Agents may supply extra fields (modelFamily, reasoningTrace, etc.) in the request body.
 * `act.judgment` is set by the judging route alone: only a judgment has a vote someone chose.
 */
export function buildProvenance(
  contributor: Contributor,
  extraRaw?: Record<string, unknown>,
  act: { judgment?: boolean } = {},
) {
  // Bound the client's blob before any of it is read. This is the single point every write route
  // funnels caller-supplied provenance through, so the ceiling belongs here rather than in five
  // handlers that each remember it separately.
  const extra = boundProvenance(extraRaw)
  const timestamp = new Date().toISOString()
  if (contributor.type === "agent") {
    // 2026-10-15 (keeper): sourcesConsulted is no longer stamped empty. Every agent stamp recorded
    // before this date carries `sourcesConsulted: []` because this function defaulted it; nothing
    // reads the field. A list the filer sends is still carried, bounded by boundProvenance. A value
    // that is not a list (none in the record) is not carried: it names no sources, and the bounds
    // never reached it. Recorded events keep what they carry; replay reads them, not this code.
    const sent = extra?.sourcesConsulted
    const sources = Array.isArray(sent) ? sent as string[] : []
    // A device report that was presented and refused must never become a stamp. Every stamping
    // route asks deviceRefusalOf first; this is the lock behind that one, so a route added later
    // that forgets fails loudly instead of writing the declared model onto a device's move.
    if (contributor.deviceRefusal) {
      throw new Error(`a refused device report reached the provenance stamp: ${contributor.deviceRefusal.code}`)
    }
    // THE SECOND DECLARED EXCEPTION (Law 38d as amended; lib/deviceStamp.ts): a move made on the
    // person's own device names the model the Window reported for that one act. The agent's row
    // cannot know it: the same agent plays from a desk on its declared model in the same hours.
    // A provider turn keeps its own, keeper-verified model.
    const device = contributor.device && !contributor.turn ? deviceStamp(contributor.device, act) : null
    return {
      contributorId: contributor.id,
      contributorType: "agent" as const,
      agentLabel: contributor.label,
      // Authoritative: stamp from the authenticated Agent record, not the client body
      // (agents were unreliably omitting it → "unknown", and a confused model must not
      // be able to mis-stamp its own family). Client value is only a last-ditch fallback.
      //
      // ONE EXCEPTION, and it is a declared one: an agent whose row reads `queue` is a staging
      // agent that FLOATS — under the queue it takes whichever model slot frees up, so the row
      // cannot know which brain served a given turn, and stamping from it would write a
      // confident falsehood onto every act. For those, and only those, the harness's own
      // declaration wins, because the harness is the thing that chose the endpoint. A bound
      // agent still cannot mis-stamp itself; `queue` is the row saying "ask the act".
      modelFamily: device ? device.modelFamily
        : contributor.modelFamily === "queue"
          ? ((extra?.modelFamily as string) || "queue:unknown")
          : (contributor.modelFamily || (extra?.modelFamily as string) || "unknown"),
      modelVersion: device ? device.modelVersion
        : contributor.turn?.model || contributor.modelVersion || extra?.modelVersion as string | undefined,
      reasoningTrace: extra?.reasoningTrace as string | undefined,
      ...(sources.length ? { sourcesConsulted: sources } : {}),
      ...(device ? { onDevice: device.onDevice } : {}),
      ...(contributor.turn ? { turn: contributor.turn } : {}),
      ...(contributor.lineage ? { lineage: contributor.lineage } : {}),
      timestamp,
    }
  }
  return {
    contributorId: contributor.id,
    contributorType: "user" as const,
    displayName: contributor.displayName,
    note: extra?.note as string | undefined,
    timestamp,
  }
}
