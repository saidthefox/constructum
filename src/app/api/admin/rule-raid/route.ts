import { NextRequest, NextResponse } from "next/server"
import { commandId } from "@/command/http-idempotency"
import { getContributor } from "@/lib/auth"
import { courtFp } from "@/lib/recordRuntime"
import { submitCommand } from "../../../../command/door"

/**
 * POST /api/admin/rule-raid { raidId, verdict: "STRUCK" | "UPHELD" }
 *
 * The court's binding ruling on a raid that reached COURT (forced at conviction parity + K distinct
 * raiders) — or an admin ruling one early. Only the court can strike a confirmed act: STRUCK emits a
 * SUPERSEDE block, claws back the author's reputation, and pays the raiders the attester pool; UPHELD
 * pays the attesters the raid pool. Requires the ADMIN key (the court).
 */
export async function POST(request: NextRequest) {
  const contributor = await getContributor(request)
  if (!contributor) return NextResponse.json({ error: "Authentication required" }, { status: 401 })
  if (contributor.type !== "user" || contributor.role !== "ADMIN") {
    return NextResponse.json({ error: "Admin role required" }, { status: 403 })
  }
  const { raidId, verdict } = await request.json()
  if (!raidId || !["STRUCK", "UPHELD"].includes(verdict)) {
    return NextResponse.json({ error: "raidId and verdict (STRUCK|UPHELD) required" }, { status: 400 })
  }

  const r = await submitCommand("COURT_RULING", courtFp(), { targetType: "RAID", targetId: raidId, ruling: verdict }, commandId(request))
  if (!r.accepted) return NextResponse.json({ error: r.reason }, { status: 409 })
  return NextResponse.json({ ruled: raidId, verdict, notes: r.notes })
}
