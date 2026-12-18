import { NextRequest, NextResponse } from "next/server"
import { commandId } from "@/command/http-idempotency"
import { getContributor } from "@/lib/auth"
import { validateReplacementSpec } from "@/lib/replace"
import { amendment16Version } from "@/core/dials"
import { contestOpenToAgents, shownDefinitionBody } from "@/lib/contest"
import { LIMITS, firstTooLong } from "@/lib/limits"
import { shadowActorFp } from "@/lib/recordRuntime"
import { commandReceipt, commandRefusal, foldState, submitCommand } from "../../../command/door"
import { contestReference } from "@/lib/contestResult"
import { TRAILER_FORMAL_MAX, replaceSuccessorTrailerRefusal } from "@/lib/trailerGuard"
import { amendment17InForce } from "@/lib/nextSeqDials"
import { correctionValueError } from "@/core/corrections"
import { CORRECT_NAMES_NO_DEFECT } from "@/core/ladder"

/**
 * Law 31 — the one door for contesting the confirmed record.
 *
 * POST /api/contest { targetType, targetId, defect, reasoning, mode?, replacementSpec?, coins? }
 *
 * The player never chooses challenge-vs-raid; the target's state routes the contest:
 *   - confirmed + UN-attested  → the challenge machinery (2-coin stake, Law 30 modes,
 *     screen ruled by quorum + human concurrence)
 *   - confirmed + attested     → the raid ladder (your coins vs the attester pool,
 *     conviction parity, the court strikes)
 *   - provisional              → 409: judge it instead.
 *
 * Amendment 17 Part O item 2 — mode CORRECT { targetType, targetId, part, value, reasoning } (or `correction: { part,
 * value }`): one part of one record corrected, nothing struck — an ENTRY's scope or referent, or the trailer field
 * or examples of a DEFINITION filed after activation. It names no defect (the part is the allegation), stakes the
 * 2-coin challenge burn and always takes the challenge screen, whatever the target's attestations. Read by the dial
 * at the next seq: with Amendment 17 not in force the mode is refused exactly as any unknown mode is today.
 */

const VALID_TARGET_TYPES = ["ENTRY", "DEFINITION", "EDGE", "LABEL"] // facets are court lenses, not claims
const VALID_DEFECTS = [
  "EQUIVOCATION",
  "MISCLASSIFICATION",
  "DEFINITION_FAILS_TO_CARVE",
  "PARAMETER_GAP",
  "SUPERSEDED_BY",
  "OUT_OF_SCOPE",
]

