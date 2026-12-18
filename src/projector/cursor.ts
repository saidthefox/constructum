import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { PrismaClient } from "@prisma/client"
import type { AnyEventEnvelope, CoreState, Outcome } from "../core/types"
import { applyCoinEffects, assertAssayBalances, type CoinAssayState } from "../core/coin-lots"
import { stateFromJson } from "../record/codec"
import { assertNoProjectionSkips, loadFpMap, projectEvent, type ProjectorReport } from "./projector"
import {
  initCoinAssayForRecord,
  prepareCoinEffectCompatibility,
  proveGovernanceBedrockCommitment,
} from "./coin-assay"
import { replayMixedRecord } from "../verifier/mixed-record"
import {
  ingotManifestProfilesForRecord,
  type IngotManifestProfile,
  type IngotManifestProjectionContext,
} from "./ingot-manifest-profiles"

export { ingotManifestProfilesForRecord } from "./ingot-manifest-profiles"

export const PROJECTION_CURSOR = "canonical"

type CursorRow = { name: string; seq: number; event_hash: string }

export interface ProjectionPosition {
  name: string
  seq: number
  eventHash: string
  updatedAt: Date
}

export interface CatchUpResult {
  fromSeq: number
  toSeq: number
  applied: number
  coinAssay: CoinAssayState | null
  ingotManifestProfiles: IngotManifestProfile[]
}

export const emptyProjectorReport = (): ProjectorReport => ({
  events: 0,
  rows: {},
  exclusions: [],
  skipped: [],
})

function mergeReport(into: ProjectorReport, delta: ProjectorReport) {
  into.events += delta.events
  for (const [key, count] of Object.entries(delta.rows)) into.rows[key] = (into.rows[key] ?? 0) + count
  into.exclusions.push(...delta.exclusions)
  into.skipped.push(...delta.skipped)
}

export async function projectionPosition(prisma: PrismaClient): Promise<ProjectionPosition | null> {
  return prisma.projectionCursor.findUnique({ where: { name: PROJECTION_CURSOR } })
}

/**
 * Project one accepted event and advance the durable cursor atomically.
 *
 * SELECT ... FOR UPDATE is not redundant with the process writer lease: Next may compile the
 * command door into more than one route bundle. The row lock makes PostgreSQL the final arbiter
 * of projection order even if two bundles reach this function concurrently.
 */
export async function projectEventAtomically(
  e: AnyEventEnvelope,
  outcome: Outcome,
  state: CoreState,
  prisma: PrismaClient,
  report: ProjectorReport = emptyProjectorReport(),
  coinAssay?: CoinAssayState | null,
  manifestContext: IngotManifestProjectionContext = {},
): Promise<"advanced" | "already-projected"> {
  const delta = emptyProjectorReport()
  const advanced = await prisma.$transaction(async tx => {
    const rows = await tx.$queryRaw<CursorRow[]>`
      SELECT "name", "seq", "event_hash"
      FROM "projection_cursor"
      WHERE "name" = ${PROJECTION_CURSOR}
      FOR UPDATE
    `
    const cursor = rows[0]
    if (!cursor) {
      throw new Error("projection cursor is absent; bootstrap a verified stopped cut before opening writes")
    }
    if (cursor.seq === e.seq) {
      if (cursor.event_hash !== e.hash) {
        throw new Error(`projection cursor hash mismatch at seq ${e.seq}`)
      }
      return false
    }
    if (cursor.seq + 1 !== e.seq) {
      throw new Error(`projection order violation: cursor is ${cursor.seq}, event is ${e.seq}`)
    }

    // The identity directory belongs inside this transaction: an ENTITY/AGENT event and the
    // actor's first action must observe one serialized read-model history.
    const fpMap = await loadFpMap(tx)
    await projectEvent(e, outcome, state, tx, fpMap, delta, coinAssay, undefined, manifestContext)
    // Batch reconstruction records named exclusions and may continue for diagnosis. The live
    // cursor may not: a swallowed row failure followed by a cursor advance makes normal startup
    // catch-up believe the missing projection is complete forever. Throwing here rolls the
    // entire event transaction back and leaves the cursor exactly where recovery can retry it.
    assertNoProjectionSkips(delta, e.seq)
    await tx.projectionCursor.update({
      where: { name: PROJECTION_CURSOR },
      data: { seq: e.seq, eventHash: e.hash },
    })
    return true
  }, { maxWait: 10_000, timeout: 60_000 })

  if (!advanced) return "already-projected"
  delta.events++
  mergeReport(report, delta)
  return "advanced"
}

