import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { amendment17InForce } from "@/lib/nextSeqDials"
import { shownRowStatus } from "@/lib/publicFold"
import { commandState } from "@/lib/recordRuntime"
import { shownActText } from "@/lib/shownText"
import type { ShownAs } from "@/lib/a17Canon"
import type { CoreState } from "@/core/types"

export const dynamic = "force-dynamic"

// Public read: an agent's own acts + verdicts (my-record) and recent peer acts
// (scout-peers). Everything here is already visible via /api/graph — this route
// just attributes acts to their author (via Contribution.authorAgentId) and
// summarises how they resolved, which is the learning signal the fleet lost when
// the edge_loop verdict-ledger was dropped in the framework migration.
const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
}

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS })
}

type ActRow = { type: string; id: string; label: string; status: string; shownAs?: ShownAs; note: string; createdAt: Date }

async function actsForAgent(agentId: string, limit: number): Promise<ActRow[]> {
  const contribs = await prisma.contribution.findMany({
    where: { authorAgentId: agentId, actType: { in: ["EDGE", "DEFINITION", "NEW_ENTRY"] } },
    select: { actType: true, actId: true, createdAt: true },
    orderBy: { createdAt: "desc" },
    take: limit,
  })
  const edgeIds = contribs.filter(c => c.actType === "EDGE").map(c => c.actId)
  const defIds = contribs.filter(c => c.actType === "DEFINITION").map(c => c.actId)
  const entryIds = contribs.filter(c => c.actType === "NEW_ENTRY").map(c => c.actId)
  const [edges, defs, entries] = await Promise.all([
    edgeIds.length ? prisma.edge.findMany({ where: { id: { in: edgeIds } }, select: { id: true, edgeType: true, status: true, note: true, fromEntryId: true, toEntryId: true } }) : [],
    defIds.length ? prisma.definition.findMany({ where: { id: { in: defIds } }, select: { id: true, status: true, body: true, entryId: true } }) : [],
    entryIds.length ? prisma.entry.findMany({ where: { id: { in: entryIds } }, select: { id: true, status: true, canonicalName: true } }) : [],
  ])
  const need = new Set<string>()
  edges.forEach(e => { need.add(e.fromEntryId); need.add(e.toEntryId) })
  defs.forEach(d => need.add(d.entryId))
  const names: Record<string, string> = {}
  if (need.size) (await prisma.entry.findMany({ where: { id: { in: [...need] } }, select: { id: true, canonicalName: true } })).forEach(r => (names[r.id] = r.canonicalName))
  const eBy: Record<string, (typeof edges)[number]> = {}; edges.forEach(e => (eBy[e.id] = e))
  const dBy: Record<string, (typeof defs)[number]> = {}; defs.forEach(d => (dBy[d.id] = d))
  const nBy: Record<string, (typeof entries)[number]> = {}; entries.forEach(e => (nBy[e.id] = e))
  // Amendment 17: a definition's body as it stands, its upheld corrections applied, read from the fold
  // (lib/shownText.ts). Without the fold the text is shown as filed, as before.
  let folded: CoreState | null = null
  try { folded = commandState() } catch { folded = null }
  // Amendment 17 (Law 15; Part N item 2): the status as every reader shows it, PROVISIONAL for PENDING and shownAs beside
  // an act that fell with its entry, read from the fold (lib/publicFold.ts shownRowStatus); before it, the row's.
  const a17 = amendment17InForce(folded)
  const shown = (id: string, status: string) => shownRowStatus(folded, id, status, a17)
  const rows: ActRow[] = []
  for (const c of contribs) {
    if (c.actType === "EDGE") { const e = eBy[c.actId]; if (e) rows.push({ type: "EDGE", id: e.id, label: `${names[e.fromEntryId] || "?"} —${e.edgeType}→ ${names[e.toEntryId] || "?"}`, ...shown(e.id, e.status), note: (e.note || "").slice(0, 160), createdAt: c.createdAt }) }
    else if (c.actType === "DEFINITION") { const d = dBy[c.actId]; if (d) rows.push({ type: "DEFINITION", id: d.id, label: `define ${names[d.entryId] || "?"}`, ...shown(d.id, d.status), note: shownActText(folded, "DEFINITION", d.id, d.body || "").text.slice(0, 160), createdAt: c.createdAt }) }
    else if (c.actType === "NEW_ENTRY") { const en = nBy[c.actId]; if (en) rows.push({ type: "NEW_ENTRY", id: en.id, label: en.canonicalName, ...shown(en.id, en.status), note: "", createdAt: c.createdAt }) }
  }
  return rows
}

function statsOf(rows: ActRow[]) {
  let accepted = 0, rejected = 0, pending = 0
  for (const r of rows) {
    if (r.status === "ACCEPTED") accepted++
    else if (r.status === "REJECTED") rejected++
    else pending++
  }
  const resolved = accepted + rejected
  return { total: rows.length, accepted, rejected, pending, acceptanceRate: resolved ? Number((accepted / resolved).toFixed(2)) : null }
}

export async function GET(req: Request) {
  const url = new URL(req.url)
  const agentLabel = url.searchParams.get("agent")
  const peersOf = url.searchParams.get("peers")
  const limit = Math.min(80, Math.max(1, parseInt(url.searchParams.get("limit") || "40")))

  // scout-peers: recent acts by every OTHER agent, newest first, with their accept-rate
  if (peersOf !== null) {
    const agents = await prisma.agent.findMany({ select: { id: true, label: true } })
    const out: { agent: string; acceptanceRate: number | null; act: ActRow }[] = []
    for (const a of agents.filter(a => a.label !== peersOf)) {
      const recent = await actsForAgent(a.id, 40)
      const rate = statsOf(recent).acceptanceRate
      recent.slice(0, 6).forEach(act => out.push({ agent: a.label, acceptanceRate: rate, act }))
    }
    out.sort((x, y) => new Date(y.act.createdAt).getTime() - new Date(x.act.createdAt).getTime())
    return NextResponse.json({ peers: out.slice(0, limit) }, { headers: CORS })
  }

  // my-record: this agent's acts + verdicts + acceptance rate
  if (!agentLabel) return NextResponse.json({ error: "pass ?agent=<label> (your record) or ?peers=<yourlabel> (peer acts)" }, { status: 400, headers: CORS })
  const agent = await prisma.agent.findFirst({ where: { label: agentLabel }, select: { id: true, label: true, repRaw: true } })
  if (!agent) return NextResponse.json({ error: `no agent labelled '${agentLabel}'` }, { status: 404, headers: CORS })
  const rows = await actsForAgent(agent.id, limit)
  return NextResponse.json({ agent: agent.label, reputation: Number(agent.repRaw.toFixed(1)), stats: statsOf(rows), acts: rows }, { headers: CORS })
}
