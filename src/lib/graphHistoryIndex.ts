import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import type { AnyEventEnvelope, CoreState } from "@/core/types"
import { canonical, stateHashOf } from "@/core/canonical"
import { buildArchivedHistoryCuts, type ArchiveHistoryBlock } from "@/lib/archivedGraphHistory"
import {
  captureAccepted,
  captureStatus,
  historicalCorrections,
  type HistoricalCorrections,
  type HistoricalCut,
  type HistoricalDefinitionMeta,
  type HistoricalEdgeMeta,
  type HistoricalEntryMeta,
} from "@/lib/historicalGraph"
import { prisma } from "@/lib/prisma"
import { entryReferent } from "@/lib/publicFold"
import { commandEvents, commandGenesisState, commandState } from "@/lib/recordRuntime"
import { readsFourFields } from "@/lib/trailer"
import { replaceDurableFile } from "@/record/store"
import { replayMixedRecord } from "@/verifier/mixed-record"

/**
 * The record page's history dial: which acts stood ACCEPTED (and PROVISIONAL) at proven cuts of
 * the record, plus reconstructed cuts through the sealed coin-era archive.
 *
 * Until 2026-09-25 this index was rebuilt from genesis by a second complete retained replay of the
 * record (about 95 s of a frozen app at seq 14,922) at every boot and once a day, because its cuts
 * were spread evenly across wall-clock time and moved as the record grew. Now the cut rule is
 * append-only: one cut every `HISTORY_CUT_EVERY` events, captured from the state the writer already
 * holds as it folds, so the dial rides the writer's own fold and costs nothing at boot. The cuts,
 * the act roster and the static archive cuts persist beside the writer's recovery checkpoint and
 * are loaded with it; a full replay remains only as the fallback when nothing is persisted, and as
 * the daily self-check that compares the ridden cuts with a fresh fold.
 *
 * The roster of acts is append-only too. A bit position is assigned when an act first appears in
 * the fold and never reassigned, so an old cut with a shorter bitset simply has no bit for a
 * younger act, which reads as "not accepted yet", which is true.
 */
export const HISTORY_CUT_EVERY = 100
const ARCHIVE_CUT_COUNT = 160
/** Events folded between yields while rebuilding from a replay. */
const REPLAY_YIELD_EVENTS = 256
const CHECKPOINT_KIND = "systema.graph-history-checkpoint"
const CHECKPOINT_VERSION = 1
export const GRAPH_HISTORY_CHECKPOINT_FILE = "graph-history-checkpoint.json"
const METADATA_TTL_MS = 60_000
const hex64 = /^[0-9a-f]{64}$/
const ROSTER_KINDS = new Set(["ENTRY", "DEFINITION", "EDGE"])
const sha256 = (text: string | Buffer): string => createHash("sha256").update(text).digest("hex")

export interface RosterEntry { id: string; kind: "ENTRY" | "DEFINITION" | "EDGE" }

export interface HistoryIndex {
  headSeq: number
  headTs: string
  entries: HistoricalEntryMeta[]
  definitions: HistoricalDefinitionMeta[]
  edges: HistoricalEdgeMeta[]
  entryBit: Map<string, number>
  definitionBit: Map<string, number>
  edgeBit: Map<string, number>
  cuts: HistoricalCut[]
  archiveSeam: { block: number; hash: string; ts: string } | null
  archiveAvailable: boolean
  /** Amendment 17: the acts the live fold has corrected, each correction with the seq it was upheld at. Read at every
   *  call, never cached with the rows: a ruling adds no act, so the metadata cache would not see it. */
  corrections: Map<string, HistoricalCorrections>
  /** Amendment 17: whether the record holds the amendment, so a definition's four-field trailer is read
   *  (lib/trailer.ts readsFourFields). Read at every call, as the corrections are. */
  fourFields?: boolean
}

interface ArchiveCuts { cuts: HistoricalCut[]; seam: { block: number; hash: string; ts: string } }

