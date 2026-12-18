import {
  createHash,
  generateKeyPairSync,
  sign,
} from "node:crypto"
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { describe, expect, it } from "vitest"
import {
  REQUIRED_BASELINE_EXCLUDES,
  REQUIRED_BASELINE_PRESERVES,
  migrationsTreeSha256,
  reconstructionBaselineStatementSha256,
  verifyReconstructionBaseline,
  type HashedFile,
  type ReconstructionBaselineManifestV1,
  type ReconstructionBaselineManifestV2,
} from "../reconstruction-baseline"

const sha256 = (value: string | Buffer) => createHash("sha256").update(value).digest("hex")
const releasePathSha256 = (path: string) => {
  const target = readlinkSync(path)
  return sha256(Buffer.concat([
    Buffer.from("systema.release.symlink.v1"), Buffer.from([0]), Buffer.from(target),
  ]))
}

function write(path: string, value: string | Buffer) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, value)
}

function legacyFixture(status: "ready" | "gap") {
  const dir = mkdtempSync(join(tmpdir(), "systema-baseline-v1-test-"))
  const shadow = join(dir, "shadow")
  mkdirSync(shadow)
  const dump = "sealed legacy database bytes"
  const state = "{\"snapshot\":true}"
  const ts = "2026-08-16T17:13:50.190Z"
  const stateHash = "9".repeat(64)
  const eventHash = "a".repeat(64)
  write(join(dir, "baseline.dump"), dump)
  write(join(shadow, "genesis-state.json"), state)
  write(join(shadow, "events.jsonl"), `${JSON.stringify({ seq: 0, ts, hash: eventHash, payload: { stateHash } })}\n`)
  const manifest: ReconstructionBaselineManifestV1 = {
    schema: "systema.reconstruction-baseline.v1",
    environment: "test",
    status,
    dumpSha256: sha256(dump),
    capturedAt: status === "ready" ? ts : "2026-08-16T03:50:00.000Z",
    genesis: { seq: 0, ts, eventHash, stateFileSha256: sha256(state), stateHash },
    contents: { preserves: [...REQUIRED_BASELINE_PRESERVES], excludes: [...REQUIRED_BASELINE_EXCLUDES] },
    ...(status === "gap" ? { gap: {
      from: "2026-08-16T03:50:00.000Z", to: ts, reason: "fixture gap", requiredArtifact: "exact cut",
    } } : {}),
  }
  const manifestPath = join(dir, "manifest.json")
  write(manifestPath, JSON.stringify(manifest))
  return { manifest, manifestPath, dumpPath: join(dir, "baseline.dump"), shadow }
}

