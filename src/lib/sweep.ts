import { prisma } from "./prisma"
import { RAID_TERMINAL, RAID_COALITION_TTL_MS } from "./raid"

/**
 * Read-only report of stranded coin-era settlements (2026-08-10).
 *
 * A ruling's claim (claimRuling and its siblings) is one-shot: if the process died — or, before
 * the fire-and-forget settlement calls were awaited, if a promise silently failed — between the
 * claim and the settlement, the market stayed OPEN forever with no path that could ever re-run
 * it. Old void/cascade paths also closed acts without touching their coin stakes at all. This
 * report finds those remnants without changing them.
 *
 * A REJECTED act cannot be classified after the fact (ruled-rejected wanted a parimutuel while
 * void-rejected wanted a refund; both ended at the same status). That ambiguity is why this code
 * no longer executes a guessed settlement below the canonical record.
 *
 * The keeper endpoint exposes this report only. Any future resolution must be represented as an
 * explicit canonical command and reviewed against the historical evidence.
 */

/** Act statuses whose market can only be a remnant: the act is gone, nothing will settle it. */
const DEAD_ACT = ["REJECTED", "SUPERSEDED"]
/** Act statuses at which judge votes must already have settled (the ruling settles them). */
const RULED_ACT = ["ACCEPTED", "REJECTED", "SUPERSEDED"]
const LIVE_RAID = ["SCREEN", "COALITION", "COURT"]

async function actStatus(targetType: string, targetId: string): Promise<string | null> {
  const sel = { status: true }
  const r =
    targetType === "ENTRY" ? await prisma.entry.findUnique({ where: { id: targetId }, select: sel })
    : targetType === "DEFINITION" ? await prisma.definition.findUnique({ where: { id: targetId }, select: sel })
    : targetType === "FACET" ? await prisma.facet.findUnique({ where: { id: targetId }, select: sel })
    : targetType === "LABEL" ? await prisma.label.findUnique({ where: { id: targetId }, select: sel })
    : targetType === "EDGE" ? await prisma.edge.findUnique({ where: { id: targetId }, select: sel })
    : null
  return r?.status ?? null
}

export interface SweepReport {
  dryRun: true
  /** OPEN stakes on dead acts → both sides refunded. */
  deadActStakes: { targetType: string; targetId: string; stakes: number }[]
  /** OPEN RAID-side stakes on a confirmed act with no live raid → raid side refunded. */
  orphanRaidStakes: { targetType: string; targetId: string; stakes: number }[]
  /** OPEN judge votes on terminally-settled targets → voided (payout 0, stake freed). */
  strandedVotes: { targetType: string; targetId: string; votes: number }[]
  /** COALITION raids past their TTL → expired, co-raiders refunded. */
  staleCoalitions: number
}

export async function sweepStrandedSettlements(): Promise<SweepReport> {
  const report: SweepReport = { dryRun: true, deadActStakes: [], orphanRaidStakes: [], strandedVotes: [], staleCoalitions: 0 }

  // ── 1. Coin stakes ──────────────────────────────────────────────────────────
  const stakeGroups = await prisma.stake.groupBy({
    by: ["targetType", "targetId", "side"], where: { status: "OPEN" }, _count: { _all: true },
  })
  const byTarget = new Map<string, { targetType: string; targetId: string; attest: number; raid: number }>()
  for (const g of stakeGroups) {
    const key = `${g.targetType}:${g.targetId}`
    const t = byTarget.get(key) ?? { targetType: g.targetType, targetId: g.targetId, attest: 0, raid: 0 }
    if (g.side === "ATTEST") t.attest += g._count._all
    else t.raid += g._count._all
    byTarget.set(key, t)
  }
  for (const t of byTarget.values()) {
    const status = await actStatus(t.targetType, t.targetId)
    if (status && DEAD_ACT.includes(status)) {
      report.deadActStakes.push({ targetType: t.targetType, targetId: t.targetId, stakes: t.attest + t.raid })
    } else if (status === "ACCEPTED" && t.raid > 0) {
      // RAID coins with no live raid behind them (a crash between an expiry claim and its refund
      // leaves exactly this) — refund the raid side only; the ATTEST pool stays live.
      const live = await prisma.raid.count({
        where: { targetType: t.targetType, targetId: t.targetId, status: { in: LIVE_RAID } },
      })
      if (live === 0) {
        report.orphanRaidStakes.push({ targetType: t.targetType, targetId: t.targetId, stakes: t.raid })
      }
    }
  }

  // ── 2. Judge votes ──────────────────────────────────────────────────────────
  const voteGroups = await prisma.judgeVote.groupBy({
    by: ["targetType", "targetId"], where: { status: "OPEN" }, _count: { _all: true },
  })
  for (const g of voteGroups) {
    let terminal = false
    if (g.targetType === "CHALLENGE") {
      const c = await prisma.challenge.findUnique({ where: { id: g.targetId }, select: { status: true } })
      terminal = !!c && c.status !== "PENDING"
    } else if (g.targetType === "RAID") {
      const r = await prisma.raid.findUnique({ where: { id: g.targetId }, select: { status: true } })
      terminal = !!r && RAID_TERMINAL.includes(r.status)
    } else {
      const status = await actStatus(g.targetType, g.targetId)
      terminal = !!status && RULED_ACT.includes(status)
    }
    if (terminal) {
      report.strandedVotes.push({ targetType: g.targetType, targetId: g.targetId, votes: g._count._all })
    }
  }

  // ── 3. Stale coalitions ─────────────────────────────────────────────────────
  const coalition = await prisma.raid.findMany({ where: { status: "COALITION" }, select: { advancedAt: true } })
  const now = Date.now()
  report.staleCoalitions = coalition.filter(r => r.advancedAt && now - r.advancedAt.getTime() >= RAID_COALITION_TTL_MS).length

  return report
}