interface MetadataCache {
  rosterLength: number
  at: number
  entries: HistoricalEntryMeta[]
  definitions: HistoricalDefinitionMeta[]
  edges: HistoricalEdgeMeta[]
}

/** Next compiles route handlers into separate module graphs; one registry per process, as the
 * judgment projection and the writer keep theirs, so the writer's advance is the reader's hit. */
type Registry = {
  roster: RosterEntry[]
  rosterIndex: Map<string, number>
  recordCuts: HistoricalCut[]
  archive: ArchiveCuts | null
  archiveLoading: Promise<ArchiveCuts | null> | null
  metadata: MetadataCache | null
  rebuilding: Promise<void> | null
  scheduled: ReturnType<typeof setTimeout> | null
  /** True once the cuts are known to ride the writer's fold (seeded from a checkpoint or rebuilt). */
  primed: boolean
}
const registry: Registry = (globalThis as typeof globalThis & { __systemaGraphHistoryV2?: Registry })
  .__systemaGraphHistoryV2 ??= {
    roster: [], rosterIndex: new Map(), recordCuts: [], archive: null, archiveLoading: null,
    metadata: null, rebuilding: null, scheduled: null, primed: false,
  }

// ── the fold-riding half ────────────────────────────────────────────────────

function syncRoster(target: { roster: RosterEntry[]; rosterIndex: Map<string, number> }, state: CoreState): void {
  for (const id of Object.keys(state.acts)) {
    if (target.rosterIndex.has(id)) continue
    const kind = state.acts[id].kind
    if (!ROSTER_KINDS.has(kind)) continue
    target.rosterIndex.set(id, target.roster.length)
    target.roster.push({ id, kind: kind as RosterEntry["kind"] })
  }
}

function captureCut(roster: readonly RosterEntry[], state: CoreState): HistoricalCut {
  const ids = roster.map(entry => entry.id)
  return {
    seq: state.seq,
    ts: state.ts,
    accepted: captureAccepted(state, ids),
    provisional: captureStatus(state, ids, "PROVISIONAL"),
    era: "record",
    certainty: "canonical",
  }
}

function isCutSeq(seq: number): boolean {
  return seq % HISTORY_CUT_EVERY === 0
}

/** Ride the fold: called after every folded event with the state it produced, during recovery and
 * live. Cheap between cuts; at a cut it syncs the roster (O(acts)) and captures two bitsets. */
export function observeGraphHistoryState(state: CoreState): void {
  if (!isCutSeq(state.seq)) return
  const last = registry.recordCuts.at(-1)
  if (last && last.seq >= state.seq) return
  syncRoster(registry, state)
  registry.recordCuts.push(captureCut(registry.roster, state))
  registry.metadata = null
}

// ── the checkpoint ──────────────────────────────────────────────────────────

interface WireCut { seq: number; ts: string; accepted: string; provisional?: string; era?: string; certainty?: string; block?: number }
interface GraphHistoryCheckpoint {
  checkpoint: typeof CHECKPOINT_KIND
  version: typeof CHECKPOINT_VERSION
  head: { seq: number; hash: string; ts: string }
  cutEvery: number
  roster: RosterEntry[]
  recordCuts: WireCut[]
  archive: { seam: ArchiveCuts["seam"]; cuts: WireCut[] } | null
  contentHash: string
}

const toWire = (cut: HistoricalCut): WireCut => ({
  seq: cut.seq,
  ts: cut.ts,
  accepted: cut.accepted.toString("base64"),
  ...(cut.provisional ? { provisional: cut.provisional.toString("base64") } : {}),
  ...(cut.era ? { era: cut.era } : {}),
  ...(cut.certainty ? { certainty: cut.certainty } : {}),
  ...(cut.block === undefined ? {} : { block: cut.block }),
})
const fromWire = (cut: WireCut): HistoricalCut => ({
  seq: cut.seq,
  ts: cut.ts,
  accepted: Buffer.from(cut.accepted, "base64"),
  ...(cut.provisional ? { provisional: Buffer.from(cut.provisional, "base64") } : {}),
  ...(cut.era ? { era: cut.era as HistoricalCut["era"] } : {}),
  ...(cut.certainty ? { certainty: cut.certainty as HistoricalCut["certainty"] } : {}),
  ...(cut.block === undefined ? {} : { block: cut.block }),
})

