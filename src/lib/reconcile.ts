import { prisma } from "./prisma"
import { ACT_TYPE, CHAIN_URL, chainSignal } from "./chain"

/**
 * Historical mint reconciliation report.
 *
 * The coin-era application used fire-and-forget acceptance anchors, so accepted projection rows
 * could lack their promised archive MINT. This module now only compares those rows with the
 * sealed archive and reports omissions. It cannot replay a mint or otherwise write either record.
 *
 * Known non-defects, excluded rather than reported:
 *  - CANONICAL labels: projection rows (an entry's display name), never filed, never minted.
 *  - Acts that predate the chain's first block (2026-07-05): there was nothing to mint onto.
 *  - Acts younger than the grace window: their original anchor may still be in flight.
 *    (The race is benign either way — the chain's dedup lets exactly one through.)
 *
 * Findings are historical evidence, not a repair queue: changing the sealed archive would create
 * a second current authority and is intentionally unavailable here.
 */

const GRACE_MS = 15 * 60 * 1000
const LIST_CAP = 200

type ActRow = { id: string; createdAt: Date }
type MissingAct = { targetType: string; actType: string; id: string; createdAt: string }

export type ReconcileReport = {
  dryRun: true
  chainHeight: number
  chainMints: number
  chainGenesisTs: string
  accepted: Record<string, number>
  skipped: { preGenesis: number; inFlight: number }
  missing: MissingAct[]        // capped listing
  missingTotal: number         // uncapped count
}

async function chainGenesisTs(): Promise<Date> {
  for (const idx of [0, 1]) {
    const res = await fetch(`${CHAIN_URL}/blocks/${idx}`, { signal: chainSignal() })
    if (res.ok) {
      const b = await res.json()
      if (b?.ts) return new Date(b.ts)
    }
  }
  throw new Error("chain has no genesis block")
}

// Page the whole chain (newest first, 500/page) and collect `${act_type}|${act_id}` for every
// MINT at idx > afterIdx. With afterIdx = -1 this is the full mint set (~50 pages at height 23k).
async function chainMintKeys(afterIdx: number): Promise<{ height: number; keys: Set<string> }> {
  const keys = new Set<string>()
  let height = 0
  let before = Number.MAX_SAFE_INTEGER
  for (;;) {
    const res = await fetch(`${CHAIN_URL}/chain?limit=500&before=${before}`, { signal: chainSignal() })
    if (!res.ok) throw new Error(`chain page (before=${before}) failed: ${res.status}`)
    const j = await res.json()
    height = j.height ?? height
    const blocks: Array<{ idx: number; block_type: string; act_type: string; act_id: string }> = j.blocks ?? []
    if (!blocks.length) break
    for (const b of blocks) {
      if (b.idx > afterIdx && b.block_type === "MINT") keys.add(`${b.act_type}|${b.act_id}`)
    }
    before = blocks[blocks.length - 1].idx
    if (before <= afterIdx || before <= 0) break
  }
  return { height, keys }
}

export async function reconcileMints(): Promise<ReconcileReport> {
  const [genesisTs, { height, keys: minted }] = await Promise.all([chainGenesisTs(), chainMintKeys(-1)])
  const cutoff = new Date(Date.now() - GRACE_MS)

  const sel = { select: { id: true, createdAt: true } }
  const [entries, definitions, edges, facets, labels, challenges] = await Promise.all([
    prisma.entry.findMany({ where: { status: "ACCEPTED" }, ...sel }),
    prisma.definition.findMany({ where: { status: "ACCEPTED" }, ...sel }),
    prisma.edge.findMany({ where: { status: "ACCEPTED" }, ...sel }),
    prisma.facet.findMany({ where: { status: "ACCEPTED" }, ...sel }),
    prisma.label.findMany({ where: { status: "ACCEPTED", kind: "ALIAS" }, ...sel }),
    prisma.challenge.findMany({ where: { status: "ACCEPTED" }, ...sel }),
  ])
  const populations: Array<{ targetType: string; actType: string; rows: ActRow[] }> = [
    { targetType: "ENTRY", actType: ACT_TYPE.ENTRY, rows: entries },
    { targetType: "DEFINITION", actType: ACT_TYPE.DEFINITION, rows: definitions },
    { targetType: "EDGE", actType: ACT_TYPE.EDGE, rows: edges },
    { targetType: "FACET", actType: ACT_TYPE.FACET, rows: facets },
    { targetType: "LABEL", actType: ACT_TYPE.LABEL, rows: labels },
    { targetType: "CHALLENGE", actType: "CHALLENGE_ACCEPTED", rows: challenges },
  ]

  const accepted: Record<string, number> = {}
  const skipped = { preGenesis: 0, inFlight: 0 }
  const missing: MissingAct[] = []
  for (const p of populations) {
    accepted[p.targetType] = p.rows.length
    for (const row of p.rows) {
      if (minted.has(`${p.actType}|${row.id}`)) continue
      if (row.createdAt < genesisTs) { skipped.preGenesis++; continue }
      if (row.createdAt > cutoff) { skipped.inFlight++; continue }
      missing.push({ targetType: p.targetType, actType: p.actType, id: row.id, createdAt: row.createdAt.toISOString() })
    }
  }

  const report: ReconcileReport = {
    dryRun: true,
    chainHeight: height,
    chainMints: minted.size,
    chainGenesisTs: genesisTs.toISOString(),
    accepted,
    skipped,
    missing: missing.slice(0, LIST_CAP),
    missingTotal: missing.length,
  }
  return report
}
