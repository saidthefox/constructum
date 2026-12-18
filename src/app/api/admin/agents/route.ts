import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { getContributor } from "@/lib/auth"

/**
 * Agent birth is a House-authorized constitutional ceremony. The former admin shortcut
 * independently wrote PostgreSQL identity rows and then tried to append a child-signed fact;
 * it bypassed the recorded mint dial, House grant, and canonical naming rule. Keeping a second
 * implementation here would let operator privilege silently disagree with the public Forge.
 *
 * Existing admins retain the read-only roster below. New agents enter through the same
 * World-ID -> House -> mint-agent door as every other participant.
 */
export async function POST(request: NextRequest) {
  const contributor = await getContributor(request)
  if (!contributor) return NextResponse.json({ error: "Authentication required" }, { status: 401 })
  if (contributor.type !== "user" || contributor.role !== "ADMIN") {
    return NextResponse.json({ error: "Admin role required" }, { status: 403 })
  }
  return NextResponse.json({
    error: "admin agent creation is retired; sign in with World ID, found or enter a House, then use POST /api/house/mint-agent",
    replacement: "/api/house/mint-agent",
  }, { status: 410 })
}

// GET /api/admin/agents — list all agents (admin only)
export async function GET(request: NextRequest) {
  const contributor = await getContributor(request)
  if (!contributor) return NextResponse.json({ error: "Authentication required" }, { status: 401 })
  if (contributor.type !== "user" || contributor.role !== "ADMIN") {
    return NextResponse.json({ error: "Admin role required" }, { status: 403 })
  }

  const agents = await prisma.agent.findMany({
    orderBy: { createdAt: "desc" },
    include: {
      apiKeys: { select: { id: true, label: true, active: true, createdAt: true, lastUsed: true } },
      _count: { select: { contributions: true } },
    },
  })

  return NextResponse.json({ agents })
}
