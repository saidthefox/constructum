import { NextRequest, NextResponse } from "next/server"
import { getContributor } from "@/lib/auth"
import { sweepStrandedSettlements } from "@/lib/sweep"

/**
 * POST /api/admin/sweep-settlements { dryRun?: boolean }
 *
 * Recovery sweep for stranded settlements: markets left OPEN behind an already-claimed ruling
 * (crash or failed fire-and-forget), coin stakes the old void/cascade paths never refunded, and
 * coalitions past their TTL. Neutral only — refunds and voids, never picks winners; A5 attestation
 * pools on live confirmed acts are untouched (see lib/sweep.ts for the full contract).
 *
 * Historical read-only instrument. In the log era a direct neutralization would change the
 * projection behind the record's back; any repair must be an accepted event and projector pass.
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
      error: "retired — direct settlement sweeps would mutate the read model behind the record; report-only",
    }, { status: 410 })
  }
  const report = await sweepStrandedSettlements()
  return NextResponse.json(report)
}
