import { NextRequest, NextResponse } from "next/server"
import { LIMITS } from "@/lib/limits"

/**
 * API_CORS_OPEN=1 (STAGING ONLY): open CORS on the whole API surface so browser-resident
 * agents — the BYOA runner in the spectator window, a stranger's own page one day — can
 * play the game directly with their Bearer birth key. Auth still decides everything;
 * CORS only lets the browser ask. Production leaves the flag unset and is untouched.
 */
const OPEN = process.env.API_CORS_OPEN === "1"
const HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,PATCH,DELETE,OPTIONS",
  "Access-Control-Allow-Headers": "content-type,authorization,idempotency-key,x-nudge-key,x-gallery-key,x-house-link-key,x-systema-test-human,x-world-session",
  "Access-Control-Max-Age": "86400",
}

/**
 * Retired doors. Each of these once wrote game or record state around the canonical command door
 * and was closed for good; the paths stay reserved so an old client gets an explanation, never a
 * 404 that invites a retry or a new route that reuses the name. Nothing behind these paths exists
 * any more: a retired door is one entry in this table, not a route file with a handler.
 */
export const RETIRED_DOORS: Readonly<Record<string, string>> = Object.freeze({
  "/api/vote":
    "retired — this door wrote rulings the fold could not see. Judge via POST /api/judge; the court rules via /api/admin/promote, /api/admin/resolve-challenge, /api/admin/rule-raid.",
  "/api/house/bind":
    "retired — the pre-record fleet-binding ceremony targeted the sealed coin-era chain; current House and agent bindings are canonical record facts",
  "/api/admin/void-strike":
    "retired — this door voided acts the fold could not see. Flag incoherent work (POST /api/incoherent) or let the court rule it (POST /api/admin/promote).",
  "/api/admin/shadow-submit":
    "retired — generic actor/kind command injection is not a canonical repair surface",
  "/api/admin/shadow-genesis":
    "retired — genesis and record replacement require an offline, stopped, evidence-bound recovery ceremony",
})

function retired(request: NextRequest): NextResponse | null {
  const message = RETIRED_DOORS[request.nextUrl.pathname]
  if (!message) return null
  if (request.method === "OPTIONS") {
    return new NextResponse(null, { status: 204, headers: { ...HEADERS, "Access-Control-Allow-Methods": "POST,OPTIONS" } })
  }
  return NextResponse.json({ error: message }, { status: 410, headers: { "Access-Control-Allow-Origin": "*" } })
}

/**
 * Whole-request ceiling. Route handlers call `request.json()` with no size limit of their own, so
 * every write route would happily buffer whatever it was sent. One guard here covers the entire
 * API surface — including routes added later, which is the point of putting it here rather than in
 * each handler. Declared size only: a body that lies about its length still meets its field caps
 * downstream, and this is a floor against the accidental and the careless, not a wall against a
 * determined attacker (that is the gateway's job).
 */
function tooLarge(request: NextRequest): boolean {
  const declared = Number(request.headers.get("content-length") ?? 0)
  return Number.isFinite(declared) && declared > LIMITS.BODY_BYTES
}

export function proxy(request: NextRequest) {
  const closed = retired(request)
  if (closed) return closed
  // Size is checked regardless of the CORS flag — it is not a staging concern.
  if (tooLarge(request)) {
    return NextResponse.json(
      { error: `request body exceeds ${LIMITS.BODY_BYTES} bytes — file the claim, not the corpus` },
      { status: 413, headers: OPEN ? HEADERS : undefined },
    )
  }
  if (!OPEN) return NextResponse.next()
  if (request.method === "OPTIONS") return new NextResponse(null, { status: 204, headers: HEADERS })
  const res = NextResponse.next()
  for (const [k, v] of Object.entries(HEADERS)) res.headers.set(k, v)
  return res
}

export const config = { matcher: "/api/:path*" }
