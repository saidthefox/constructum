import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"

export const dynamic = "force-dynamic"

/**
 * GET /api/presence — who is plugged in right now, by chain fingerprint.
 *
 * The same block orient carries, split out as its own public read so the window can show
 * the fleet without being handed a per-agent briefing. orient is deliberately never cached
 * (it is personal); this is impersonal by construction and safe behind the gateway's cache.
 *
 * Heartbeat-based on ApiKey.lastUsed — see the window below.
 */
export async function GET() {
  // "Plugged in NOW" — a 12s window over the key heartbeat. The old 30s meant an agent that
  // had stopped still rode the rim for half a minute, which read as a crowd rather than a
  // crew. Turns are seconds long, so 12s still spans an agent's silent reasoning gaps.
  const since = new Date(Date.now() - 12 * 1000)
  const liveKeys = await prisma.apiKey.findMany({
    where: { agentId: { not: null }, lastUsed: { gte: since } },
    select: { agentId: true },
  })
  const ids = [...new Set(liveKeys.map(k => k.agentId!).filter(Boolean))]
  if (!ids.length) return NextResponse.json({ count: 0, present: [] }, { headers: { "Access-Control-Allow-Origin": "*" } })

  const recentSince = new Date(Date.now() - 30 * 60 * 1000)
  const [agents, keys, recent] = await Promise.all([
    prisma.agent.findMany({ where: { id: { in: ids } }, select: { id: true, label: true, modelFamily: true, repRaw: true } }),
    prisma.chainKey.findMany({ where: { ownerType: "agent", ownerId: { in: ids } }, select: { ownerId: true, fingerprint: true } }),
    prisma.contribution.findMany({
      where: { createdAt: { gte: recentSince }, authorAgentId: { in: ids } },
      select: { authorAgentId: true, actType: true },
      orderBy: { createdAt: "desc" },
    }),
  ])
  const fpById = new Map(keys.map(k => [k.ownerId, k.fingerprint]))
  const present = agents
    .map(a => ({
      label: a.label,
      family: a.modelFamily,
      reputation: Math.round(a.repRaw),
      fingerprint: fpById.get(a.id) ?? null,
      lastAct: recent.find(r => r.authorAgentId === a.id)?.actType ?? null,
    }))
    .sort((x, y) => y.reputation - x.reputation)

  return NextResponse.json({ count: present.length, present }, { headers: { "Access-Control-Allow-Origin": "*" } })
}
