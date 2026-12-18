import { createHash } from "node:crypto"
import type { AnyEventEnvelope, CoreState } from "../core/types"
import { galleryIdentityProjection } from "../lib/galleryIdentityProjection"
import { isRetainedGalleryBaseline } from "../record/retained-projection-baselines"

export interface StoredGalleryProjectionRow {
  id: string
  targetType: string
  targetId: string
  verdict: string
  reasoning: string | null
  /** Used only as the internal natural-key join. It must never enter a report or error. */
  identity: string
  identityHash: string | null
  createdAt: Date
  updatedAt: Date
}

export interface GalleryReprojectionUpdate {
  id: string
  identityHash: string
  targetType: string
  verdict: string
  reasoning: string | null
  createdAt: Date
  updatedAt: Date
  latestSeq: number
  changedFields: string[]
}

export interface GalleryReprojectionIssue {
  kind: "invalidEvent" | "duplicateRow" | "missingRow" | "unexpectedRow"
  rowId?: string
  latestSeq?: number
  targetType: string
  targetId: string
  detail: string
}

export interface GalleryReprojectionPlan {
  galleryEvents: number
  canonicalPositions: number
  alreadyExact: number
  retainedBaselineRows: number
  updates: GalleryReprojectionUpdate[]
  issues: GalleryReprojectionIssue[]
}

type ExpectedGalleryPosition = {
  identity: string
  targetType: string
  targetId: string
  verdict: string
  reasoning: string | null
  createdAt: Date
  updatedAt: Date
  latestSeq: number
}

const positionKey = (identity: string, targetId: string) => JSON.stringify([identity, targetId])

/**
 * Plan a narrow, deterministic repair from the already verified canonical record. The asserted
 * human tag is used only as an in-memory join key. Reports contain a row id, act identity, event
 * sequence, and field names—never the tag, its pre-door predecessor, or Gallery reasoning.
 */
export function planGalleryReprojection(
  events: readonly AnyEventEnvelope[],
  rows: readonly StoredGalleryProjectionRow[],
  genesisHash: string,
  canonical: Pick<CoreState, "acts">,
): GalleryReprojectionPlan {
  const expected = new Map<string, ExpectedGalleryPosition>()
  const issues: GalleryReprojectionIssue[] = []
  let galleryEvents = 0
  for (const event of events) {
    if (event.kind !== "GALLERY_VERDICT") continue
    galleryEvents++
    const identity = event.payload.identityHash
    const targetId = event.payload.targetId
    const verdict = event.payload.verdict
    const foldedTarget = typeof targetId === "string" ? canonical.acts[targetId] : undefined
    const targetType = foldedTarget?.kind
    if (typeof identity !== "string" || !identity || typeof targetId !== "string" || !targetId ||
        typeof verdict !== "string" || !verdict || !targetType) {
      issues.push({
        kind: "invalidEvent",
        latestSeq: event.seq,
        targetType: targetType ?? "<absent-canonical-target>",
        targetId: typeof targetId === "string" ? targetId : "<invalid>",
        detail: "verified Gallery event is missing a projection field or canonical folded target",
      })
      continue
    }
    const key = positionKey(identity, targetId)
    const prior = expected.get(key)
    expected.set(key, {
      identity,
      targetType,
      targetId,
      verdict,
      reasoning: typeof event.payload.reasoning === "string" ? event.payload.reasoning : null,
      createdAt: prior?.createdAt ?? new Date(event.ts),
      updatedAt: new Date(event.ts),
      latestSeq: event.seq,
    })
  }

  const rowsByPosition = new Map<string, StoredGalleryProjectionRow[]>()
  for (const row of rows) {
    const key = positionKey(row.identity, row.targetId)
    rowsByPosition.set(key, [...(rowsByPosition.get(key) ?? []), row])
  }

  const updates: GalleryReprojectionUpdate[] = []
  let alreadyExact = 0
  for (const [key, wanted] of expected) {
    const matches = rowsByPosition.get(key) ?? []
    if (matches.length === 0) {
      issues.push({
        kind: "missingRow", latestSeq: wanted.latestSeq,
        targetType: wanted.targetType, targetId: wanted.targetId,
        detail: "canonical Gallery position has no projection row",
      })
      continue
    }
    if (matches.length !== 1) {
      issues.push({
        kind: "duplicateRow", latestSeq: wanted.latestSeq,
        targetType: wanted.targetType, targetId: wanted.targetId,
        detail: `${matches.length} rows share one canonical Gallery position`,
      })
      continue
    }
    const row = matches[0]
    const safeIdentity = galleryIdentityProjection(wanted.identity)
    const changedFields = [
      row.identityHash !== safeIdentity ? "identityHash" : null,
      row.targetType !== wanted.targetType ? "targetType" : null,
      row.verdict !== wanted.verdict ? "verdict" : null,
      row.reasoning !== wanted.reasoning ? "reasoning" : null,
      row.createdAt.getTime() !== wanted.createdAt.getTime() ? "createdAt" : null,
      row.updatedAt.getTime() !== wanted.updatedAt.getTime() ? "updatedAt" : null,
    ].filter((field): field is string => field !== null)
    if (!changedFields.length) {
      alreadyExact++
      continue
    }
    updates.push({
      id: row.id,
      identityHash: safeIdentity,
      targetType: wanted.targetType,
      verdict: wanted.verdict,
      reasoning: wanted.reasoning,
      createdAt: wanted.createdAt,
      updatedAt: wanted.updatedAt,
      latestSeq: wanted.latestSeq,
      changedFields,
    })
  }

  let retainedBaselineRows = 0
  for (const row of rows) {
    const key = positionKey(row.identity, row.targetId)
    if (expected.has(key)) continue
    const retained = row.identityHash === null && isRetainedGalleryBaseline(genesisHash, {
      id: row.id,
      targetType: row.targetType,
      targetId: row.targetId,
      verdict: row.verdict,
      createdAt: row.createdAt.toISOString(),
    })
    if (retained) {
      retainedBaselineRows++
      continue
    }
    issues.push({
      kind: "unexpectedRow", rowId: row.id,
      targetType: row.targetType, targetId: row.targetId,
      detail: "projection row is neither canonical-record-backed nor an exact genesis-bound baseline row",
    })
  }

  return {
    galleryEvents,
    canonicalPositions: expected.size,
    alreadyExact,
    retainedBaselineRows,
    updates: updates.sort((a, b) => a.id.localeCompare(b.id)),
    issues,
  }
}

export function galleryReprojectionPlanDigest(plan: GalleryReprojectionPlan): string {
  return createHash("sha256").update(JSON.stringify(plan.updates.map(update => ({
    id: update.id,
    identityHash: update.identityHash,
    targetType: update.targetType,
    verdict: update.verdict,
    reasoning: update.reasoning,
    createdAt: update.createdAt.toISOString(),
    updatedAt: update.updatedAt.toISOString(),
    latestSeq: update.latestSeq,
  })))).digest("hex")
}
