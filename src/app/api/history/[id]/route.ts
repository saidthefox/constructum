import { NextResponse } from "next/server"
import type { ActState, AnyEventEnvelope, CoreState } from "@/core/types"
import { prisma } from "@/lib/prisma"
import { publicJudgmentHistory, type JudgmentTargetKind } from "@/lib/publicJudgments"
import { amendment17InForce } from "@/lib/nextSeqDials"
import { shownAs } from "@/lib/publicFold"
import { commandEvents, commandGenesisCutTs, commandGenesisState, commandState } from "@/lib/recordRuntime"

export const dynamic = "force-dynamic"

function source(state: CoreState) {
  return { authority: "canonical-fold", recordSeq: state.seq, asOf: state.ts, enrichment: "postgresql-projection" }
}

function ruling(act: ActState, events: readonly AnyEventEnvelope[], fallback: string | null) {
  if (!act.ruling) return null
  const event = events.find(candidate => candidate.seq === act.ruling!.atSeq)
  return { ...act.ruling, at: event?.ts ?? fallback }
}

async function projectedCreatedAt(kind: JudgmentTargetKind, id: string): Promise<Date | null> {
  if (kind === "ENTRY") return (await prisma.entry.findUnique({ where: { id }, select: { createdAt: true } }))?.createdAt ?? null
  if (kind === "DEFINITION") return (await prisma.definition.findUnique({ where: { id }, select: { createdAt: true } }))?.createdAt ?? null
  if (kind === "EDGE") return (await prisma.edge.findUnique({ where: { id }, select: { createdAt: true } }))?.createdAt ?? null
  if (kind === "LABEL") return (await prisma.label.findUnique({ where: { id }, select: { createdAt: true } }))?.createdAt ?? null
  return (await prisma.facet.findUnique({ where: { id }, select: { createdAt: true } }))?.createdAt ?? null
}

/**
 * GET /api/history/:targetId — every position ever held on one canonical act.
 *
 * The fold chooses the target kind, preventing a polymorphic-id collision from blending two
 * markets. Current prose and pre-record audit rows come from PostgreSQL; every event-era
 * position and revision is checked against its signed record fact before it is published.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const cors = { "Access-Control-Allow-Origin": "*" }
  const state = commandState()
  const events = commandEvents()
  const genesisCutTs = commandGenesisCutTs()
  const genesisState = commandGenesisState()
  if (!state || !events || !genesisCutTs || !genesisState) {
    return NextResponse.json({ error: "canonical record unavailable" }, { status: 503, headers: cors })
  }
  const act = state.acts[id]
  if (!act) return NextResponse.json({ error: "no act with that id" }, { status: 404, headers: cors })
  try {
    const targetType = act.kind as JudgmentTargetKind
    const createdAt = await projectedCreatedAt(targetType, id)
    if (!createdAt) {
      return NextResponse.json({
        error: "public projection is not caught up with the canonical record",
        detail: `${targetType} ${id}`,
        source: source(state),
      }, { status: 503, headers: cors })
    }

    const history = await publicJudgmentHistory(
      id, targetType, createdAt, state, events, genesisCutTs, { snapshot: genesisState },
    )
    const revisions = history.judgmentRevisions
    return NextResponse.json({
      targetId: id,
      targetType,
      filedAt: history.filedAt,
      filedBy: history.filedBy,
      ruling: ruling(act, events, history.ruledAt),
      // Amendment 17 (Law 15; Part N item 2): an act that fell with its entry, whose cascade is no ruling, says so here
      ...(amendment17InForce(state) && shownAs(state, act) ? { shownAs: shownAs(state, act) } : {}),
      flips: revisions.filter(revision => revision.flipped).length,
      // Compatibility names retained for existing research clients.
      revisions,
      now: history.judgments,
      judgmentRevisions: revisions,
      judgments: history.judgments,
      source: source(state),
    }, { headers: cors })
  } catch (error) {
    return NextResponse.json({
      error: "public projection is not caught up with the canonical record",
      detail: `${act.kind} ${id}: ${error instanceof Error ? error.message : String(error)}`,
      source: source(state),
    }, { status: 503, headers: cors })
  }
}
