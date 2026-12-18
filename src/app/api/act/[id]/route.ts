import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { publicActStatus, shownAs, shownLang, shownStatus } from "@/lib/publicFold"
import { publicJudgmentHistory } from "@/lib/publicJudgments"
import { commandEvents, commandGenesisCutTs, commandGenesisState, commandState } from "@/lib/recordRuntime"
import { amendment17InForce } from "@/lib/nextSeqDials"
import { oneFilingMark } from "@/lib/oneFiling"
import { correctability, definitionShown, entryShown } from "@/lib/shownText"
import type { ActState, AnyEventEnvelope, CoreState } from "@/core/types"

export const dynamic = "force-dynamic"

function source(state: CoreState) {
  return {
    authority: "canonical-fold",
    recordSeq: state.seq,
    asOf: state.ts,
    enrichment: "postgresql-projection",
  }
}

function ruling(act: ActState, events: readonly AnyEventEnvelope[], fallback: string | null) {
  if (!act.ruling) return { ruling: null, ruledAt: null }
  const event = events.find(candidate => candidate.seq === act.ruling!.atSeq)
  return {
    ruling: { ...act.ruling, at: event?.ts ?? fallback },
    ruledAt: event?.ts ?? fallback,
  }
}

function projectionMismatch(state: CoreState, detail: string, cors: Record<string, string>) {
  return NextResponse.json({
    error: "public projection is not caught up with the canonical record",
    detail,
    source: source(state),
  }, { status: 503, headers: cors })
}

/**
 * GET /api/act/:id — resolve any act by id, whatever its kind or fate.
 *
 * The graph is a board view, not a complete record: dead acts and some act kinds are absent.
 * The ledger needs this resolver because a block records an act_id without requiring a caller
 * to infer its kind. Returns the folded kind/fate plus projected prose, so a dead act reads as
 * a dead act rather than as a bare identifier.
 *
 * Amendment 17 (build spec 2.4): an entry or a definition shows as it stands, its upheld corrections applied (its
 * `note`), with its text as filed and its corrections beside it once one stands, and, while the amendment is in force,
 * what a correction reaches now. With no correction and the amendment absent, the answer is release 50's.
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
  const status = publicActStatus(act)
  // Amendment 17 (Law 15; Part N item 2): the status served is the shown word, PROVISIONAL for every act awaiting
  // judgment, and an act that fell with its entry carries shownAs; `status` above stays the projection's comparison
  const a17 = amendment17InForce(state)
  const fellWith = a17 ? shownAs(state, act) : null
  const shown = { status: shownStatus(act, a17), ...(fellWith ? { shownAs: fellWith } : {}) }

  try {
    if (act.kind === "ENTRY") {
      const entry = await prisma.entry.findUnique({
        where: { id }, select: { id: true, canonicalName: true, status: true, scopeJustification: true, createdAt: true },
      })
      if (!entry || entry.status !== status) return projectionMismatch(state, `ENTRY ${id}`, cors)
      const record = await publicJudgmentHistory(id, "ENTRY", entry.createdAt, state, events, genesisCutTs, { snapshot: genesisState })
      const { scopeJustification, referent: _referent, ...entryAsShown } = entryShown(state, entry)
      return NextResponse.json({
        type: "ENTRY", id, name: entry.canonicalName, ...shown, note: scopeJustification,
        ...entryAsShown, ...correctability(state, act, a17),
        ...record, ...ruling(act, events, record.ruledAt), source: source(state),
      }, { headers: cors })
    }

    if (act.kind === "DEFINITION") {
      const def = await prisma.definition.findUnique({
        where: { id }, select: { id: true, entryId: true, version: true, status: true, body: true, createdAt: true, entry: { select: { canonicalName: true } } },
      })
      if (!def || def.status !== status || def.entryId !== act.entryId || (act.version !== undefined && def.version !== act.version)) {
        return projectionMismatch(state, `DEFINITION ${id}`, cors)
      }
      const record = await publicJudgmentHistory(id, "DEFINITION", def.createdAt, state, events, genesisCutTs, { snapshot: genesisState })
      const { body, ...definitionAsShown } = definitionShown(state, def)
      return NextResponse.json({
        type: "DEFINITION", id, name: `definition v${def.version} of ${def.entry.canonicalName}`,
        ...shown, note: body ?? null, entryId: def.entryId, ...oneFilingMark(act, a17),
        ...definitionAsShown, ...correctability(state, act, a17),
        ...record, ...ruling(act, events, record.ruledAt), source: source(state),
      }, { headers: cors })
    }

    if (act.kind === "EDGE") {
      const edge = await prisma.edge.findUnique({
        where: { id },
        select: {
          id: true, edgeType: true, status: true, note: true, createdAt: true,
          fromEntryId: true, toEntryId: true,
          from: { select: { canonicalName: true } }, to: { select: { canonicalName: true } },
        },
      })
      if (!edge || edge.status !== status || edge.edgeType !== act.edgeType ||
          edge.fromEntryId !== act.fromEntryId || edge.toEntryId !== act.toEntryId) {
        return projectionMismatch(state, `EDGE ${id}`, cors)
      }
      const record = await publicJudgmentHistory(id, "EDGE", edge.createdAt, state, events, genesisCutTs, { snapshot: genesisState })
      return NextResponse.json({
        type: "EDGE", id, name: `${edge.from.canonicalName} —${edge.edgeType}→ ${edge.to.canonicalName}`,
        ...shown, note: edge.note, edgeType: edge.edgeType,
        from: { id: edge.fromEntryId, name: edge.from.canonicalName },
        to: { id: edge.toEntryId, name: edge.to.canonicalName },
        ...record, ...ruling(act, events, record.ruledAt), source: source(state),
      }, { headers: cors })
    }

    if (act.kind === "LABEL") {
      const label = await prisma.label.findUnique({
        where: { id },
        select: { id: true, text: true, lang: true, sense: true, status: true, entryId: true, createdAt: true, entry: { select: { canonicalName: true } } },
      })
      if (!label || label.status !== status || label.entryId !== act.entryId) {
        return projectionMismatch(state, `LABEL ${id}`, cors)
      }
      const record = await publicJudgmentHistory(id, "LABEL", label.createdAt, state, events, genesisCutTs, { snapshot: genesisState })
      return NextResponse.json({
        type: "LABEL", id, name: `${label.text} names ${label.entry.canonicalName}`,
        // Amendment 17 (Law 39; decision 37): a canonical label act's name is served with no tongue
        ...shown, note: label.sense, lang: shownLang(act.canonical ? "CANONICAL" : null, label.lang, a17), entryId: label.entryId,
        ...record, ...ruling(act, events, record.ruledAt), source: source(state),
      }, { headers: cors })
    }

    const facet = await prisma.facet.findUnique({
      where: { id }, select: { id: true, name: true, description: true, status: true, createdAt: true },
    })
    if (!facet || facet.status !== status) return projectionMismatch(state, `FACET ${id}`, cors)
    const record = await publicJudgmentHistory(id, "FACET", facet.createdAt, state, events, genesisCutTs, { snapshot: genesisState })
    return NextResponse.json({
      type: "FACET", id, name: facet.name, ...shown, note: facet.description,
      ...record, ...ruling(act, events, record.ruledAt), source: source(state),
    }, { headers: cors })
  } catch (error) {
    return projectionMismatch(state, `${act.kind} ${id}: ${error instanceof Error ? error.message : String(error)}`, cors)
  }
}
