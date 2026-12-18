import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { commandState } from "@/lib/recordRuntime"
import { staleDefinitionTarget } from "@/lib/challengeStaleness"
import { indexDefinitionHeads } from "@/lib/definitionHeads"
import { assertExactProjection } from "@/lib/publicFold"
import { amendment17InForce } from "@/lib/nextSeqDials"
import type { Challenge, CoreState } from "@/core/types"

/**
 * Amendment 17 (build spec 2.4): a correction listed with what it proposed and, once upheld, the fact the fold keeps
 * (the value's hash, the hash of the value it replaced, the seq; the row's resolvedAt as the time), and whether the
 * corrector is the act's author (`own`: the burn comes back with no award). It names no defect: the projected
 * challengeType is the column's placeholder, never shown as one.
 */
function correctionListed(state: CoreState, challenge: Challenge, resolvedAt: Date | null) {
  const { part, value, valueHash } = challenge.correction!
  const act = state.acts[challenge.targetId]
  const fact = act?.corrections?.find(c => c.challengeId === challenge.id)
  return {
    correction: {
      part, proposed: value, valueHash, replacedHash: fact?.replacedHash ?? null,
      upheldSeq: fact?.atSeq ?? null, upheldAt: fact ? resolvedAt : null,
    },
    own: act?.authorFp === challenge.authorFp,
  }
}

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url)
  const status = searchParams.get("status") ?? "PENDING"
  const targetType = searchParams.get("targetType")
  const validStatuses = new Set(["PENDING", "ACCEPTED", "REJECTED"])
  // A lapsed or voided contest is listed from Amendment 17's activation (Laws 30, 31e), so a corrector reads every way
  // a correction concludes; before it, release 50's answer stands.
  if (!validStatuses.has(status)) {
    let a17 = false
    try { a17 = amendment17InForce(commandState()) } catch { a17 = false }
    if (!a17) return NextResponse.json({ error: "status must be PENDING, ACCEPTED, or REJECTED" }, { status: 400 })
    if (status !== "EXPIRED" && status !== "VOID") return NextResponse.json({ error: "status must be PENDING, ACCEPTED, REJECTED, EXPIRED, or VOID" }, { status: 400 })
  }
  const state = commandState()
  if (!state) return NextResponse.json({ error: "canonical fold state is unavailable", source: "canonical-fold" }, { status: 503 })

  const folded = Object.values(state.challenges)
    .filter(challenge => challenge.status === status)
    .filter(challenge => !targetType || challenge.targetType === targetType)
    .sort((a, b) => b.filedSeq - a.filedSeq || a.id.localeCompare(b.id))
    .slice(0, 100)

  try {
    const challenges = await prisma.challenge.findMany({ where: { id: { in: folded.map(challenge => challenge.id) } } })
    assertExactProjection(folded.map(challenge => challenge.id), challenges.map(challenge => challenge.id), "challenge list")
    const rowById = new Map(challenges.map(challenge => [challenge.id, challenge]))
    for (const challenge of folded) {
      const row = rowById.get(challenge.id)!
      if (row.status !== challenge.status || row.targetType !== challenge.targetType || row.targetId !== challenge.targetId ||
          row.mode !== challenge.mode || row.authorFingerprint !== challenge.authorFp) {
        throw new Error(`challenge ${challenge.id} projection disagrees with canonical fold`)
      }
    }

    const active = state.dials.CHALLENGE_REBASE_ACTIVE === true
    const heads = active && folded.length ? indexDefinitionHeads(state) : undefined
    const withBasis = folded.map(challenge => {
      const staleAgainst = active ? staleDefinitionTarget(challenge, state, heads) : null
      const row = rowById.get(challenge.id)!
      if (challenge.mode === "CORRECT" && challenge.correction) {
        const { challengeType: _placeholder, ...rest } = row
        return { ...rest, status: challenge.status, authorFingerprint: challenge.authorFp, staleAgainst, rebaseAvailable: staleAgainst !== null, ...correctionListed(state, challenge, row.resolvedAt) }
      }
      return { ...row, status: challenge.status, authorFingerprint: challenge.authorFp, staleAgainst, rebaseAvailable: staleAgainst !== null }
    })

    return NextResponse.json({ challenges: withBasis, source: { record: "canonical-fold", atSeq: state.seq, asOf: state.ts } })
  } catch (error) {
    return NextResponse.json({
      error: `challenge projection is unavailable: ${error instanceof Error ? error.message : String(error)}`,
      source: "canonical-fold", recordSeq: state.seq,
    }, { status: 503 })
  }
}

/**
 * RETIRED (2026-08-15, the parity batch). Direct challenge filing was closed to players in favor
 * of POST /api/contest (Law 31 — one door, the target's state routes it), and the court's leg of
 * this route created challenges with NO shadow emit — contests the fold could not see. The court
 * now files through /api/contest like everyone else; its filings are stake-exempt and are emitted
 * under the court's own identity, so the fold sees the same court the kingdom does.
 */
export async function POST() {
  return NextResponse.json({
    error: "retired — contest the confirmed record via POST /api/contest (Law 31); the target's state routes it (un-attested → challenge screen, attested → raid ladder). The court files there too, stake-exempt.",
  }, { status: 410 })
}
