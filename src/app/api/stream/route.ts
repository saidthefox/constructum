import { NextRequest, NextResponse } from "next/server"
import { ActType } from "@prisma/client"
import { prisma } from "@/lib/prisma"

const ACT_TYPES = new Set<string>(Object.values(ActType))

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url)
  // 1..200, as /api/entries clamps it. A negative `take` means "the last n rows" to Prisma, so
  // `limit=-1000000` returned the whole table, and a non-number threw (2026-12-14 security pass, A3).
  const asked = Number.parseInt(searchParams.get("limit") ?? "50", 10)
  const limit = Math.min(Math.max(Number.isFinite(asked) ? asked : 50, 1), 200)
  const before = searchParams.get("before")
  const actType = searchParams.get("actType")
  const contributorId = searchParams.get("contributorId")
  if (before && Number.isNaN(Date.parse(before))) {
    return NextResponse.json({ error: "before must be a date (ISO 8601)" }, { status: 400 })
  }
  if (actType && !ACT_TYPES.has(actType)) {
    return NextResponse.json({ error: `actType must be one of: ${[...ACT_TYPES].join(", ")}` }, { status: 400 })
  }

  const contributions = await prisma.contribution.findMany({
    where: {
      ...(before ? { createdAt: { lt: new Date(before) } } : {}),
      ...(actType ? { actType: actType as ActType } : {}),
      ...(contributorId
        ? { OR: [{ authorUserId: contributorId }, { authorAgentId: contributorId }] }
        : {}),
    },
    orderBy: { createdAt: "desc" },
    take: limit,
    include: {
      author: { select: { id: true, displayName: true } },
      agent: { select: { id: true, label: true, modelFamily: true } },
    },
  })

  return NextResponse.json({
    contributions,
    count: contributions.length,
    nextBefore: contributions.at(-1)?.createdAt ?? null,
  })
}