function loadSnapshot(events: readonly AnyEventEnvelope[], shadowDir: string): CoreState | undefined {
  if (typeof events[0]?.payload.stateHash !== "string") return undefined
  return stateFromJson(readFileSync(join(shadowDir, "genesis-state.json"), "utf8"))
}

/** Refold the record to reconstruct each missed event's exact state/outcome, then catch the
 * read model up one atomic event at a time. A cursor/hash mismatch is a boot-stopping error. */
export async function catchUpProjection(
  events: readonly AnyEventEnvelope[],
  shadowDir: string,
  prisma: PrismaClient,
): Promise<CatchUpResult> {
  if (!events.length) throw new Error("cannot catch up a projection from an empty record")
  const cursor = await projectionPosition(prisma)
  if (!cursor) throw new Error("projection cursor is absent; bootstrap a verified stopped cut before opening writes")

  const cursorEvent = events.find(e => e.seq === cursor.seq)
  if (!cursorEvent) throw new Error(`projection cursor seq ${cursor.seq} is not present in the record`)
  if (cursorEvent.hash !== cursor.eventHash) throw new Error(`projection cursor hash mismatch at seq ${cursor.seq}`)
  const head = events[events.length - 1]
  if (cursor.seq > head.seq) throw new Error(`projection cursor ${cursor.seq} is ahead of record head ${head.seq}`)

  const coinAssay = initCoinAssayForRecord(events[0])
  const ingotManifestProfiles = ingotManifestProfilesForRecord(events)
  // Startup catch-up must derive historical lots by the same closed, retained compatibility
  // proof as batch reconstruction. The early v2 reducers evolved balances but emitted no coin
  // trace, so applying their bare outcome.fx would make a healthy lagged cursor fail recovery (or
  // tempt a future caller to invent provenance from aggregate balance deltas).
  const coinCompatibility = coinAssay ? await prepareCoinEffectCompatibility(events) : null
  const snapshot = loadSnapshot(events, shadowDir)
  // The assay's retained bedrock lots are operator input. Prove that their exact manifest was
  // committed by the governance key at the commitment event before the write replay begins;
  // discovering a bad signer from inside onFact would come after earlier cursor transactions.
  if (coinAssay) {
    await proveGovernanceBedrockCommitment(events, snapshot, coinAssay.bedrockManifestHash)
  }
  let applied = 0
  await replayMixedRecord(events, {
    snapshot,
    onGenesis: state => {
      if (coinAssay) assertAssayBalances(coinAssay, state.actors)
      coinCompatibility?.onGenesis(state)
    },
    onFact: async ({ event, outcome, state }) => {
      if (coinAssay) {
        const effects = coinCompatibility?.effectsFor(event, outcome, state) ?? outcome.fx ?? []
        applyCoinEffects(coinAssay, event, effects)
        assertAssayBalances(coinAssay, state.actors)
      }
      if (event.seq > cursor.seq) {
        await projectEventAtomically(event, outcome, state, prisma, emptyProjectorReport(), coinAssay, {
          recordGenesisHash: events[0].hash,
        })
        applied++
      }
    },
  })
  coinCompatibility?.finish()
  return { fromSeq: cursor.seq, toSeq: head.seq, applied, coinAssay, ingotManifestProfiles }
}

/** Explicit initialization for an existing kingdom. The caller must stop its app and provide
 * the exact independently verified cut; this function never guesses that current rows equal the
 * current log head. */
export async function bootstrapProjectionCursor(
  prisma: PrismaClient,
  event: Pick<AnyEventEnvelope, "seq" | "hash">,
): Promise<ProjectionPosition> {
  return prisma.projectionCursor.create({
    data: { name: PROJECTION_CURSOR, seq: event.seq, eventHash: event.hash },
  })
}
