import { NextRequest, NextResponse } from "next/server"
import { getContributor } from "@/lib/auth"

/**
 * The expensive fold/diff is a sealed host job with a read-only database credential and a report
 * directory that the application cannot write or read. The former cached route read reports from
 * beside the canonical log, forcing an unsafe shared-write boundary. Keep this authenticated
 * tombstone so old admin clients cannot resurrect request-path replay or mistake stale evidence
 * for a fresh release gate.
 */
async function adminRejection(request: NextRequest): Promise<NextResponse | null> {
  const contributor = await getContributor(request)
  if (!contributor) return NextResponse.json({ error: "Authentication required" }, { status: 401 })
  if (contributor.type !== "user" || contributor.role !== "ADMIN") {
    return NextResponse.json({ error: "Admin role required" }, { status: 403 })
  }
  return null
}

async function latest(request: NextRequest) {
  const rejection = await adminRejection(request)
  if (rejection) return rejection
  return NextResponse.json({
    error: "shadow-diff reports are operator evidence outside the application trust boundary",
    proof: "inspect the externally monitored shadow-diff and replay receipts for this release",
  }, { status: 410 })
}

export const GET = latest

/** POST used to execute the expensive proof in this web process. Refuse that old contract. */
export async function POST(request: NextRequest) {
  const rejection = await adminRejection(request)
  if (rejection) return rejection
  return NextResponse.json({
    error: "shadow-diff execution and evidence moved outside the web process",
    proof: "use the sealed operator job and its monitored status receipt",
  }, { status: 410 })
}
