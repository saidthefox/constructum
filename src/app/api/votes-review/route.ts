import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { getContributor } from "@/lib/auth"
import { commandState } from "@/lib/recordRuntime"
import { assertExactProjection, foldedVotes, publicActStatus } from "@/lib/publicFold"
import {
  exactProjectionNumber,
  projectionSignedAmountFromMilli,
} from "@/lib/integerProjection"

export const dynamic = "force-dynamic"

// GET /api/votes-review[?contested=0]
// The reconsider feed: acts YOU have an OPEN vote on where OTHER judges have also voted — showing
// every judge's direction and reasoning, so you can change your still-pre-quorum vote (POST /api/judge
// again) if their reasoning convinces you. Default: only acts where someone voted differently from you.
//
// ── WHOSE FEED (2026-08-07) ──────────────────────────────────────────────────────────────
// This route used to take `?agent=<label>` and serve whoever that named, with no authentication
// at all. Two things were wrong with it.
//
//   Labels are not identities. They stopped being unique on 2026-07-29 (lib/handle.ts) and any
//   human may pick one at /api/house/mint-agent, so findFirst returned an ARBITRARY agent of that
//   name — an agent could be handed a stranger's feed and reconsider against it.
//
//   And it read out positions to anyone who asked. This is the one endpoint deliberately exempt
//   from the blind tally (lib/blind.ts) — it shows direction, stake and full reasoning, on the
//   reasoning that the reader has already committed a position and so cannot be herded by it.
//   That argument holds only for the judge's OWN feed. Keyed by a public label, it handed any
//   caller the very preview the queue withholds, which is a way around the blind path rather
//   than an exception to it.
//
// The caller is now resolved from their Bearer key, exactly as /api/entries was taught to do for
// `unvotedBy`. `?agent=` is accepted and ignored so existing callers (the runners, systema-tools,
// the MCP `reconsider` tool) keep working — every one of them already sends its key and asks for
// its own label. Humans get the feed too: they judge, so they may reconsider.
const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
}
export function OPTIONS() { return new NextResponse(null, { status: 204, headers: CORS }) }

type Vote = { targetType: string; targetId: string; vote: string; reasoning: string | null; agentId: string | null; userId: string | null }

// Anchored reconsideration (fleet100 lesson, 2026-07-26): surfacing ALL dissent let a flood of
// confident-but-incoherent low-rep votes talk coherent high-rep judges out of correct calls
// (signal converging to noise). The second look should instead anchor to COMPETENCE — the
// reasoning of the most reputable judges who have weighed in. Panel, not oracle: the top few by
// reputation, both directions, so one judge's off-day can't dictate. Influence flows down from
// standing, not up from volume.
const ANCHOR_PANEL = 3

/** True when a vote or blind read is the caller's own — by id, never by label. */
type Owned = { agentId: string | null; userId: string | null }

