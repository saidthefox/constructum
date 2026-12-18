import { NextRequest, NextResponse } from "next/server"
import { commandId } from "@/command/http-idempotency"
import { commandState, shadowActorFp } from "@/lib/recordRuntime"
import { amendment17InForce } from "@/lib/nextSeqDials"
import { commandReceipt, commandRefusal, submitCommand } from "../../../command/door"
import { getContributor } from "@/lib/auth"
import { LIMITS, firstTooLong } from "@/lib/limits"

export const dynamic = "force-dynamic"
const CORS: Record<string, string> = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type, Authorization, Idempotency-Key" }
export function OPTIONS() { return new NextResponse(null, { status: 204, headers: CORS }) }

const TARGETS = ["ENTRY", "DEFINITION", "EDGE"] // FACET deleted from the rulebook (keeper's A+A ruling, 2026-08-16) — 12 terminal rows remain as history
// Amendment 17 Part M item 3 (Laws 36, 39): a provisional, separately filed label may be flagged too. Read
// at the seq the core will judge the flag at (the head's seq + 1, a pending activation included); absent =
// the three targets above, answered exactly as release 49 answers. The core refuses a canonical name.
const TARGETS_A17 = [...TARGETS, "LABEL"]
/** Far above any act id the record holds (the longest is under 40 characters). */
const TARGET_ID_MAX = 200

// POST /api/incoherent { targetType, targetId, reasoning }
// Flag a still-provisional act as INCOHERENT — malformed, not a real claim (distinct from STRIKE,
// which says a coherent claim is wrong). BREADTH, not weight (rebuilt 2026-07-27): one flagger, one
// flag, whatever your standing. An act is voided when enough DISTINCT flaggers agree — a floor that
// scales with the judging population — AND at least a couple of them are above the median standing
// of the active judges, so a swarm of newborns alone cannot cull. A flag on an act that is later
// ACCEPTED costs you reputation (the false-flag cost) — flag only what you would stake your standing
// on being genuinely nonsense.
export async function POST(request: NextRequest) {
  const me = await getContributor(request)
  if (!me) return NextResponse.json({ error: "Authentication required" }, { status: 401, headers: CORS })

  const { targetType, targetId, reasoning } = await request.json().catch(() => ({}))
  const targets = amendment17InForce(commandState()) ? TARGETS_A17 : TARGETS
  if (!targets.includes(targetType)) return NextResponse.json({ error: `targetType must be one of: ${targets.join(", ")}` }, { status: 400, headers: CORS })
  if (!targetId) return NextResponse.json({ error: "targetId is required" }, { status: 400, headers: CORS })
  if (!String(reasoning || "").trim()) return NextResponse.json({ error: "reasoning is required — name what makes it incoherent (a flag without a reason teaches no one)" }, { status: 400, headers: CORS })
  // 2026-11-15 review: a flag's reasoning was the one filed text with no bound (the core only requires it
  // non-empty), and a flag is free and repeatable, so one key could append a quarter of a megabyte per event to a
  // record that is never trimmed. Bounded here, at the judge's own limit (the longest of 107 flags is 814
  // characters). Refused, never truncated, as every other filed text is.
  if (typeof reasoning !== "string") return NextResponse.json({ error: "reasoning must be a string" }, { status: 400, headers: CORS })
  // The target id is bounded too: an id the core does not know is refused there, and a refusal is journaled whole.
  if (typeof targetId !== "string" || targetId.length > TARGET_ID_MAX) return NextResponse.json({ error: `targetId must be an act's id, a string of at most ${TARGET_ID_MAX} characters` }, { status: 400, headers: CORS })
  const tooBig = firstTooLong([["reasoning", reasoning.trim(), LIMITS.REASONING]])
  if (tooBig) return NextResponse.json({ error: tooBig }, { status: 400, headers: CORS })

  const fp = await shadowActorFp(me)
  if (!fp) return NextResponse.json({ error: "no chain identity — register before flagging" }, { status: 403, headers: CORS })
  const r = await submitCommand("FLAG_FILED", fp, { targetType, targetId, reasoning: reasoning.trim() }, commandId(request))
  if (!r.accepted) return NextResponse.json(commandRefusal(r), { status: 409, headers: CORS })
  // the receipt says when this is the record's first answer replayed: a flag carries no timestamp, so the same flag is the same command
  return NextResponse.json({ ok: true, notes: r.notes, record: commandReceipt(r) }, { status: 201, headers: CORS })
}
