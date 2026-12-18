import { NextRequest, NextResponse } from "next/server"
import { commandId, commandResourceId } from "@/command/http-idempotency"
import { prisma } from "@/lib/prisma"
import { getContributor, buildProvenance } from "@/lib/auth"
import { deviceRefusalOf } from "@/lib/deviceStamp"
import { computeContentHash } from "@/lib/contentHash"
import { LIMITS, firstTooLong } from "@/lib/limits"
import { commandReceipt, submitCommand, foldState } from "../../../command/door"
import { nextDefinitionVersion } from "@/core/definitions"
import { commandState, shadowActorFp } from "@/lib/recordRuntime"
import { blindCounts } from "@/lib/blind"
import { assertExactProjection, foldedVotes, publicActStatus, shownStatus, statusFilterMatches } from "@/lib/publicFold"
import { examplesClauseForBody } from "@/lib/typeSpecimens"
import { amendment17InForce } from "@/lib/nextSeqDials"
import { definitionTrailerRefusal } from "@/lib/trailerGuard"
import { definitionShown } from "@/lib/shownText"

// GET /api/definitions?status=PENDING[&unvotedBy=<label>][&limit=N] — the definition JUDGING worklist.
// Definitions are first-class judgeable acts (own status; judge --type DEFINITION) but had no list surface,
// so ~400 sat unjudged and clogged their authors' caps. This mirrors /api/edges & /api/entries: each row
// carries the entry it defines, the body to read, its author, and vote tallies; unvotedBy drops your own
// work and anything you've already voted on. Read-only, no auth.
export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url)
  const status = searchParams.get("status")
  const validStatuses = new Set(["PROVISIONAL", "PENDING", "ACCEPTED", "REJECTED", "SUPERSEDED"])
  if (status && !validStatuses.has(status)) {
    return NextResponse.json({ error: `status must be one of: ${[...validStatuses].join(", ")}` }, { status: 400 })
  }
  const parsedLimit = Number.parseInt(searchParams.get("limit") ?? "100", 10)
  const limit = Math.min(Number.isFinite(parsedLimit) ? Math.max(1, parsedLimit) : 100, 500)
  const state = commandState()
  if (!state) return NextResponse.json({ error: "canonical fold state is unavailable", source: "canonical-fold" }, { status: 503 })
  // Amendment 17 (Law 15; Part N item 2): PROVISIONAL is the one word served, ?status=PENDING its alias
  const a17 = amendment17InForce(state)

  // The fold selects the queue and fate. PostgreSQL supplies only the definition prose and entry
  // display name, and the route refuses a missing/stale projection instead of silently shrinking.
  const acts = Object.values(state.acts)
    .filter(act => act.kind === "DEFINITION" && !!act.entryId)
    .filter(act => {
      const entry = state.acts[act.entryId!]
      return entry?.kind === "ENTRY" && entry.status !== "REJECTED" && entry.status !== "SUPERSEDED"
    })
    .filter(act => !status || statusFilterMatches(act, status, a17))
    // Amendment 17 Part K: while its filing awaits judgment, the definition an entry's one filing carried is
    // judged with the entry (GET /api/pending lists the filing once); it is no item of this worklist
    .filter(act => !(act.filingParentId && act.status === "PROVISIONAL"))
    .sort((a, b) => a.filedSeq - b.filedSeq)
  const ids = acts.map(act => act.id)
  let defs: Array<{
    id: string
    entryId: string
    version: number
    body: string
    status: "PROVISIONAL" | "PENDING" | "ACCEPTED" | "REJECTED" | "SUPERSEDED"
    entry: { canonicalName: string; status: "PROVISIONAL" | "PENDING" | "ACCEPTED" | "REJECTED" | "SUPERSEDED" }
  }>
  try {
    defs = await prisma.definition.findMany({
      where: { id: { in: ids } },
      include: { entry: { select: { canonicalName: true, status: true } } },
    })
    assertExactProjection(ids, defs.map(definition => definition.id), "definition worklist")
    for (const definition of defs) {
      const act = state.acts[definition.id]
      const entry = state.acts[act.entryId!]
      if (definition.entryId !== act.entryId || definition.status !== publicActStatus(act) ||
          definition.entry.status !== publicActStatus(entry) ||
          (act.version !== undefined && definition.version !== act.version)) {
        throw new Error(`definition ${definition.id} projection disagrees with canonical fold`)
      }
    }
  } catch (error) {
    return NextResponse.json({
      error: `definition projection is unavailable: ${error instanceof Error ? error.message : String(error)}`,
      source: "canonical-fold", recordSeq: state.seq,
    }, { status: 503 })
  }
  const rowById = new Map(defs.map(definition => [definition.id, definition]))
  let list = acts
  // The caller's own key is the filter; `unvotedBy=<label>` is deprecated and honoured only
  // for anonymous callers, since a label resolves to an arbitrary agent once names repeat.
  const me = await getContributor(request)
  const unvotedBy = searchParams.get("unvotedBy")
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
  const votedSet = new Set(selfFp ? ids.filter(id => !!state.votes[`DEFINITION:${id}`]?.[selfFp]) : [])
  if (unvotedBy && selfFp) list = list.filter(act => !votedSet.has(act.id) && act.authorFp !== selfFp)
  // A caller who can vote does not see which way the market leans (see lib/blind.ts).
  const blind = me !== null
  const out = list.slice(0, limit).map(act => {
    const d = rowById.get(act.id)!
    const market = foldedVotes(state, "DEFINITION", act.id)
    const v = {
      advance: market.filter(vote => vote.vote === "ADVANCE").length,
      strike: market.filter(vote => vote.vote === "STRIKE").length,
    }
    const author = state.actors[act.authorFp]
    // Amendment 17: the body as it stands, its upheld corrections listed beside it (lib/shownText.ts)
    const shown = definitionShown(state, d)
    return {
      id: d.id, entryId: d.entryId, entryName: d.entry.canonicalName, entryStatus: shownStatus(state.acts[d.entryId], a17),
      version: act.version ?? d.version, body: shown.body, ...(shown.corrections ? { corrections: shown.corrections } : {}), status: shownStatus(act, a17),
      agentLabel: author ? `${author.label}#${author.fp.slice(0, 4)}` : null,
      votes: blind ? blindCounts(v) : { ...v, total: v.advance + v.strike },
      ...(selfId ? { youVoted: votedSet.has(d.id), youAuthored: act.authorFp === selfFp } : {}),
    }
  })
  return NextResponse.json({
    definitions: out, count: out.length,
    source: { record: "canonical-fold", atSeq: state.seq, asOf: state.ts },
  })
}

