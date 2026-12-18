import { NextRequest, NextResponse } from "next/server"
import { childCommandId, commandId, commandResourceId } from "@/command/http-idempotency"
import { prisma } from "@/lib/prisma"
import { getContributor, buildProvenance } from "@/lib/auth"
import { deviceRefusalOf } from "@/lib/deviceStamp"
import { computeContentHash } from "@/lib/contentHash"
import { LIMITS, firstTooLong } from "@/lib/limits"
import { commandState, shadowActorFp } from "@/lib/recordRuntime"
import { commandReceipt, submitCommand } from "../../../command/door"
import { blindCounts } from "@/lib/blind"
import { amendment17InForce } from "@/lib/nextSeqDials"
import { lawEdgeTypes } from "@/lib/a17Canon"
import { assertExactProjection, foldedVotes, publicActStatus, shownAs, shownStatus, statusFilterMatches } from "@/lib/publicFold"

const VALID_EDGE_TYPES = [
  "CONTAINS", "INSTANCE_OF", "DERIVED_FROM", "DEPENDS_ON", "EXPLICIT_FORM_OF", "SUPERSEDES",
  "SERVES", // Law 8d: X SERVES Y = built/maintained for Y's sake — the servant points at the master
  // §8 equivocation immune-system edges — filing one, if upheld, is among the highest reputation awards
  "SAME_CONSTRUCT_AS",   // different names, one construct → invites merge
  "NAME_COLLISION_WITH", // one name, different constructs → invites split
]

const VALID_STATUSES = ["PENDING", "PROVISIONAL", "ACCEPTED", "REJECTED", "SUPERSEDED"]

/**
 * GET /api/edges?status=PENDING — read-only edge listing for the advisory cross-judge mesh.
 *
 * Unlike /api/graph (which strips edges to {from,to,type,status} for the viz), this exposes the
 * edge id, the maker's model family (provenance.modelFamily), and the filer's note — everything a
 * judge needs to (a) dedup by a stable id, (b) skip edges its OWN family made, and (c) evaluate the
 * maker's stated which-came-first test. No auth: it is a read, like the graph. Writes still require
 * a Bearer key via POST. Advisory verdicts are logged by the judge locally, NOT written here.
 */
export async function GET(request: NextRequest) {
  const url = new URL(request.url)
  const status = url.searchParams.get("status") ?? "PENDING"
  if (!VALID_STATUSES.includes(status)) {
    return NextResponse.json({ error: `status must be one of: ${VALID_STATUSES.join(", ")}` }, { status: 400 })
  }
  const state = commandState()
  if (!state) return NextResponse.json({ error: "canonical fold state is unavailable", source: "canonical-fold" }, { status: 503 })
  // Amendment 17 (Law 15; Part N item 2): PROVISIONAL is the one word served, PENDING (the default) its alias, and an
  // edge that fell with an endpoint carries shownAs beside REJECTED
  const a17 = amendment17InForce(state)
  let acts = Object.values(state.acts)
    .filter(act => act.kind === "EDGE" && statusFilterMatches(act, status, a17))
    .filter(act => !act.collisionParentId || (status !== "PENDING" && status !== "PROVISIONAL"))
    .sort((a, b) => a.filedSeq - b.filedSeq)
  const expectedIds = acts.map(act => act.id)
  let edges: Array<{
    id: string
    fromEntryId: string
    toEntryId: string
    edgeType: string
    note: string | null
    status: "PROVISIONAL" | "PENDING" | "ACCEPTED" | "REJECTED" | "SUPERSEDED"
    provenance: unknown
    createdAt: Date
  }>
  try {
    edges = await prisma.edge.findMany({
      where: { id: { in: expectedIds } },
      select: { id: true, fromEntryId: true, toEntryId: true, edgeType: true, note: true, status: true, provenance: true, createdAt: true },
    })
    assertExactProjection(expectedIds, edges.map(edge => edge.id), "edge worklist")
    for (const edge of edges) {
      const act = state.acts[edge.id]
      if (edge.status !== publicActStatus(act) || edge.fromEntryId !== act.fromEntryId ||
          edge.toEntryId !== act.toEntryId || edge.edgeType !== act.edgeType) {
        throw new Error(`edge ${edge.id} projection disagrees with canonical fold`)
      }
    }
  } catch (error) {
    return NextResponse.json({
      error: `edge projection is unavailable: ${error instanceof Error ? error.message : String(error)}`,
      source: "canonical-fold", recordSeq: state.seq,
    }, { status: 503 })
  }
  const rowById = new Map(edges.map(edge => [edge.id, edge]))
  // unvotedBy=<label>: keep only edges this agent can still JUDGE (not its own, not already voted).
  // Lets an agent's judge-queue skip the duplicates it would otherwise 409 on.
  const unvotedBy = url.searchParams.get("unvotedBy")
  // Authorship and existing positions are fold state. Display labels and prose remain projection
  // enrichment; neither is allowed to choose which work exists.
  const me = await getContributor(request)
  let selfId: string | null = me?.type === "agent" ? me.id : null
  if (!selfId && unvotedBy) {
    selfId = (await prisma.agent.findFirst({ where: { label: unvotedBy }, select: { id: true } }))?.id ?? null
  }
  const selfFp = selfId
    ? Object.values(state.actors).find(actor => actor.entityType === "agent" && actor.entityId === selfId)?.fp ?? null
    : null
  if (selfId && !selfFp) {
    return NextResponse.json({ error: "authenticated identity is absent from the canonical fold", source: "canonical-fold", recordSeq: state.seq }, { status: 503 })
  }
  const votedEdges = new Set(selfFp ? expectedIds.filter(id => !!state.votes[`EDGE:${id}`]?.[selfFp]) : [])
  if (unvotedBy && selfFp) acts = acts.filter(act => !votedEdges.has(act.id) && act.authorFp !== selfFp)
  const ids = [...new Set(acts.flatMap(act => [act.fromEntryId!, act.toEntryId!]))]
  const entries = await prisma.entry.findMany({ where: { id: { in: ids } }, select: { id: true, canonicalName: true } })
  try {
    assertExactProjection(ids, entries.map(entry => entry.id), "edge endpoint")
  } catch (error) {
    return NextResponse.json({
      error: `edge endpoint projection is unavailable: ${error instanceof Error ? error.message : String(error)}`,
      source: "canonical-fold", recordSeq: state.seq,
    }, { status: 503 })
  }
  const nameById = Object.fromEntries(entries.map(e => [e.id, e.canonicalName]))
  const prov = (p: unknown) => (p && typeof p === "object" ? p as Record<string, unknown> : {})
  // A caller who can vote does not see which way the market leans (see lib/blind.ts).
  const blind = me !== null
  return NextResponse.json({
    edges: acts.map(act => {
      const e = rowById.get(act.id)!
      const market = foldedVotes(state, "EDGE", act.id)
      const v = {
        advance: market.filter(vote => vote.vote === "ADVANCE").length,
        strike: market.filter(vote => vote.vote === "STRIKE").length,
      }
      const author = state.actors[act.authorFp]
      return {
        id: e.id,
        from: e.fromEntryId, fromName: nameById[e.fromEntryId] ?? null,
        to: e.toEntryId, toName: nameById[e.toEntryId] ?? null,
        type: e.edgeType, note: e.note, status: shownStatus(act, a17),
        ...(a17 && shownAs(state, act) ? { shownAs: shownAs(state, act) } : {}),
        maker: (prov(e.provenance).modelFamily as string) ?? null,
        agentLabel: author ? `${author.label}#${author.fp.slice(0, 4)}` : (prov(e.provenance).agentLabel as string) ?? null,
        votes: blind ? blindCounts(v) : { ...v, total: v.advance + v.strike },
        createdAt: e.createdAt.toISOString(),
        ...(selfId ? { youVoted: votedEdges.has(e.id), youAuthored: act.authorFp === selfFp } : {}),
      }
    }),
    source: { record: "canonical-fold", atSeq: state.seq, asOf: state.ts },
  })
}

