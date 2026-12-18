import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"

export async function GET() {
  const facets = await prisma.facet.findMany({
    where: { status: { not: "REJECTED" } },
    orderBy: { name: "asc" },
    include: { _count: { select: { entries: true } } },
  })
  return NextResponse.json({ facets })
}

/**
 * This route names the LEGACY CLASSIFICATION FACET model, not Law 39a's active word facets,
 * which are computed from Label acts at GET /api/word/:word. POST retired in full on 2026-08-16
 * (audit finding D3). Classification facets left the game 2026-07-20; the player leg has 410'd
 * since. The ADMIN leg still created PENDING Facet rows with no shadow
 * emit — acts the core refuses to represent (facet filing is refused in the fold), leaving
 * every vote/flag/ruling that named one orphaned. Zero non-terminal facet rows exist; the
 * twelve terminal ones are history. If facets return, they return through DECOSTUME Phase 3
 * as first-class events or not at all.
 */
export async function POST() {
  return NextResponse.json({
    error: "retired — legacy classification facets are read-only; classify with a typed edge (Laws 7-11c). Law 39a word facets are derived from labels, never filed here",
  }, { status: 410 })
}
