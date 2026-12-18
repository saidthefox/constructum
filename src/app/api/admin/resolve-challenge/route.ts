import { NextRequest, NextResponse } from "next/server"
import { commandId } from "@/command/http-idempotency"
import { getContributor } from "@/lib/auth"
import { courtFp } from "@/lib/recordRuntime"
import { submitCommand } from "../../../../command/door"

/**
 * POST /api/admin/resolve-challenge
 * Body: { challengeId, status: "ACCEPTED" | "REJECTED", resolution? }
 * Requires: admin role.
 *
 * Closes the self-correction loop: resolution updates the challenger's discernment counters
 * (which drive vote weight and quota), and an upheld challenge mines a CHALLENGE_ACCEPTED block
 * signed by the challenger.
 *
 * Resolving a challenge does NOT automatically demote its target beyond what Amendment 5 says —
 * apply any further consequence explicitly via /api/admin/promote so the two acts stay separately
 * auditable in the stream.
 *
 * ── ONE IMPLEMENTATION (2026-08-07) ──────────────────────────────────────────────────────
 * This route used to carry its own copy of the ruling's effects — status flip, discernment
 * counters, contribution, chain anchor, strike — under a comment asking that it be kept in step
 * with lib/contest.ts. It was not in step: the two wrote their contribution rows differently, and
 * the quorum path's author spread was a no-op that recorded every screen-ruled contest with no
 * author at all. It calls the shared implementation now.
 *
 * It also claims the ruling before executing it, which it never did. `resolvedAt` is the mutex
 * (mirroring maybeRuleContest): a PENDING challenge always has it null, so stamping it is the
 * transition, and only the caller that actually flips a row proceeds to pay anyone. A REPLACE
 * whose successor cannot materialize releases the claim and leaves the contest PENDING for
 * another attempt, rather than half-executing.
 */
export async function POST(request: NextRequest) {
  const contributor = await getContributor(request)
  if (!contributor) return NextResponse.json({ error: "Authentication required" }, { status: 401 })
  if (contributor.type !== "user" || contributor.role !== "ADMIN") {
    return NextResponse.json({ error: "Admin role required" }, { status: 403 })
  }

  const { challengeId, status, resolution } = await request.json()
  if (!challengeId) return NextResponse.json({ error: "challengeId is required" }, { status: 400 })
  if (!["ACCEPTED", "REJECTED"].includes(status)) {
    return NextResponse.json({ error: "status must be ACCEPTED or REJECTED" }, { status: 400 })
  }

  const r = await submitCommand("COURT_RULING", courtFp(), {
    targetType: "CHALLENGE", targetId: challengeId, ruling: status,
    ...(typeof resolution === "string" && resolution.trim() ? { resolution: resolution.trim().slice(0, 4000) } : {}),
    by: contributor.id,
  }, commandId(request))
  if (!r.accepted) return NextResponse.json({ error: r.reason }, { status: 409 })
  return NextResponse.json({ resolved: challengeId, status, notes: r.notes })
}