export function graphHistoryCheckpointPath(dir: string): string {
  return process.env.GRAPH_HISTORY_CHECKPOINT_PATH || join(dir, GRAPH_HISTORY_CHECKPOINT_FILE)
}

/** Persist the ridden cuts at the writer's checkpoint head. Refuses a head the cuts have not
 * reached, so a checkpoint can never claim cuts it does not hold. */
export function writeGraphHistoryCheckpoint(path: string, head: Pick<AnyEventEnvelope, "seq" | "hash" | "ts">): void {
  if (!registry.primed) return
  const last = registry.recordCuts.at(-1)
  if (!last || last.seq > head.seq || !hex64.test(head.hash)) throw new Error("graph history cuts do not fit their checkpoint head")
  const body: Omit<GraphHistoryCheckpoint, "contentHash"> = {
    checkpoint: CHECKPOINT_KIND,
    version: CHECKPOINT_VERSION,
    head: { seq: head.seq, hash: head.hash, ts: head.ts },
    cutEvery: HISTORY_CUT_EVERY,
    roster: registry.roster,
    recordCuts: registry.recordCuts.map(toWire),
    archive: registry.archive ? { seam: registry.archive.seam, cuts: registry.archive.cuts.map(toWire) } : null,
  }
  const checkpoint: GraphHistoryCheckpoint = { ...body, contentHash: sha256(canonical(body)) }
  replaceDurableFile(path, `${JSON.stringify(checkpoint)}\n`)
}

export interface LoadedGraphHistoryCheckpoint {
  head: GraphHistoryCheckpoint["head"]
  roster: RosterEntry[]
  recordCuts: HistoricalCut[]
  archive: ArchiveCuts | null
}

/** Parse and self-check a persisted index. Null when absent; throws when present but unusable. */
export function loadGraphHistoryCheckpoint(path: string): LoadedGraphHistoryCheckpoint | null {
  if (!existsSync(/* turbopackIgnore: true */ path)) return null
  const raw = readFileSync(/* turbopackIgnore: true */ path, "utf8")
  if (!raw.endsWith("\n")) throw new Error("torn graph history checkpoint")
  let parsed: GraphHistoryCheckpoint
  try { parsed = JSON.parse(raw) as GraphHistoryCheckpoint } catch { throw new Error("invalid graph history checkpoint JSON") }
  if (parsed.checkpoint !== CHECKPOINT_KIND || parsed.version !== CHECKPOINT_VERSION || parsed.cutEvery !== HISTORY_CUT_EVERY) {
    throw new Error("unsupported graph history checkpoint")
  }
  const { contentHash, ...body } = parsed
  if (!hex64.test(contentHash) || sha256(canonical(body)) !== contentHash) throw new Error("graph history checkpoint hash mismatch")
  if (!Number.isSafeInteger(parsed.head?.seq) || parsed.head.seq < 0 || !hex64.test(parsed.head?.hash) || !Number.isFinite(Date.parse(parsed.head?.ts))) {
    throw new Error("graph history checkpoint has an invalid head")
  }
  if (!Array.isArray(parsed.roster) || !Array.isArray(parsed.recordCuts) || !parsed.recordCuts.length) {
    throw new Error("graph history checkpoint carries no cuts")
  }
  const recordCuts = parsed.recordCuts.map(fromWire)
  for (let i = 1; i < recordCuts.length; i++) {
    if (recordCuts[i].seq <= recordCuts[i - 1].seq) throw new Error("graph history checkpoint cuts are unordered")
  }
  if (recordCuts.at(-1)!.seq > parsed.head.seq) throw new Error("graph history checkpoint cuts run past its head")
  return {
    head: parsed.head,
    roster: parsed.roster,
    recordCuts,
    archive: parsed.archive ? { seam: parsed.archive.seam, cuts: parsed.archive.cuts.map(fromWire) } : null,
  }
}

