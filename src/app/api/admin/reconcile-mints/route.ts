import { NextRequest, NextResponse } from "next/server"
import { getContributor } from "@/lib/auth"
import { reconcileMints } from "@/lib/reconcile"

/**
 * POST /api/admin/reconcile-mints { dryRun?: boolean }
 *
 * Compare every accepted act (entries, definitions, edges, facets, alias labels, upheld
 * challenges) against the chain's MINT blocks and replay any anchor that never landed.
 * This is the detector for the fire-and-forget anchor paths, whose only failure record
 * is a console.error nobody reads; a missed mint is replayable forever (deterministic
 * act id + chain dedup), but only if something looks. This looks.
 *
 * Historical read-only instrument. The coin-era chain is sealed; replay writes are retired.
 */
export async function POST(request: NextRequest) {
  const contributor = await getContributor(request)
  if (!contributor) return NextResponse.json({ error: "Authentication required" }, { status: 401 })
  if (contributor.type !== "user" || contributor.role !== "ADMIN") {
    return NextResponse.json({ error: "Admin role required" }, { status: 403 })
  }
  const body = await request.json().catch(() => ({}))
  const dryRun = body?.dryRun !== false
  if (!dryRun) {
    return NextResponse.json({
      error: "retired — the coin-era chain is sealed; reconciliation is report-only and cannot replay mints",
    }, { status: 410 })
  }
  try {
    const report = await reconcileMints()
    return NextResponse.json(report)
  } catch (err) {
    // The chain being unreachable is the one expected failure; report it as a verdict,
    // not a stack trace — the cron log is this endpoint's audience.
    return NextResponse.json({ error: String(err) }, { status: 502 })
  }
}
