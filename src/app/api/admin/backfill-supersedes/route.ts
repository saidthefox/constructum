import { NextRequest, NextResponse } from "next/server"
import { getContributor } from "@/lib/auth"
import { backfillSupersedes } from "@/lib/backfill"

/**
 * POST /api/admin/backfill-supersedes { dryRun?: boolean }
 *
 * Keeper's ruling 2026-08-14 — supersede backfill, option (b) plus the signpost: mine the
 * missing SUPERSEDE blocks for strikes datable inside the promise era (post-Amendment-5),
 * tagged STRUCK:BACKFILL so every block confesses its lateness; return the undatable/pre-A5
 * gap with its sha256, which the court anchors as the signpost. The gap is never filled —
 * "the absence is itself a relic."
 *
 * Historical read-only instrument. The one-time repair era is closed with the chain archive;
 * it may still describe the relic but can no longer append to it.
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
      error: "retired — the coin-era chain is sealed; the supersede backfill is report-only",
    }, { status: 410 })
  }
  try {
    return NextResponse.json(await backfillSupersedes())
  } catch (err) {
    return NextResponse.json({ error: String(err) }, { status: 502 })
  }
}
