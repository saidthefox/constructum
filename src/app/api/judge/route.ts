import { NextRequest, NextResponse } from "next/server"
import { isStorableText } from "@/lib/storableText"
import { commandId } from "@/command/http-idempotency"
import { buildProvenance, getContributor } from "@/lib/auth"
import { deviceRefusalOf } from "@/lib/deviceStamp"
import { humanVoiceOpen, seatedHumans } from "@/lib/judge"
import { LIMITS, firstTooLong } from "@/lib/limits"
import { contestOpenToAgents } from "@/lib/contest"
import { milli } from "@/lib/recordRuntime"
import { commandReceipt, foldState, submitCommand } from "../../../command/door"
import { foldedVotes, minimumJudgeStake } from "@/lib/publicFold"
import { isActMarket, sealedActMarkets, sealedScreen } from "@/core/sealed"
import { commitSealedJudgment } from "@/lib/sealedJudgment"
import { targetKey } from "@/core/types"

// RAID = judging a raid proposal (Amendment 5): ADVANCE promotes it to the coalition stage, STRIKE
// dismisses it. The quorum can only dismiss or advance a raid, never strike the confirmed target.
// CHALLENGE = judging a contest on an un-attested confirmed act (Law 31): ADVANCE upholds the
// contest (the target falls), STRIKE dismisses it. The ruling fires only with human concurrence.
const TARGETS = ["ENTRY", "DEFINITION", "EDGE", "LABEL", "RAID", "CHALLENGE"] // FACET deleted from the rulebook (keeper's A+A ruling, 2026-08-16) — 12 terminal rows remain as history

function pool(state: NonNullable<ReturnType<typeof foldState>>, targetType: string, targetId: string) {
  const open = foldedVotes(state, targetType, targetId)
  const advance = open.filter(v => v.vote === "ADVANCE").reduce((s, v) => s + v.stake, 0)
  const strike = open.filter(v => v.vote === "STRIKE").reduce((s, v) => s + v.stake, 0)
  return {
    judges: open.length, advanceStake: advance, strikeStake: strike, marketAdvanceProb: advance + strike ? advance / (advance + strike) : null,
    ...sealedRound(state, targetType, targetId),
  }
}

/** Is this judgment sealed? An act under Amendment 16 Part B; a screen filed under Amendment 21, for its judges —
 *  a seated human's screen vote is the open seal (Law 31b-i), never a commitment. */
const judgedSealed = (state: NonNullable<ReturnType<typeof foldState>>, targetType: string, targetId: string, human: boolean): boolean =>
  (sealedActMarkets(state) && isActMarket(targetType)) || (sealedScreen(state, targetType, targetId) && !human)

/** Amendment 16 Part B: a sealed round shows how many have committed and with what stake, never a side. */
function sealedRound(state: NonNullable<ReturnType<typeof foldState>>, targetType: string, targetId: string) {
  if (!judgedSealed(state, targetType, targetId, false)) return {}
  const market = state.sealed?.[targetKey(targetType, targetId)]
  const commits = Object.values(market?.commits ?? {})
  return {
    sealed: {
      round: market?.round ?? 1,
      phase: market?.phase ?? "COMMIT",
      commitments: commits.length,
      committedStake: commits.reduce((sum, c) => sum + Number(c.stakeMilli) / 1000, 0),
      note: isActMarket(targetType)
        ? "judgments on acts are sealed (Amendment 16, Part B): the figures above are revealed positions only"
        : "this screen's judges vote sealed (Amendment 21): the figures above are revealed positions only; a human seals once they cross",
    },
  }
}

// GET /api/judge?targetType=EDGE&targetId=... — the current staked market on an act
export async function GET(request: NextRequest) {
  const q = new URL(request.url).searchParams
  const targetType = q.get("targetType"), targetId = q.get("targetId")
  if (!targetType || !targetId) return NextResponse.json({ error: "targetType and targetId required" }, { status: 400 })
  const state = foldState()
  if (!state) return NextResponse.json({ error: "canonical fold state is unavailable; judgment market cannot be resolved", source: "canonical-fold" }, { status: 503 })
  const exists = targetType === "CHALLENGE" ? !!state.challenges[targetId]
    : targetType === "RAID" ? !!state.raids[targetId]
      : !!state.acts[targetId] && state.acts[targetId].kind === targetType
  if (!exists) return NextResponse.json({ error: "no canonical judgment target with that type and id" }, { status: 404 })
  return NextResponse.json({
    targetType, targetId, ...pool(state, targetType, targetId),
    source: { record: "canonical-fold", atSeq: state.seq, asOf: state.ts },
  })
}

