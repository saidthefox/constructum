import { captureAcceptedIds, type HistoricalCut } from "@/lib/historicalGraph"

export interface ArchiveHistoryBlock {
  idx: number
  ts: string
  block_type: string
  act_type?: string | null
  act_id?: string | null
  hash?: string | null
  prev_hash?: string | null
}

export interface ArchivedActRow {
  id: string
  createdAt: Date
  status: string
}

interface ArchivedHistoryInput {
  blocks: readonly ArchiveHistoryBlock[]
  entries: readonly ArchivedActRow[]
  edges: readonly ArchivedActRow[]
  actIds: readonly string[]
  foundingAt: Date
  seamAccepted: ReadonlySet<string>
  cutCount: number
}

/** The old court encoded the target in the supersession receipt rather than in a separate field. */
export function archivedSupersessionTarget(actId: string | null | undefined): string | null {
  return /^supersede:(?:ENTRY|EDGE):([^:]+):/.exec(actId ?? "")?.[1] ?? null
}

function positionAt(blocks: readonly ArchiveHistoryBlock[], at: number): number {
  let lo = 0, hi = blocks.length - 1, answer = 0
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (Date.parse(blocks[mid].ts) <= at) { answer = mid; lo = mid + 1 }
    else hi = mid - 1
  }
  return answer
}

function targetPositions(blocks: readonly ArchiveHistoryBlock[], count: number): number[] {
  const first = Date.parse(blocks[0].ts), last = Date.parse(blocks[blocks.length - 1].ts)
  if (!Number.isFinite(first) || !Number.isFinite(last) || last <= first) return [0, blocks.length - 1]
  const positions = new Set<number>()
  for (let i = 0; i < Math.max(2, count); i++) {
    positions.add(positionAt(blocks, first + (last - first) * i / (Math.max(2, count) - 1)))
  }
  positions.add(0); positions.add(blocks.length - 1)
  return [...positions].sort((a, b) => a - b)
}

/**
 * Reconstruct the graph-visible accepted set before event genesis.
 *
 * The five founding rows predate the old chain, so their terminal accepted status is the best
 * surviving evidence and is named RECONSTRUCTED. From old-chain block 0 onward, MINT receipts add
 * accepted acts and SUPERSEDE receipts remove them. At the final old-chain block, the set is
 * reconciled to the state snapshot committed by event GENESIS. That closes seven old operational
 * removals which survived in the imported state but did not receive a supersession receipt.
 */
export function buildArchivedHistoryCuts(input: ArchivedHistoryInput): HistoricalCut[] {
  const blocks = [...input.blocks].sort((a, b) => a.idx - b.idx)
  if (!blocks.length) return []
  for (let i = 1; i < blocks.length; i++) {
    if (blocks[i].idx !== blocks[i - 1].idx + 1) throw new Error(`archive history is missing block ${blocks[i - 1].idx + 1}`)
    if (Date.parse(blocks[i].ts) < Date.parse(blocks[i - 1].ts)) throw new Error(`archive time retreats at block ${blocks[i].idx}`)
  }

  const chainStart = Date.parse(blocks[0].ts)
  const accepted = new Set<string>()
  for (const row of [...input.entries, ...input.edges]) {
    if (row.createdAt.getTime() < chainStart && row.status === "ACCEPTED") accepted.add(row.id)
  }

  const foundingTs = Math.min(input.foundingAt.getTime(), chainStart - 1)
  const cuts: HistoricalCut[] = [{
    seq: -1,
    ts: new Date(foundingTs).toISOString(),
    accepted: captureAcceptedIds(accepted, input.actIds),
    era: "founding",
    certainty: "reconstructed",
  }]

  const positions = targetPositions(blocks, input.cutCount)
  const targets = new Set(positions)
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]
    if (block.block_type === "MINT" && (block.act_type === "NEW_ENTRY" || block.act_type === "EDGE") && block.act_id) {
      accepted.add(block.act_id)
    } else if (block.block_type === "SUPERSEDE") {
      const target = archivedSupersessionTarget(block.act_id)
      if (target) accepted.delete(target)
    }

    // GENESIS commits to the imported terminal state. Prefer that exact seam over pretending the
    // old chain recorded seven operational smoke-test removals that it did not record.
    if (i === blocks.length - 1) {
      accepted.clear()
      for (const id of input.seamAccepted) accepted.add(id)
    }
    if (targets.has(i)) cuts.push({
      seq: -1,
      block: block.idx,
      ts: block.ts,
      accepted: captureAcceptedIds(accepted, input.actIds),
      era: "archive",
      certainty: "sealed",
    })
  }
  return cuts
}
