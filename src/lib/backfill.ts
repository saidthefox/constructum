import { prisma } from "./prisma"
import { CHAIN_URL, chainSignal, ACT_TYPE } from "./chain"

/**
 * Read-only supersede-gap report for the keeper's 2026-08-14 ruling.
 *
 * 226 acts were minted as accepted, struck in the kingdom's truth, and never received the
 * on-chain SUPERSEDE that Amendment 5 introduced — so the chain's latest-block-wins projection
 * still presents them as standing. The former repair executor has been retired with every other
 * archive writer. This report preserves the exact candidate and signpost calculation as evidence.
 *
 * A strike is backfilled ONLY when the record can date it inside the promise era (on/after
 * 2026-07-10, the day after Amendment 5 activated): the latest settledAt among the act's
 * SETTLED judge votes, or the latest resolvedAt among accepted contests naming it. An act with
 * neither is undatable; undatable and pre-A5 strikes are returned in the gap list. No block is
 * mined and no signpost is submitted by this module.
 */

const PROMISE_ERA = "2026-07-10T00:00:00.000Z"
const LIST_CAP = 250

type Struck = { targetType: string; id: string; strikeDate: string | null }

async function chainRecordSets(): Promise<{ minted: Set<string>; superseded: Set<string> }> {
  const minted = new Set<string>()
  const superseded = new Set<string>()
  let before = Number.MAX_SAFE_INTEGER
  for (;;) {
    const res = await fetch(`${CHAIN_URL}/chain?limit=500&before=${before}`, { signal: chainSignal() })
    if (!res.ok) throw new Error(`chain page failed: ${res.status}`)
    const j = await res.json()
    const blocks: Array<{ idx: number; block_type: string; act_type: string; act_id: string }> = j.blocks ?? []
    if (!blocks.length) break
    for (const b of blocks) {
      if (b.block_type === "MINT") minted.add(`${b.act_type}|${b.act_id}`)
      // supersede act_id = supersede:TYPE:targetId:<hash-prefix> (server.js /supersede) — the
      // target is the THIRD segment alone; joining the tail swallowed the hash prefix and made
      // every recorded supersede invisible (found the hard way, 2026-08-14).
      else if (b.block_type === "SUPERSEDE") superseded.add(b.act_id.split(":")[2])
    }
    before = blocks[blocks.length - 1].idx
    if (before <= 0) break
  }
  return { minted, superseded }
}

async function strikeDateOf(targetType: string, targetId: string): Promise<string | null> {
  const [vote, contest] = await Promise.all([
    prisma.judgeVote.findFirst({
      where: { targetType: targetType as never, targetId, status: "SETTLED", settledAt: { not: null } },
      orderBy: { settledAt: "desc" }, select: { settledAt: true },
    }),
    prisma.challenge.findFirst({
      where: { targetType: targetType as never, targetId, status: "ACCEPTED", resolvedAt: { not: null } },
      orderBy: { resolvedAt: "desc" }, select: { resolvedAt: true },
    }),
  ])
  const dates = [vote?.settledAt, contest?.resolvedAt].filter(Boolean) as Date[]
  if (!dates.length) return null
  return new Date(Math.max(...dates.map(d => d.getTime()))).toISOString()
}

export async function backfillSupersedes() {
  const { minted, superseded } = await chainRecordSets()

  const sel = { select: { id: true } }
  const [entries, definitions, edges] = await Promise.all([
    prisma.entry.findMany({ where: { status: "REJECTED" }, ...sel }),
    // REJECTED only — the audited class the ruling covered. SUPERSEDED definitions are ordinary
    // version turnover (Law 29 mortality), not strikes; whether THAT should mine chain records
    // is its own open design question, deliberately not answered by a backfill.
    prisma.definition.findMany({ where: { status: "REJECTED" }, ...sel }),
    prisma.edge.findMany({ where: { status: "REJECTED" }, ...sel }),
  ])
  const populations: Array<{ targetType: string; rows: { id: string }[] }> = [
    { targetType: "ENTRY", rows: entries },
    { targetType: "DEFINITION", rows: definitions },
    { targetType: "EDGE", rows: edges },
  ]

  const candidates: Struck[] = []
  for (const p of populations) {
    for (const r of p.rows) {
      if (!minted.has(`${ACT_TYPE[p.targetType]}|${r.id}`)) continue // never on chain — nothing to supersede
      if (superseded.has(r.id)) continue                             // already recorded
      candidates.push({ targetType: p.targetType, id: r.id, strikeDate: await strikeDateOf(p.targetType, r.id) })
    }
  }

  const inEra = candidates.filter(c => c.strikeDate && c.strikeDate >= PROMISE_ERA)
  const gap = candidates.filter(c => !c.strikeDate || c.strikeDate < PROMISE_ERA)
  // The signpost's content: the gap, canonical and hashed — what the court attests to.
  const gapCanonical = JSON.stringify(gap.map(g => ({ targetType: g.targetType, id: g.id })).sort((a, b) => a.id.localeCompare(b.id)))
  const { createHash } = await import("crypto")
  const gapHash = createHash("sha256").update(gapCanonical).digest("hex")

  const report = {
    dryRun: true as const,
    promiseEra: PROMISE_ERA,
    candidates: candidates.length,
    inEra: inEra.length,
    gap: gap.length,
    gapHash,
    gapList: gap.slice(0, LIST_CAP),
    inEraList: inEra.slice(0, LIST_CAP),
  }
  return report
}
