import { NextResponse } from "next/server"
import { buildHistoricalGraph } from "@/lib/historicalGraph"
import {
  ensureArchiveCuts,
  graphHistoryPrimed,
  historyIndex,
  runDailySelfCheck,
  scheduleDailySelfCheck,
  type HistoryIndex,
} from "@/lib/graphHistoryIndex"
import { createJudgmentSelfCheck } from "@/lib/judgmentSelfCheck"

export const dynamic = "force-dynamic"

/**
 * GET /api/graph/history — the record page's history dial.
 *
 * The cuts are kept by `src/lib/graphHistoryIndex.ts`, which rides the writer's own fold and is
 * persisted with the writer's recovery checkpoint. This route only renders them. A reader never
 * pays for a replay: when a checkpoint seeded the index at boot there is nothing to build, and the
 * fallback rebuild (no checkpoint at all) runs once, yielding, and never again for that process.
 *
 * A cut shows each act as the record showed it at that cut's seq (Amendment 17; build spec 2.4):
 * an upheld correction applies from the seq it was upheld at, so a cut before the ruling shows the
 * carving, its trailer fields and the entry's referent as they stood then, and a cut after it shows
 * them as /api/graph does (lib/historicalGraph.ts).
 */

/** Startup hook: make sure the dial is primed and the pre-record archive cuts exist, then arm the
 * daily self-check. Never a boot proof: a failure is logged and the first request primes it. */
export async function warmGraphHistoryIndex(): Promise<{ warmed: boolean; ms: number; headSeq?: number; reason?: string; seeded: boolean }> {
  const started = Date.now()
  if (process.env.SYSTEMA_WARM_GRAPH_HISTORY === "0") {
    return { warmed: false, ms: 0, reason: "disabled by SYSTEMA_WARM_GRAPH_HISTORY=0", seeded: graphHistoryPrimed() }
  }
  const seeded = graphHistoryPrimed()
  try {
    const index = await historyIndex()
    await ensureArchiveCuts()
    scheduleDailySelfCheck(() => runDailySelfCheck({ judgment: createJudgmentSelfCheck }))
    return { warmed: true, ms: Date.now() - started, headSeq: index.headSeq, seeded }
  } catch (error) {
    return { warmed: false, ms: Date.now() - started, reason: error instanceof Error ? error.message : String(error), seeded }
  }
}

function metadata(index: HistoryIndex) {
  const era = (name: "founding" | "archive" | "record") => {
    const first = index.cuts.findIndex(cut => cut.era === name)
    const last = index.cuts.findLastIndex(cut => cut.era === name)
    return first < 0 ? null : { firstCut: first, lastCut: last }
  }
  return {
    schema: "systema.graph-history.v3",
    oldest: index.cuts[0] ? {
      ts: index.cuts[0].ts,
      era: index.cuts[0].era,
      certainty: index.cuts[0].certainty,
    } : null,
    historyHead: { seq: index.headSeq, ts: index.headTs },
    cuts: index.cuts.map((cut, i) => ({
      index: i,
      ts: cut.ts,
      era: cut.era ?? "record",
      certainty: cut.certainty ?? "canonical",
      ...((cut.era ?? "record") === "record" ? { seq: cut.seq } : {}),
      ...(cut.block === undefined ? {} : { block: cut.block }),
    })),
    eras: {
      founding: era("founding"),
      archive: era("archive"),
      record: era("record"),
    },
    archiveSeam: index.archiveSeam,
    archiveAvailable: index.archiveAvailable,
    present: "live /api/graph",
    note: "Founding is reconstructed from retained rows; the sealed chain runs through the archive seam; record cuts are canonical, one every hundred events. Definition text and its authored metadata are omitted before the record because the legacy chain cannot prove definition status at each old cut. The bottom dial position is the live present.",
  }
}

export async function GET(req: Request) {
  try {
    const index = await historyIndex()
    const q = new URL(req.url).searchParams
    const rawCut = q.get("cut")
    if (rawCut === null) return NextResponse.json(metadata(index), { headers: { "cache-control": "public, max-age=60" } })

    // Cuts are append-only, so a cut number a browser holds means the same cut after any refresh.
    const requested = Number(rawCut)
    if (!Number.isInteger(requested) || requested < 0 || requested >= index.cuts.length) {
      return NextResponse.json({ error: `cut must be an integer from 0 through ${Math.max(0, index.cuts.length - 1)}` }, { status: 400 })
    }
    const cut = index.cuts[requested]
    const graph = buildHistoricalGraph({
      cut,
      entries: index.entries,
      definitions: index.definitions,
      edges: index.edges,
      entryBit: index.entryBit,
      definitionBit: index.definitionBit,
      edgeBit: index.edgeBit,
      corrections: index.corrections,
      fourFields: index.fourFields,
    })
    return NextResponse.json({
      ...graph,
      historical: {
        cut: requested,
        cuts: index.cuts.length,
        era: cut.era ?? "record",
        certainty: cut.certainty ?? "canonical",
        seq: (cut.era ?? "record") === "record" ? cut.seq : null,
        block: cut.block ?? null,
        ts: cut.ts,
        historyHeadSeq: index.headSeq,
        historyHeadTs: index.headTs,
        activity: "quiet — rolling activity is not reconstructed",
        labels: "not reconstructed — every node's labelCount is null at a historical cut",
      },
    }, { headers: { "cache-control": "public, max-age=300" } })
  } catch (error) {
    console.error("graph history", error)
    return NextResponse.json({ error: "the historical record could not be folded" }, { status: 503 })
  }
}