/** Adopt a loaded checkpoint as the process's index. The caller has bound `loaded.head` to the
 * canonical record and will advance the cuts through every later event. */
export function installGraphHistoryCheckpoint(loaded: LoadedGraphHistoryCheckpoint): void {
  registry.roster = [...loaded.roster]
  registry.rosterIndex = new Map(loaded.roster.map((entry, i) => [entry.id, i]))
  registry.recordCuts = [...loaded.recordCuts]
  registry.archive = loaded.archive
  registry.metadata = null
  registry.primed = true
}

// ── the replay half: fallback and self-check ────────────────────────────────

export interface ReplayedHistory { roster: RosterEntry[]; recordCuts: HistoricalCut[]; stateHash: string; headSeq: number }

/** One complete retained replay that produces the same cuts the fold-riding half would. Yields the
 * event loop as it folds so a rebuild never freezes the app; the verification phase before the
 * fold has no yield points, which is why nothing on a reader's path may start one. */
export async function replayGraphHistory(
  events: readonly AnyEventEnvelope[],
  snapshot: CoreState,
  rulesetRoot = join(process.cwd(), "rulesets"),
  observe?: (event: AnyEventEnvelope, outcome: import("@/core/types").Outcome, state: CoreState) => void,
): Promise<ReplayedHistory> {
  const target = { roster: [] as RosterEntry[], rosterIndex: new Map<string, number>() }
  const recordCuts: HistoricalCut[] = []
  const capture = (state: CoreState) => {
    syncRoster(target, state)
    recordCuts.push(captureCut(target.roster, state))
  }
  const replay = await replayMixedRecord(events, {
    snapshot,
    rulesetRoot,
    onGenesis: state => { if (isCutSeq(state.seq)) capture(state) },
    onFact: async ({ event, outcome, state }) => {
      observe?.(event, outcome, state)
      if (isCutSeq(state.seq)) capture(state)
      if (state.seq % REPLAY_YIELD_EVENTS === 0) await new Promise(resolve => setImmediate(resolve))
    },
  })
  return { roster: target.roster, recordCuts, stateHash: stateHashOf(replay.state), headSeq: replay.state.seq }
}

function installReplayed(replayed: ReplayedHistory): void {
  registry.roster = replayed.roster
  registry.rosterIndex = new Map(replayed.roster.map((entry, i) => [entry.id, i]))
  registry.recordCuts = replayed.recordCuts
  registry.metadata = null
  registry.primed = true
}

/** Fallback when no checkpoint seeded the index: rebuild from a replay of the current record. */
async function rebuildFromReplay(): Promise<void> {
  const events = commandEvents()
  const snapshot = commandGenesisState()
  if (!events?.length || !snapshot) throw new Error("no canonical record to build the history from")
  const stable = Object.freeze([...events])
  const replayed = await replayGraphHistory(stable, snapshot)
  installReplayed(replayed)
  // Events folded while the replay ran are past its head; only their cut points matter, and the
  // live state is at the head, so capture the head's cut if it is one.
  const live = commandState()
  if (live && isCutSeq(live.seq) && (registry.recordCuts.at(-1)?.seq ?? -1) < live.seq) observeGraphHistoryState(live)
}

/** Compare the ridden cuts with a fresh fold. Disagreement is logged loudly and the fresh fold
 * wins, because a cache that disagrees with the record has no standing. */