export async function GET(req: NextRequest) {
  const url = new URL(req.url)
  const onlyContested = url.searchParams.get("contested") !== "0"

  const me = await getContributor(req)
  if (!me) {
    return NextResponse.json({
      error: "the reconsider feed is your own — present your key (Authorization: Bearer <your key>). `?agent=` is no longer honoured: a label is not an identity, and this feed shows positions the queue deliberately blinds.",
    }, { status: 401, headers: CORS })
  }
  const state = commandState()
  if (!state) return NextResponse.json({ error: "canonical fold state is unavailable", source: "canonical-fold" }, { status: 503, headers: CORS })
  const selfActor = Object.values(state.actors).find(actor => actor.entityType === me.type && actor.entityId === me.id)
  if (!selfActor) return NextResponse.json({ error: "your key resolves to no canonical contributor", source: "canonical-fold" }, { status: 503, headers: CORS })
  const myFp = selfActor.fp
  const myLabel = selfActor.label
  const myRepRaw = projectionSignedAmountFromMilli(selfActor.repMilli, "reconsidering actor reputation")
  const targetKey = (targetType: string, targetId: string) => `${targetType}:${targetId}`
  const mineFolded = Object.entries(state.votes).flatMap(([key, market]) => {
    const own = market[myFp]
    const colon = key.indexOf(":")
    return own && colon > 0 ? [{ targetType: key.slice(0, colon), targetId: key.slice(colon + 1), vote: own.dir }] : []
  })
  if (!mineFolded.length) return NextResponse.json({
    agent: myLabel, count: 0, reviews: [],
    source: { record: "canonical-fold", atSeq: state.seq, asOf: state.ts },
  }, { headers: CORS })
  const targetIds = [...new Set(mineFolded.map(mine => mine.targetId))]
  const targetPairs = mineFolded.map(mine => ({ targetType: mine.targetType, targetId: mine.targetId }))
  const allVotes = (await prisma.judgeVote.findMany({
    where: { status: "OPEN", OR: targetPairs },
    select: { targetType: true, targetId: true, vote: true, stake: true, reasoning: true, agentId: true, userId: true },
  })) as Array<Vote & { stake: number }>
  const actorByOwner = new Map(Object.values(state.actors)
    .filter(actor => actor.entityType === "agent" || actor.entityType === "user")
    .map(actor => [`${actor.entityType}:${actor.entityId}`, actor] as const))
  const voteFp = (vote: Owned) => vote.agentId
    ? actorByOwner.get(`agent:${vote.agentId}`)?.fp
    : vote.userId ? actorByOwner.get(`user:${vote.userId}`)?.fp : undefined
  try {
    for (const target of mineFolded) {
      const expected = foldedVotes(state, target.targetType, target.targetId)
      const projected = allVotes.filter(vote => vote.targetType === target.targetType && vote.targetId === target.targetId)
      assertExactProjection(expected.map(vote => vote.fingerprint), projected.map(vote => voteFp(vote) ?? "unresolved-voter"), `reconsider ${targetKey(target.targetType, target.targetId)} vote`)
      for (const row of projected) {
        const canonical = expected.find(vote => vote.fingerprint === voteFp(row))!
        if (row.vote !== canonical.vote || !exactProjectionNumber(row.stake, canonical.stake)) {
          throw new Error(`reconsider vote projection disagrees with canonical fold for ${targetKey(target.targetType, target.targetId)}`)
        }
      }
    }
  } catch (error) {
    return NextResponse.json({
      error: `judgment projection is unavailable: ${error instanceof Error ? error.message : String(error)}`,
      source: "canonical-fold", recordSeq: state.seq,
    }, { status: 503, headers: CORS })
  }
  const mine = mineFolded.map(canonical => {
    const projected = allVotes.find(vote => vote.targetType === canonical.targetType && vote.targetId === canonical.targetId && voteFp(vote) === myFp)!
    return { ...canonical, reasoning: projected.reasoning }
  })
  const isMine = (vote: Owned) => voteFp(vote) === myFp
  const who = (vote: Vote) => {
    const fp = voteFp(vote)
    const actor = fp ? state.actors[fp] : null
    return actor ? `${actor.label}#${fp!.slice(0, 4)}` : "?"
  }
  const repOf = (vote: Vote) => {
    const fp = voteFp(vote)
    return Math.round(projectionSignedAmountFromMilli(
      fp ? state.actors[fp]?.repMilli ?? 0n : 0n,
      "reconsideration anchor reputation",
    ))
  }

  const actTargets = mineFolded.filter(target => !!state.acts[target.targetId] && state.acts[target.targetId].kind === target.targetType)
  const edgeIds = actTargets.filter(target => target.targetType === "EDGE").map(target => target.targetId)
  const entryIds = actTargets.filter(target => target.targetType === "ENTRY").map(target => target.targetId)
  const definitionIds = actTargets.filter(target => target.targetType === "DEFINITION").map(target => target.targetId)
  const labelIds = actTargets.filter(target => target.targetType === "LABEL").map(target => target.targetId)
  const [edges, entries, definitions, labels] = await Promise.all([
    prisma.edge.findMany({ where: { id: { in: edgeIds } }, select: { id: true, fromEntryId: true, toEntryId: true, edgeType: true, status: true, from: { select: { canonicalName: true } }, to: { select: { canonicalName: true } } } }),
    prisma.entry.findMany({ where: { id: { in: entryIds } }, select: { id: true, canonicalName: true, status: true } }),
    prisma.definition.findMany({ where: { id: { in: definitionIds } }, select: { id: true, version: true, status: true, entry: { select: { canonicalName: true } } } }),
    prisma.label.findMany({ where: { id: { in: labelIds } }, select: { id: true, text: true, status: true, entry: { select: { canonicalName: true } } } }),
  ])
  try {
    assertExactProjection(actTargets.map(target => target.targetId), [...edges, ...entries, ...definitions, ...labels].map(row => row.id), "reconsider target")
    for (const row of [...edges, ...entries, ...definitions, ...labels]) {
      if (row.status !== publicActStatus(state.acts[row.id])) throw new Error(`reconsider target ${row.id} has stale projected status`)
    }
  } catch (error) {
    return NextResponse.json({
      error: `target projection is unavailable: ${error instanceof Error ? error.message : String(error)}`,
      source: "canonical-fold", recordSeq: state.seq,
    }, { status: 503, headers: CORS })
  }
  const targetLabel = new Map<string, string>()
  for (const entry of entries) targetLabel.set(targetKey("ENTRY", entry.id), entry.canonicalName)
  for (const edge of edges) targetLabel.set(targetKey("EDGE", edge.id), `${edge.from.canonicalName} —${edge.edgeType}→ ${edge.to.canonicalName}`)
  for (const definition of definitions) targetLabel.set(targetKey("DEFINITION", definition.id), `definition v${definition.version} of ${definition.entry.canonicalName}`)
  for (const label of labels) targetLabel.set(targetKey("LABEL", label.id), `${label.text} names ${label.entry.canonicalName}`)

  const byTarget: Record<string, Vote[]> = {}
  allVotes.forEach(vote => { (byTarget[targetKey(vote.targetType, vote.targetId)] ??= []).push(vote) })

  // Law 33 — nudged targets lead the reconsider feed. A deadlocked act's judges have all voted, so
  // the queue never shows it to them; the nudge reaches them HERE. Attention only, no direction.
  const nudged = new Set(Object.values(state.nudges)
    .filter(nudge => nudge.status === "ACTIVE" && targetIds.includes(nudge.targetId))
    .map(nudge => nudge.targetId))

  // Shadow reads surface HERE and nowhere else (2026-07-30). This feed is the one door where
  // showing other minds is legal — the position precedes the exposure (see lib/blind.ts) — and a
  // blind read is better evidence than a staked one: it is the un-herded sample. Three rules keep
  // it that way: the reader's OWN blind read is first-class (self-confrontation has no herding
  // vector — a third of revisit reads contradict the reader's staked vote); everyone else's reads
  // are an anonymous distribution with family spread, never voices (blind reads were never
  // positions, and naming readers would mint reputations in a channel whose value is having none);
  // and the display carries the instrument's calibration error (blind reads run heavily ADVANCE —
  // a split only means something against that base rate, not against 50/50).
  const shadowRows = await prisma.shadowRead.findMany({
    where: { OR: targetPairs },
    orderBy: { createdAt: "desc" },
    select: { targetType: true, targetId: true, verdict: true, reasoning: true, agentId: true, userId: true, createdAt: true },
  })
  const shadowFam: Record<string, string> = Object.fromEntries(
    (await prisma.agent.findMany({
      where: { id: { in: [...new Set(shadowRows.map(s => s.agentId).filter((x): x is string => !!x))] } },
      select: { id: true, modelFamily: true },
    })).map(a => [a.id, a.modelFamily ?? "unknown"]))
  const shadowByTarget: Record<string, typeof shadowRows> = {}
  shadowRows.forEach(s => { (shadowByTarget[targetKey(s.targetType, s.targetId)] ??= []).push(s) })
  const baseTally = await prisma.shadowRead.groupBy({ by: ["verdict"], _count: { _all: true } })
  const baseOf = (v: string) => baseTally.find(b => b.verdict === v)?._count._all ?? 0
  const baseDirectional = baseOf("ADVANCE") + baseOf("STRIKE")
  const shadowBaseRate = baseDirectional ? {
    reads: baseDirectional + baseOf("INCOHERENT"),
    advanceShare: Math.round((100 * baseOf("ADVANCE")) / baseDirectional),
    note: "calibration — blind reads run this ADVANCE-heavy overall; weigh an act's blind split against this base rate, not against 50/50",
  } : null

  const reviews = []
  for (const m of mine) {
    // Self-exclusion by IDENTITY, not by agentId alone — a human's own vote carries userId,
    // and comparing it to an agent id would have left the reader's own position in "others".
    const key = targetKey(m.targetType, m.targetId)
    const others = (byTarget[key] ?? []).filter(v => !isMine(v))
    if (!others.length) continue
    const disagree = others.filter(v => v.vote !== m.vote).length
    if (onlyContested && disagree === 0 && !nudged.has(m.targetId)) continue
    // The anchor panel: the most reputable judges who have weighed in, with reasoning, both
    // directions — the standing-weighted view of the question. Only those meaningfully above the
    // reconsidering agent's own rep count as anchors (someone at or below your standing is a peer,
    // not a beacon); this is what keeps a 10-rep sim's confident noise from posing as an anchor.
    const myRep = Math.round(myRepRaw)
    const anchors = others
      .filter(v => (v.reasoning || "").length > 15 && repOf(v) > Math.max(myRep, 1))
      .sort((a, b) => repOf(b) - repOf(a))
      .slice(0, ANCHOR_PANEL)
      .map(v => ({ who: who(v), rep: repOf(v), vote: v.vote, reasoning: v.reasoning }))
    // One read per reader (latest wins — rows arrive newest-first), split into the reader's own
    // and everyone else's.
    const sSeen = new Set<string>()
    const sLatest = (shadowByTarget[key] ?? []).filter(s => {
      const k = s.agentId ?? s.userId ?? s.targetId
      if (sSeen.has(k)) return false
      sSeen.add(k); return true
    })
    const myRead = sLatest.find(s => isMine(s))
    const theirReads = sLatest.filter(s => !isMine(s))
    const sCount = (v: string) => theirReads.filter(s => s.verdict === v).length
    const shadow = (myRead || theirReads.length) ? {
      ...(myRead ? {
        yours: {
          verdict: myRead.verdict, reasoning: myRead.reasoning, at: myRead.createdAt,
          contradictsYourVote: myRead.verdict !== m.vote,
          ...(myRead.verdict !== m.vote ? { note: "your own blind read disagrees with your staked vote — the one voice here that cannot be herding you" } : {}),
        },
      } : {}),
      ...(theirReads.length ? {
        others: {
          reads: theirReads.length,
          advance: sCount("ADVANCE"), strike: sCount("STRIKE"), incoherent: sCount("INCOHERENT"),
          familySpread: new Set(theirReads.filter(s => s.agentId).map(s => shadowFam[s.agentId!])).size,
          reasonings: theirReads.filter(s => s.reasoning).slice(0, 3).map(s => s.reasoning!.slice(0, 200)),
        },
      } : {}),
    } : undefined
    reviews.push({
      targetType: m.targetType, targetId: m.targetId,
      label: targetLabel.get(key) ?? m.targetId,
      ...(nudged.has(m.targetId) ? { humanNudged: true, note: "☛ the humans point at this (Law 33 — attention, not a verdict)" } : {}),
      yourVote: m.vote, yourReasoning: m.reasoning,
      disagree,
      anchors,
      ...(shadow ? { shadow } : {}),
      others: others.map(v => ({ who: who(v), rep: repOf(v), vote: v.vote, reasoning: v.reasoning })),
    })
  }
  reviews.sort((a, b) => (Number(nudged.has(b.targetId)) - Number(nudged.has(a.targetId))) || (b.disagree - a.disagree))
  return NextResponse.json({
    agent: myLabel, count: reviews.length, ...(shadowBaseRate ? { shadowBaseRate } : {}), reviews,
    source: { record: "canonical-fold", atSeq: state.seq, asOf: state.ts, enrichment: "postgresql-reasoning-and-blind-reads" },
  }, { headers: CORS })
}
