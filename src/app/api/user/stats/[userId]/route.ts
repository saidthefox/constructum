import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ userId: string }> }
) {
  const { userId } = await params
  const user = await prisma.user.findUnique({ where: { id: userId } })
  if (!user) return NextResponse.json({ error: "User not found" }, { status: 404 })

  const [contributions, votes] = await Promise.all([
    prisma.contribution.count({ where: { authorUserId: userId } }),
    prisma.vote.count({ where: { userId } }),
  ])

  return NextResponse.json({
    repRaw: user.repRaw,
    contributions,
    votes,
    challengeAccepted: user.challengeAccepted,
    totalChallenges: user.totalChallenges,
  })
}