export async function selfCheckGraphHistory(replayed: ReplayedHistory): Promise<{ ok: boolean; detail: string }> {
  const mine = registry.recordCuts.filter(cut => cut.seq <= replayed.headSeq)
  const theirs = replayed.recordCuts
  let ok = mine.length === theirs.length
  for (let i = 0; ok && i < mine.length; i++) {
    const a = mine[i], b = theirs[i]
    ok = a.seq === b.seq && a.ts === b.ts &&
      trimmed(a.accepted).equals(trimmed(b.accepted)) &&
      trimmed(a.provisional ?? Buffer.alloc(0)).equals(trimmed(b.provisional ?? Buffer.alloc(0)))
  }
  const rosterPrefixOk = replayed.roster.every((entry, i) => registry.roster[i]?.id === entry.id)
  ok = ok && rosterPrefixOk
  const detail = ok
    ? `graph history self-check: ${theirs.length} cuts agree with a fresh fold through seq ${replayed.headSeq}`
    : `graph history self-check: ridden cuts disagree with a fresh fold through seq ${replayed.headSeq}; adopting the fold`
  if (!ok) {
    const tail = registry.recordCuts.filter(cut => cut.seq > replayed.headSeq)
    installReplayed({ ...replayed, recordCuts: [...replayed.recordCuts, ...tail] })
  }
  return { ok, detail }
}

/** Trailing zero bytes carry no information: a shorter bitset for the same cut means the same set. */
function trimmed(buffer: Buffer): Buffer {
  let end = buffer.length
  while (end > 0 && buffer[end - 1] === 0) end--
  return buffer.subarray(0, end)
}

// ── the archive era (static) ────────────────────────────────────────────────

async function readArchiveBlocks(): Promise<ArchiveCuts["seam"] & { blocks: ArchiveHistoryBlock[] }> {
  const bedrockPath = join(process.cwd(), "records/systema-bedrock-provenance-v1.json")
  const bedrock = JSON.parse(readFileSync(/* turbopackIgnore: true */ bedrockPath, "utf8")) as {
    seam?: { archiveThrough?: { block?: number; hash?: string; ts?: string } }
  }
  const raw = bedrock.seam?.archiveThrough
  if (!Number.isSafeInteger(raw?.block) || !raw?.hash || !raw?.ts) throw new Error("bedrock provenance does not name the archive seam")
  const seam = { block: raw.block!, hash: raw.hash, ts: raw.ts }
  const base = (process.env.CHAIN_URL || "").replace(/\/$/, "")
  if (!base) throw new Error("CHAIN_URL is unavailable")
  const blocks: ArchiveHistoryBlock[] = []
  let before = seam.block + 1
  while (before > 0) {
    const response = await fetch(`${base}/chain?limit=500&before=${before}`, { cache: "no-store", signal: AbortSignal.timeout(10_000) })
    if (!response.ok) throw new Error(`archive returned ${response.status}`)
    const page = await response.json() as { blocks?: ArchiveHistoryBlock[] }
    if (!Array.isArray(page.blocks) || !page.blocks.length) break
    blocks.push(...page.blocks.filter(block => block.idx <= seam.block).map(block => ({
      idx: block.idx, ts: block.ts, block_type: block.block_type, act_type: block.act_type,
      act_id: block.act_id, hash: block.hash, prev_hash: block.prev_hash,
    })))
    before = Math.min(...page.blocks.map(block => block.idx))
  }
  blocks.sort((a, b) => a.idx - b.idx)
  if (blocks.length !== seam.block + 1 || blocks[0]?.idx !== 0 || blocks.at(-1)?.idx !== seam.block) {
    throw new Error(`archive history is incomplete through block ${seam.block}`)
  }
  if (blocks.at(-1)?.hash !== seam.hash) throw new Error("archive history does not meet the proven bedrock hash")
  for (let i = 1; i < blocks.length; i++) {
    if (blocks[i].prev_hash !== blocks[i - 1].hash) throw new Error(`archive hash link breaks at block ${blocks[i].idx}`)
  }
  return { ...seam, blocks }
}

/** The pre-record cuts never change; build them once, off every reader's path, and persist them
 * with the next checkpoint. The roster they are captured against is the roster at build time. */
