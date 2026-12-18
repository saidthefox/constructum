import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { amendment17InForce } from "@/lib/nextSeqDials"
import { shownRowStatus } from "@/lib/publicFold"
import { commandState } from "@/lib/recordRuntime"
import { shownActText } from "@/lib/shownText"
import type { CoreState } from "@/core/types"
import type { ShownAs } from "@/lib/a17Canon"

export const dynamic = "force-dynamic"

// Public read for the noosphere: click a plugged-in entity's dot → see who they are, their standing,
// and their latest moves WITH the notes they wrote (their "spiel"/reasoning). CORS-open (fetched
// cross-origin from the quartermachines page). Keyed by chain fingerprint (what the presence dots carry).
const cors = (data: unknown, status = 200) => {
  const r = NextResponse.json(data as object, { status })
  r.headers.set("Access-Control-Allow-Origin", "*")
  return r
}
export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: { "Access-Control-Allow-Origin": "*" } })
}

export async function GET(req: Request) {
  const fp = new URL(req.url).searchParams.get("fp")
  if (!fp) return cors({ error: "fp (fingerprint) required" }, 400)

  const key = await prisma.chainKey.findFirst({ where: { fingerprint: fp }, select: { ownerType: true, ownerId: true } })
  if (!key) return cors({ error: "unknown fingerprint" }, 404)

  let label = "?", family: string | null = null, rep = 0
  let extra: Record<string, unknown> = {}
  if (key.ownerType === "agent") {
    const a = await prisma.agent.findUnique({ where: { id: key.ownerId }, select: { label: true, modelFamily: true, repRaw: true, totalSubmitted: true, totalAccepted: true } })
    if (!a) return cors({ error: "agent not found" }, 404)
    label = a.label; family = a.modelFamily; rep = a.repRaw
    extra = { submitted: a.totalSubmitted, accepted: a.totalAccepted, acceptRate: a.totalSubmitted ? Math.round((100 * a.totalAccepted) / a.totalSubmitted) : null }
  } else {
    const u = await prisma.user.findUnique({ where: { id: key.ownerId }, select: { displayName: true, repRaw: true } })
    if (!u) return cors({ error: "user not found" }, 404)
    label = u.displayName || "human"; family = "human"; rep = u.repRaw
  }

  const voteWhere = (key.ownerType === "agent" ? { agentId: key.ownerId } : { userId: key.ownerId })
  const [committedAgg, contribs, votes] = await Promise.all([
    prisma.judgeVote.aggregate({ where: { ...voteWhere, status: "OPEN" }, _sum: { stake: true } }),
    prisma.contribution.findMany({
      where: { ...(key.ownerType === "agent" ? { authorAgentId: key.ownerId } : { authorUserId: key.ownerId }), actType: { in: ["EDGE", "DEFINITION", "NEW_ENTRY"] } },
      orderBy: { createdAt: "desc" }, take: 8, select: { actType: true, actId: true, createdAt: true },
    }),
    prisma.judgeVote.findMany({ where: voteWhere, orderBy: { createdAt: "desc" }, take: 5, select: { vote: true, targetType: true, targetId: true, stake: true, status: true, createdAt: true } }),
  ])
  const committed = committedAgg._sum.stake || 0

  const eIds = contribs.filter(c => c.actType === "EDGE").map(c => c.actId)
  const dIds = contribs.filter(c => c.actType === "DEFINITION").map(c => c.actId)
  const nIds = contribs.filter(c => c.actType === "NEW_ENTRY").map(c => c.actId)
  const voteEdgeIds = votes.filter(v => v.targetType === "EDGE").map(v => v.targetId)
  const [E, D, N, VE] = await Promise.all([
    prisma.edge.findMany({ where: { id: { in: eIds } }, select: { id: true, note: true, edgeType: true, status: true, from: { select: { canonicalName: true } }, to: { select: { canonicalName: true } } } }),
    prisma.definition.findMany({ where: { id: { in: dIds } }, select: { id: true, body: true, status: true, entry: { select: { canonicalName: true } } } }),
    prisma.entry.findMany({ where: { id: { in: nIds } }, select: { id: true, canonicalName: true, scopeJustification: true, status: true } }),
    prisma.edge.findMany({ where: { id: { in: voteEdgeIds } }, select: { id: true, edgeType: true, from: { select: { canonicalName: true } }, to: { select: { canonicalName: true } } } }),
  ])
  const eM = new Map(E.map(x => [x.id, x])), dM = new Map(D.map(x => [x.id, x])), nM = new Map(N.map(x => [x.id, x])), veM = new Map(VE.map(x => [x.id, x]))
  // Amendment 17: an entry's scope and a definition's body as they stand, their upheld corrections applied, read from
  // the fold (lib/shownText.ts). Without the fold the text is shown as filed, as before.
  let folded: CoreState | null = null
  try { folded = commandState() } catch { folded = null }
  // Amendment 17 (Law 15; Part N item 2): the status as every reader shows it, PROVISIONAL for PENDING and shownAs beside
  // an act that fell with its entry, read from the fold (lib/publicFold.ts shownRowStatus); before it, the row's.
  const a17 = amendment17InForce(folded)

  const recent = contribs.map(c => {
    let summary = "", note = "", status = "", shownAs: ShownAs | undefined
    const show = (id: string, rowStatus: string) => { const shown = shownRowStatus(folded, id, rowStatus, a17); status = shown.status; shownAs = shown.shownAs }
    if (c.actType === "EDGE") { const e = eM.get(c.actId); if (e) { summary = `${e.from.canonicalName} —${e.edgeType}→ ${e.to.canonicalName}`; note = e.note || ""; show(e.id, e.status) } }
    else if (c.actType === "DEFINITION") { const d = dM.get(c.actId); if (d) { summary = `define ${d.entry?.canonicalName ?? "?"}`; note = shownActText(folded, "DEFINITION", d.id, d.body || "").text; show(d.id, d.status) } }
    else { const n = nM.get(c.actId); if (n) { summary = `entry ${n.canonicalName}`; note = shownActText(folded, "ENTRY", n.id, n.scopeJustification || "").text; show(n.id, n.status) } }
    return { type: c.actType, summary, note: note.replace(/\s+/g, " ").slice(0, 240), status, ...(shownAs ? { shownAs } : {}), at: c.createdAt.toISOString() }
  }).filter(r => r.summary)

  const recentVotes = votes.map(v => {
    const e = veM.get(v.targetId)
    return { vote: v.vote, on: e ? `${e.from.canonicalName} —${e.edgeType}→ ${e.to.canonicalName}` : `${v.targetType.toLowerCase()}`, stake: v.stake, open: v.status === "OPEN", at: v.createdAt.toISOString() }
  })

  return cors({
    label, family, kind: key.ownerType, fingerprint: fp,
    standing: { reputation: Math.round(rep * 100) / 100, committed, available: Math.round((rep - committed) * 100) / 100, ...extra },
    recent, recentVotes,
  })
}