function readyFixture(review: { singleKeeper?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "systema-baseline-v2-test-"))
  const release = join(dir, "release")
  const shadow = join(dir, "shadow")
  mkdirSync(release)
  mkdirSync(shadow)

  const runtimeFiles: Record<string, string> = {
    "package.json": "{\"name\":\"fixture\"}\n",
    "package-lock.json": "{\"lockfileVersion\":3}\n",
    "prisma/schema.prisma": "datasource db { provider = \"postgresql\" url = env(\"DATABASE_URL\") }\n",
    "prisma/migrations/migration_lock.toml": "provider = \"postgresql\"\n",
    "prisma/migrations/001_exact/migration.sql": "CREATE TABLE fixture (id text primary key);\n",
    "src/projector/replay-cli.ts": "export {}\n",
    "src/projector/reconstruction-baseline.ts": "export {}\n",
    "src/projector/reconstruction-reference.ts": "export {}\n",
    "src/projector/retained-state.ts": "export {}\n",
    "tools/clean-reconstruction-test.sh": "#!/bin/sh\nexit 0\n",
    "tools/audit-retained-state.ts": "export {}\n",
    "tools/verify-reconstruction-baseline.ts": "export {}\n",
    "tools/verify-reconstruction-reference.ts": "export {}\n",
    "rulesets/index.json": "{\"format\":1,\"artifacts\":[]}\n",
    "records/README.md": "fixture record evidence\n",
    ".next/server/app.js": "export {}\n",
    ".next/BUILD_ID": "fixture-build\n",
    "node_modules/prisma/build/index.js": "export {}\n",
    "node_modules/tsx/dist/cli.mjs": "export {}\n",
  }
  for (const [path, contents] of Object.entries(runtimeFiles)) write(join(release, path), contents)
  mkdirSync(join(release, "node_modules", ".bin"), { recursive: true })
  symlinkSync("../prisma/build/index.js", join(release, "node_modules", ".bin", "prisma"))
  symlinkSync("../tsx/dist/cli.mjs", join(release, "node_modules", ".bin", "tsx"))

  const packageLockSha256 = sha256(runtimeFiles["package-lock.json"])
  const releaseMetadata = {
    schema: "systema.release.v2",
    gitCommit: "1".repeat(40),
    gitTree: "2".repeat(40),
    packageLockSha256,
    sourceDateEpoch: 0,
  }
  write(join(release, "RELEASE.json"), `${JSON.stringify(releaseMetadata)}\n`)

  const runtimePaths = [
    ...Object.keys(runtimeFiles),
    "RELEASE.json",
    "node_modules/.bin/prisma",
    "node_modules/.bin/tsx",
  ].sort()
  const runtimeManifest = runtimePaths
    .map(path => {
      const link = path.startsWith("node_modules/.bin/")
      const digest = link ? releasePathSha256(join(release, path)) : sha256(readFileSync(join(release, path)))
      return `${digest}${link ? " *" : "  "}${path}\n`
    })
    .join("")
  write(join(release, "RELEASE.runtime.sha256"), runtimeManifest)
  const imageSourceManifest = `${sha256(runtimeFiles["package-lock.json"])}  package-lock.json\n`
  write(join(release, "RELEASE.image-source.sha256"), imageSourceManifest)
  const fullManifest = ["RELEASE.json", "RELEASE.runtime.sha256", "RELEASE.image-source.sha256"]
    .map(path => `${sha256(readFileSync(join(release, path)))}  ${path}\n`)
    .join("")
  write(join(release, "RELEASE.sha256"), fullManifest)
  const releaseId = sha256(fullManifest)
  write(join(release, ".release-id"), `${releaseId}\n`)

  const migrationFiles: HashedFile[] = [
    { path: "001_exact/migration.sql", sha256: sha256(runtimeFiles["prisma/migrations/001_exact/migration.sql"]) },
    { path: "migration_lock.toml", sha256: sha256(runtimeFiles["prisma/migrations/migration_lock.toml"]) },
  ]
  const dump = Buffer.from("PGDMPexact genesis custom archive fixture")
  const state = "{\"snapshot\":true}"
  const ts = "2026-08-16T17:13:50.190Z"
  const stateHash = "9".repeat(64)
  const eventHash = "a".repeat(64)
  const dumpPath = join(dir, "baseline.dump")
  write(dumpPath, dump)
  write(join(shadow, "genesis-state.json"), state)
  write(join(shadow, "events.jsonl"), `${JSON.stringify({ seq: 0, ts, hash: eventHash, payload: { stateHash } })}\n`)

  const manifest: ReconstructionBaselineManifestV2 = {
    schema: "systema.reconstruction-baseline.v2",
    environment: "test",
    status: "ready",
    basis: {
      kind: "exact-genesis-snapshot",
      databaseWritesStopped: true,
      databaseWritesStoppedAt: ts,
      projectionCursor: "absent",
    },
    dump: { format: "postgresql-custom", sha256: sha256(dump) },
    capturedAt: ts,
    genesis: { seq: 0, ts, eventHash, stateFileSha256: sha256(state), stateHash },
    contents: { preserves: [...REQUIRED_BASELINE_PRESERVES], excludes: [...REQUIRED_BASELINE_EXCLUDES] },
    retainedState: {
      format: "systema.retained-state.v1",
      sha256: "3".repeat(64),
      tables: [{ schema: "public", name: "Legacy", columns: [{ name: "id", type: "text", collation: null }] }],
      sequences: [],
    },
    release: {
      releaseId,
      gitCommit: releaseMetadata.gitCommit,
      gitTree: releaseMetadata.gitTree,
      packageLockSha256,
      runtimeManifestSha256: sha256(runtimeManifest),
    },
    database: {
      prismaSchemaPath: "prisma/schema.prisma",
      prismaSchemaSha256: sha256(runtimeFiles["prisma/schema.prisma"]),
      migrationsPath: "prisma/migrations",
      migrationsTreeSha256: migrationsTreeSha256(migrationFiles),
      migrationFiles,
    },
    reviewPolicy: review.singleKeeper
      ? { scheme: "ed25519-detached-sha256-v1", threshold: 1, singleKeeper: true as const }
      : { scheme: "ed25519-detached-sha256-v1", threshold: 2 },
    statementSha256: "",
    attestations: [],
  }
  manifest.statementSha256 = reconstructionBaselineStatementSha256(manifest)

  const reviewerKeys = (review.singleKeeper ? [0] : [0, 1]).map(index => {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519")
    const der = publicKey.export({ type: "spki", format: "der" })
    const path = join(dir, `reviewer-${index}.pem`)
    write(path, publicKey.export({ type: "spki", format: "pem" }))
    manifest.attestations.push({
      keyId: sha256(der),
      signatureBase64: sign(null, Buffer.from(manifest.statementSha256, "hex"), privateKey).toString("base64"),
    })
    return path
  })
  const manifestPath = join(dir, "manifest.json")
  write(manifestPath, JSON.stringify(manifest))
  return { dir, release, shadow, dumpPath, manifestPath, manifest, reviewerKeys }
}

