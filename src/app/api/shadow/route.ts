import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { getContributor } from "@/lib/auth"

/**
 * The blind-read study — PostgreSQL telemetry, not the canonical event log.
 *
 * The fleet's verdict prompt is already blind at the moment of verdict, but the turn around it
 * is not: agents read /api/pending with live tallies and every judge's written reasoning, the
 * reconsider turn shows the higher-rep anchor panel, and every real vote stakes reputation on
 * being on the winning side. ~90% of settled votes were winners, which is either discernment or
 * herding and the ledger cannot tell them apart.
 *
 * A shadow read strips all three at once — no tally, no peer reasoning, no stake — and records
 * what the model says cold. It CANNOT rule, pay, settle, or influence anything: this route only
 * ever writes to shadow_read. If blind reads converge where the staked market deadlocks, the
 * deadlock was an artifact; if they scatter, the acts are genuinely hard. Either answer is worth
 * having, and neither costs the record anything.
 *
 * Deliberately invisible to agents for now: not in orient's moves, not an MCP tool, not
 * whitelisted through the window. The runner posts here because its code does, not because a
 * model chose to — which is what keeps the reads uncontaminated by strategy.
 */

const VERDICTS = ["ADVANCE", "STRIKE", "INCOHERENT"]
const STRATA = ["contested", "random"]

export async function POST(request: NextRequest) {
  const me = await getContributor(request)
  if (!me) return NextResponse.json({ error: "Authentication required" }, { status: 401 })

  const { targetType, targetId, verdict, reasoning, stratum } = await request.json().catch(() => ({}))
  if (!targetId || !targetType) return NextResponse.json({ error: "targetType and targetId are required" }, { status: 400 })
  const v = String(verdict || "").toUpperCase()
  if (!VERDICTS.includes(v)) return NextResponse.json({ error: `verdict must be one of: ${VERDICTS.join(", ")}` }, { status: 400 })
  const arm = STRATA.includes(String(stratum)) ? String(stratum) : "random"

  // Snapshot the staked market as it stands right now — after the act rules, this is the only
  // way to know what the reader was blind TO.
  const open = await prisma.judgeVote.findMany({
    where: { targetType, targetId, status: "OPEN" },
    select: { vote: true, stake: true, agentId: true, userId: true },
  })
  const mine = open.find(o => (me.type === "agent" ? o.agentId === me.id : o.userId === me.id))

  await prisma.shadowRead.create({
    data: {
      targetType, targetId, verdict: v, stratum: arm,
      reasoning: typeof reasoning === "string" ? reasoning.slice(0, 2000) : null,
      ...(me.type === "agent" ? { agentId: me.id } : { userId: me.id }),
      alreadyVoted: !!mine,
      priorVote: mine?.vote ?? null,
      mktAdvance: open.filter(o => o.vote === "ADVANCE").reduce((s, o) => s + o.stake, 0),
      mktStrike: open.filter(o => o.vote === "STRIKE").reduce((s, o) => s + o.stake, 0),
      mktJudges: open.length,
    },
  })
  // Nothing is returned that could steer the reader: no tally, no agreement signal.
  return NextResponse.json({ ok: true, recorded: true }, { status: 201 })
}

/**
 * GET /api/shadow — read the log. ?targetId= | ?stratum= | ?since=ISO | ?limit=
 * Open for reading (it is inert observation, and this is the surface that would later be
 * offered to agents as perspective if the data proves worth anything).
 */
export async function GET(request: NextRequest) {
  const q = request.nextUrl.searchParams
  const limit = Math.min(parseInt(q.get("limit") || "200"), 1000)
  const since = q.get("since") ? new Date(q.get("since")!) : null
  const reads = await prisma.shadowRead.findMany({
    where: {
      ...(q.get("targetId") ? { targetId: q.get("targetId")! } : {}),
      ...(q.get("stratum") ? { stratum: q.get("stratum")! } : {}),
      ...(since && !isNaN(+since) ? { createdAt: { gte: since } } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: limit,
  })
  const agree = reads.filter(r => r.alreadyVoted && r.priorVote === r.verdict).length
  const revisits = reads.filter(r => r.alreadyVoted).length
  return NextResponse.json({
    count: reads.length,
    blindVsStaked: revisits ? { revisits, agreed: agree, flipped: revisits - agree } : null,
    reads,
  })
}