export function ensureArchiveCuts(): Promise<ArchiveCuts | null> {
  if (registry.archive) return Promise.resolve(registry.archive)
  registry.archiveLoading ??= (async () => {
    try {
      const genesis = commandGenesisState()
      if (!genesis) return null
      const { blocks, ...seam } = await readArchiveBlocks()
      const [entryRows, edgeRows, definitionRows] = await Promise.all([
        prisma.entry.findMany({ select: { id: true, createdAt: true, status: true } }),
        prisma.edge.findMany({ select: { id: true, createdAt: true, status: true } }),
        prisma.definition.findMany({ select: { id: true, createdAt: true } }),
      ])
      const chainStart = Date.parse(blocks[0].ts)
      const foundingRows = [...entryRows, ...edgeRows, ...definitionRows].filter(row => row.createdAt.getTime() < chainStart)
      const foundingAt = new Date(foundingRows.length ? Math.max(...foundingRows.map(row => row.createdAt.getTime())) : chainStart - 1)
      syncRoster(registry, genesis)
      const seamAccepted = new Set(registry.roster.filter(entry => genesis.acts[entry.id]?.status === "ACCEPTED").map(entry => entry.id))
      const cuts = buildArchivedHistoryCuts({
        blocks,
        entries: entryRows,
        edges: edgeRows,
        actIds: registry.roster.map(entry => entry.id),
        foundingAt,
        seamAccepted,
        cutCount: ARCHIVE_CUT_COUNT,
      })
      registry.archive = { cuts, seam }
      registry.metadata = null
      return registry.archive
    } catch (error) {
      console.warn("graph history: pre-record archive unavailable", error)
      return null
    } finally {
      registry.archiveLoading = null
    }
  })()
  return registry.archiveLoading
}

// ── the read side ───────────────────────────────────────────────────────────

async function metadata(state: CoreState): Promise<MetadataCache> {
  const cached = registry.metadata
  if (cached && cached.rosterLength === registry.roster.length && Date.now() - cached.at < METADATA_TTL_MS) return cached
  const [entryRows, definitionRows, edgeRows] = await Promise.all([
    prisma.entry.findMany({ select: { id: true, canonicalName: true, createdAt: true, referent: true } }),
    prisma.definition.findMany(),
    prisma.edge.findMany(),
  ])
  const fresh: MetadataCache = {
    rosterLength: registry.roster.length,
    at: Date.now(),
    // The fold's referent wins over the row's; the row covers an entry the fold has not reached.
    entries: entryRows.map(row => ({
      id: row.id, canonicalName: row.canonicalName, createdAt: row.createdAt,
      referent: state.acts[row.id] ? entryReferent(state.acts[row.id]) : row.referent,
    })),
    definitions: definitionRows.map(row => ({
      id: row.id, entryId: row.entryId, version: row.version, body: row.body, createdAt: row.createdAt,
      // A row beyond the fold's knowledge has no filing sequence yet and stays invisible at every cut.
      filedSeq: state.acts[row.id]?.filedSeq ?? Number.MAX_SAFE_INTEGER,
    })),
    edges: edgeRows.map(row => ({ id: row.id, fromEntryId: row.fromEntryId, toEntryId: row.toEntryId, edgeType: row.edgeType })),
  }
  registry.metadata = fresh
  return fresh
}

/** Whatever cuts exist are served. A reader triggers the replay fallback only when nothing has
 * primed the index at all, which after a checkpointed boot never happens. */
export async function historyIndex(): Promise<HistoryIndex> {
  if (!registry.primed) {
    registry.rebuilding ??= rebuildFromReplay().finally(() => { registry.rebuilding = null })
    await registry.rebuilding
  }
  const state = commandState()
  if (!state) throw new Error("canonical fold state is unavailable")
  const meta = await metadata(state)
  const bits = (kind: RosterEntry["kind"]) => new Map(
    registry.roster.flatMap((entry, i) => entry.kind === kind ? [[entry.id, i] as const] : []),
  )
  const last = registry.recordCuts.at(-1)
  return {
    headSeq: last?.seq ?? state.seq,
    headTs: last?.ts ?? state.ts,
    entries: meta.entries,
    definitions: meta.definitions,
    edges: meta.edges,
    entryBit: bits("ENTRY"),
    definitionBit: bits("DEFINITION"),
    edgeBit: bits("EDGE"),
    cuts: [...(registry.archive?.cuts ?? []), ...registry.recordCuts],
    archiveSeam: registry.archive?.seam ?? null,
    archiveAvailable: !!registry.archive,
    corrections: historicalCorrections(state),
    fourFields: readsFourFields(state),
  }
}

