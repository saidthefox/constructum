import { describe, expect, it } from "vitest"
import type { AnyEventEnvelope, CoreState } from "../../core/types"
import { galleryIdentityProjection } from "../../lib/galleryIdentityProjection"
import { planGalleryReprojection, type StoredGalleryProjectionRow } from "../gallery-reprojection"

const prodGenesis = "1a5bbf1d05ba66b8852ef746654a907428f6ad29a7ad8ccb018bd7df17b52a0b"
const privateIdentity = "never-print-this-world-identity"
const canonical = {
  acts: {
    "entry-1": {
      id: "entry-1", kind: "ENTRY", authorFp: "author", status: "PROVISIONAL",
      filedSeq: 1, contentHash: "a".repeat(64),
    },
    "cms90cq9p000912mj4xjrau27": {
      id: "cms90cq9p000912mj4xjrau27", kind: "LABEL", authorFp: "author",
      status: "PROVISIONAL", filedSeq: 0, contentHash: "b".repeat(64),
    },
  },
} as Pick<CoreState, "acts">

function galleryEvent(seq: number, ts: string, verdict = "ADVANCE", reasoning: string | null = "because"): AnyEventEnvelope {
  return {
    seq,
    ts,
    kind: "GALLERY_VERDICT",
    actor: "house",
    payload: {
      identityHash: privateIdentity,
      targetType: "ENTRY",
      targetId: "entry-1",
      verdict,
      ...(reasoning === null ? {} : { reasoning }),
    },
    prevHash: "a".repeat(64),
    hash: String(seq).padStart(64, "0"),
    sig: "signature",
  } as unknown as AnyEventEnvelope
}

function row(overrides: Partial<StoredGalleryProjectionRow> = {}): StoredGalleryProjectionRow {
  return {
    id: "row-1",
    targetType: "ENTRY",
    targetId: "entry-1",
    verdict: "STRIKE",
    reasoning: null,
    identity: privateIdentity,
    identityHash: null,
    createdAt: new Date("2026-08-20T00:00:00.100Z"),
    updatedAt: new Date("2026-08-20T00:00:00.100Z"),
    ...overrides,
  }
}

describe("stopped-cut Gallery reprojection", () => {
  it("derives the standing row from record events and reveals no raw identity", () => {
    const first = galleryEvent(4, "2026-08-20T00:00:00.000Z", "ADVANCE", "first")
    const latest = galleryEvent(8, "2026-08-21T00:00:00.000Z", "STRIKE", null)
    const plan = planGalleryReprojection([first, latest], [row()], prodGenesis, canonical)

    expect(plan).toMatchObject({
      galleryEvents: 2,
      canonicalPositions: 1,
      alreadyExact: 0,
      retainedBaselineRows: 0,
      issues: [],
    })
    expect(plan.updates).toEqual([expect.objectContaining({
      id: "row-1",
      identityHash: galleryIdentityProjection(privateIdentity),
      verdict: "STRIKE",
      reasoning: null,
      createdAt: new Date(first.ts),
      updatedAt: new Date(latest.ts),
      latestSeq: 8,
      changedFields: expect.arrayContaining(["identityHash", "createdAt", "updatedAt"]),
    })])
    expect(JSON.stringify(plan)).not.toContain(privateIdentity)
  })

  it("leaves only an exact genesis-bound pre-door row unprojected", () => {
    const retained = row({
      id: "cmsai6tal000017zll9ex9xbk",
      targetType: "LABEL",
      targetId: "cms90cq9p000912mj4xjrau27",
      verdict: "ADVANCE",
      identity: "legacy-private-identity",
      createdAt: new Date("2026-08-01T15:05:28.269Z"),
      updatedAt: new Date("2026-08-01T15:05:28.269Z"),
    })
    expect(planGalleryReprojection([], [retained], prodGenesis, canonical)).toMatchObject({
      retainedBaselineRows: 1,
      updates: [],
      issues: [],
    })
    const falselyBlessed = planGalleryReprojection([], [{
      ...retained,
      identityHash: galleryIdentityProjection(retained.identity),
    }], prodGenesis, canonical)
    expect(falselyBlessed.issues).toContainEqual(expect.objectContaining({
      kind: "unexpectedRow", rowId: retained.id,
    }))
    expect(JSON.stringify(falselyBlessed)).not.toContain(retained.identity)
  })

  it("fails closed for missing, duplicated, and non-baseline rows", () => {
    const event = galleryEvent(1, "2026-08-20T00:00:00.000Z")
    expect(planGalleryReprojection([event], [], prodGenesis, canonical).issues)
      .toContainEqual(expect.objectContaining({ kind: "missingRow", latestSeq: 1 }))
    expect(planGalleryReprojection([event], [row(), row({ id: "row-2" })], prodGenesis, canonical).issues)
      .toContainEqual(expect.objectContaining({ kind: "duplicateRow", latestSeq: 1 }))
    const unexpectedIdentity = "another-private-identity"
    const unexpected = planGalleryReprojection([], [row({ identity: unexpectedIdentity })], prodGenesis, canonical)
    expect(unexpected.issues).toContainEqual(expect.objectContaining({ kind: "unexpectedRow" }))
    expect(JSON.stringify(unexpected)).not.toContain(unexpectedIdentity)
  })

  it("is a no-op only when every canonical field is already exact", () => {
    const event = galleryEvent(3, "2026-08-20T00:00:00.000Z")
    const exact = row({
      verdict: "ADVANCE",
      reasoning: "because",
      identityHash: galleryIdentityProjection(privateIdentity),
      createdAt: new Date(event.ts),
      updatedAt: new Date(event.ts),
    })
    expect(planGalleryReprojection([event], [exact], prodGenesis, canonical)).toMatchObject({
      alreadyExact: 1,
      updates: [],
      issues: [],
    })
  })

  it("derives targetType from the folded act and repairs a payload/row mismatch", () => {
    const event = galleryEvent(3, "2026-08-20T00:00:00.000Z")
    event.payload.targetType = "EDGE"
    const mismatched = row({ targetType: "EDGE" })
    const plan = planGalleryReprojection([event], [mismatched], prodGenesis, canonical)
    expect(plan.issues).toEqual([])
    expect(plan.updates).toEqual([expect.objectContaining({
      id: mismatched.id,
      targetType: "ENTRY",
      changedFields: expect.arrayContaining(["targetType"]),
    })])
  })

  it("fails closed when the folded target is absent", () => {
    const event = galleryEvent(3, "2026-08-20T00:00:00.000Z")
    const plan = planGalleryReprojection([event], [row()], prodGenesis, { acts: {} })
    expect(plan.issues).toContainEqual(expect.objectContaining({
      kind: "invalidEvent", targetType: "<absent-canonical-target>", targetId: "entry-1",
    }))
  })
})
