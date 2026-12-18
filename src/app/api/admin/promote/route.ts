import { NextRequest, NextResponse } from "next/server"
import { commandId } from "@/command/http-idempotency"
import { getContributor } from "@/lib/auth"
import { courtFp } from "@/lib/recordRuntime"
import { submitCommand } from "../../../../command/door"

/**
 * Bootstrap admin-promote endpoint.
 *
 * CONTEXT: The vote quorum (≥3 total weight, 2/3 supermajority) cannot be reached
 * with a small contributor population. During the bootstrap period — before enough
 * contributors exist for the vote engine to be meaningful — an admin can directly
 * promote or reject any PROVISIONAL/PENDING item.
 *
 * CONTRIBUTION_THRESHOLD (env, default 5): once total active contributors exceeds
 * this value, normal voting is expected to take over. This endpoint remains available
 * to admins indefinitely for edge cases.
 *
 * POST /api/admin/promote
 * Body: { targetType, targetId, status: "ACCEPTED" | "REJECTED" | "PENDING", note? }
 * Requires: admin role (JWT cookie or Bearer API key linked to ADMIN user)
 */

const VALID_TARGET_TYPES = ["ENTRY", "DEFINITION", "EDGE"] // FACET deleted from the rulebook (keeper's A+A ruling, 2026-08-16) — 12 terminal rows remain as history
// Terminal only (2026-08-15, the parity batch). This door used to accept PENDING/PROVISIONAL
// too — a silent status write with no shadow emit, which un-ruled acts behind the fold's back.
// A ruling is a ruling: the court says ACCEPTED or REJECTED, once, and the fold hears it.
const VALID_STATUSES = ["ACCEPTED", "REJECTED"]

export async function POST(request: NextRequest) {
  const contributor = await getContributor(request)
  if (!contributor) return NextResponse.json({ error: "Authentication required" }, { status: 401 })
  if (contributor.type !== "user" || contributor.role !== "ADMIN") {
    return NextResponse.json({ error: "Admin role required" }, { status: 403 })
  }

  const body = await request.json()
  const { targetType, targetId, status } = body

  if (!VALID_TARGET_TYPES.includes(targetType)) {
    return NextResponse.json({ error: `targetType must be one of: ${VALID_TARGET_TYPES.join(", ")}` }, { status: 400 })
  }
  if (!targetId) return NextResponse.json({ error: "targetId is required" }, { status: 400 })
  if (!VALID_STATUSES.includes(status)) {
    return NextResponse.json({ error: `status must be one of: ${VALID_STATUSES.join(", ")}` }, { status: 400 })
  }

  const r = await submitCommand("COURT_RULING", courtFp(), { targetType, targetId, ruling: status, by: contributor.id }, commandId(request))
  if (!r.accepted) return NextResponse.json({ error: r.reason }, { status: 409 })
  return NextResponse.json({ updated: { targetType, targetId, status }, notes: r.notes })
}