export function graphHistoryPrimed(): boolean {
  return registry.primed
}

/** Test isolation only. */
export function resetGraphHistoryIndex(): void {
  if (registry.scheduled) clearTimeout(registry.scheduled)
  registry.roster = []
  registry.rosterIndex = new Map()
  registry.recordCuts = []
  registry.archive = null
  registry.archiveLoading = null
  registry.metadata = null
  registry.rebuilding = null
  registry.scheduled = null
  registry.primed = false
}

// ── the daily self-check ────────────────────────────────────────────────────

/** 09:00 UTC, 4 a.m. in the keeper's time zone, after the nightly jobs (03–06 UTC). */
export const SELF_CHECK_HOUR_UTC = Number(process.env.SYSTEMA_HISTORY_REFRESH_HOUR_UTC ?? 9)

/**
 * One fresh retained replay a day, yielding, off every reader's path, with both fold-riding
 * projections as observers: the history cuts and the judgment projection are compared with what a
 * cold fold produces, and the replayed state hash is compared with the writer's live state when the
 * heads coincide. It is the only place the two caches meet an independent recomputation between
 * releases, so its result is logged whether or not anything disagreed.
 */
export interface SelfCheckObserver {
  observe: (event: AnyEventEnvelope, outcome: import("@/core/types").Outcome) => void
  finish: (headSeq: number) => Promise<{ ok: boolean; detail: string }>
}

export async function runDailySelfCheck(observers: { judgment?: () => SelfCheckObserver | null } = {}): Promise<string[]> {
  const events = commandEvents()
  const snapshot = commandGenesisState()
  if (!events?.length || !snapshot) return ["self-check skipped: no canonical record"]
  const stable = Object.freeze([...events])
  const judgment = observers.judgment?.() ?? null
  const replayed = await replayGraphHistory(stable, snapshot, undefined, (event, outcome) => judgment?.observe(event, outcome))
  const lines: string[] = []
  const history = await selfCheckGraphHistory(replayed)
  lines.push(history.detail)
  const live = commandState()
  if (live && live.seq === replayed.headSeq) {
    const liveHash = stateHashOf(live)
    lines.push(liveHash === replayed.stateHash
      ? `state self-check: fresh fold reproduces the writer's state hash at seq ${live.seq}`
      : `state self-check: FRESH FOLD DISAGREES with the writer's state hash at seq ${live.seq} (${replayed.stateHash} vs ${liveHash})`)
  } else {
    lines.push(`state self-check: record advanced during the replay (seq ${replayed.headSeq} folded, live at ${live?.seq}); hash comparison skipped`)
  }
  if (judgment) lines.push((await judgment.finish(replayed.headSeq)).detail)
  return lines
}

export function scheduleDailySelfCheck(run: () => Promise<string[]>): void {
  if (registry.scheduled) return
  const now = new Date()
  const next = new Date(now)
  next.setUTCHours(SELF_CHECK_HOUR_UTC, 0, 0, 0)
  if (next <= now) next.setUTCDate(next.getUTCDate() + 1)
  registry.scheduled = setTimeout(() => {
    registry.scheduled = null
    run()
      .then(lines => { for (const line of lines) (line.includes("DISAGREE") || line.includes("disagree") ? console.error : console.log)(line) })
      .catch(error => console.warn("daily self-check failed; the ridden caches stand", error))
      .finally(() => scheduleDailySelfCheck(run))
  }, next.getTime() - now.getTime())
  registry.scheduled.unref?.()
}

export const rulesetRootForSelfCheck = (): string => resolve(join(process.cwd(), "rulesets"))
