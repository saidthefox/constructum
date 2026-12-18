import { correctedDefinitionBody } from "@/core/corrections"
import type { CoreState, CorrectionPart } from "@/core/types"
import type { PublicReferent } from "@/lib/publicFold"
import { canonicalDefinition, definitionDisplay } from "@/lib/definitionTruth"
import { EPOCH_MODEL, STRUCTURAL_DEPTH_MODEL, deriveGraphEpochs } from "@/lib/graphEpoch"
import { filedReferent, upheldCorrections } from "@/lib/shownText"

export interface HistoricalEntryMeta {
  id: string
  canonicalName: string
  createdAt: Date
  /** Law 3b — the referent the fold holds now. Before Amendment 17 it is fixed when the entry is filed, so it is the
   *  same at every cut; from it a correction can change it, and a cut before that ruling shows the referent the record
   *  held then (HistoricalCorrections). */
  referent: PublicReferent
}

/** Amendment 17: one upheld correction of an act, standing from the seq it was upheld at (the fold's CorrectionFact
 *  atSeq), its value as the correction filed it. */
export interface HistoricalCorrection {
  part: CorrectionPart
  value: string
  atSeq: number
}

/** An act's upheld corrections, oldest first, and, on an entry a referent correction changed, its referent as filed. */
export interface HistoricalCorrections {
  upheld: HistoricalCorrection[]
  filedReferent?: PublicReferent
}

/**
 * Every act the fold has corrected, read as lib/shownText.ts reads it (each value from the fold, never from the
 * correction table), keyed by act id. Read from the live fold at each request, so a ruling shows at the next read. It is
 * empty until a correction is upheld, which no fold holds before Amendment 17's activation: then every cut is release
 * 50's.
 */
export function historicalCorrections(state: CoreState): Map<string, HistoricalCorrections> {
  const out = new Map<string, HistoricalCorrections>()
  for (const act of Object.values(state.acts)) {
    if (!act.corrections?.length) continue
    const upheld = upheldCorrections(state, act).map(c => ({ part: c.part, value: c.value, atSeq: c.upheldSeq }))
    const referent = act.kind === "ENTRY" && upheld.some(c => c.part === "referent") ? filedReferent(state, act) : undefined
    out.set(act.id, { upheld, ...(referent ? { filedReferent: referent } : {}) })
  }
  return out
}

export interface HistoricalDefinitionMeta {
  id: string
  entryId: string
  version: number
  body: string
  createdAt: Date
  filedSeq: number
}

export interface HistoricalEdgeMeta {
  id: string
  fromEntryId: string
  toEntryId: string
  edgeType: string
}

export interface HistoricalCut {
  seq: number
  ts: string
  accepted: Buffer
  /** Exact PROVISIONAL status at canonical record cuts.  Old archive cuts omit it because the
   * legacy chain did not preserve definition rulings finely enough to reconstruct this safely. */
  provisional?: Buffer
  era?: "founding" | "archive" | "record"
  block?: number
  certainty?: "reconstructed" | "sealed" | "canonical"
}

export function captureStatus(state: CoreState, actIds: readonly string[], status: string): Buffer {
  const bits = Buffer.alloc(Math.ceil(actIds.length / 8))
  actIds.forEach((id, i) => {
    if (state.acts[id]?.status === status) bits[i >> 3] |= 1 << (i & 7)
  })
  return bits
}

export function captureAccepted(state: CoreState, actIds: readonly string[]): Buffer {
  return captureStatus(state, actIds, "ACCEPTED")
}

export function captureAcceptedIds(accepted: ReadonlySet<string>, actIds: readonly string[]): Buffer {
  const bits = Buffer.alloc(Math.ceil(actIds.length / 8))
  actIds.forEach((id, i) => {
    if (accepted.has(id)) bits[i >> 3] |= 1 << (i & 7)
  })
  return bits
}

export function acceptedAt(cut: HistoricalCut, index: number): boolean {
  return !!(cut.accepted[index >> 3] & (1 << (index & 7)))
}

export function provisionalAt(cut: HistoricalCut, index: number): boolean {
  return !!(cut.provisional?.[index >> 3] && cut.provisional[index >> 3] & (1 << (index & 7)))
}

interface HistoricalGraphInput {
  cut: HistoricalCut
  entries: HistoricalEntryMeta[]
  definitions: HistoricalDefinitionMeta[]
  edges: HistoricalEdgeMeta[]
  entryBit: Map<string, number>
  definitionBit: Map<string, number>
  edgeBit: Map<string, number>
  /** Amendment 17: the acts the fold has corrected (historicalCorrections). Absent or empty, every act as filed. */
  corrections?: ReadonlyMap<string, HistoricalCorrections>
  /** Amendment 17: read a definition's four-field trailer (lib/trailer.ts readsFourFields). Absent, release 50's reading. */
  fourFields?: boolean
}

/**
 * Build the same data shape as `/api/graph`, but from a folded record cut. The chain-and-hub
 * renderer reads only accepted nodes and accepted INSTANCE_OF edges for placement; returning the
 * other accepted edge kinds keeps the ordinary web toggle honest at the same historical cut.
 *
 * Activity rings are deliberately quiet in history. The present graph's rolling 30-day activity
 * is a live database view, not constitutional state; inventing it at an old cut would make a
 * historical rendering look more exact than it is. Topology, status, definition, the lineage
 * epoch and structural depth all come from the requested cut, so an entry's epoch at a cut is
 * where the lineage drawn by then placed it.
 *
 * Amendment 17: an upheld correction applies from the seq it was upheld at (its CorrectionFact
 * atSeq at or before the cut's seq), so a cut shows a carving's text and trailer fields, and an
 * entry's referent, as the record showed them then, and a cut after every ruling reads them as
 * /api/graph does. A cut before the record shows every act as filed: no correction precedes it.
 */