describe("single-keeper review (keeper's decision 2026-10-06)", () => {
  const options = (fixture: ReturnType<typeof readyFixture>, extra: Record<string, unknown> = {}) => ({
    releaseRoot: fixture.release,
    expectedEnvironment: "test",
    trustedReviewerKeyPaths: fixture.reviewerKeys,
    requiredReviewerThreshold: 1,
    singleKeeperReviewAcknowledged: true,
    ...extra,
  })

  it("accepts the one keeper's review when the manifest declares it and the operator acknowledges it, and says so", () => {
    const fixture = readyFixture({ singleKeeper: true })
    expect(verifyReconstructionBaseline(fixture.manifestPath, fixture.dumpPath, fixture.shadow, options(fixture))).toMatchObject({
      clean: true,
      code: "BASELINE_READY",
      errors: [],
      evidence: { reviewMode: "single-keeper", validReviewerKeyIds: [fixture.manifest.attestations[0].keyId] },
    })
  })

  it("refuses a declared single-keeper review the operator did not acknowledge", () => {
    const fixture = readyFixture({ singleKeeper: true })
    const verdict = verifyReconstructionBaseline(fixture.manifestPath, fixture.dumpPath, fixture.shadow,
      options(fixture, { singleKeeperReviewAcknowledged: false }))
    expect(verdict.clean).toBe(false)
    expect(verdict.errors.join("\n")).toContain("did not acknowledge out of band")
  })

  it("refuses an acknowledgement the signed evidence does not declare, so one signature cannot pass for two", () => {
    const fixture = readyFixture()
    const verdict = verifyReconstructionBaseline(fixture.manifestPath, fixture.dumpPath, fixture.shadow,
      options(fixture, { trustedReviewerKeyPaths: fixture.reviewerKeys.slice(0, 1) }))
    expect(verdict.clean).toBe(false)
    expect(verdict.errors.join("\n")).toContain("does not declare one")
  })

  it("takes exactly one trusted key and exactly threshold one", () => {
    const fixture = readyFixture({ singleKeeper: true })
    const twoKeys = verifyReconstructionBaseline(fixture.manifestPath, fixture.dumpPath, fixture.shadow,
      options(fixture, { trustedReviewerKeyPaths: [...fixture.reviewerKeys, readyFixture().reviewerKeys[0]] }))
    expect(twoKeys.errors.join("\n")).toContain("exactly one out-of-band trusted reviewer key")
    const thresholdTwo = verifyReconstructionBaseline(fixture.manifestPath, fixture.dumpPath, fixture.shadow,
      options(fixture, { requiredReviewerThreshold: 2 }))
    expect(thresholdTwo.errors.join("\n")).toContain("out-of-band reviewer threshold of exactly one")
  })

  it("keeps an ordinary two-reviewer baseline marked independent", () => {
    const fixture = readyFixture()
    expect(verifyReconstructionBaseline(fixture.manifestPath, fixture.dumpPath, fixture.shadow, {
      releaseRoot: fixture.release, expectedEnvironment: "test",
      trustedReviewerKeyPaths: fixture.reviewerKeys, requiredReviewerThreshold: 2,
    }).evidence.reviewMode).toBe("independent")
  })
})