export async function POST(request: NextRequest) {
  const contributor = await getContributor(request)
  if (!contributor) return NextResponse.json({ error: "Authentication required" }, { status: 401 })
  const state = foldState()
  if (!state) return NextResponse.json({ error: "canonical fold state is unavailable; contesting is closed", source: "canonical-fold" }, { status: 503 })

  // The contest venue opens to the fleet only when the court flips CONTEST_AGENTS_OPEN — the
  // laws and agent briefs are reviewed first. Until then filing is human/court-only.
  if (contributor.type === "agent" && !contestOpenToAgents(state)) {
    return NextResponse.json({
      error: "the contest court is not yet open to agents — keep filing, defining, judging, and attesting; contesting opens after the rules review (Law 31)",
    }, { status: 403 })
  }

  const body = await request.json()
  const { targetType, targetId, reasoning, coins } = body
  // Amendment 16 Part E: once in force, a successor's name is stored composed (NFC), like any name
  const replacementSpec = amendment16Version(state.dials) >= 1 && body.replacementSpec && typeof body.replacementSpec === "object" &&
    typeof body.replacementSpec.canonicalName === "string"
    ? { ...body.replacementSpec, canonicalName: body.replacementSpec.canonicalName.normalize("NFC") }
    : body.replacementSpec
  const defect = String(body.defect ?? body.challengeType ?? "").toUpperCase()
  const mode = String(body.mode ?? "STRIKE").toUpperCase()
  // Amendment 17 Part O item 2: a correction, read by the one predicate (lib/nextSeqDials.ts amendment17InForce: the
  // ruleset the record selects carries the amendment, and its dial is in force at the next seq). Before it, or after a
  // DIAL_SET back, CORRECT meets the checks below as any unknown mode does today.
  const correcting = mode === "CORRECT" && amendment17InForce(state)

  if (!VALID_TARGET_TYPES.includes(targetType)) {
    return NextResponse.json({ error: `targetType must be one of: ${VALID_TARGET_TYPES.join(", ")}` }, { status: 400 })
  }
  if (correcting) return fileCorrection(request, contributor, body)
  if (!VALID_DEFECTS.includes(defect)) {
    return NextResponse.json({ error: `defect must be one of: ${VALID_DEFECTS.join(", ")}` }, { status: 400 })
  }
  if (!targetId) return NextResponse.json({ error: "targetId is required" }, { status: 400 })
  if (typeof reasoning !== "string" || !reasoning.trim()) {
    return NextResponse.json({ error: "reasoning is required" }, { status: 400 })
  }
  const tooBig = firstTooLong([["reasoning", reasoning, LIMITS.REASONING]])
  if (tooBig) return NextResponse.json({ error: tooBig }, { status: 400 })
  if (!["STRIKE", "REPLACE"].includes(mode)) {
    return NextResponse.json({ error: "mode must be STRIKE (remove the target) or REPLACE (seat a successor)" }, { status: 400 })
  }
  if (mode === "REPLACE") {
    const specErr = validateReplacementSpec(targetType, replacementSpec)
    if (specErr) return NextResponse.json({ error: specErr }, { status: 400 })
  }
  const actorFp = await shadowActorFp(contributor)
  if (!actorFp) return NextResponse.json({ error: "no chain identity — register before contesting" }, { status: 403 })
  if (mode === "REPLACE") {
    // Law 6 for the successor's definition, decided in linear time before the command is built:
    // the door's refusal in its own words, or the guard's (lib/trailerGuard.ts).
    const trailer = replaceSuccessorTrailerRefusal(state, targetType, replacementSpec)
    if (trailer) return NextResponse.json({ error: trailer.error }, { status: trailer.source === "door" ? 409 : 400 })
  }
  const coinsF = Number(coins)
  const r = await submitCommand("CONTEST_FILED", actorFp, {
    targetType, targetId, mode, defect, reasoning: reasoning.trim(),
    ...(Number.isFinite(coinsF) && coinsF > 0 ? { coinsBase: String(Math.round(coinsF * 100_000_000)) } : {}),
    ...(mode === "REPLACE" ? { replacementSpec } : {}),
  }, commandId(request))
  if (!r.accepted) return NextResponse.json(commandRefusal(r), { status: 409 })
  // v1 returns reducer notes such as `challenge opened <id>`. Protocol v2 deliberately returns
  // no reducer notes from the durable command door, so parsing notes alone produced a successful
  // 201 with NO contest id. Resolve the live screen from the post-command fold in either era; seq
  // remains a recovery handle if a future contest kind cannot be named by this adapter.
  const opened = ownContest(contestReference(foldState(), targetId, r.notes), r)
  return NextResponse.json({
    contest: {
      kind: opened?.kind ?? "CONTEST",
      ...(opened ? { id: opened.id } : {}),
      ...(r.seq !== undefined ? { seq: r.seq } : {}),
    },
    notes: r.notes,
    // 2026-11-15 review: a contest carries no timestamp, so the same contest sent again is the same command and the
    // writer replays its first answer, years later if need be. Without this receipt the reply to a replay was a 201
    // naming the old sequence and nothing said that no contest had been filed (Law 31e: a lapsed contest may be refiled).
    record: commandReceipt(r),
  }, { status: 201 })
}

/** On a replay the live screen on the target may be someone else's, filed after this caller's lapsed: name a contest
 *  only when it is the one the replayed command opened (a challenge's filing seq; the seq a raid's id ends with). */
function ownContest(opened: ReturnType<typeof contestReference>, r: { replayed?: boolean; seq?: number }) {
  if (!opened || !r.replayed) return opened
  const challenge = foldState()?.challenges?.[opened.id]
  return challenge?.filedSeq === r.seq || opened.id.endsWith(`:${r.seq}`) ? opened : null
}

