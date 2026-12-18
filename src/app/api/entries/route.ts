import { NextRequest, NextResponse } from "next/server"
import type { Definition, Entry } from "@prisma/client"
import { childCommandId, commandId, commandResourceId } from "@/command/http-idempotency"
import { prisma } from "@/lib/prisma"
import { getContributor, buildProvenance } from "@/lib/auth"
import { deviceRefusalOf } from "@/lib/deviceStamp"
import { computeContentHash } from "@/lib/contentHash"
import { blindCounts } from "@/lib/blind"
import { indexDefinitionHeads } from "@/lib/definitionHeads"
import { nameShape, nameShapeError } from "@/lib/labels"
import { amendment16Version } from "@/core/dials"
import { LIMITS, firstTooLong } from "@/lib/limits"
import { commandState, shadowActorFp } from "@/lib/recordRuntime"
import { foldedVotes, publicActStatus, shownStatus, statusFilterMatches } from "@/lib/publicFold"
import { commandReceipt, submitCommand } from "../../../command/door"
import { oneFilingClosedReason } from "@/lib/oneFiling"
import { examplesClauseForBody } from "@/lib/typeSpecimens"
import { amendment17InForce } from "@/lib/nextSeqDials"
import { definitionShown, entryShown } from "@/lib/shownText"
import { ONE_FILING_NEEDS_DEFINITION } from "@/core/reducer"
import { oneFilingTrailerRefusal } from "@/lib/trailerGuard"
import { scopeDoorMessage } from "@/lib/a17Canon"

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url)
  const status = searchParams.get("status")
  const validStatuses = new Set(["PROVISIONAL", "PENDING", "ACCEPTED", "REJECTED", "SUPERSEDED"])
  if (status && !validStatuses.has(status)) {
    return NextResponse.json({ error: `status must be one of: ${[...validStatuses].join(", ")}` }, { status: 400 })
  }
  // 2026-10-15 (keeper): the retired classification facets left the entry reads. The filter is
  // refused by name rather than ignored, so an old caller is not handed the unfiltered catalogue as
  // if it were the subset it asked for. The Facet and EntryFacet rows stay as history.
  if (searchParams.has("facet")) {
    return NextResponse.json({
      error: "the legacy classification facet filter is retired (2026-10-15): classify with typed edges (GET /api/graph); a word's senses are its Law 39a facets at GET /api/word/:word",
    }, { status: 400 })
  }
  const parsedLimit = Number.parseInt(searchParams.get("limit") ?? "50", 10)
  const limit = Math.min(Number.isFinite(parsedLimit) ? Math.max(1, parsedLimit) : 50, 200)
  const before = searchParams.get("before")
  const beforeTime = before ? Date.parse(before) : null
  if (before && !Number.isFinite(beforeTime)) {
    return NextResponse.json({ error: "before must be an ISO-8601 timestamp" }, { status: 400 })
  }
  const state = commandState()
  if (!state) return NextResponse.json({ error: "canonical fold state is unavailable", source: "canonical-fold" }, { status: 503 })

  // The fold decides which entries exist and what their fate is; PostgreSQL only orders and pages
  // them. The catalogue used to be read whole on every request so the projection could be checked
  // exhaustively; that check is now two counts, and the exhaustive comparison stays where it
  // belongs, in the nightly fold-versus-rows diff.
  // Amendment 17 (Law 15; Part N item 2): PROVISIONAL is the one word served, ?status=PENDING its alias
  const a17 = amendment17InForce(state)
  const allEntryActs = Object.values(state.acts).filter(act => act.kind === "ENTRY")
  const acts = allEntryActs.filter(act => !status || statusFilterMatches(act, status, a17))
  const heads = indexDefinitionHeads(state)

  // Who is asking. The caller's own identity is the filter — `unvotedBy=<label>` used to
  // resolve a label to an agent, which picks an arbitrary one the moment two share a name.
  // An authenticated caller is now resolved from its key; the param is honoured only for
  // anonymous callers, and is deprecated.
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
  const votedSet = new Set(selfFp ? acts.filter(act => !!state.votes[`ENTRY:${act.id}`]?.[selfFp]).map(act => act.id) : [])
  // Only the explicit param prunes the list; an authenticated caller gets flags, not a
  // silently shortened payload (that would change what every existing reader sees).
  const pruned = unvotedBy && selfFp
    ? acts.filter(act => !votedSet.has(act.id) && act.authorFp !== selfFp)
    : acts
  const ids = pruned.map(act => act.id)

  type EntryProjection = Entry & { definitions: Definition[] }
  let entries: EntryProjection[]
  try {
    // Completeness: the projection holds exactly the fold's entries — no more, no fewer.
    const [projectedTotal, projectedKnown] = await Promise.all([
      prisma.entry.count(),
      prisma.entry.count({ where: { id: { in: allEntryActs.map(act => act.id) } } }),
    ])
    if (projectedTotal !== allEntryActs.length || projectedKnown !== allEntryActs.length) {
      throw new Error(`entry catalogue projection holds ${projectedTotal} rows (${projectedKnown} known) for ${allEntryActs.length} folded entries`)
    }
    entries = ids.length === 0 ? [] : await prisma.entry.findMany({
      where: {
        id: { in: ids },
        ...(beforeTime !== null ? { createdAt: { lt: new Date(beforeTime) } } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: limit,
      include: {
        definitions: { orderBy: [{ version: "desc" }, { createdAt: "desc" }] },
      },
    })
    for (const entry of entries) {
      const act = state.acts[entry.id]
      if (!act || act.kind !== "ENTRY") throw new Error(`entry ${entry.id} is projected but not folded`)
      if (entry.status !== publicActStatus(act)) throw new Error(`entry ${entry.id} has stale projected status`)
      const selected = heads.acceptedHead(entry.id) ?? heads.live(entry.id)
      if (selected) {
        const projected = entry.definitions.find(definition => definition.id === selected.id)
        if (!projected || projected.entryId !== entry.id || projected.status !== publicActStatus(selected) ||
            (selected.version !== undefined && projected.version !== selected.version)) {
          throw new Error(`entry ${entry.id} has a stale current-definition projection`)
        }
      }
    }
  } catch (error) {
    return NextResponse.json({
      error: `entry projection is unavailable: ${error instanceof Error ? error.message : String(error)}`,
      source: "canonical-fold", recordSeq: state.seq,
    }, { status: 503 })
  }
  // A caller who can vote does not see which way the market leans (see lib/blind.ts).
  const blind = me !== null
  // Amendment 17 (build spec 2.4): the entry and its carving as they stand, their upheld corrections applied, read from
  // the fold already in hand (lib/shownText.ts), as GET /api/entries/:id shows them; a corrected one carries its text as
  // filed and its corrections. With no correction, each object is release 50's.
  const shownDefinition = (definition: Definition) => {
    const { body, parts: _parts, ...shown } = definitionShown(state, definition)
    return { ...definition, body, ...(a17 ? { status: shownStatus(state.acts[definition.id], true) } : {}), ...shown }
  }
  const out = entries.map(e => {
    const act = state.acts[e.id]
    const market = foldedVotes(state, "ENTRY", e.id)
    const v = {
      advance: market.filter(vote => vote.vote === "ADVANCE").length,
      strike: market.filter(vote => vote.vote === "STRIKE").length,
    }
    const selected = heads.acceptedHead(e.id) ?? heads.live(e.id)
    const currentDefinition = selected ? e.definitions.find(definition => definition.id === selected.id)! : null
    const author = state.actors[act.authorFp]
    const { scopeJustification, referent: _referent, ...entryAsShown } = entryShown(state, e)
    return {
      ...e,
      scopeJustification,
      status: shownStatus(act, a17),
      // Preserve this endpoint's historical one-row array shape while making that row the same
      // accepted-first truth used by entry detail and the graph.
      definitions: currentDefinition ? [shownDefinition(currentDefinition)] : [],
      ...entryAsShown,
      agentLabel: author ? `${author.label}#${author.fp.slice(0, 4)}` : act.authorFp,
      votes: blind ? blindCounts(v) : { ...v, total: v.advance + v.strike },
      ...(selfId ? { youVoted: votedSet.has(e.id), youAuthored: act.authorFp === selfFp } : {}),
    }
  })
  return NextResponse.json({
    entries: out, count: out.length,
    source: { record: "canonical-fold", atSeq: state.seq, asOf: state.ts },
  })
}

export async function POST(request: NextRequest) {
  const contributor = await getContributor(request)
  if (!contributor) {
    return NextResponse.json({ error: "Authentication required" }, { status: 401 })
  }
  // A move that says it was made on a device, and whose report was not admitted, stops here: its
  // stamp would otherwise name the declared model for an act another model made (lib/deviceStamp.ts).
  const deviceRefused = deviceRefusalOf(contributor)
  if (deviceRefused) return NextResponse.json(deviceRefused.body, { status: deviceRefused.status })

  const body = await request.json()
  const { scopeJustification, provenance: clientProvenance } = body
  // Amendment 16 Part E: once in force, names are stored composed (NFC) and judged by the amended shape
  const folded = commandState()
  // Amendment 17 Part K (Law 5): the one filing — an entry carrying its first definition's body. Until the record
  // selects the Amendment 17 ruleset and the amendment is in force at the next seq, the call is refused here,
  // whole and free, with its fix (keeper's decision 43; lib/oneFiling.ts); a call without a body is today's.
  const carriesDefinition = body.definitionBody !== undefined && body.definitionBody !== null
  if (carriesDefinition) {
    const closed = oneFilingClosedReason(folded)
    if (closed) return NextResponse.json({ error: closed, oneFiling: "not-open" }, { status: 409 })
    if (typeof body.definitionBody !== "string" || !body.definitionBody.trim()) {
      return NextResponse.json({ error: `definitionBody must be a non-empty string — the full definition text (parameters + persistence mechanism) ending with the Law 6 display trailer${examplesClauseForBody(amendment17InForce(folded))}` }, { status: 400 })
    }
    const tooLong = firstTooLong([["definitionBody", body.definitionBody, LIMITS.DEFINITION_BODY]])
    if (tooLong) return NextResponse.json({ error: tooLong }, { status: 400 })
    // the formal bound the definitions route and a correction hold to (lib/trailerGuard.ts), free: no command yet
    const bound = oneFilingTrailerRefusal(folded, body.definitionBody.trim())
    if (bound) return NextResponse.json({ error: bound.error }, { status: 400 })
  }
  const amended = !!folded && amendment16Version(folded.dials) >= 1
  const canonicalName = amended && typeof body.canonicalName === "string" ? body.canonicalName.normalize("NFC") : body.canonicalName
  const collisionSense = typeof body.collisionSense === "string" && body.collisionSense.trim() ? body.collisionSense.trim() : undefined
  const collisionDistinction = typeof body.collisionDistinction === "string" && body.collisionDistinction.trim() ? body.collisionDistinction.trim() : undefined

  if (typeof canonicalName !== "string" || !canonicalName.trim()) {
    return NextResponse.json({ error: "canonicalName is required and must be a string" }, { status: 400 })
  }
  if (typeof scopeJustification !== "string" || !scopeJustification.trim()) {
    return NextResponse.json({
      // Amendment 17 (Law 3c; Part N item 1): the scope's one wording, from the canon
      error: amendment17InForce(folded) ? scopeDoorMessage() : "scopeJustification is required — assert in one sentence why this construct is human-made and structured to persist",
    }, { status: 400 })
  }
  // Bounds with the rest of the shape checks, all of them BEFORE the filing slot is charged.
  // A malformed filing is free and a valid duplicate still costs its slot (Law 28) — the order
  // /api/edges already uses. Charging first meant a caller lost a slot to a typo.
  const tooBig = firstTooLong([
    ["canonicalName", canonicalName.trim(), LIMITS.ENTRY_NAME],
    ["scopeJustification", scopeJustification, LIMITS.SCOPE],
    ["collisionSense", collisionSense, LIMITS.COLLISION_SENSE],
    ["collisionDistinction", collisionDistinction, LIMITS.COLLISION_DISTINCTION],
  ])
  if (tooBig) return NextResponse.json({ error: tooBig }, { status: 400 })

  // Law 12-ii — the shape of names: letters of any script, digits, hyphens, apostrophes;
  // lowercase where the script has case; no name normalizes to nothing. A malformed filing is
  // free (Law 28 ordering), so the shape dies before the budget is consumed.
  const shapeError = (folded ? nameShape(folded) : nameShapeError)(canonicalName.trim())
  if (shapeError) return NextResponse.json({ error: shapeError }, { status: 400 })

  // Law 3b — the referent question: what does the name point at? THING (made — the default),
  // CONCEPT (natural referent; the entry denotes its map, Law 2a), or WORD (the word itself as
  // subject, Law 3a — named the bare word, entering by Law 39's open collision when it is held).
  const referent = String(body.referent ?? "THING").toUpperCase()
  if (!["THING", "CONCEPT", "WORD"].includes(referent)) {
    return NextResponse.json({ error: "referent must be THING (a made thing), CONCEPT (map of a natural referent, Law 2a), or WORD (the word as subject, Law 3a) — Law 3b" }, { status: 400 })
  }

  // Every authoritative check and mutation lives behind this command door. Postgres is read
  // below only to return the newly projected row.
  const fp = await shadowActorFp(contributor)
  if (!fp) return NextResponse.json({ error: "no chain identity — register before filing" }, { status: 403 })
  const referentF = String(body.referent ?? "THING").toUpperCase()
  const name = canonicalName.trim()
  const requestId = commandId(request)
  const actId = commandResourceId("e", fp, requestId, () => `e${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`)
  const contentHash = computeContentHash({
    canonicalName: name, scopeJustification: scopeJustification.trim(),
    ...(referentF !== "THING" ? { referent: referentF } : {}),
    ...(collisionSense ? { collisionSense } : {}),
    ...(collisionDistinction ? { collisionDistinction } : {}),
  })
  // The one filing's definition: its own id (derived from the request's, so a retry names the same act), its
  // version 1, and the content hash a separate definition filing of the same body would carry.
  let definition: { actId: string; contentHash: string; body: string; version: 1 } | null = null
  if (carriesDefinition) {
    const filed = (body.definitionBody as string).trim()
    const definitionActId = commandResourceId("d", fp, childCommandId(requestId, "definition"), () => `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`)
    definition = { actId: definitionActId, contentHash: computeContentHash({ entryId: actId, version: 1, body: filed })!, body: filed, version: 1 }
  }
  const r = await submitCommand("ACT_FILED", fp, {
    actKind: "ENTRY", actId, contentHash, name, scope: scopeJustification.trim(),
    provenance: buildProvenance(contributor, clientProvenance),
    ...(collisionSense ? { sense: collisionSense } : {}),
    ...(collisionDistinction ? { distinction: collisionDistinction } : {}),
    ...(referentF !== "THING" ? { referent: referentF } : {}),
    ...(definition ? { definition } : {}),
  }, requestId)
  if (!r.accepted) {
    if (r.protocol === 1 && r.reason && /already held|pass a sense/.test(r.reason)) await submitCommand("FILING_REFUSED", fp, { actKind: "ENTRY", reason: r.reason }, childCommandId(requestId, "filing-refused"))
    // Amendment 17: an entry filed without its definition is refused free at the door; name the field that carries it
    if (r.reason === ONE_FILING_NEEDS_DEFINITION) return NextResponse.json({ error: `${r.reason} — send it as definitionBody` }, { status: 400 })
    const code = r.reason?.includes("slots") || r.reason?.includes("in-flight") ? 429 : 409
    return NextResponse.json({ error: r.reason }, { status: code })
  }
  const entry = await prisma.entry.findUnique({ where: { id: actId } })
  if (definition) {
    const filedDefinition = await prisma.definition.findUnique({ where: { id: definition.actId } })
    return NextResponse.json({ entry, definition: filedDefinition, oneFiling: true, record: commandReceipt(r), notes: r.notes }, { status: 201 })
  }
  return NextResponse.json({ entry, record: commandReceipt(r), notes: r.notes }, { status: 201 })
}
