import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { canonicalDefinition, definitionDisplay } from "@/lib/definitionTruth"
import { shownActText } from "@/lib/shownText"
import { restrictEdgesToNodes } from "@/lib/live-graph"
import { EPOCH_MODEL, STRUCTURAL_DEPTH_MODEL, deriveGraphEpochs } from "@/lib/graphEpoch"
import { commandEvents, commandState } from "@/lib/recordRuntime"
import { assertExactProjection, entryReferent, foldedLabelCounts, liveActs, publicActStatus, shownStatus } from "@/lib/publicFold"
import { amendment17InForce } from "@/lib/nextSeqDials"
import { readsFourFields } from "@/lib/trailer"

export const dynamic = "force-dynamic"

/**
 * GET /api/graph — the whole taxonomy as a renderable web.
 *
 * Consumed by the window's noosphere and by quartermachines' /api/corporata tuple, and read by the
 * players' toolbox for edge-test context. Display metadata (formal latin name, substrate, horizon,
 * explicitness) travels in the Law 6 trailer at the end of a definition body:
 *   [formal: corporata legis | substrate: behavior | horizon: centuries | explicit: yes | epoch: 0.24]
 * read with the door's own parser (lib/trailer.ts). A body without one has no trailer fields
 * (null), never fields guessed from the retired classification facets. The trailer's epoch is no
 * longer read (2026-10-14): a node's epoch is placed by the accepted DERIVED_FROM lineage drawn
 * to it (lib/graphEpoch.ts), and is null where none is drawn.
 *
 * A node: id, name, status, referent (Law 3b), labelCount (distinct words the concept answers to,
 * Law 39), formal, substrate, horizon, explicit, epoch with epochRange/epochConfidence/epochBasis,
 * structuralDepth, definition (the selected carving without its trailer, first 280 characters),
 * definitionId and definitionVersion (which carving that is), activity and ageDays.
 */
/**
 * `?notes=1` — the filer's argument, on every edge (2026-08-20).
 *
 * An edge's `note` states the direction test the filer applied, and the court judges the pinned
 * sense (Law 11d) — so it is the load-bearing half of the claim. It was missing from the one bulk
 * call that hands over the whole web, which meant anyone reading the graph could see the SHAPE of
 * every argument and none of its content, and had to walk `/api/act/:id` 6,600 times or join
 * against the published log to recover it.
 *
 * Opt-in rather than default, because the default consumer is the noosphere visualisation, which
 * renders structure and never displays a note: 6,555 notes are 1.6 MB against a 2.1 MB payload, so
 * including them always would grow every spectator's fetch by three quarters for text the view
 * does not draw. The window caches per full path INCLUDING the query string, so the two shapes
 * cache separately and neither poisons the other.
 *
 * Nothing new is disclosed: notes already ride in the published record at `/log/`. This is reach,
 * not exposure.
 */