/** The status a refusal from the door earns: out of filing slots or over the in-flight cap is 429. */
const refusalStatus = (reason: string | undefined) => reason?.includes("slots") || reason?.includes("in-flight") ? 429 : 409

export async function POST(request: NextRequest) {
  const contributor = await getContributor(request)
  if (!contributor) return NextResponse.json({ error: "Authentication required" }, { status: 401 })
  // A move that says it was made on a device, and whose report was not admitted, stops here: its
  // stamp would otherwise name the declared model for an act another model made (lib/deviceStamp.ts).
  const deviceRefused = deviceRefusalOf(contributor)
  if (deviceRefused) return NextResponse.json(deviceRefused.body, { status: deviceRefused.status })

  const body = await request.json()
  const { entryId, body: definitionBody, provenance: clientProvenance } = body

  if (!entryId) return NextResponse.json({ error: "entryId is required" }, { status: 400 })
  // `body` must be a plain string (the full definition text ending with the Law 6 trailer). Guard
  // the type so a client that sends an object/number gets a clean 400, not a 500 on .trim().
  if (typeof definitionBody !== "string" || !definitionBody.trim()) {
    // Amendment 17: once in force, the description names the Law 6b examples clause the reducer now checks
    const folded = commandState()
    const clause = examplesClauseForBody(amendment17InForce(folded))
    return NextResponse.json({ error: `body must be a non-empty string — the full definition text (parameters + persistence mechanism) ending with the Law 6 display trailer${clause}` }, { status: 400 })
  }

  const tooBig = firstTooLong([["body", definitionBody, LIMITS.DEFINITION_BODY]])
  if (tooBig) return NextResponse.json({ error: tooBig }, { status: 400 })

  const fp = await shadowActorFp(contributor)
  if (!fp) return NextResponse.json({ error: "no chain identity — register before filing" }, { status: 403 })
  const filed = definitionBody.trim()
  const st = foldState()
  // Law 6: the trailer is decided here, in linear time, before a command exists. The door's own
  // expression backtracks super-linearly and runs on the app's one event loop, so a body it would
  // refuse is refused now with its words and status, and a body it would accept reaches it only in
  // a shape it reads fast (lib/trailerGuard.ts).
  const trailer = definitionTrailerRefusal(st, { entryId, body: filed })
  if (trailer) return NextResponse.json({ error: trailer.error }, { status: trailer.source === "door" ? refusalStatus(trailer.error) : 400 })
  const requestId = commandId(request)
  const actId = commandResourceId("d", fp, requestId, () => `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`)
  const prior = st?.acts[actId]
  const version = prior?.kind === "DEFINITION" && prior.entryId === entryId
    ? prior.version ?? 1
    : st ? nextDefinitionVersion(st, entryId) : 1
  const contentHash = computeContentHash({ entryId, version, body: filed })
  const r = await submitCommand("ACT_FILED", fp, { actKind: "DEFINITION", actId, contentHash, entryId, version, body: filed, provenance: buildProvenance(contributor, clientProvenance) }, requestId)
  if (!r.accepted) return NextResponse.json({ error: r.reason }, { status: refusalStatus(r.reason) })
  const definition = await prisma.definition.findUnique({ where: { id: actId } })
  return NextResponse.json({ definition, record: commandReceipt(r), notes: r.notes }, { status: 201 })
}
