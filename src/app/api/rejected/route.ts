import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { assertExactProjection, publicActStatus, shownAs, shownStatus } from "@/lib/publicFold"
import { amendment17InForce, amendment18InForce } from "@/lib/nextSeqDials"
import { commandState } from "@/lib/recordRuntime"
import { shownActText } from "@/lib/shownText"

export const dynamic = "force-dynamic"

const DEAD = new Set(["REJECTED", "SUPERSEDED"])
const LIMBO = new Set(["PROVISIONAL", "PENDING"])
const TYPES = new Set(["all", "entry", "definition", "edge", "label"])
const STATUSES = new Set(["ALL", ...DEAD, ...LIMBO])

/** GET /api/rejected — every filed act outside the accepted board.
 *
 * Fate and totals are folded record facts. PostgreSQL is retained only for searchable names,
 * prose and timestamps, and must contain exactly the selected canonical ids.
 *
 * Amendment 17 (build spec 2.4): an entry's scope and a definition's body show as they stood, their upheld
 * corrections applied, read from the same fold (lib/shownText.ts), as /api/act/:id shows them. An act no correction
 * touched shows as filed, as before.
 */
export async function GET(request: NextRequest) {
  const p = request.nextUrl.searchParams
  const type = (p.get("type") || "all").toLowerCase()
  const status = (p.get("status") || "all").toUpperCase()
  const q = (p.get("q") || "").trim().toLowerCase()
  const parsedLimit = Number.parseInt(p.get("limit") || "100", 10)
  const parsedOffset = Number.parseInt(p.get("offset") || "0", 10)
  const limit = Math.min(Number.isFinite(parsedLimit) ? Math.max(1, parsedLimit) : 100, 500)
  const offset = Number.isFinite(parsedOffset) ? Math.max(parsedOffset, 0) : 0
  const cors = { "Access-Control-Allow-Origin": "*" }
  if (!TYPES.has(type)) return NextResponse.json({ error: `type must be one of: ${[...TYPES].join(", ")}` }, { status: 400, headers: cors })
  if (!STATUSES.has(status)) return NextResponse.json({ error: `status must be one of: ${[...STATUSES].join(", ")}` }, { status: 400, headers: cors })

  const state = commandState()
  if (!state) return NextResponse.json({ error: "canonical fold state is unavailable", source: "canonical-fold" }, { status: 503, headers: cors })
  // Amendment 17 (Law 15; Part N item 2): PROVISIONAL is the one word served (?status=PENDING its alias), and an act
  // that fell with its entry carries shownAs beside REJECTED. Before it, release 50's words.
  const a17 = amendment17InForce(state)
  // Amendment 18 decision 66 (Law 18a): an act concluded without a verdict is REJECTED but was not struck; with the
  // amendment in force the totals count it apart (`noVerdict`), and `struck` no longer includes it.
  const a18 = amendment18InForce(state)
  const wanted = a17 && status === "PENDING" ? "PROVISIONAL" : status
  const outside = (actStatus: string) => wanted === "ALL"
    ? DEAD.has(actStatus) || LIMBO.has(actStatus)
    : actStatus === wanted
  const acts = Object.values(state.acts)
    .filter(act => act.kind !== "FACET" && !(act.kind === "LABEL" && act.canonical) && !act.collisionParentId)
    .filter(act => type === "all" || act.kind.toLowerCase() === type)
    .filter(act => outside(shownStatus(act, a17)))
  const ids = (kind: string) => acts.filter(act => act.kind === kind).map(act => act.id)

  try {
    const [entries, definitions, edges, labels] = await Promise.all([
      prisma.entry.findMany({
        where: { id: { in: ids("ENTRY") } },
        select: { id: true, canonicalName: true, status: true, scopeJustification: true, createdAt: true },
      }),
      prisma.definition.findMany({
        where: { id: { in: ids("DEFINITION") } },
        select: { id: true, version: true, status: true, body: true, createdAt: true, entry: { select: { canonicalName: true } } },
      }),
      prisma.edge.findMany({
        where: { id: { in: ids("EDGE") } },
        select: { id: true, edgeType: true, status: true, note: true, createdAt: true, from: { select: { canonicalName: true } }, to: { select: { canonicalName: true } } },
      }),
      prisma.label.findMany({
        where: { id: { in: ids("LABEL") } },
        select: { id: true, text: true, status: true, sense: true, createdAt: true, entry: { select: { canonicalName: true } } },
      }),
    ])
    const projected = [...entries, ...definitions, ...edges, ...labels]
    assertExactProjection(acts.map(act => act.id), projected.map(row => row.id), "rejected docket")
    for (const row of projected) {
      if (row.status !== publicActStatus(state.acts[row.id])) throw new Error(`act ${row.id} has stale projected status`)
    }
    const rows: Array<{ type: string; id: string; name: string; status: string; note: string | null; createdAt: Date }> = [
      ...entries.map(entry => ({
        type: "entry", id: entry.id, name: entry.canonicalName, status: shownStatus(state.acts[entry.id], a17),
        note: shownActText(state, "ENTRY", entry.id, entry.scopeJustification).text, createdAt: entry.createdAt,
      })),
      ...definitions.map(definition => ({
        type: "definition", id: definition.id, name: `definition v${definition.version} of ${definition.entry.canonicalName}`,
        status: shownStatus(state.acts[definition.id], a17), note: shownActText(state, "DEFINITION", definition.id, definition.body).text,
        createdAt: definition.createdAt,
      })),
      ...edges.map(edge => ({
        type: "edge", id: edge.id, name: `${edge.from.canonicalName} —${edge.edgeType}→ ${edge.to.canonicalName}`,
        status: shownStatus(state.acts[edge.id], a17), note: edge.note, createdAt: edge.createdAt,
      })),
      ...labels.map(label => ({
        type: "label", id: label.id, name: `${label.text} names ${label.entry.canonicalName}`,
        status: shownStatus(state.acts[label.id], a17), note: label.sense, createdAt: label.createdAt,
      })),
    ].filter(row => !q || row.name.toLowerCase().includes(q))
    rows.sort((a, b) => +b.createdAt - +a.createdAt || a.id.localeCompare(b.id))

    const count = (kind: string, group: Set<string>, noVerdict?: boolean) => Object.values(state.acts).filter(act =>
      act.kind === kind && !(act.kind === "LABEL" && act.canonical) && !act.collisionParentId && group.has(publicActStatus(act)) &&
      (noVerdict === undefined || !!act.noVerdict === noVerdict),
    ).length
    const byType = {
      entry: count("ENTRY", new Set([...DEAD, ...LIMBO])),
      definition: count("DEFINITION", new Set([...DEAD, ...LIMBO])),
      edge: count("EDGE", new Set([...DEAD, ...LIMBO])),
      label: count("LABEL", new Set([...DEAD, ...LIMBO])),
    }
    return NextResponse.json({
      totals: {
        struck: ["ENTRY", "DEFINITION", "EDGE", "LABEL"].reduce((sum, kind) => sum + count(kind, DEAD, a18 ? false : undefined), 0),
        ...(a18 ? { noVerdict: ["ENTRY", "DEFINITION", "EDGE", "LABEL"].reduce((sum, kind) => sum + count(kind, DEAD, true), 0) } : {}),
        unresolved: ["ENTRY", "DEFINITION", "EDGE", "LABEL"].reduce((sum, kind) => sum + count(kind, LIMBO), 0),
        byType,
      },
      count: rows.length,
      acts: rows.slice(offset, offset + limit).map(row => ({
        type: row.type, id: row.id, name: row.name, status: row.status,
        ...(a17 && shownAs(state, state.acts[row.id]) ? { shownAs: shownAs(state, state.acts[row.id]) } : {}),
        note: row.note ? String(row.note).slice(0, 300) : null,
        at: row.createdAt.toISOString(),
      })),
      source: { record: "canonical-fold", atSeq: state.seq, asOf: state.ts },
    }, { headers: cors })
  } catch (error) {
    return NextResponse.json({
      error: `rejected projection is unavailable: ${error instanceof Error ? error.message : String(error)}`,
      source: "canonical-fold", recordSeq: state.seq,
    }, { status: 503, headers: cors })
  }
}