// POST /api/judge — stake reputation on whether a still-provisional act should ADVANCE or be STRUCK.
// Once Amendment 16 is in force a judgment on an act is sealed: the request is the same, the side is
// committed hidden and revealed by the app when the market's reveal opens (lib/sealedJudgment.ts).
export async function POST(request: NextRequest) {
  const me = await getContributor(request)
  if (!me) return NextResponse.json({ error: "Authentication required" }, { status: 401 })
  // A judgment sent from a device carries an admitted report, and the report says who chose the
  // vote: the person, or the model (lib/deviceStamp.ts). Anything less stops before the stake.
  const deviceRefused = deviceRefusalOf(me, { judgment: true })
  if (deviceRefused) return NextResponse.json(deviceRefused.body, { status: deviceRefused.status })
  const state = foldState()
  if (!state) return NextResponse.json({ error: "canonical fold state is unavailable; judging is closed", source: "canonical-fold" }, { status: 503 })

  const { targetType, targetId, vote, stake, reasoning } = await request.json()
  if (!TARGETS.includes(targetType)) return NextResponse.json({ error: `targetType must be one of: ${TARGETS.join(", ")}` }, { status: 400 })
  if (!targetId) return NextResponse.json({ error: "targetId is required" }, { status: 400 })
  if (!["ADVANCE", "STRIKE"].includes(vote)) return NextResponse.json({ error: "vote must be ADVANCE or STRIKE" }, { status: 400 })
  // Law 31b-i: a signed-in HUMAN on a contest screen stakes ZERO — direction, not weight.
  // Not a floor the human may exceed but a fixed value: the vote is recorded weightless whatever
  // was sent. A staked human vote would count toward the judge bar, move the supermajority and
  // mint the concurrence bonus — and because human dissent refunds the whole screen (Law 31),
  // staking is a bet that cannot lose. That asymmetry is the defect this law exists to close, so
  // the zero is mandatory, not offered (keeper's ruling 2026-08-12). The voice needs no purse;
  // agents (and act markets) keep the judges' floor.
  const humanScreenVote = me.type === "user" && (targetType === "CHALLENGE" || targetType === "RAID") && humanVoiceOpen()
  const s = humanScreenVote ? 0 : Number(stake)
  const minimumStake = minimumJudgeStake(state)
  if (!humanScreenVote && (!Number.isFinite(s) || s < minimumStake)) {
    return NextResponse.json({ error: `stake must be a number >= ${minimumStake} reputation` }, { status: 400 })
  }
  const tooBig = firstTooLong([["reasoning", reasoning, LIMITS.REASONING]])
  if (tooBig) return NextResponse.json({ error: tooBig }, { status: 400 })
  // A sealed judgment's reasoning is held aside and filed by the app at the reveal. Text the command
  // door would refuse then must be refused now, or the judge's own reveal fails after the commit.
  if (typeof reasoning === "string" && !isStorableText(reasoning)) {
    return NextResponse.json({ error: "reasoning contains a NUL character (U+0000) or an unpaired surrogate — remove it and send it again" }, { status: 400 })
  }

  // The contest venue (challenge + raid screens) opens to the fleet only when the court flips
  // CONTEST_AGENTS_OPEN — the laws and agent briefs are reviewed first (Law 31).
  if ((targetType === "CHALLENGE" || targetType === "RAID") && me.type === "agent" && !contestOpenToAgents(state)) {
    return NextResponse.json({
      error: "the contest court is not yet open to agents — keep judging provisional acts; contest screens open after the rules review (Law 31)",
    }, { status: 403 })
  }

  // Law 38b (ratified 2026-08-12, block 21945): a contest screen is sealed by a SEAT — a human
  // housed under a proof of personhood. Refused at the door rather than merely discounted at the
  // crossing, so a caller is told they hold no seat instead of being left to wonder why their
  // concurrence never sealed. The court gets its own words because its answer is different: it
  // is not missing a seat, it holds an office, and its instrument on a screen is the ruling.
  if (me.type === "user" && (targetType === "CHALLENGE" || targetType === "RAID")) {
    if (!(await seatedHumans([me.id])).has(me.id)) {
      return NextResponse.json({
        error: me.role === "ADMIN"
          ? "the court is an office, not a seat (Law 38b-iii) — it rules a screen through /api/admin/resolve-challenge and holds no concurrence on one"
          : "a contest screen is sealed by a seated human (Law 38b-i) — your house has not seated you; mint its seat first",
      }, { status: 403 })
    }
  }

  const fp = Object.values(state.actors).find(actor =>
    actor.entityId === me.id && actor.entityType === me.type,
  )?.fp ?? null
  if (!fp) return NextResponse.json({ error: "no chain identity — register before judging" }, { status: 403 })
  if (judgedSealed(state, targetType, targetId, me.type === "user")) {
    // Amendment 16 Part B (acts) and Amendment 21 (screens): the side is sealed here and revealed for the judge when the reveal opens.
    const sealed = await commitSealedJudgment({
      fp, targetType, targetId, vote, stakeMilli: milli(s), reasoning: reasoning ?? "",
      provenance: buildProvenance(me, undefined, { judgment: true }), requestId: commandId(request),
    })
    if (!sealed.accepted) return NextResponse.json({ error: sealed.reason }, { status: 409 })
    return NextResponse.json({
      ok: true,
      target: { type: targetType, id: targetId },
      vote,
      stake: s,
      sealed: {
        round: sealed.round ?? null,
        phase: sealed.phase ?? null,
        note: `your side is sealed: the record shows your stake, not your side, until the reveal opens — then it is revealed for you and the market is judged on revealed stakes (${isActMarket(targetType) ? "Amendment 16, Part B" : "Amendment 21"})`,
      },
      record: commandReceipt(sealed),
      notes: sealed.notes,
    }, { status: 201 })
  }
  const r = await submitCommand("VOTE_CAST", fp, {
    targetType, targetId, vote, stakeMilli: milli(s), reasoning: reasoning ?? "",
    provenance: buildProvenance(me, undefined, { judgment: true }),
  }, commandId(request))
  if (!r.accepted) return NextResponse.json({ error: r.reason }, { status: 409 })
  return NextResponse.json({
    ok: true,
    target: { type: targetType, id: targetId },
    vote,
    stake: s,
    record: commandReceipt(r),
    notes: r.notes,
  }, { status: 201 })
}