/** POST /api/contest mode CORRECT (Amendment 17 Part O item 2): the shape checked here, the rest at the door. */
async function fileCorrection(request: NextRequest, contributor: NonNullable<Awaited<ReturnType<typeof getContributor>>>, body: Record<string, unknown>) {
  const { targetType, targetId, reasoning } = body
  if ((body.defect !== undefined && body.defect !== null && body.defect !== "") || (body.challengeType !== undefined && body.challengeType !== null && body.challengeType !== "")) {
    return NextResponse.json({ error: CORRECT_NAMES_NO_DEFECT }, { status: 400 })
  }
  if (!targetId) return NextResponse.json({ error: "targetId is required" }, { status: 400 })
  if (typeof reasoning !== "string" || !reasoning.trim()) {
    return NextResponse.json({ error: "reasoning is required — it opens with the part's item of Law 18b, e.g. [2 referent]" }, { status: 400 })
  }
  const tooBig = firstTooLong([["reasoning", reasoning, LIMITS.REASONING]])
  if (tooBig) return NextResponse.json({ error: tooBig }, { status: 400 })
  const carried = body.correction && typeof body.correction === "object" ? body.correction as Record<string, unknown> : null
  const part = carried ? carried.part : body.part
  const raw = carried ? carried.value : body.value
  // a scope is filed trimmed and never blank, as POST /api/entries files one
  if (part === "scope" && typeof raw === "string" && !raw.trim()) {
    return NextResponse.json({ error: "a corrected scope is one sentence asserting why the construct is human-made and structured to persist — not blank" }, { status: 400 })
  }
  const value = part === "scope" && typeof raw === "string" ? raw.trim() : raw
  const valueError = correctionValueError(part, value)
  if (valueError) return NextResponse.json({ error: valueError }, { status: 400 })
  // this application's own bounds on a definition, as its filing routes apply them (lib/trailerGuard.ts, lib/limits.ts):
  // a formal name of at most TRAILER_FORMAL_MAX characters, and a shown body, once corrected, within the body's limit
  if (part === "formal" && typeof value === "string" && value.trim().length > TRAILER_FORMAL_MAX) {
    return NextResponse.json({ error: `the Law 6 trailer's formal name is ${value.trim().length} characters; the limit is ${TRAILER_FORMAL_MAX} — a formal name is a name, not a description` }, { status: 400 })
  }
  if (targetType === "DEFINITION" && typeof targetId === "string" && typeof part === "string" && typeof value === "string") {
    const folded = foldState()
    const shown = folded ? await shownDefinitionBody(folded, targetId, { part, value }) : null
    const big = shown === null ? null : firstTooLong([["definition body, as corrected", shown, LIMITS.DEFINITION_BODY]])
    if (big) return NextResponse.json({ error: `the definition as it would show once corrected is too long: ${big}` }, { status: 400 })
  }
  const actorFp = await shadowActorFp(contributor)
  if (!actorFp) return NextResponse.json({ error: "no chain identity — register before contesting" }, { status: 403 })
  const r = await submitCommand("CONTEST_FILED", actorFp, {
    targetType, targetId, mode: "CORRECT", correction: { part, value }, reasoning: reasoning.trim(),
  }, commandId(request))
  if (!r.accepted) return NextResponse.json(commandRefusal(r), { status: 409 })
  const opened = ownContest(contestReference(foldState(), String(targetId), r.notes), r)
  return NextResponse.json({
    contest: {
      kind: opened?.kind ?? "CONTEST",
      mode: "CORRECT",
      ...(opened ? { id: opened.id } : {}),
      ...(r.seq !== undefined ? { seq: r.seq } : {}),
    },
    notes: r.notes,
    // 2026-11-15 review: a contest carries no timestamp, so the same contest sent again is the same command and the
    // writer replays its first answer, years later if need be. Without this receipt the reply to a replay was a 201
    // naming the old sequence and nothing said that no contest had been filed (Law 31e: a lapsed contest may be refiled).
    record: commandReceipt(r),
  }, { status: 201 })
}