describe("sealed reconstruction baseline", () => {
  it("never accepts the self-authored v1 ready format", () => {
    const fixture = legacyFixture("ready")
    expect(verifyReconstructionBaseline(fixture.manifestPath, fixture.dumpPath, fixture.shadow)).toMatchObject({
      clean: false,
      code: "BASELINE_INVALID",
      errors: expect.arrayContaining([expect.stringContaining("v1 ready baselines are retired")]),
    })
  })

  it("keeps the known legacy evidence gap machine-readable and red", () => {
    const fixture = legacyFixture("gap")
    expect(verifyReconstructionBaseline(fixture.manifestPath, fixture.dumpPath, fixture.shadow)).toMatchObject({
      clean: false,
      code: "BASELINE_GAP",
      gap: { reason: "fixture gap", requiredArtifact: "exact cut" },
    })
  })

  it("accepts only an exact v2 cut reviewed by two independently trusted keys and bound to a sealed release", () => {
    const fixture = readyFixture()
    expect(verifyReconstructionBaseline(fixture.manifestPath, fixture.dumpPath, fixture.shadow, {
      releaseRoot: fixture.release,
      expectedEnvironment: "test",
      trustedReviewerKeyPaths: fixture.reviewerKeys,
      requiredReviewerThreshold: 2,
    })).toMatchObject({
      clean: true,
      code: "BASELINE_READY",
      errors: [],
      evidence: {
        releaseId: fixture.manifest.release.releaseId,
        statementSha256: fixture.manifest.statementSha256,
        validReviewerKeyIds: fixture.manifest.attestations.map(item => item.keyId).sort(),
      },
    })
  })

  it("fails closed without two out-of-band reviewer trust roots", () => {
    const fixture = readyFixture()
    const verdict = verifyReconstructionBaseline(fixture.manifestPath, fixture.dumpPath, fixture.shadow, {
      releaseRoot: fixture.release,
      expectedEnvironment: "test",
      trustedReviewerKeyPaths: fixture.reviewerKeys.slice(0, 1),
      requiredReviewerThreshold: 2,
    })
    expect(verdict).toMatchObject({ clean: false, code: "BASELINE_INVALID" })
    expect(verdict.errors.join("\n")).toContain("at least two distinct out-of-band trusted reviewer keys")
  })

  it("does not take its review threshold from the evidence it is verifying", () => {
    const fixture = readyFixture()
    const verdict = verifyReconstructionBaseline(fixture.manifestPath, fixture.dumpPath, fixture.shadow, {
      releaseRoot: fixture.release,
      expectedEnvironment: "test",
      trustedReviewerKeyPaths: fixture.reviewerKeys,
    })
    expect(verdict.clean).toBe(false)
    expect(verdict.errors).toContain("v2 baseline verification requires an out-of-band reviewer threshold of at least two")
  })

  it("does not accept a trust root packaged by the release under review", () => {
    const fixture = readyFixture()
    const packagedKey = join(fixture.release, "packaged-reviewer.pem")
    write(packagedKey, readFileSync(fixture.reviewerKeys[0]))
    const verdict = verifyReconstructionBaseline(fixture.manifestPath, fixture.dumpPath, fixture.shadow, {
      releaseRoot: fixture.release,
      expectedEnvironment: "test",
      trustedReviewerKeyPaths: [packagedKey, fixture.reviewerKeys[1]],
      requiredReviewerThreshold: 2,
    })
    expect(verdict.clean).toBe(false)
    expect(verdict.errors.join("\n")).toContain("trusted reviewer key must be configured out of band")
  })

  it("detects a changed signed claim rather than blessing a newly computed local hash", () => {
    const fixture = readyFixture()
    fixture.manifest.contents.excludes = ["projection-cursor-after-genesis"]
    write(fixture.manifestPath, JSON.stringify(fixture.manifest))
    const verdict = verifyReconstructionBaseline(fixture.manifestPath, fixture.dumpPath, fixture.shadow, {
      releaseRoot: fixture.release,
      expectedEnvironment: "test",
      trustedReviewerKeyPaths: fixture.reviewerKeys,
      requiredReviewerThreshold: 2,
    })
    expect(verdict.clean).toBe(false)
    expect(verdict.errors).toEqual(expect.arrayContaining([
      expect.stringContaining("exclusion declaration"),
      "baseline statement digest is invalid",
    ]))
  })

  it("rejects a baseline that does not bind retained pre-migration values", () => {
    const fixture = readyFixture()
    fixture.manifest.retainedState.tables = []
    write(fixture.manifestPath, JSON.stringify(fixture.manifest))
    const verdict = verifyReconstructionBaseline(fixture.manifestPath, fixture.dumpPath, fixture.shadow, {
      releaseRoot: fixture.release,
      expectedEnvironment: "test",
      trustedReviewerKeyPaths: fixture.reviewerKeys,
      requiredReviewerThreshold: 2,
    })
    expect(verdict.clean).toBe(false)
    expect(verdict.errors).toEqual(expect.arrayContaining([
      expect.stringContaining("retained-state table inventory"),
      "baseline statement digest is invalid",
    ]))
  })

  it("detects mutation of a schema input inside the selected release", () => {
    const fixture = readyFixture()
    write(join(fixture.release, "prisma", "schema.prisma"), "// changed after sealing\n")
    const verdict = verifyReconstructionBaseline(fixture.manifestPath, fixture.dumpPath, fixture.shadow, {
      releaseRoot: fixture.release,
      expectedEnvironment: "test",
      trustedReviewerKeyPaths: fixture.reviewerKeys,
      requiredReviewerThreshold: 2,
    })
    expect(verdict.clean).toBe(false)
    expect(verdict.errors.join("\n")).toMatch(/Prisma schema|runtime checksum manifest hash mismatch/)
  })

  it("detects a retargeted release symlink even when both targets have identical bytes", () => {
    const fixture = readyFixture()
    const shim = join(fixture.release, "node_modules", ".bin", "prisma")
    unlinkSync(shim)
    symlinkSync("../tsx/dist/cli.mjs", shim)
    const verdict = verifyReconstructionBaseline(fixture.manifestPath, fixture.dumpPath, fixture.shadow, {
      releaseRoot: fixture.release,
      expectedEnvironment: "test",
      trustedReviewerKeyPaths: fixture.reviewerKeys,
      requiredReviewerThreshold: 2,
    })
    expect(verdict.clean).toBe(false)
    expect(verdict.errors).toContain("runtime checksum manifest hash mismatch for node_modules/.bin/prisma")
  })

  it("detects a changed migration even when the migration directory name is unchanged", () => {
    const fixture = readyFixture()
    write(join(fixture.release, "prisma", "migrations", "001_exact", "migration.sql"), "SELECT 'changed';\n")
    const verdict = verifyReconstructionBaseline(fixture.manifestPath, fixture.dumpPath, fixture.shadow, {
      releaseRoot: fixture.release,
      expectedEnvironment: "test",
      trustedReviewerKeyPaths: fixture.reviewerKeys,
      requiredReviewerThreshold: 2,
    })
    expect(verdict.clean).toBe(false)
    expect(verdict.errors.join("\n")).toMatch(/migration file inventory|migrations tree digest|runtime checksum manifest hash mismatch/)
  })

  it("rejects a plain-text file even when its bytes and statement were signed", () => {
    const fixture = readyFixture()
    write(fixture.dumpPath, "not a custom archive")
    fixture.manifest.dump.sha256 = sha256("not a custom archive")
    fixture.manifest.statementSha256 = reconstructionBaselineStatementSha256(fixture.manifest)
    // Deliberately do not forge fresh reviewer signatures: both the format and reviews must fail.
    write(fixture.manifestPath, JSON.stringify(fixture.manifest))
    const verdict = verifyReconstructionBaseline(fixture.manifestPath, fixture.dumpPath, fixture.shadow, {
      releaseRoot: fixture.release,
      expectedEnvironment: "test",
      trustedReviewerKeyPaths: fixture.reviewerKeys,
      requiredReviewerThreshold: 2,
    })
    expect(verdict.clean).toBe(false)
    expect(verdict.errors).toContain("ready baseline is not a PostgreSQL custom archive")
  })

  it("does not relabel a pre-genesis artifact as an exact genesis snapshot", () => {
    const fixture = readyFixture()
    fixture.manifest.capturedAt = "2026-08-16T03:50:00.000Z"
    write(fixture.manifestPath, JSON.stringify(fixture.manifest))
    const verdict = verifyReconstructionBaseline(fixture.manifestPath, fixture.dumpPath, fixture.shadow, {
      releaseRoot: fixture.release,
      expectedEnvironment: "test",
      trustedReviewerKeyPaths: fixture.reviewerKeys,
      requiredReviewerThreshold: 2,
    })
    expect(verdict.clean).toBe(false)
    expect(verdict.errors).toContain("an exact genesis snapshot cannot have been captured before canonical genesis")
  })
})