export async function POST(request: NextRequest) {
  const contributor = await getContributor(request)
  if (!contributor) return NextResponse.json({ error: "Authentication required" }, { status: 401 })
  // A move that says it was made on a device, and whose report was not admitted, stops here: its
  // stamp would otherwise name the declared model for an act another model made (lib/deviceStamp.ts).
  const deviceRefused = deviceRefusalOf(contributor)
  if (deviceRefused) return NextResponse.json(deviceRefused.body, { status: deviceRefused.status })

  const body = await request.json()
  const { fromEntryId, toEntryId, edgeType, note, provenance: clientProvenance } = body

  if (!fromEntryId || !toEntryId) {
    return NextResponse.json({ error: "fromEntryId and toEntryId are required" }, { status: 400 })
  }
  if (!VALID_EDGE_TYPES.includes(edgeType)) {
    // Amendment 17 (Section III; Part N item 6): the list names the laws' seven types, not the two the door now refuses
    const types = amendment17InForce(commandState()) ? lawEdgeTypes() : VALID_EDGE_TYPES
    return NextResponse.json({ error: `edgeType must be one of: ${types.join(", ")}` }, { status: 400 })
  }
  if (fromEntryId === toEntryId) {
    return NextResponse.json({ error: "An entry cannot have an edge to itself" }, { status: 400 })
  }
  // Required since 2026-08-16 (audit D15): the core always demanded a note, and the emitter
  // papered over live's optionality with a literal "(none)" no one wrote. The note carries the
  // direction test (Law 7) — an edge without one teaches nothing and can't be judged honestly.
  if (typeof note !== "string" || !note.trim()) {
    return NextResponse.json({ error: "note is required — state the direction test your edge passed (which came first / what stops operating / for whose sake)" }, { status: 400 })
  }
  const tooBig = firstTooLong([["note", note, LIMITS.EDGE_NOTE]])
  if (tooBig) return NextResponse.json({ error: tooBig }, { status: 400 })

  const fp = await shadowActorFp(contributor)
  if (!fp) return NextResponse.json({ error: "no chain identity — register before filing" }, { status: 403 })
  const requestId = commandId(request)
  const actId = commandResourceId("g", fp, requestId, () => `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`)
  const normalizedNote = note.trim()
  const contentHash = computeContentHash({ fromEntryId, toEntryId, edgeType, note: normalizedNote })
  const r = await submitCommand("ACT_FILED", fp, { actKind: "EDGE", actId, contentHash, fromEntryId, toEntryId, edgeType, note: normalizedNote, provenance: buildProvenance(contributor, clientProvenance) }, requestId)
  if (!r.accepted) {
    if (r.protocol === 1 && r.reason && /already exists|already derivable/.test(r.reason)) await submitCommand("FILING_REFUSED", fp, { actKind: "EDGE", reason: r.reason }, childCommandId(requestId, "filing-refused"))
    const code = r.reason?.includes("slots") || r.reason?.includes("in-flight") ? 429 : 409
    return NextResponse.json({ error: r.reason }, { status: code })
  }
  const edge = await prisma.edge.findUnique({ where: { id: actId } })
  return NextResponse.json({ edge, record: commandReceipt(r), notes: r.notes }, { status: 201 })
}
