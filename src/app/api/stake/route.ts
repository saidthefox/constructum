import { NextRequest, NextResponse } from "next/server"
import { commandId } from "@/command/http-idempotency"
import { prisma } from "@/lib/prisma"
import { getContributor } from "@/lib/auth"
import { SCALE, MIN_STAKE_COINS } from "@/lib/escrow"
import { shadowActorFp } from "@/lib/recordRuntime"
import { commandReceipt, commandRefusal, submitCommand } from "../../../command/door"

// FACET removed 2026-08-14: facets are retired display lenses (court ruling 2026-07-20) and the
// core does not model them as acts — a facet stake could fire a RELEASE the fold cannot see.
// Under Law 39a a facet is a word's sense-binding, never a stakeable act.
const TARGETS = ["ENTRY", "DEFINITION", "EDGE", "LABEL"]

async function pool(targetType: string, targetId: string) {
  const open = await prisma.stake.findMany({ where: { targetType, targetId, status: "OPEN" }, select: { side: true, amount: true } })
  const attest = open.filter(s => s.side === "ATTEST").reduce((a, s) => a + Number(s.amount), 0)
  const raid = open.filter(s => s.side === "RAID").reduce((a, s) => a + Number(s.amount), 0)
  return { stakers: open.length, attestCoins: attest / SCALE, raidCoins: raid / SCALE }
}

// GET /api/stake?targetType=EDGE&targetId=... — the coin market on an act
export async function GET(request: NextRequest) {
  const q = new URL(request.url).searchParams
  const targetType = q.get("targetType"), targetId = q.get("targetId")
  if (!targetType || !targetId) return NextResponse.json({ error: "targetType and targetId required" }, { status: 400 })
  return NextResponse.json({ targetType, targetId, ...(await pool(targetType, targetId)) })
}

// POST /api/stake — attest (side=ATTEST) or raid (side=RAID) a proposal with staked coins.
export async function POST(request: NextRequest) {
  const me = await getContributor(request)
  if (!me) return NextResponse.json({ error: "Authentication required" }, { status: 401 })

  const { targetType, targetId, side, coins } = await request.json()
  if (!TARGETS.includes(targetType)) return NextResponse.json({ error: `targetType must be one of: ${TARGETS.join(", ")}` }, { status: 400 })
  if (!targetId) return NextResponse.json({ error: "targetId is required" }, { status: 400 })
  if (!["ATTEST", "RAID"].includes(side)) return NextResponse.json({ error: "side must be ATTEST or RAID" }, { status: 400 })
  const c = Number(coins)
  if (!Number.isFinite(c) || c < MIN_STAKE_COINS) return NextResponse.json({ error: `coins must be a number >= ${MIN_STAKE_COINS}` }, { status: 400 })

  const fp = await shadowActorFp(me)
  if (!fp) return NextResponse.json({ error: "no chain identity — register before staking" }, { status: 403 })
  const r = await submitCommand("STAKE_PLACED", fp, { targetType, targetId, side, amountBase: String(Math.round(c * SCALE)) }, commandId(request))
  if (!r.accepted) {
    if (side === "RAID" && r.reason?.includes("RAID stakes ride")) return NextResponse.json({
      error: "retired — contest the act via POST /api/contest (Law 31); if it is attested your coins open or join the raid there",
    }, { status: 410 })
    return NextResponse.json(commandRefusal(r), { status: 409 })
  }
  // the receipt says when this is the record's first answer replayed: a stake carries no timestamp, so the same stake is the same command
  return NextResponse.json({ ok: true, side, coins: c, notes: r.notes, record: commandReceipt(r) }, { status: 201 })
}
