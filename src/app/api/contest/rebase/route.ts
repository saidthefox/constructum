import { NextRequest, NextResponse } from "next/server"
import { commandId } from "@/command/http-idempotency"
import { submitCommand } from "@/command/door"
import { getContributor } from "@/lib/auth"
import { LIMITS, firstTooLong } from "@/lib/limits"
import { prisma } from "@/lib/prisma"
import { validateReplacementSpec } from "@/lib/replace"
import { commandState, shadowActorFp } from "@/lib/recordRuntime"
import { staleDefinitionTarget } from "@/lib/challengeStaleness"
import { replaceSuccessorTrailerRefusal } from "@/lib/trailerGuard"

/** Reframe a stale definition replacement onto the entry's current accepted definition. */
export async function POST(request: NextRequest) {
  const contributor = await getContributor(request)
  if (!contributor) return NextResponse.json({ error: "Authentication required" }, { status: 401 })
  const body = await request.json()
  const challengeId = String(body.challengeId ?? "")
  const reasoning = typeof body.reasoning === "string" ? body.reasoning.trim() : ""
  if (!challengeId || !reasoning) return NextResponse.json({ error: "challengeId and reasoning are required" }, { status: 400 })
  const tooBig = firstTooLong([["reasoning", reasoning, LIMITS.REASONING]])
  if (tooBig) return NextResponse.json({ error: tooBig }, { status: 400 })
  const specErr = validateReplacementSpec("DEFINITION", body.replacementSpec)
  if (specErr) return NextResponse.json({ error: specErr }, { status: 400 })

  const challenge = await prisma.challenge.findUnique({ where: { id: challengeId } })
  if (!challenge || challenge.status !== "PENDING") return NextResponse.json({ error: "pending challenge not found" }, { status: 404 })
  const state = commandState()
  if (!state) return NextResponse.json({ error: "canonical fold state is unavailable", source: "canonical-fold" }, { status: 503 })
  const foldedChallenge = state.challenges[challengeId]
  if (!foldedChallenge || foldedChallenge.status !== "PENDING") {
    return NextResponse.json({ error: "pending challenge not found in canonical fold", source: "canonical-fold", recordSeq: state.seq }, { status: 404 })
  }
  if (challenge.targetType !== foldedChallenge.targetType || challenge.targetId !== foldedChallenge.targetId || challenge.mode !== foldedChallenge.mode) {
    return NextResponse.json({ error: "challenge projection disagrees with canonical fold", source: "canonical-fold", recordSeq: state.seq }, { status: 503 })
  }
  if (challenge.targetType !== "DEFINITION" || challenge.mode !== "REPLACE") {
    return NextResponse.json({ error: "only a pending definition replacement can be rebased" }, { status: 409 })
  }
  const targetId = staleDefinitionTarget(foldedChallenge, state)
  if (!targetId) return NextResponse.json({ error: "challenge is not stale" }, { status: 409 })
  const actorFp = await shadowActorFp(contributor)
  if (!actorFp) return NextResponse.json({ error: "no chain identity" }, { status: 403 })
  // Law 6 for the new successor definition, decided in linear time before the command is built:
  // the door's refusal in its own words, or the guard's (lib/trailerGuard.ts).
  const trailer = replaceSuccessorTrailerRefusal(state, "DEFINITION", body.replacementSpec)
  if (trailer) return NextResponse.json({ error: trailer.error }, { status: trailer.source === "door" ? 409 : 400 })
  const defect = String(body.defect ?? challenge.challengeType).toUpperCase()
  const r = await submitCommand("CONTEST_REBASED", actorFp, {
    challengeId, targetId, defect, reasoning, replacementSpec: body.replacementSpec,
  }, commandId(request))
  if (!r.accepted) return NextResponse.json({ error: r.reason }, { status: 409 })
  return NextResponse.json({ challengeId, targetId, notes: r.notes })
}