export async function GET(req: Request) {
  const wantNotes = new URL(req.url).searchParams.get("notes") === "1"
  const folded = commandState()
  const events = commandEvents()
  if (!folded || !events) {
    return NextResponse.json({
      error: "canonical fold state is unavailable; graph cannot describe the live record",
      source: "canonical-fold",
    }, { status: 503 })
  }
  const entryActs = liveActs(folded, "ENTRY")
  const entryIds = entryActs.map(act => act.id)
  const entryIdSet = new Set(entryIds)
  const definitionActs = liveActs(folded, "DEFINITION").filter(act => !!act.entryId && entryIdSet.has(act.entryId))
  const definitionIds = definitionActs.map(act => act.id)
  const edgeActs = liveActs(folded, "EDGE").filter(act =>
    !!act.fromEntryId && !!act.toEntryId && entryIdSet.has(act.fromEntryId) && entryIdSet.has(act.toEntryId),
  )
  const edgeIds = edgeActs.map(act => act.id)

  const loadProjection = () => Promise.all([
    prisma.entry.findMany({
      where: { id: { in: entryIds } },
      include: {
        definitions: {
          where: { id: { in: definitionIds } },
          orderBy: [{ version: "desc" as const }, { createdAt: "desc" as const }],
        },
      },
      orderBy: { createdAt: "asc" as const },
    }),
    prisma.edge.findMany({
      where: { id: { in: edgeIds } },
      // The note is read only when asked for: it is a quarter of a megabyte of prose per thousand
      // edges, and the common caller never renders it.
      select: { id: true, fromEntryId: true, toEntryId: true, edgeType: true, status: true, note: wantNotes },
    }),
  ] as const)
  let loaded: Awaited<ReturnType<typeof loadProjection>>
  try {
    loaded = await loadProjection()
    const [entries, edges] = loaded
    assertExactProjection(entryIds, entries.map(entry => entry.id), "graph entry")
    assertExactProjection(edgeIds, edges.map(edge => edge.id), "graph edge")
    assertExactProjection(definitionIds, entries.flatMap(entry => entry.definitions.map(definition => definition.id)), "graph definition")
  } catch (error) {
    return NextResponse.json({
      error: `graph projection is unavailable: ${error instanceof Error ? error.message : String(error)}`,
      source: "canonical-fold",
      recordSeq: folded.seq,
    }, { status: 503 })
  }
  const [entries, edges] = loaded

  const entryAct = new Map(entryActs.map(act => [act.id, act]))
  const edgeAct = new Map(edgeActs.map(act => [act.id, act]))
  const definitionAct = new Map(definitionActs.map(act => [act.id, act]))
  const canonicalEntries = entries.map(entry => ({
    ...entry,
    status: publicActStatus(entryAct.get(entry.id)!),
    // The carving is selected against the core vocabulary: PROVISIONAL is the
    // canonical live state even though this API renders that state as PENDING afterward.
    // Its body as it stands (Amendment 17, lib/shownText.ts): a corrected horizon is what the map reads.
    definitions: entry.definitions.map(definition => ({
      ...definition,
      body: shownActText(folded, "DEFINITION", definition.id, definition.body).text,
      status: definitionAct.get(definition.id)!.status,
    })),
  }))
  const canonicalEdges = edges.map(edge => ({ ...edge, status: publicActStatus(edgeAct.get(edge.id)!) }))

  // An edge is part of the living graph only while both of its endpoints are living nodes. The
  // edge row keeps its own historical status when an endpoint later dies, but it must not become a
  // dangling claim in the rendered noosphere or participate in its structural calculations.
  const liveEntryIds = new Set(canonicalEntries.map(e => e.id))
  const liveEdges = restrictEdgesToNodes(canonicalEdges, liveEntryIds)

  // Amendment 17: a definition's four-field trailer is read once the record holds the amendment (lib/trailer.ts)
  const fourFields = readsFourFields(folded)
  const displayMeta = new Map(canonicalEntries.map(entry =>
    [entry.id, definitionDisplay(canonicalDefinition(entry.definitions), fourFields)] as const))
  const labelCounts = foldedLabelCounts(folded)
  const graphEpochs = deriveGraphEpochs(
    canonicalEntries.map(entry => ({ id: entry.id, status: entry.status })),
    liveEdges,
  )

  // Thirty-day activity is a record-derived animation hint.  The former query mixed new judge
  // votes with the retired generic Vote table and wall time, so identical records rendered with
  // different "current vibes" depending on database debris and request time.
  //
  // What counts, one each, inside the window: the entry's own filing; each filing of one of its
  // live definitions; each live edge touching it (both ends); each judgment and each contest on
  // the entry or on any of its definitions. A judgment is one VOTE_CAST (an open vote) or one
  // VOTE_COMMIT (a sealed vote, Amendment 16 Part B). Its VOTE_REVEAL is the same judgment's
  // second half and is not counted again. Before 2026-10-14 sealed votes were not counted at all,
  // so from Amendment 16 on, judging an entry no longer moved it. Under Amendment 17 an entry and its
  // first definition are one filing, one ACT_FILED: counted once, as the entry's filing (its definition
  // rode in it and has no fact or market of its own while the filing awaits judgment).
  const activity: Record<string, number> = {}
  const bump = (id: string, n: number) => { activity[id] = (activity[id] || 0) + n }
  const asOf = Date.parse(folded.ts)
  if (!Number.isFinite(asOf)) return NextResponse.json({ error: "canonical fold timestamp is invalid" }, { status: 503 })
  const since = asOf - 30 * 24 * 3600 * 1000
  const filedAt = new Map<string, number>()
  const constructOf = (targetType: unknown, targetId: unknown): string | null => {
    if (typeof targetId !== "string") return null
    if (targetType === "ENTRY") return entryIdSet.has(targetId) ? targetId : null
    if (targetType !== "DEFINITION") return null
    const definition = folded.acts[targetId]
    return definition?.kind === "DEFINITION" && definition.entryId && entryIdSet.has(definition.entryId)
      ? definition.entryId
      : null
  }
  for (const event of events) {
    const at = Date.parse(event.ts)
    const actId = typeof event.payload.actId === "string" ? event.payload.actId : null
    if (event.kind === "ACT_FILED" && actId) filedAt.set(actId, at)
    if (!Number.isFinite(at) || at < since || at > asOf) continue
    if (event.kind === "ACT_FILED" && actId) {
      const act = folded.acts[actId]
      if (act?.kind === "ENTRY" && entryIdSet.has(act.id)) bump(act.id, 1)
      if (act?.kind === "DEFINITION" && act.entryId && definitionAct.has(act.id)) bump(act.entryId, 1)
      if (act?.kind === "EDGE" && act.fromEntryId && act.toEntryId && edgeAct.has(act.id)) {
        bump(act.fromEntryId, 1); bump(act.toEntryId, 1)
      }
    } else if (event.kind === "VOTE_CAST" || event.kind === "VOTE_COMMIT" || event.kind === "CONTEST_FILED") {
      const entryId = constructOf(event.payload.targetType, event.payload.targetId)
      if (entryId) bump(entryId, 1)
    }
  }

  const nodes = canonicalEntries.map(e => {
    const display = displayMeta.get(e.id)!
    const graphMetric = graphEpochs.byId.get(e.id)!
    return {
      id: e.id,
      name: e.canonicalName,
      status: e.status,
      referent: entryReferent(entryAct.get(e.id)!),
      labelCount: labelCounts.get(e.id) ?? 0,
      formal: display.formal,
      substrate: display.substrate,
      horizon: display.horizon,
      explicit: display.explicit,
      epoch: graphMetric.epoch,
      epochRange: graphMetric.epochRange,
      epochConfidence: graphMetric.epochConfidence,
      epochBasis: graphMetric.epochBasis,
      structuralDepth: graphMetric.structuralDepth,
      definition: display.definition,
      definitionId: display.definitionId,
      definitionVersion: display.definitionVersion,
      activity: activity[e.id] || 0,
      ageDays: Math.max(0, Math.floor((asOf - (filedAt.get(e.id) ?? e.createdAt.getTime())) / 86400000)),
    }
  })

  const nameOf = new Map(canonicalEntries.map(entry => [entry.id, entry.canonicalName]))
  // Amendment 17 (Law 15; Part N item 2): an edge awaiting judgment is served PROVISIONAL, not PENDING; the structure
  // above is computed from release 50's words, as it always was
  const a17 = amendment17InForce(folded)
  return NextResponse.json({
    nodes,
    edges: liveEdges.map(ed => ({
      from: ed.fromEntryId, to: ed.toEntryId, type: ed.edgeType, status: a17 ? shownStatus(edgeAct.get(ed.id)!, true) : ed.status,
      ...(wantNotes ? { note: ed.note ?? null } : {}),
    })),
    epochModel: {
      method: EPOCH_MODEL,
      meaning: "place in the drawn lineage: the longest chain of accepted DERIVED_FROM claims beneath an accepted entry, over the longest such chain on the map; null where no lineage is drawn",
      cycles: graphEpochs.epochCycles.map(ids => ids.map(id => ({ id, name: nameOf.get(id) ?? id }))),
    },
    // The cycles the structural depth runs through, listed once here rather than as a flag on
    // every node (the former `structuralCycle`, which no reader used).
    structuralDepthModel: {
      method: STRUCTURAL_DEPTH_MODEL,
      meaning: "relative longest path over accepted DERIVED_FROM, DEPENDS_ON, and INSTANCE_OF claims",
      cycles: graphEpochs.structuralCycles.map(ids => ids.map(id => ({ id, name: nameOf.get(id) ?? id }))),
    },
    source: { record: "canonical-fold", atSeq: folded.seq, asOf: folded.ts },
    generatedAt: folded.ts,
  })
}
