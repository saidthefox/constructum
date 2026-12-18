import { generateKeyPairSync, sign } from "node:crypto"
import { mkdirSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import {
  reconstructionReferenceStatementSha256,
  verifyReconstructionReference,
  type ReconstructionReferenceManifestV1,
  type ReconstructionReferenceManifestV2,
} from "../reconstruction-reference"
import { fixtureSha256, fixtureWrite, sealedReleaseFixture } from "./reconstruction-release-fixture"

function legacyFixture() {
  const dir = mkdtempSync(join(tmpdir(), "systema-reference-v1-test-"))
  const shadow = join(dir, "shadow")
  mkdirSync(shadow)
  const dump = "PGDMPself-authored projection bytes"
  const eventHash = "b".repeat(64)
  fixtureWrite(join(dir, "reference.dump"), dump)
  fixtureWrite(join(shadow, "events.jsonl"), `${JSON.stringify({
    seq: 1, ts: "2026-09-12T23:59:00.000Z", hash: eventHash,
  })}\n`)
  const manifest: ReconstructionReferenceManifestV1 = {
    schema: "systema.reconstruction-reference.v1",
    environment: "test",
    dumpSha256: fixtureSha256(dump),
    capturedAt: "2026-09-13T00:00:00.000Z",
    recordCut: { seq: 1, eventHash },
  }
  const manifestPath = join(dir, "reference.json")
  fixtureWrite(manifestPath, JSON.stringify(manifest))
  return { manifestPath, dumpPath: join(dir, "reference.dump"), shadow }
}

function readyFixture() {
  const dir = mkdtempSync(join(tmpdir(), "systema-reference-v2-test-"))
  const shadow = join(dir, "shadow")
  mkdirSync(shadow)
  const release = sealedReleaseFixture(dir)
  const dump = Buffer.from("PGDMPthreshold reviewed projection bytes")
  const dumpPath = join(dir, "reference.dump")
  fixtureWrite(dumpPath, dump)
  const genesisHash = "a".repeat(64)
  const eventHash = "b".repeat(64)
  const cutTs = "2026-09-12T23:59:00.000Z"
  fixtureWrite(join(shadow, "events.jsonl"), [
    JSON.stringify({ seq: 0, ts: "2026-09-12T23:58:00.000Z", hash: genesisHash }),
    JSON.stringify({ seq: 1, ts: cutTs, hash: eventHash }),
    "",
  ].join("\n"))
  const manifest: ReconstructionReferenceManifestV2 = {
    schema: "systema.reconstruction-reference.v2",
    environment: "test",
    status: "ready",
    basis: {
      kind: "stopped-writes-projection",
      databaseWritesStopped: true,
      databaseWritesStoppedAt: "2026-09-12T23:59:30.000Z",
      projectionCursor: { name: "canonical", seq: 1, eventHash },
    },
    dump: { format: "postgresql-custom", sha256: fixtureSha256(dump) },
    capturedAt: "2026-09-13T00:00:00.000Z",
    record: { genesisEventHash: genesisHash, cut: { seq: 1, ts: cutTs, eventHash } },
    release: release.releaseBinding,
    database: release.databaseBinding,
    reviewPolicy: { scheme: "ed25519-detached-sha256-v1", threshold: 2 },
    statementSha256: "",
    attestations: [],
  }
  manifest.statementSha256 = reconstructionReferenceStatementSha256(manifest)
  const reviewerKeys = [0, 1].map(index => {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519")
    const keyPath = join(dir, `reviewer-${index}.pem`)
    fixtureWrite(keyPath, publicKey.export({ type: "spki", format: "pem" }))
    manifest.attestations.push({
      keyId: fixtureSha256(publicKey.export({ type: "spki", format: "der" })),
      signatureBase64: sign(null, Buffer.from(manifest.statementSha256, "hex"), privateKey).toString("base64"),
    })
    return keyPath
  })
  const manifestPath = join(dir, "reference.json")
  fixtureWrite(manifestPath, JSON.stringify(manifest))
  const options = {
    expectedSeq: 1,
    expectedEnvironment: "test",
    releaseRoot: release.release,
    trustedReviewerKeyPaths: reviewerKeys,
    requiredReviewerThreshold: 2,
  }
  return { dir, shadow, dumpPath, manifestPath, manifest, reviewerKeys, release, options }
}

describe("threshold-reviewed reconstruction reference", () => {
  it("never accepts the self-authored v1 format", () => {
    const fixture = legacyFixture()
    expect(verifyReconstructionReference(fixture.manifestPath, fixture.dumpPath, fixture.shadow)).toMatchObject({
      clean: false,
      code: "REFERENCE_INVALID",
      errors: expect.arrayContaining([expect.stringContaining("v1 reference manifests are retired")]),
    })
  })

  it("accepts an exact stopped cut reviewed by two out-of-band keys and bound to a sealed release", () => {
    const fixture = readyFixture()
    expect(verifyReconstructionReference(
      fixture.manifestPath, fixture.dumpPath, fixture.shadow, fixture.options,
    )).toMatchObject({
      clean: true,
      code: "REFERENCE_READY",
      errors: [],
      evidence: {
        releaseId: fixture.release.releaseBinding.releaseId,
        statementSha256: fixture.manifest.statementSha256,
        validReviewerKeyIds: fixture.manifest.attestations.map(item => item.keyId).sort(),
      },
    })
  })

  it("fails closed on a changed dump, realm, or requested cut", () => {
    const fixture = readyFixture()
    fixtureWrite(fixture.dumpPath, "PGDMPchanged")
    const verdict = verifyReconstructionReference(fixture.manifestPath, fixture.dumpPath, fixture.shadow, {
      ...fixture.options, expectedEnvironment: "production", expectedSeq: 0,
    })
    expect(verdict.clean).toBe(false)
    expect(verdict.errors).toEqual(expect.arrayContaining([
      "reference dump hash does not match manifest",
      "reference environment test does not match expected environment production",
      "requested cut 0 does not match sealed reference cut 1",
    ]))
  })

  it("detects a mutated signed cut or release binding", () => {
    const fixture = readyFixture()
    fixture.manifest.record.cut.eventHash = "c".repeat(64)
    fixture.manifest.release.releaseId = "d".repeat(64)
    fixtureWrite(fixture.manifestPath, JSON.stringify(fixture.manifest))
    const verdict = verifyReconstructionReference(
      fixture.manifestPath, fixture.dumpPath, fixture.shadow, fixture.options,
    )
    expect(verdict.clean).toBe(false)
    expect(verdict.errors).toEqual(expect.arrayContaining([
      "reference cursor binding does not match its record cut",
      "record event does not match sealed reference cut",
      "installed release id does not match reference statement",
      "reference statement digest is invalid",
    ]))
  })

  it("requires an out-of-band threshold instead of trusting the manifest policy", () => {
    const fixture = readyFixture()
    const verdict = verifyReconstructionReference(fixture.manifestPath, fixture.dumpPath, fixture.shadow, {
      ...fixture.options,
      trustedReviewerKeyPaths: fixture.reviewerKeys.slice(0, 1),
      requiredReviewerThreshold: 2,
    })
    expect(verdict.clean).toBe(false)
    expect(verdict.errors).toEqual(expect.arrayContaining([
      "at least two distinct out-of-band trusted reviewer keys are required",
      expect.stringContaining("reference reviewer is not trusted out of band"),
    ]))
  })

  it("rejects impossible capture chronology and cursor claims", () => {
    const fixture = readyFixture()
    fixture.manifest.basis.databaseWritesStoppedAt = "2026-09-13T00:01:00.000Z"
    fixture.manifest.basis.projectionCursor.seq = 0
    fixtureWrite(fixture.manifestPath, JSON.stringify(fixture.manifest))
    const verdict = verifyReconstructionReference(
      fixture.manifestPath, fixture.dumpPath, fixture.shadow, fixture.options,
    )
    expect(verdict.clean).toBe(false)
    expect(verdict.errors).toEqual(expect.arrayContaining([
      "reference timestamps must satisfy record cut <= stopped writes <= capture",
      "reference cursor binding does not match its record cut",
      "reference statement digest is invalid",
    ]))
  })

  it("does not accept reviewer keys packaged by the release under review", () => {
    const fixture = readyFixture()
    const packaged = join(fixture.release.release, "reviewer.pem")
    fixtureWrite(packaged, "not even a key")
    const verdict = verifyReconstructionReference(fixture.manifestPath, fixture.dumpPath, fixture.shadow, {
      ...fixture.options,
      trustedReviewerKeyPaths: [packaged, fixture.reviewerKeys[1]],
    })
    expect(verdict.clean).toBe(false)
    expect(verdict.errors.join("\n")).toContain("trusted reviewer key must be configured out of band")
  })
})
