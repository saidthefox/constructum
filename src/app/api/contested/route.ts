import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { correctionScreen, screenClaim } from "@/lib/contest"
import { commandEvents, commandState } from "@/lib/recordRuntime"
import { challengeButtons, raidButtons, raidCases, RAID_REPLACE_NOTE } from "@/lib/contestHowTo"
import { assertExactProjection } from "@/lib/publicFold"

// GET /api/contested — pending challenges + SCREEN raids, each rendered down to a bare claim + note.
// Feeds the fleet's BLIND-JUDGE mode: a runner that has tapped out of submitting gets fed these
// one-shot, with no author / no stakes / no hint they're contested, and records an advisory verdict.
// Read-only; no auth. Since 2026-10-16 each screen also says what its buttons mean (`buttons`, the
// same line /api/pending serves), an ENTRY target carries its scope and referent, and a raid carries
// the case its opener filed, read from the record (the fold keeps none on the raid). A correction
// (Amendment 17 Part O item 7.2) names no defect: it carries its own block, as /api/pending serves it,
// and the column's placeholder challengeType is never shown as a defect.
export async function GET() {
  const state = commandState()
  if (!state) return NextResponse.json({ error: "canonical fold state is unavailable; contested cannot describe the screen", source: "canonical-fold" }, { status: 503 })
  const out: Array<Record<string, unknown>> = []
  const challengeIds = Object.values(state.challenges).filter(challenge => challenge.status === "PENDING").map(challenge => challenge.id)
  const raidIds = Object.values(state.raids).filter(raid => raid.status === "SCREEN").map(raid => raid.id)
  const [chs, rs] = await Promise.all([
    prisma.challenge.findMany({ where: { id: { in: challengeIds } }, orderBy: { createdAt: "desc" } }),
    prisma.raid.findMany({ where: { id: { in: raidIds } } }),
  ])
  try {
    assertExactProjection(challengeIds, chs.map(challenge => challenge.id), "contested challenge")
    assertExactProjection(raidIds, rs.map(raid => raid.id), "contested raid")
    for (const row of chs) {
      const canonical = state.challenges[row.id]
      if (row.targetType !== canonical.targetType || row.targetId !== canonical.targetId ||
          row.status !== canonical.status || row.mode !== canonical.mode ||
          row.successorId !== (canonical.successorId ?? null) || row.authorFingerprint !== canonical.authorFp) {
        throw new Error(`challenge ${row.id} projection disagrees with canonical fold`)
      }
    }
    for (const row of rs) {
      const canonical = state.raids[row.id]
      if (row.targetType !== canonical.targetType || row.targetId !== canonical.targetId ||
          row.status !== canonical.status || row.openedByFp !== canonical.openedByFp) {
        throw new Error(`raid ${row.id} projection disagrees with canonical fold`)
      }
    }
  } catch (error) {
    return NextResponse.json({
      error: `contest projection is unavailable: ${error instanceof Error ? error.message : String(error)}`,
      source: "canonical-fold", recordSeq: state.seq,
    }, { status: 503 })
  }
  for (const c of chs) {
    const cl = await screenClaim(c.targetType, c.targetId, state)
    if (!cl) continue
    const correction = await correctionScreen(state.challenges[c.id], state)
    out.push({
      kind: "challenge", id: c.id, ...(correction ? { correction } : { defect: c.challengeType }), reasoning: c.reasoning, mode: c.mode,
      ...(c.mode === "REPLACE" ? { replacementSpec: state.challenges[c.id].replacementSpec ?? null } : {}),
      targetType: c.targetType, targetId: c.targetId, ...cl, buttons: challengeButtons(state, state.challenges[c.id]),
    })
  }
  const cases = raidCases(rs.length ? commandEvents() : null, rs)
  for (const r of rs) {
    const cl = await screenClaim(r.targetType, r.targetId, state)
    const filed = cases.get(r.id)
    if (cl) {
      out.push({
        kind: "raid", id: r.id, defect: filed?.defect ?? "", reasoning: filed?.reasoning ?? null, filedMode: filed?.filedMode ?? null,
        ...(filed?.filedMode === "REPLACE" ? { note: RAID_REPLACE_NOTE } : {}),
        targetType: r.targetType, targetId: r.targetId, ...cl, buttons: raidButtons(state, state.raids[r.id]), // this raid's own rule
      })
    }
  }
  return NextResponse.json({ contested: out, count: out.length, source: { record: "canonical-fold", atSeq: state.seq, asOf: state.ts } })
}
