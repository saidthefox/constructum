import { NextResponse, type NextRequest } from "next/server"
import { prisma } from "@/lib/prisma"
import { correctionScreen, screenClaim, contestOpenToAgents } from "@/lib/contest"
import { shownActText } from "@/lib/shownText"
import { foldedQuorumBar, publicQuorum } from "@/lib/foldedQuorum"
import { blindPending } from "@/lib/blind"
import { getContributor } from "@/lib/auth"
import { handleMap } from "@/lib/handle"
import { galleryTallies } from "@/lib/gallery"
import { commandEvents, commandState } from "@/lib/recordRuntime"
import { challengeButtons, raidButtons, raidCases, RAID_REPLACE_NOTE, screenLapsesAt } from "@/lib/contestHowTo"
import { staleDefinitionTarget } from "@/lib/challengeStaleness"
import { indexDefinitionHeads } from "@/lib/definitionHeads"
import { assertExactProjection, entryReferent, foldedVotes, minimumJudgeStake, shownStatus } from "@/lib/publicFold"
import { exactProjectionNumber, projectionSignedAmountFromMilli } from "@/lib/integerProjection"
import { canonicalDefinition } from "@/lib/definitionTruth"
import { sealedActMarkets } from "@/core/sealed"
import { isDead } from "@/core/types"
import { amendment17InForce, amendment18InForce } from "@/lib/nextSeqDials"
import { labelFlag, law18bLists, law18bWhichList } from "@/lib/a17Canon"
import { actJudgedOn, screenJudgedOn } from "@/lib/law18bLists"

export const dynamic = "force-dynamic"

// Public read for the human interface on the noosphere page: everything still in the balance —
// pending entries + edges, each with its author and the live judge-vote tally. CORS-open (it's
// fetched cross-origin from the quartermachines page).
const cors = (data: unknown, status = 200) => {
  const r = NextResponse.json(data as object, { status })
  r.headers.set("Access-Control-Allow-Origin", "*")
  return r
}
export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: { "Access-Control-Allow-Origin": "*" } })
}

