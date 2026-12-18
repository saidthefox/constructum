import { NextRequest, NextResponse } from "next/server"
import { assertExactProjection, publicActStatus } from "@/lib/publicFold"
import { commandEvents, commandState } from "@/lib/recordRuntime"
import { prisma } from "@/lib/prisma"

export const dynamic = "force-dynamic"

type AcceptedItem = {
  id: string
  type: string
  name: string
  acceptedAt: string
  acceptedSeq: number
  rulingRule: string
}

/** GET /api/accepted — the most recently accepted record acts.
 *
 * Acceptance order and cause come from each folded ruling. PostgreSQL supplies only names. This
 * includes court/quorum successors that never had their own judge-vote row, which the former
 * settled-vote query silently omitted.
 */
export async function GET(request: NextRequest) {
  const q = new URL(request.url).searchParams
  const limit = Math.min(30, Math.max(1, Number(q.get("limit")) || 10))
  const state = commandState()
  const events = commandEvents()
  if (!state || !events) {
    return NextResponse.json({ error: "canonical record unavailable", source: "canonical-fold" }, { status: 503 })
  }
  const eventBySeq = new Map(events.map(event => [event.seq, event]))
  // Snapshot-era rulings have no individual event in this record and therefore no provable
  // timestamp here. This is a recent-event feed, so publish only record-timed acceptances.
  const acts = Object.values(state.acts)
    .filter(act => act.status === "ACCEPTED" && !!act.ruling && act.ruling.status === "ACCEPTED")
    .filter(act => act.kind !== "LABEL" || !act.canonical)
    .filter(act => eventBySeq.has(act.ruling!.atSeq))
    .sort((a, b) => b.ruling!.atSeq - a.ruling!.atSeq || a.id.localeCompare(b.id))
    .slice(0, limit)
  const ids = (kind: string) => acts.filter(act => act.kind === kind).map(act => act.id)

  try {
    const [entries, definitions, edges, labels, facets] = await Promise.all([
      prisma.entry.findMany({ where: { id: { in: ids("ENTRY") } }, select: { id: true, canonicalName: true, status: true } }),
      prisma.definition.findMany({ where: { id: { in: ids("DEFINITION") } }, select: { id: true, version: true, status: true, entry: { select: { canonicalName: true } } } }),
      prisma.edge.findMany({ where: { id: { in: ids("EDGE") } }, select: { id: true, edgeType: true, status: true, from: { select: { canonicalName: true } }, to: { select: { canonicalName: true } } } }),
      prisma.label.findMany({ where: { id: { in: ids("LABEL") } }, select: { id: true, text: true, status: true, entry: { select: { canonicalName: true } } } }),
      prisma.facet.findMany({ where: { id: { in: ids("FACET") } }, select: { id: true, name: true, status: true } }),
    ])
    const rows = [...entries, ...definitions, ...edges, ...labels, ...facets]
    assertExactProjection(acts.map(act => act.id), rows.map(row => row.id), "recent acceptance")
    for (const row of rows) {
      if (row.status !== publicActStatus(state.acts[row.id])) throw new Error(`accepted act ${row.id} has stale projected status`)
    }
    const names = new Map<string, string>()
    for (const entry of entries) names.set(entry.id, entry.canonicalName)
    for (const definition of definitions) names.set(definition.id, `definition v${definition.version} of ${definition.entry.canonicalName}`)
    for (const edge of edges) names.set(edge.id, `${edge.from.canonicalName} —${edge.edgeType}→ ${edge.to.canonicalName}`)
    for (const label of labels) names.set(label.id, `${label.text} names ${label.entry.canonicalName}`)
    for (const facet of facets) names.set(facet.id, facet.name)

    const items: AcceptedItem[] = acts.map(act => ({
      id: act.id,
      type: act.kind,
      name: names.get(act.id)!,
      acceptedAt: eventBySeq.get(act.ruling!.atSeq)!.ts,
      acceptedSeq: act.ruling!.atSeq,
      rulingRule: act.ruling!.rule,
    }))
    return NextResponse.json({
      items, count: items.length,
      source: { record: "canonical-fold", atSeq: state.seq, asOf: state.ts, scope: "record-timed acceptances" },
    }, { headers: { "Access-Control-Allow-Origin": "*" } })
  } catch (error) {
    return NextResponse.json({
      error: `acceptance projection is unavailable: ${error instanceof Error ? error.message : String(error)}`,
      source: "canonical-fold", recordSeq: state.seq,
    }, { status: 503, headers: { "Access-Control-Allow-Origin": "*" } })
  }
}