export function buildHistoricalGraph(input: HistoricalGraphInput) {
  const { cut, entries, definitions, edges, entryBit, definitionBit, edgeBit, corrections, fourFields = false } = input
  const liveEntries = entries.filter(e => {
    const i = entryBit.get(e.id)
    return i !== undefined && acceptedAt(cut, i)
  })
  const liveEntryIds = new Set(liveEntries.map(e => e.id))
  const liveEdges = edges.filter(e => {
    const i = edgeBit.get(e.id)
    return i !== undefined && acceptedAt(cut, i)
      && liveEntryIds.has(e.fromEntryId) && liveEntryIds.has(e.toEntryId)
  })

  const recordEra = (cut.era ?? "record") === "record"
  /** The act's corrections upheld by this cut, oldest first. */
  const standingAt = (id: string): HistoricalCorrection[] =>
    recordEra ? (corrections?.get(id)?.upheld ?? []).filter(c => c.atSeq <= cut.seq) : []
  const eligibleDefinitions = new Map<string, Array<HistoricalDefinitionMeta & { status: "ACCEPTED" | "PROVISIONAL" }>>()
  if (recordEra) {
    for (const definition of definitions) {
      if (definition.filedSeq > cut.seq) continue
      const bit = definitionBit.get(definition.id)
      if (bit === undefined) continue
      const status = acceptedAt(cut, bit)
        ? "ACCEPTED"
        : provisionalAt(cut, bit)
          ? "PROVISIONAL"
          : null
      if (!status) continue
      const rows = eligibleDefinitions.get(definition.entryId) ?? []
      // the body as the cut shows it: the core's correctedDefinitionBody, as lib/shownText.ts definitionShown reads it
      const upheld = standingAt(definition.id)
      rows.push({ ...definition, ...(upheld.length ? { body: correctedDefinitionBody(definition.body, upheld) ?? definition.body } : {}), status })
      eligibleDefinitions.set(definition.entryId, rows)
    }
  }
  /** The entry's referent at this cut: the last referent correction upheld by then, else as filed. */
  const referentAt = (entry: HistoricalEntryMeta): PublicReferent => {
    const corrected = corrections?.get(entry.id)
    if (!corrected?.upheld.some(c => c.part === "referent")) return entry.referent
    const last = standingAt(entry.id).filter(c => c.part === "referent").at(-1)
    return (last?.value as PublicReferent | undefined) ?? corrected.filedReferent ?? entry.referent
  }
  const currentDefinition = new Map(
    [...eligibleDefinitions].map(([entryId, rows]) => [entryId, canonicalDefinition(rows)] as const),
  )

  const displayMeta = new Map(liveEntries.map(entry =>
    [entry.id, definitionDisplay(currentDefinition.get(entry.id) ?? null, fourFields)] as const))
  // Every entry at a cut is one accepted at that cut.
  const graphEpochs = deriveGraphEpochs(
    liveEntries.map(entry => ({ id: entry.id, status: "ACCEPTED" })),
    liveEdges,
  )
  const at = Date.parse(cut.ts)

  const nodes = liveEntries.map(entry => {
    const display = displayMeta.get(entry.id)!
    const graphMetric = graphEpochs.byId.get(entry.id)!
    return {
      id: entry.id,
      name: entry.canonicalName,
      status: "ACCEPTED",
      referent: referentAt(entry),
      // Names are not captured per cut; null says "not reconstructed", never "none".
      labelCount: null,
      formal: display.formal,
      substrate: display.substrate,
      horizon: display.horizon,
      explicit: display.explicit,
      epoch: graphMetric.epoch,
      epochRange: graphMetric.epochRange,
      epochConfidence: graphMetric.epochConfidence,
      epochBasis: graphMetric.epochBasis,
      structuralDepth: graphMetric.structuralDepth,
      definition: display.definition,
      definitionId: display.definitionId,
      definitionVersion: display.definitionVersion,
      activity: 0,
      ageDays: Math.max(0, Math.floor((at - entry.createdAt.getTime()) / 86_400_000)),
    }
  })

  const nameOf = new Map(liveEntries.map(entry => [entry.id, entry.canonicalName]))
  return {
    nodes,
    // Before the record the legacy chain cannot prove a definition's status at an old cut, so no
    // definition text or trailer field is shown there (every node's definitionId is null).
    definitionsAvailable: recordEra,
    edges: liveEdges.map(e => ({
      from: e.fromEntryId,
      to: e.toEntryId,
      type: e.edgeType,
      status: "ACCEPTED",
    })),
    epochModel: {
      method: EPOCH_MODEL,
      meaning: "place in the drawn lineage: the longest chain of accepted DERIVED_FROM claims beneath an accepted entry, over the longest such chain on the map; null where no lineage is drawn",
      cycles: graphEpochs.epochCycles.map(ids => ids.map(id => ({ id, name: nameOf.get(id) ?? id }))),
    },
    structuralDepthModel: {
      method: STRUCTURAL_DEPTH_MODEL,
      meaning: "relative longest path over accepted DERIVED_FROM, DEPENDS_ON, and INSTANCE_OF claims",
      cycles: graphEpochs.structuralCycles.map(ids => ids.map(id => ({ id, name: nameOf.get(id) ?? id }))),
    },
    generatedAt: cut.ts,
  }
}
