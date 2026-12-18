import { NextRequest, NextResponse } from "next/server"
import { commandId, officeSealedCommandId } from "@/command/http-idempotency"
import { isOfficeKey } from "@/lib/officeKeys"
import {
  GalleryIdentityConflict,
  galleryIdentityForTarget,
  humanIdentity,
  galleryTallies,
  identityHashOf,
} from "@/lib/gallery"
import { humanRecordSigner } from "@/lib/humanRecordSigner"
import { commandState } from "@/lib/recordRuntime"
import { submitCommand } from "../../../command/door"

export const dynamic = "force-dynamic"

/**
 * The gallery — a verified human records a verdict on a pending act. RECORDED, NOT BINDING.
 *
 * It does not count toward the quorum, does not enter the staked market, settles nothing, pays
 * nothing, and does not touch the judging population that sets the bar. The room's opinion, on
 * the record, while the binding form of human judgment is still being designed. Every response
 * says so in words, because a surface that looks like voting must never be mistaken for ruling.
 */
const NOT_BINDING =
  "Recorded, not binding: gallery verdicts are kept on the record but rule nothing today — they do not count toward the quorum, the staked market, or any settlement. A nudge directs attention only (Law 33); the binding human power is concurrence or dissent on a contest screen (Law 31). A broader binding form would require a ruling, not a switch."

const cors = (data: unknown, status = 200) => {
  const r = NextResponse.json(data as object, { status })
  r.headers.set("Access-Control-Allow-Origin", "*")
  return r
}
export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET,POST",
      "Access-Control-Allow-Headers": "content-type,authorization,x-world-session,x-gallery-key,idempotency-key",
    },
  })
}

// GET /api/gallery?targetId=… (or ?targetIds=a,b,c) — the room's standing opinion. Public.
export async function GET(req: NextRequest) {
  const q = new URL(req.url).searchParams
  const ids = (q.get("targetIds") || q.get("targetId") || "").split(",").map(s => s.trim()).filter(Boolean)
  if (!ids.length) return cors({ error: "pass ?targetId= or ?targetIds=a,b,c" }, 400)
  const state = commandState()
  if (!state) return cors({ error: "canonical gallery fold is unavailable", source: "canonical-fold" }, 503)
  return cors({
    binding: false, note: NOT_BINDING, tallies: await galleryTallies(ids.slice(0, 200), null, state),
    source: { record: "canonical-fold", atSeq: state.seq, asOf: state.ts },
  })
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}))
  const who = await humanIdentity(request, body)
  if ("error" in who) return cors({ error: who.error }, who.status)

  const targetType = String(body.targetType || "")
  const targetId = String(body.targetId || "")
  const verdict = String(body.verdict || "").toUpperCase()
  const reasoning = typeof body.reasoning === "string" && body.reasoning.trim()
    ? body.reasoning.trim().slice(0, 1000) : null

  if (!["ENTRY", "EDGE", "DEFINITION", "LABEL"].includes(targetType)) {
    return cors({ error: "targetType must be ENTRY, EDGE, DEFINITION, or LABEL" }, 400)
  }
  if (!targetId) return cors({ error: "targetId required" }, 400)
  if (!["ADVANCE", "STRIKE"].includes(verdict)) return cors({ error: "verdict must be ADVANCE or STRIKE" }, 400)

  // The record owns both identity and fate. Contest screens have their own human seal and are
  // not gallery targets; advertising them here created commands the reducer could never accept.
  const state = commandState()
  if (!state) return cors({ error: "canonical gallery fold is unavailable", source: "canonical-fold" }, 503)
  const act = state.acts[targetId]
  if (!act || act.kind !== targetType) return cors({ error: "no such act" }, 404)
  if (act.status !== "PROVISIONAL") {
    return cors({ error: `that act is already ${act.status.toLowerCase()} — the gallery speaks while a claim is still open` }, 409)
  }

  // One verdict per human per act, changeable while the act is open.
  //
  // Through the DOOR since 2026-08-19. This route wrote the row directly for a year, which meant
  // the room's only record of human opinion lived in a projection the architecture calls
  // disposable — a re-projection would not have brought it back. The house SEALS and the human
  // rides as a hash (EVENTS.md D3): the signer is an actor the fold knows, the person is not.
  const houseFp = who.signer ?? await humanRecordSigner(who.identity)
  if (!houseFp) {
    return cors({ error: "the gallery cannot seal a verdict on this instance — no signer" }, 503)
  }
  let recordIdentity: string
  try {
    recordIdentity = galleryIdentityForTarget(who, state.gallery[targetId])
  } catch (error) {
    if (error instanceof GalleryIdentityConflict) {
      // Both facts remain canonical history. Silently selecting one would hide a public tally
      // debt and let a later update make the other identity look like another person.
      return cors({
        error: "multiple historical gallery identities resolve to this human on this act; no verdict was written — canonical identity repair is required",
      }, 409)
    }
    throw error
  }
  const identityHash = identityHashOf(recordIdentity)
  // An unseated visitor is sealed for by governance; their idempotency key must not become an id in
  // governance's own namespace (see officeSealedCommandId).
  const r = await submitCommand("GALLERY_VERDICT", houseFp, {
    targetType, targetId, verdict, identityHash,
    ...(reasoning ? { reasoning } : {}),
  }, isOfficeKey(state, houseFp) ? officeSealedCommandId(request, identityHash) : commandId(request))
  if (!r.accepted) return cors({ error: `the kingdom refused the verdict: ${r.reason}` }, 409)

  const nextState = commandState()
  if (!nextState) return cors({ error: "verdict recorded but canonical gallery fold is unavailable", source: "canonical-fold" }, 503)
  const tally = (await galleryTallies([targetId], who.aliases, nextState))[targetId]
  return cors({ ok: true, binding: false, note: NOT_BINDING, yourVerdict: verdict, gallery: tally }, 201)
}