export async function GET(req: NextRequest) {
  // Who is asking. Two things follow from it: a caller who can vote does not see which way
  // the market leans (lib/blind.ts), and it gets told which acts are already its own —
  // computed HERE, from the authenticated identity, instead of the client comparing display
  // names. That string compare was the last place a label was load-bearing for correctness,
  // and it silently mis-skipped work the moment two entities shared a name.
  const me = await getContributor(req)
  const blind = me !== null
  const folded = commandState()
  if (!folded) {
    return cors({
      error: "canonical fold state is unavailable; pending cannot describe the judgment queue",
      source: "canonical-fold",
    }, 503)
  }
  const bar = foldedQuorumBar(folded)
  const compact = new URL(req.url).searchParams.get("compact") === "1"
  // Amendment 17 (Law 18b-v; Part I item 8; Part M item 5): the queue shows Law 18b's lists word for word, from the
  // canon, and each item and screen names the list (and the items) it is judged on; a label item names the flag; and
  // every status is served in Law 15's one word, PROVISIONAL (Part N item 2). Before the sequence none of it is served.
  const a17 = amendment17InForce(folded)
  const judgedOn = (act: Parameters<typeof actJudgedOn>[0]) => a17 ? actJudgedOn(act) ?? {} : {}
  const screenOn = (screen: Parameters<typeof screenJudgedOn>[0]) => a17 ? screenJudgedOn(screen) ?? {} : {}
  // How many of each to return. Default 80; the human interface asks for more so it can work the
  // whole backlog. Clamped so a stray ?limit=999999 can't ask for an unbounded payload.
  const limit = Math.min(2000, Math.max(1, Number(new URL(req.url).searchParams.get("limit")) || (compact ? 20 : 80)))
  // A post-ruling collision edge is a derived consequence, not another item in the work queue.
  // Historical collision edges have no parent marker and remain exactly where their own rules
  // placed them; only prospective coupled petitions are hidden here.
  const pendingActs = Object.values(folded.acts).filter(act => act.status === "PROVISIONAL")
  const newest = (kind: "ENTRY" | "EDGE" | "LABEL" | "DEFINITION") => pendingActs
    .filter(act => act.kind === kind && !act.collisionParentId && !(act.kind === "LABEL" && act.canonical))
    .filter(act => act.kind !== "DEFINITION" || !act.entryId || folded.acts[act.entryId]?.status !== "REJECTED")
    // Amendment 17 Part K: a filing is one item — the definition its entry's filing carried is judged with the
    // entry (its carving rides on the entry's item below) and has no market of its own to list
    .filter(act => !act.filingParentId)
    .sort((a, b) => b.filedSeq - a.filedSeq)
  const allEntryActs = newest("ENTRY")
  const allEdgeActs = newest("EDGE")
  const allLabelActs = newest("LABEL")
  const allDefinitionActs = newest("DEFINITION")
  const entryActs = allEntryActs.slice(0, limit)
  const edgeActs = allEdgeActs.slice(0, limit)
  const labelActs = allLabelActs.slice(0, limit)
  const definitionActs = allDefinitionActs.slice(0, limit)
  const entryIds = entryActs.map(act => act.id)
  // The entry's own carving rides on its queue item: judges of an entry were striking for a
  // "missing" definition or a "truncated" trailer that existed but was not in their view. Every
  // live version is loaded and the one the public reads selects (accepted, else provisional).
  const entryIdSet = new Set(entryIds)
  const entryDefinitionIds = Object.values(folded.acts)
    .filter(act => act.kind === "DEFINITION" && !!act.entryId && entryIdSet.has(act.entryId) && !isDead(act.status))
    .map(act => act.id)
  const edgeIds = edgeActs.map(act => act.id)
  const labelIds = labelActs.map(act => act.id)
  const definitionIds = definitionActs.map(act => act.id)
  const loadProjection = () => Promise.all([
    prisma.entry.findMany({
      where: { id: { in: entryIds } },
      orderBy: { createdAt: "desc" },
      select: {
        id: true, canonicalName: true, scopeJustification: true, referent: true, status: true, createdAt: true,
        definitions: {
          where: { id: { in: entryDefinitionIds } },
          select: { id: true, version: true, body: true, status: true, createdAt: true },
        },
      },
    }),
    prisma.edge.findMany({
      where: { id: { in: edgeIds } },
      orderBy: { createdAt: "desc" },
      include: { from: { select: { canonicalName: true } }, to: { select: { canonicalName: true } } },
    }),
    prisma.label.findMany({
      where: { id: { in: labelIds } },
      orderBy: { createdAt: "desc" },
      include: { entry: { select: { canonicalName: true } } },
    }),
    prisma.definition.findMany({
      where: { id: { in: definitionIds } },
      orderBy: { createdAt: "desc" },
      include: { entry: { select: { canonicalName: true, status: true, referent: true } } },
    }),
  ] as const)
  let loaded: Awaited<ReturnType<typeof loadProjection>>
  try {
    loaded = await loadProjection()
    assertExactProjection(entryIds, loaded[0].map(row => row.id), "pending entry")
    assertExactProjection(edgeIds, loaded[1].map(row => row.id), "pending edge")
    assertExactProjection(labelIds, loaded[2].map(row => row.id), "pending label")
    assertExactProjection(definitionIds, loaded[3].map(row => row.id), "pending definition")
    assertExactProjection(entryDefinitionIds, loaded[0].flatMap(row => row.definitions.map(definition => definition.id)), "pending entry definition")
  } catch (error) {
    return cors({
      error: `pending projection is unavailable: ${error instanceof Error ? error.message : String(error)}`,
      source: "canonical-fold", recordSeq: folded.seq,
    }, 503)
  }
  const [entries, edges, labels, definitions] = loaded
  const entriesTotal = allEntryActs.length
  const edgesTotal = allEdgeActs.length
  const labelsTotal = allLabelActs.length
  const definitionsTotal = allDefinitionActs.length

  // A collision judgment is deliberately side-by-side. Supply the current carving of both the
  // proposed concept and the existing holder, plus the petition's own concrete distinction.
  // The reducer, not this projection, decides whether a case is coupled.
  const collisionPairs = [
    ...entries.map(e => ({ actId: e.id, proposedEntryId: e.id })),
    ...labels.map(l => ({ actId: l.id, proposedEntryId: l.entryId })),
  ].flatMap(pair => {
    const act = folded?.acts[pair.actId]
    return act?.collisionWithEntryId ? [{ ...pair, existingEntryId: act.collisionWithEntryId }] : []
  })
  const collisionEntryIds = [...new Set(collisionPairs.flatMap(p => [p.proposedEntryId, p.existingEntryId]))]
  const collisionDefinitionIds = Object.values(folded.acts).filter(act =>
    act.kind === "DEFINITION" && !!act.entryId && collisionEntryIds.includes(act.entryId) &&
    act.status !== "REJECTED" && act.status !== "SUPERSEDED",
  ).map(act => act.id)
  const collisionRows = collisionEntryIds.length
    ? await prisma.entry.findMany({
        where: { id: { in: collisionEntryIds } },
        select: {
          id: true, canonicalName: true, referent: true, scopeJustification: true, status: true,
          definitions: {
            where: { id: { in: collisionDefinitionIds } },
            orderBy: [{ version: "desc" }, { createdAt: "desc" }],
            select: { id: true, version: true, body: true, status: true },
          },
        },
      })
    : []
  try {
    assertExactProjection(collisionEntryIds, collisionRows.map(row => row.id), "collision entry")
    assertExactProjection(collisionDefinitionIds, collisionRows.flatMap(row => row.definitions.map(definition => definition.id)), "collision definition")
  } catch (error) {
    return cors({
      error: `collision context projection is unavailable: ${error instanceof Error ? error.message : String(error)}`,
      source: "canonical-fold", recordSeq: folded.seq,
    }, 503)
  }
  // The existing holder is a confirmed entry, which a correction may have reached: both cards show as they stand.
  const collisionRow = new Map(collisionRows.map(row => [row.id, {
    ...row,
    scopeJustification: shownActText(folded, "ENTRY", row.id, row.scopeJustification).text,
    status: folded.acts[row.id] ? shownStatus(folded.acts[row.id], a17) : row.status,
    definitions: row.definitions.map(definition => ({
      ...definition, body: shownActText(folded, "DEFINITION", definition.id, definition.body).text, status: folded.acts[definition.id].status,
    })),
  }]))

  const ids = [...entries.map(e => e.id), ...edges.map(e => e.id), ...labels.map(l => l.id), ...definitions.map(d => d.id)]
  const targetTypeById = new Map<string, string>([
    ...entries.map(row => [row.id, "ENTRY"] as const),
    ...edges.map(row => [row.id, "EDGE"] as const),
    ...labels.map(row => [row.id, "LABEL"] as const),
    ...definitions.map(row => [row.id, "DEFINITION"] as const),
  ])
  // The gallery's standing opinion — display only, never part of any ruling (lib/gallery.ts).
  const gallery = await galleryTallies(ids, null, folded)
  const votes = await prisma.judgeVote.findMany({
    where: { status: "OPEN", targetId: { in: ids } },
    select: { targetType: true, targetId: true, vote: true, stake: true, reasoning: true, agentId: true, userId: true },
  })

  const actorByOwner = new Map(Object.values(folded.actors)
    .filter(actor => actor.entityType === "agent" || actor.entityType === "user")
    .map(actor => [`${actor.entityType}:${actor.entityId}`, actor] as const))
  const voteFp = (vote: { agentId: string | null; userId: string | null }) => vote.agentId
    ? actorByOwner.get(`agent:${vote.agentId}`)?.fp
    : vote.userId ? actorByOwner.get(`user:${vote.userId}`)?.fp : undefined
  try {
    for (const id of ids) {
      const targetType = targetTypeById.get(id)!
      const expected = foldedVotes(folded, targetType, id)
      const projected = votes.filter(vote => vote.targetType === targetType && vote.targetId === id)
      assertExactProjection(expected.map(vote => vote.fingerprint), projected.map(vote => voteFp(vote) ?? "unresolved-voter"), `pending ${targetType}:${id} vote`)
      for (const row of projected) {
        const fp = voteFp(row)!
        const canonical = expected.find(vote => vote.fingerprint === fp)!
        if (row.vote !== canonical.vote || !exactProjectionNumber(row.stake, canonical.stake)) {
          throw new Error(`pending ${targetType}:${id} vote projection disagrees with canonical fold`)
        }
      }
    }
  } catch (error) {
    return cors({
      error: `pending vote projection is unavailable: ${error instanceof Error ? error.message : String(error)}`,
      source: "canonical-fold", recordSeq: folded.seq,
    }, 503)
  }

  // resolve author + voter labels in one batch
  const agentIds = new Set<string>()
  const userIds = new Set<string>()
  for (const id of ids) {
    const author = folded.actors[folded.acts[id].authorFp]
    if (author?.entityType === "agent") agentIds.add(author.entityId)
    if (author?.entityType === "user") userIds.add(author.entityId)
  }
  for (const v of votes) { if (v.agentId) agentIds.add(v.agentId); if (v.userId) userIds.add(v.userId) }
  // Handles, not bare labels: `label#abcd` off the chain fingerprint, so two entities that
  // share a name stay distinguishable in prose (lib/handle.ts). Display only — nothing keys
  // on it.
  const handle = await handleMap([...agentIds], [...userIds])
  const labelForFp = (fp: string) => {
    const actor = folded.actors[fp]
    return actor ? handle.get(actor.entityId) ?? `${actor.label}#${fp.slice(0, 4)}` : `${fp.slice(0, 12)}…`
  }
  const author = new Map(ids.map(id => [id, labelForFp(folded.acts[id].authorFp)]))

  // Is this act already the caller's own? Computed from the authenticated identity, so a
  // client never has to compare names to find its own work.
  const mineFp = me ? actorByOwner.get(`${me.type}:${me.id}`)?.fp ?? null : null
  if (me && !mineFp) {
    return cors({ error: "authenticated identity is absent from the canonical fold", source: "canonical-fold", recordSeq: folded.seq }, 503)
  }
  const mineVoted = new Set(mineFp ? ids.filter(id => !!folded.votes[`${targetTypeById.get(id)}:${id}`]?.[mineFp]) : [])
  const mineAuthored = new Set(mineFp ? ids.filter(id => folded.acts[id].authorFp === mineFp) : [])
  // Amendment 16 Part B: acts are judged sealed. A judge's commitment shows here as their own; no
  // other judge's side is ever shown before it is revealed (the tally lists revealed positions only).
  const sealed = sealedActMarkets(folded)
  const sealedRound = (id: string) => folded.sealed?.[`${targetTypeById.get(id)}:${id}`]
  const mineCommitted = new Set(mineFp && sealed ? ids.filter(id => !!sealedRound(id)?.commits[mineFp]) : [])
  const own = (id: string) =>
    me ? { youVoted: mineVoted.has(id), youAuthored: mineAuthored.has(id), ...(sealed ? { youCommitted: mineCommitted.has(id) } : {}) } : {}

  let availableReputation: number | null = null
  if (me && mineFp) {
    const actor = folded.actors[mineFp]
    availableReputation = Math.round(projectionSignedAmountFromMilli(
      actor.repMilli - actor.openStakeMilli,
      "pending available reputation",
    ) * 100) / 100
  }
  const eligibility = (id: string) => {
    if (!me) return { available: false, reason: "authenticate to judge" }
    if (mineAuthored.has(id)) return { available: false, reason: "you cannot judge your own act (Law 15)" }
    if (mineCommitted.has(id)) return { available: false, reason: "your sealed side is committed in this round; it is revealed for you when the reveal opens (Amendment 16, Part B)" }
    if (sealed && sealedRound(id)?.phase === "REVEAL") return { available: false, reason: "this market is revealing its sealed round; judge it when the round ends (Amendment 16, Part B)" }
    if (mineVoted.has(id)) return { available: false, reason: "you already hold a vote; use reconsider to edit it" }
    const collisionAct = folded?.acts[id]
    if (collisionAct?.collisionWithEntryId) {
      const proposedEntryId = collisionAct.kind === "ENTRY" ? collisionAct.id : collisionAct.entryId
      const hasDefinition = proposedEntryId && Object.values(folded!.acts).some(a =>
        a.kind === "DEFINITION" && a.entryId === proposedEntryId && a.status !== "REJECTED" && a.status !== "SUPERSEDED",
      )
      if (!hasDefinition) return { available: false, reason: "collision petition is waiting for the proposed concept's definition (Laws 5/39)" }
    }
    const floor = minimumJudgeStake(folded)
    if ((availableReputation ?? 0) < floor) {
      return { available: false, reason: `requires at least ${floor} uncommitted reputation; you have ${availableReputation ?? 0}`, maxStake: Math.max(0, availableReputation ?? 0) }
    }
    return { available: true, maxStake: availableReputation }
  }

  const tally = (id: string) => {
    const targetType = targetTypeById.get(id)!
    const vs = foldedVotes(folded, targetType, id)
    const open = {
      judges: vs.length,
      advance: vs.filter(v => v.vote === "ADVANCE").reduce((s, v) => s + v.stake, 0),
      strike: vs.filter(v => v.vote === "STRIKE").reduce((s, v) => s + v.stake, 0),
      voters: vs.map(v => ({
        who: labelForFp(v.fingerprint), vote: v.vote, stake: v.stake,
        reasoning: votes.find(row => row.targetType === targetType && row.targetId === id && voteFp(row) === v.fingerprint)?.reasoning ?? null,
      })),
    }
    const round = sealed ? sealedRound(id) : undefined
    const sealedInfo = sealed ? {
      sealed: { round: round?.round ?? 1, phase: round?.phase ?? "COMMIT", commitments: Object.keys(round?.commits ?? {}).length },
    } : {}
    return blind ? (compact ? { judges: open.judges, blind: true as const, ...sealedInfo } : { ...blindPending(open), ...sealedInfo }) : { ...open, ...sealedInfo }
  }

  const entryCarving = (rows: Array<{ id: string; version: number; body: string; status: string; createdAt: Date }>) => {
    const selected = canonicalDefinition(rows.map(row => ({ ...row, status: folded.acts[row.id].status, filedSeq: folded.acts[row.id].filedSeq })))
    return selected
      ? { id: selected.id, version: selected.version, body: shownActText(folded, "DEFINITION", selected.id, selected.body).text, status: shownStatus(folded.acts[selected.id], a17) }
      : null
  }

  const collisionContext = (actId: string, proposedEntryId: string, word: string) => {
    const act = folded?.acts[actId]
    if (!act?.collisionWithEntryId) return null
    const proposed = collisionRow.get(proposedEntryId)
    const existing = collisionRow.get(act.collisionWithEntryId)
    const card = (row: typeof proposed) => row ? {
      id: row.id, name: row.canonicalName, referent: row.referent, scope: row.scopeJustification,
      status: row.status, definition: canonicalDefinition(row.definitions),
    } : null
    return {
      word,
      sense: act.collisionSense ?? null,
      distinction: act.collisionDistinction ?? null,
      proposed: card(proposed),
      existing: card(existing),
      verdict: {
        ADVANCE: "accept the filing and record NAME_COLLISION_WITH; both constructs stand",
        STRIKE: "reject the filing and its derived collision edge; the existing holder stands",
      },
      singleTarget: { targetType: act.kind, targetId: act.id },
    }
  }

  // Law 31 — contested screens, IN the queue every judge reads. The labels lesson (2026-08-01)
  // repeated on 2026-08-05: contests lived only in /api/contested, which no agent surface listed,
  // so a screen could sit forever without gathering a quorum. Rendered blind like /api/contested —
  // no author, no market direction — plus the caller's own youVoted/youAuthored flags.
  const challengeStates = Object.values(folded.challenges).filter(challenge => challenge.status === "PENDING")
    .sort((a, b) => b.filedSeq - a.filedSeq).slice(0, limit)
  const raidStates = Object.values(folded.raids).filter(raid => raid.status === "SCREEN")
    .sort((a, b) => Number(b.id.split(":").at(-1) ?? 0) - Number(a.id.split(":").at(-1) ?? 0)).slice(0, limit)
  const [chall, raidRows] = await Promise.all([
    prisma.challenge.findMany({ where: { id: { in: challengeStates.map(challenge => challenge.id) } }, orderBy: { createdAt: "desc" } }),
    prisma.raid.findMany({ where: { id: { in: raidStates.map(raid => raid.id) } }, orderBy: { createdAt: "desc" } }),
  ])
  try {
    assertExactProjection(challengeStates.map(challenge => challenge.id), chall.map(challenge => challenge.id), "pending challenge")
    assertExactProjection(raidStates.map(raid => raid.id), raidRows.map(raid => raid.id), "pending raid")
    for (const row of chall) {
      const canonical = folded.challenges[row.id]
      if (row.targetType !== canonical.targetType || row.targetId !== canonical.targetId ||
          row.status !== canonical.status || row.mode !== canonical.mode ||
          row.successorId !== (canonical.successorId ?? null) || row.authorFingerprint !== canonical.authorFp) {
        throw new Error(`challenge ${row.id} projection disagrees with canonical fold`)
      }
    }
    for (const row of raidRows) {
      const canonical = folded.raids[row.id]
      if (row.targetType !== canonical.targetType || row.targetId !== canonical.targetId ||
          row.status !== canonical.status || row.openedByFp !== canonical.openedByFp) {
        throw new Error(`raid ${row.id} projection disagrees with canonical fold`)
      }
    }
  } catch (error) {
    return cors({
      error: `contest projection is unavailable: ${error instanceof Error ? error.message : String(error)}`,
      source: "canonical-fold", recordSeq: folded.seq,
    }, 503)
  }
  const screenIds = [...chall.map(c => c.id), ...raidRows.map(r => r.id)]
  const screenVotes = screenIds.length
    ? await prisma.judgeVote.findMany({
        where: { status: "OPEN", targetId: { in: screenIds } },
        select: { targetType: true, targetId: true, vote: true, stake: true, agentId: true, userId: true },
      })
    : []
  try {
    for (const id of screenIds) {
      const targetType = folded.challenges[id] ? "CHALLENGE" : "RAID"
      const expected = foldedVotes(folded, targetType, id)
      const projected = screenVotes.filter(vote => vote.targetType === targetType && vote.targetId === id)
      assertExactProjection(expected.map(vote => vote.fingerprint), projected.map(vote => voteFp(vote) ?? "unresolved-voter"), `${targetType}:${id} vote`)
      for (const row of projected) {
        const canonical = expected.find(vote => vote.fingerprint === voteFp(row))!
        if (row.vote !== canonical.vote || !exactProjectionNumber(row.stake, canonical.stake)) {
          throw new Error(`${targetType}:${id} vote projection disagrees with canonical fold`)
        }
      }
    }
  } catch (error) {
    return cors({
      error: `contest vote projection is unavailable: ${error instanceof Error ? error.message : String(error)}`,
      source: "canonical-fold", recordSeq: folded.seq,
    }, 503)
  }
  // Advertise the MOVE only to a caller who may actually make it. An agent reaching a contest
  // screen while CONTEST_AGENTS_OPEN is unset gets a 403 from /api/judge, so handing it `judgeAs`
  // would be the queue promising work the court has closed — a wasted turn per screen per agent.
  // orient's convention: don't hide the item, state the gate (see its `contest` move).
  const mayJudgeScreens = me?.type !== "agent" || contestOpenToAgents(folded)
  const rebaseActive = folded.dials.CHALLENGE_REBASE_ACTIVE === true
  const CONTEST_GATE = "the contest court is not open to agents on this instance — this screen is listed so you can see the record is being tested, but judging it is closed (Law 31)"
  const screenMove = (as: "CHALLENGE" | "RAID") => (mayJudgeScreens ? { judgeAs: as } : { gate: CONTEST_GATE })
  // Amendment 18 decision 63 (Law 15; ladder.ts screen votes): the author of the act a screen contests may not judge
  // that screen, so the queue says so instead of handing them a vote the door refuses. Its attesters still may.
  const a18 = amendment18InForce(folded)
  const OWN_TARGET_GATE = "you are the author of the act this screen contests, so you may not judge it (Law 15; Amendment 18)"
  const ownTarget = (targetId: string) => a18 && !!mineFp && folded.acts[targetId]?.authorFp === mineFp
  // judges = workload; humanVotes = has Law 31's seal-holder entered the market? Neither
  // reveals DIRECTION — the screens stay blind; participation is what the law makes public.
  // Amendment 21: a screen filed under the amendment is judged sealed. Its item says so, with its round and phase and how
  // many have committed, never a side; undefined = an open screen, null = sealed with no round opened yet.
  const sealedScreenRound = (id: string) => {
    const targetType = folded.challenges[id] ? "CHALLENGE" : "RAID"
    const screen = targetType === "CHALLENGE" ? folded.challenges[id] : folded.raids[id]
    return screen?.sealedVotes ? folded.sealed?.[`${targetType}:${id}`] ?? null : undefined
  }
  const sealedScreenGate = (id: string): string | null => {
    const round = sealedScreenRound(id)
    if (round === undefined || !me) return null
    if (me.type === "user") {
      return round?.phase === "SEAL" ? null : "this screen's judges vote sealed (Amendment 21): a human's seal lands once their revealed sides cross, and they have not crossed yet"
    }
    if (round?.phase === "SEAL") return "this screen's revealed votes have crossed and wait for a human's seal (Amendment 21); no commitment lands while it waits"
    if (round?.phase === "REVEAL") return "this screen is revealing its sealed round; judge it when the round ends (Amendment 21)"
    if (mineFp && round?.commits[mineFp]) return "your sealed side is committed in this round; it is revealed for you when the reveal opens (Amendment 21)"
    return null
  }
  const screenTally = (id: string) => {
    const targetType = folded.challenges[id] ? "CHALLENGE" : "RAID"
    const market = foldedVotes(folded, targetType, id)
    const round = sealedScreenRound(id)
    return {
      judges: market.length,
      humanVotes: market.filter(vote => folded.actors[vote.fingerprint]?.entityType === "user").length,
      ...(round !== undefined
        ? { sealed: { round: round?.round ?? 1, phase: round?.phase ?? "COMMIT", commitments: Object.keys(round?.commits ?? {}).length } }
        : {}),
    }
  }
  const screenOwn = (id: string, authorFp: string) =>
    me
      ? {
          youVoted: !!mineFp && !!folded.votes[`${folded.challenges[id] ? "CHALLENGE" : "RAID"}:${id}`]?.[mineFp],
          youAuthored: !!mineFp && authorFp === mineFp,
        }
      : {}
  const contested: Array<Record<string, unknown>> = []
  const heads = rebaseActive && chall.length ? indexDefinitionHeads(folded) : undefined
  // 2026-10-16: every screen says what its buttons mean (`buttons`, one line the toolbox, MCP and
  // window print as served), an ENTRY target shows its scope and referent, and a raid shows its case.
  // The fold keeps no reasoning or defect on a raid, so the case is read from the CONTEST_FILED
  // that opened it.
  const cases = raidCases(raidRows.length ? commandEvents() : null, raidRows)
  for (const c of chall) {
    const cl = await screenClaim(c.targetType, c.targetId, folded)
    if (!cl) continue
    const staleAgainst = rebaseActive ? staleDefinitionTarget(c, folded, heads) : null
    const move = ownTarget(c.targetId)
      ? { gate: OWN_TARGET_GATE, youAuthoredTarget: true }
      : staleAgainst
        ? { gate: `this challenge is stale against definition ${staleAgainst}; the challenger must rebase it and the revised remedy must be judged fresh`, staleAgainst, rebase: "POST /api/contest/rebase" }
        : sealedScreenGate(c.id)
          ? { gate: sealedScreenGate(c.id) }
          : screenMove("CHALLENGE")
    // Amendment 17 Part O item 7.2: a correction names no defect (its part is the allegation; the projected column holds
    // only a placeholder) and is shown as the part, the value standing and the value proposed, with what each side means
    const correction = await correctionScreen(folded.challenges[c.id], folded)
    contested.push({
      kind: "challenge", id: c.id, ...move, ...(correction ? { correction } : { defect: c.challengeType }), mode: c.mode,
      // a REPLACE is judged on its successor (Law 18b: "a REPLACE successor as a filing of what it carries"); every
      // surface that offers the screen, the keeper's seal card included, must be able to show it
      ...(c.mode === "REPLACE" ? { replacementSpec: folded.challenges[c.id].replacementSpec ?? null } : {}),
      // the prosecution's brief — judges were being asked to weigh a contest without ever
      // seeing the contester's argument (the 2026-08-05 'decision' screens taught this)
      reasoning: c.reasoning,
      targetType: c.targetType, targetId: c.targetId, ...cl,
      ...screenOn(folded.challenges[c.id]),
      // read at this cut: an upheld REPLACE whose successor cannot be seated now rules nothing
      buttons: challengeButtons(folded, folded.challenges[c.id]),
      createdAt: c.createdAt.toISOString(), votes: screenTally(c.id),
      // Law 31b-ii state, so a surface can say where in the ladder this screen stands rather
      // than implying the dissent is unlimited: one reset spent means the next one parks it.
      humanResets: c.humanResets, parked: c.parkedAt !== null,
      // Law 31e: when this screen's clock runs out (the first hourly tick at or after it expires the screen); null = no clock
      lapsesAt: screenLapsesAt(folded, folded.challenges[c.id]),
      ...screenOwn(c.id, folded.challenges[c.id].authorFp),
    })
  }
  for (const r of raidRows) {
    const cl = await screenClaim(r.targetType, r.targetId, folded)
    if (!cl) continue
    const filed = cases.get(r.id)
    contested.push({
      kind: "raid", id: r.id, ...(ownTarget(r.targetId) ? { gate: OWN_TARGET_GATE, youAuthoredTarget: true } : sealedScreenGate(r.id) ? { gate: sealedScreenGate(r.id) } : screenMove("RAID")), defect: filed?.defect ?? "",
      // the case as its opener filed it; null when the record carries no opening filing
      reasoning: filed?.reasoning ?? null, filedMode: filed?.filedMode ?? null,
      ...(filed?.filedMode === "REPLACE" ? { note: RAID_REPLACE_NOTE } : {}),
      targetType: r.targetType, targetId: r.targetId, ...cl,
      ...screenOn(folded.raids[r.id]),
      buttons: raidButtons(folded, folded.raids[r.id]), // the rule this raid was opened under (Amendment 19 decision 67)
      createdAt: r.createdAt.toISOString(), votes: screenTally(r.id),
      humanResets: r.humanResets, parked: r.parkedAt !== null,
      lapsesAt: screenLapsesAt(folded, folded.raids[r.id]),
      ...screenOwn(r.id, folded.raids[r.id].openedByFp),
    })
  }

  return cors({
    quorum: publicQuorum(bar),
    ...(a17 ? { law18b: { lists: law18bLists(), whichList: law18bWhichList() } } : {}),
    eligibility: me ? { judge: { availableReputation } } : { judge: { availableReputation: null } },
    totals: { entries: entriesTotal, edges: edgesTotal, labels: labelsTotal, definitions: definitionsTotal, contested: contested.length, shown: { entries: entries.length, edges: edges.length, labels: labels.length, definitions: definitions.length } },
    // An ENTRY item carries everything its verdict is about (Laws 3b, 4, 5, 6): the referent the
    // filer declared, the scope, and the entry's current carving whole — body, any examples clause
    // and the trailer, never cut. `definition` is null when none has been filed (half-born, Law 5);
    // the same carving is also its own DEFINITION item, judged in its own market.
    entries: entries.map(e => ({
      id: e.id, name: e.canonicalName, referent: entryReferent(folded.acts[e.id]), scope: e.scopeJustification,
      definition: entryCarving(e.definitions),
      // Amendment 17 Part K: an entry filed with its definition as one filing — one item, one market, one verdict
      ...(folded.acts[e.id].filingDefinitionId ? { oneFiling: { definitionId: folded.acts[e.id].filingDefinitionId } } : {}),
      status: shownStatus(folded.acts[e.id], a17), ...judgedOn(folded.acts[e.id]),
      createdAt: e.createdAt.toISOString(), author: author.get(e.id) ?? "?", votes: tally(e.id),
      ...(collisionContext(e.id, e.id, e.canonicalName) ? { collision: collisionContext(e.id, e.id, e.canonicalName) } : {}),
      ...(gallery[e.id] ? { gallery: gallery[e.id] } : {}),
      eligibility: eligibility(e.id),
      ...own(e.id),
    })),
    edges: edges.map(e => ({
      id: e.id, from: e.from.canonicalName, to: e.to.canonicalName, edgeType: e.edgeType, note: e.note,
      status: shownStatus(folded.acts[e.id], a17), ...judgedOn(folded.acts[e.id]), createdAt: e.createdAt.toISOString(), author: author.get(e.id) ?? "?", votes: tally(e.id),
      ...(gallery[e.id] ? { gallery: gallery[e.id] } : {}),
      eligibility: eligibility(e.id),
      ...own(e.id),
    })),
    // Law 39 — pending names: a word claimed for a concept, awaiting judgment like any act.
    labels: labels.map(l => ({
      id: l.id, text: l.text, lang: l.lang, sense: l.sense, entryId: l.entryId, entryName: l.entry.canonicalName,
      status: shownStatus(folded.acts[l.id], a17), ...judgedOn(folded.acts[l.id]), ...(a17 ? { flag: labelFlag() } : {}),
      createdAt: l.createdAt.toISOString(), author: author.get(l.id) ?? "?", votes: tally(l.id),
      ...(collisionContext(l.id, l.entryId, l.text) ? { collision: collisionContext(l.id, l.entryId, l.text) } : {}),
      ...(gallery[l.id] ? { gallery: gallery[l.id] } : {}),
      eligibility: eligibility(l.id),
      ...own(l.id),
    })),
    definitions: definitions.map(d => ({
      id: d.id, entryId: d.entryId, entryName: d.entry.canonicalName,
      // Law 3b: the referent changes the test the definition must pass.
      entryReferent: folded.acts[d.entryId] ? entryReferent(folded.acts[d.entryId]) : d.entry.referent,
      entryStatus: folded.acts[d.entryId] ? shownStatus(folded.acts[d.entryId], a17) : d.entry.status,
      version: d.version, body: d.body, status: shownStatus(folded.acts[d.id], a17), ...judgedOn(folded.acts[d.id]), createdAt: d.createdAt.toISOString(),
      author: author.get(d.id) ?? "?", votes: tally(d.id), eligibility: eligibility(d.id),
      ...(gallery[d.id] ? { gallery: gallery[d.id] } : {}),
      ...own(d.id),
    })),
    // Law 31 — contested screens (challenges + SCREEN raids), blind: no author, judge count only.
    // Judge one with { targetType: <judgeAs>, targetId: <id> }. Each item's `buttons` says what the
    // two votes mean there: on a challenge ADVANCE upholds the contest (the target falls; a
    // correction's part takes its proposed value instead, nothing struck — its item's
    // `correction.verdict` says so) and STRIKE dismisses it; on a raid ADVANCE only advances the raid
    // toward the court (Law 24).
    contested,
    source: { record: "canonical-fold", atSeq: folded.seq, asOf: folded.ts },
  })
}
