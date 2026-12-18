import { createHash } from "node:crypto"
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  migrationInventory,
  RECONSTRUCTION_TABLES,
  RESTORE_AUTHORITATIVE_FAMILIES,
  SHADOW_AUTHORITATIVE_FAMILIES,
  SHADOW_RETAINED_FAMILIES,
  verifyReleaseEvidence,
  type VerifyReleaseEvidenceOptions,
} from "../release-evidence"
import { COIN_EFFECT_COMPATIBILITY_PROFILES } from "../../src/projector/coin-assay"
import { INGOT_MANIFEST_V2_PRE_RATIFICATION_PROFILE } from "../../src/projector/ingot-manifest-profiles"
import { STAGING_SMELT_133187_COMPATIBILITY } from "../../src/verifier/transition-compatibility"
import { REPLAY_COMPARISON_EXCLUSIONS } from "../../src/projector/compare"

const RELEASE_ID = "a".repeat(64)
const PROD_HASH = "b".repeat(64)
const STAGING_HASH = "c".repeat(64)
const PROD_GENESIS_HASH = "0".repeat(64)
const STAGING_GENESIS_HASH = "1".repeat(64)
const PROD_DATABASE = "d".repeat(64)
const STAGING_DATABASE = "e".repeat(64)
const PROD_CHAIN_GENESIS = "7".repeat(64)
const STAGING_CHAIN_GENESIS = "8".repeat(64)
const EVIDENCE_HASH = "f".repeat(64)
const LEGACY_RULESET = "63f749598c2b074b7987bf1e3a510ee8af1346b5e4f2bca6430f2213c6c01c26"
const NOW = new Date("2026-09-14T12:00:00.000Z")
const AT = "2026-09-14T11:00:00.000Z"

const hash = (value: string | Buffer): string => createHash("sha256").update(value).digest("hex")

interface ArtifactRef { path: string; sha256: string }

interface Fixture {
  root: string
  sourceRoot: string
  manifestPath: string
  manifest: Record<string, unknown>
  options: VerifyReleaseEvidenceOptions
}

const scratch: string[] = []
afterEach(() => {
  for (const path of scratch.splice(0)) rmSync(path, { recursive: true, force: true })
})

function json(path: string, value: unknown): string {
  const body = `${JSON.stringify(value, null, 2)}\n`
  writeFileSync(path, body)
  return body
}

function artifact(root: string, name: string, value: unknown): ArtifactRef {
  const body = typeof value === "string" ? value : `${JSON.stringify(value, null, 2)}\n`
  writeFileSync(join(root, name), body)
  return { path: name, sha256: hash(body) }
}

function comparator() {
  return { compared: 0, mismatches: [], mismatchCount: 0, onlyInReal: 0, onlyInProjected: 0 }
}

function reconstruction(kingdom: "prod" | "staging", recordHash: string, bedrockManifestHash: string) {
  return {
    schema: "systema.replay-parity.v1",
    kingdom,
    completedAt: AT,
    clean: true,
    cut: { seq: 1, hash: recordHash, ts: "2026-01-01T00:00:00.000Z", stable: true },
    tables: Object.fromEntries(RECONSTRUCTION_TABLES.map(name => [name, comparator()])),
    exclusions: [...REPLAY_COMPARISON_EXCLUSIONS],
    verification: {
      events: 2,
      rulesets: [LEGACY_RULESET],
      mode: "constitutional-mixed",
      commandAuthProfile: "systema.command-auth.ed25519-spki-sha256.v2",
      rulesetAuthorization: {
        profile: "systema.protocol-v2-ruleset-authorization.v1",
        legacyFallback: LEGACY_RULESET,
        legacyUnboundDecisions: 0,
        firstPolicySeq: null,
        active: { rulesetHash: LEGACY_RULESET, source: "legacy-fallback" },
      },
      transitionCompatibilities: [],
      coinEffectCompatibilities: [],
      ingotManifestProfiles: [],
      bedrockCommitment: {
        attestationSeq: 1,
        attestationHash: recordHash,
        manifestHash: bedrockManifestHash,
        governanceAtCommit: EVIDENCE_HASH,
      },
    },
    evidence: {
      baselineStatementSha256: EVIDENCE_HASH,
      referenceStatementSha256: EVIDENCE_HASH,
      releaseId: RELEASE_ID,
      referenceDumpSha256: EVIDENCE_HASH,
      scratchDatabaseIdentity: EVIDENCE_HASH,
      reviewMode: "independent",
    },
  }
}

function shadow(recordHash: string, databaseInstance: string, bedrockManifestHash: string) {
  return {
    clean: true,
    releaseId: RELEASE_ID,
    generatedAt: AT,
    atSeq: 1,
    atHash: recordHash,
    databaseInstance,
    events: 2,
    summary: { total: 0 },
    caps: { perCategory: 50 },
    dialDrift: [],
    rulesetAuthorization: {
      profile: "systema.protocol-v2-ruleset-authorization.v1",
      legacyFallback: LEGACY_RULESET,
      legacyUnboundDecisions: 0,
      firstPolicySeq: null,
      active: { rulesetHash: LEGACY_RULESET, source: "legacy-fallback" },
    },
    transitionCompatibilities: [],
    coinEffectCompatibilities: [],
    ingotManifestProfiles: [],
    bedrockCommitment: {
      attestationSeq: 1,
      attestationHash: recordHash,
      manifestHash: bedrockManifestHash,
      governanceAtCommit: EVIDENCE_HASH,
    },
    keylessVotersExcluded: 0,
    acts: { missingInShadow: [], missingInLive: [], statusMismatch: [], shapeMismatch: [] },
    canonicalLabels: [],
    houses: [],
    lineages: [],
    identities: [],
    projectionIntegrity: [],
    coins: [],
    rep: [],
    votes: [],
    stakes: [],
    gallery: [],
    ingots: [],
    credentials: [],
    authoritative: Object.fromEntries(SHADOW_AUTHORITATIVE_FAMILIES.map(name => [name, comparator()])),
    retained: Object.fromEntries(SHADOW_RETAINED_FAMILIES.map(name => [name, {
      category: name, rows: 0, digest: EVIDENCE_HASH, retained: true, baseline: { rows: 0, digest: EVIDENCE_HASH },
    }])),
    authoritativeRemainders: SHADOW_AUTHORITATIVE_FAMILIES.map(category => ({
      category, rows: 0, digest: EVIDENCE_HASH, retained: true,
      baseline: { rows: 0, digest: EVIDENCE_HASH },
    })),
  }
}

function migrationRows(sourceRoot: string) {
  return migrationInventory(sourceRoot).map((row, index) => ({
    id: `migration-${index}`,
    migrationName: row.migrationName,
    checksum: row.checksum,
    startedAt: "2026-09-14T10:58:00.000Z",
    finishedAt: "2026-09-14T10:59:00.000Z",
    rolledBackAt: null,
    appliedStepsCount: 1,
  }))
}

function migrationReceipt(
  environment: "production" | "staging",
  recordHash: string,
  databaseInstance: string,
  rows: unknown[],
) {
  return {
    schema: "systema.migration-parity.v1",
    environment,
    releaseId: RELEASE_ID,
    checkedAt: AT,
    databaseInstance,
    projection: { seq: 1, hash: recordHash },
    rows,
  }
}

function restoreParity(
  environment: "production" | "staging",
  recordHash: string,
  sourceDatabaseInstance: string,
  bedrockManifestHash: string,
) {
  return {
    schema: "systema.restored-projection-parity.v1",
    environment,
    sourceDatabaseInstance,
    clean: true,
    cursor: { seq: 1, eventHash: recordHash },
    record: {
      genesisHash: environment === "production" ? PROD_GENESIS_HASH : STAGING_GENESIS_HASH,
      events: 2,
    },
    replay: {
      stateHash: EVIDENCE_HASH,
      rulesetAuthorization: {
        profile: "systema.protocol-v2-ruleset-authorization.v1",
        legacyFallback: LEGACY_RULESET,
        legacyUnboundDecisions: 0,
        firstPolicySeq: null,
        active: { rulesetHash: LEGACY_RULESET, source: "legacy-fallback" },
      },
      transitionCompatibilities: [],
      coinEffectCompatibilities: [],
      ingotManifestProfiles: [],
      bedrockCommitment: {
        attestationSeq: 1,
        attestationHash: recordHash,
        manifestHash: bedrockManifestHash,
        governanceAtCommit: EVIDENCE_HASH,
      },
    },
    authoritative: {
      families: [...RESTORE_AUTHORITATIVE_FAMILIES],
      everyFamilyCompared: true,
      retainedRemainders: RESTORE_AUTHORITATIVE_FAMILIES.map(category => ({
        category, rows: 0, digest: EVIDENCE_HASH, retained: true,
        baseline: { rows: 0, digest: EVIDENCE_HASH },
      })),
    },
    ingots: {
      restoredRows: 0,
      recordDerivedRows: 0,
      retainedRemainder: {
        rows: 0, digest: EVIDENCE_HASH, retained: true,
        baseline: { rows: 0, digest: EVIDENCE_HASH },
      },
    },
    rowCounts: {},
    summary: { total: 0 },
  }
}

function makeFixture(): Fixture {
  const root = mkdtempSync(join(tmpdir(), "systema-release-evidence."))
  scratch.push(root)
  const sourceRoot = join(root, "source")
  const dossier = join(root, "dossier")
  const migrationRoot = join(sourceRoot, "prisma", "migrations", "20260101000000_initial")
  mkdirSync(migrationRoot, { recursive: true })
  mkdirSync(dossier)
  mkdirSync(join(sourceRoot, "records"))
  mkdirSync(join(sourceRoot, "rulesets"))
  const prodBedrock = "{\"realm\":\"production\"}\n"
  const stagingBedrock = "{\"realm\":\"staging\"}\n"
  const prodRecordRoot = join(root, "record-prod")
  const stagingRecordRoot = join(root, "record-staging")
  mkdirSync(prodRecordRoot)
  mkdirSync(stagingRecordRoot)
  writeFileSync(join(prodRecordRoot, "events.jsonl"), [
    JSON.stringify({ seq: 0, hash: PROD_GENESIS_HASH }),
    JSON.stringify({
      seq: 1, hash: PROD_HASH, kind: "ATTESTATION", actor: EVIDENCE_HASH,
      payload: { actId: "systema-bedrock-provenance-v1", actHash: hash(prodBedrock) },
    }),
  ].join("\n") + "\n")
  writeFileSync(join(stagingRecordRoot, "events.jsonl"), [
    JSON.stringify({ seq: 0, hash: STAGING_GENESIS_HASH }),
    JSON.stringify({
      seq: 1, hash: STAGING_HASH, kind: "ATTESTATION", actor: EVIDENCE_HASH,
      payload: { actId: "systema-bedrock-provenance-v1", actHash: hash(stagingBedrock) },
    }),
  ].join("\n") + "\n")
  writeFileSync(join(sourceRoot, "prisma", "migrations", "migration_lock.toml"), "provider = \"postgresql\"\n")
  writeFileSync(join(migrationRoot, "migration.sql"), "SELECT 1;\n")
  writeFileSync(join(sourceRoot, "records", "systema-bedrock-provenance-v1.json"), prodBedrock)
  writeFileSync(join(sourceRoot, "records", "systema-staging-bedrock-provenance-v1.json"), stagingBedrock)
  json(join(sourceRoot, "rulesets", "index.json"), {
    format: 1,
    artifacts: [{
      rulesetHash: LEGACY_RULESET,
      path: `rulesets/${LEGACY_RULESET}`,
      status: "candidate",
      protocols: [1, 2],
    }],
  })

  const image = (component: string, environment: string) => ({
    repository: `registry.example/${component}-${environment}`,
    digest: `sha256:${hash(`${component}:${environment}`)}`,
  })
  const stackAuthorization = (environment: "production" | "staging") => ({
    evidenceSha256: EVIDENCE_HASH,
    recordCut: {
      genesisHash: environment === "production" ? PROD_GENESIS_HASH : STAGING_GENESIS_HASH,
      head: { seq: 1, hash: environment === "production" ? PROD_HASH : STAGING_HASH },
      stateHashV: 2,
      stateHash: EVIDENCE_HASH,
    },
    profile: "systema.protocol-v2-ruleset-authorization.v1",
    legacyFallbackSha256: LEGACY_RULESET,
    legacyUnboundDecisions: 0,
    firstPolicySeq: null,
    nextCommand: { rulesetSha256: LEGACY_RULESET, source: "legacy-fallback" },
  })
  const stackValue = {
    schema: "systema.stack-release.v2",
    scope: "both",
    components: {
      constructum: {
        gitCommit: "1".repeat(40),
        release: { releaseId: RELEASE_ID, imageSourceManifestSha256: EVIDENCE_HASH },
        images: {
          production: image("constructum", "production"),
          staging: image("constructum", "staging"),
        },
      },
      chain: { images: { production: image("chain", "production"), staging: image("chain", "staging") } },
      postgres: {
        images: { production: image("postgres", "production"), staging: image("postgres", "staging") },
      },
    },
    tiers: {
      production: { rulesetAuthorization: stackAuthorization("production") },
      staging: { rulesetAuthorization: stackAuthorization("staging") },
    },
  }
  const stackRef = artifact(dossier, "stack.json", stackValue)
  const prodReconstruction = artifact(
    dossier, "reconstruction-prod.json", reconstruction("prod", PROD_HASH, hash(prodBedrock)),
  )
  const stagingReconstruction = artifact(
    dossier, "reconstruction-staging.json", reconstruction("staging", STAGING_HASH, hash(stagingBedrock)),
  )
  const prodShadowValue = shadow(PROD_HASH, PROD_DATABASE, hash(prodBedrock))
  const stagingShadowValue = shadow(STAGING_HASH, STAGING_DATABASE, hash(stagingBedrock))
  const prodShadowReport = artifact(dossier, "shadow-report-prod.json", prodShadowValue)
  const stagingShadowReport = artifact(dossier, "shadow-report-staging.json", stagingShadowValue)
  const shadowStatus = (tier: "prod" | "staging", recordHash: string, databaseInstance: string, report: ArtifactRef) => ({
    schema: "systema.ops-status.v1",
    check: `shadow-diff-${tier}`,
    outcome: "ok",
    at: AT,
    releaseId: RELEASE_ID,
    detail: "clean",
    facts: {
      tier, clean: true, cut: { seq: 1, hash: recordHash }, databaseInstance,
      reportSha256: report.sha256, total: 0, retentionLimit: 30,
    },
  })
  const prodShadowStatus = artifact(
    dossier, "shadow-status-prod.json", shadowStatus("prod", PROD_HASH, PROD_DATABASE, prodShadowReport),
  )
  const stagingShadowStatus = artifact(
    dossier, "shadow-status-staging.json",
    shadowStatus("staging", STAGING_HASH, STAGING_DATABASE, stagingShadowReport),
  )
  const rows = migrationRows(sourceRoot)
  const prodMigrations = artifact(
    dossier, "migrations-prod.json", migrationReceipt("production", PROD_HASH, PROD_DATABASE, rows),
  )
  const stagingMigrations = artifact(
    dossier, "migrations-staging.json", migrationReceipt("staging", STAGING_HASH, STAGING_DATABASE, rows),
  )
  const prodParityValue = restoreParity("production", PROD_HASH, PROD_DATABASE, hash(prodBedrock))
  const stagingParityValue = restoreParity("staging", STAGING_HASH, STAGING_DATABASE, hash(stagingBedrock))
  const prodParityRef = artifact(dossier, "restore-parity-prod.json", prodParityValue)
  const stagingParityRef = artifact(dossier, "restore-parity-staging.json", stagingParityValue)
  const prodRecoveredParityRef = artifact(dossier, "restore-recovered-parity-prod.json", prodParityValue)
  const stagingRecoveredParityRef = artifact(
    dossier, "restore-recovered-parity-staging.json", stagingParityValue,
  )
  const recoveryBundle = (
    environment: "production" | "staging",
    kingdom: "prod" | "staging",
    databaseInstance: string,
    recordHash: string,
  ) => {
    const components = environment === "production"
      ? ["chain-prod.tar.gz", "office-keys-prod.enc", "postgres-prod.tar.gz", "record-prod.tar.gz"]
      : ["chain-staging.tar.gz", "postgres-staging.tar.gz", "record-staging.tar.gz"]
    const manifestValue = {
      schema: "systema.recovery-set.v3",
      environment,
      kingdom,
      takenAt: "2026-09-14T10:00:00.000Z",
      backupDate: "2026-09-14",
      releaseId: RELEASE_ID,
      components,
      externalCapabilities: environment === "production"
        ? ["chainkey-master-prod", "office-key-password-prod"]
        : ["chainkey-master-staging"],
      officeKeyScope: environment === "production" ? "global-production" : null,
      recordHead: { seq: 1, hash: recordHash },
      postgresSnapshot: { databaseInstance, cursor: { seq: 1, eventHash: recordHash } },
      chainSnapshot: {
        genesis: { idx: 0, hash: environment === "production" ? PROD_CHAIN_GENESIS : STAGING_CHAIN_GENESIS },
        head: { idx: 1, hash: EVIDENCE_HASH },
      },
    }
    const manifestRef = artifact(dossier, `RECOVERY-${kingdom}.json`, manifestValue)
    const inventoryBody = [
      `${manifestRef.sha256}  RECOVERY.json`,
      ...components.map(name => `${EVIDENCE_HASH}  ${name}`),
    ].join("\n") + "\n"
    const inventoryRef = artifact(dossier, `SHA256SUMS-${kingdom}`, inventoryBody)
    return { manifestRef, inventoryRef }
  }
  const prodRecovery = recoveryBundle("production", "prod", PROD_DATABASE, PROD_HASH)
  const stagingRecovery = recoveryBundle("staging", "staging", STAGING_DATABASE, STAGING_HASH)
  const recoveryRoot = join(root, "recovery")
  const installCurrentRecovery = (
    environment: "production" | "staging",
    bundle: ReturnType<typeof recoveryBundle>,
  ) => {
    const realmRoot = join(recoveryRoot, environment)
    const generations = join(realmRoot, ".generations")
    mkdirSync(generations, { recursive: true })
    const manifestBody = readFileSync(join(dossier, bundle.manifestRef.path))
    const manifest = JSON.parse(manifestBody.toString("utf8")) as { components: string[] }
    const componentBodies = new Map(manifest.components.map(name => [name, `fixture:${environment}:${name}\n`]))
    const inventoryBody = [
      `${hash(manifestBody)}  RECOVERY.json`,
      ...manifest.components.map(name => `${hash(componentBodies.get(name)!)}  ${name}`),
    ].join("\n") + "\n"
    const generation = hash(inventoryBody)
    const leaf = join(generations, generation)
    mkdirSync(leaf)
    writeFileSync(join(leaf, "RECOVERY.json"), manifestBody)
    writeFileSync(join(leaf, "SHA256SUMS"), inventoryBody)
    for (const [name, body] of componentBodies) writeFileSync(join(leaf, name), body)
    symlinkSync(`.generations/${generation}`, join(realmRoot, "current"))
  }
  installCurrentRecovery("production", prodRecovery)
  installCurrentRecovery("staging", stagingRecovery)
  const restoreStatus = (
    environment: "production" | "staging",
    kingdom: "prod" | "staging",
    parityValue: ReturnType<typeof restoreParity>,
    parityRef: ArtifactRef,
    recoveredParityValue: ReturnType<typeof restoreParity>,
    recoveredParityRef: ArtifactRef,
    recoveryManifestRef: ArtifactRef,
    recoveryInventoryRef: ArtifactRef,
  ) => ({
    schema: "systema.ops-status.v1",
    check: `restore-full-${kingdom}`,
    outcome: "ok",
    at: AT,
    releaseId: RELEASE_ID,
    detail: "passed",
    facts: {
      environment,
      sourceDatabaseInstance: parityValue.sourceDatabaseInstance,
      mode: "full",
      passedChecks: environment === "production" ? 8 : 7,
      requiredChecks: environment === "production" ? 8 : 7,
      recoveryGeneration: recoveryInventoryRef.sha256,
      recoveryManifestSha256: recoveryManifestRef.sha256,
      projectionReceiptSha256: parityRef.sha256,
      projectionParity: {
        clean: true,
        cursor: parityValue.cursor,
        stateHash: parityValue.replay.stateHash,
        authoritativeFamilies: parityValue.authoritative.families,
        restoredIngotRows: 0,
        recordDerivedIngotRows: 0,
        retainedIngotRows: 0,
        summary: parityValue.summary,
      },
      recoveredProjectionReceiptSha256: recoveredParityRef.sha256,
      recoveredProjectionParity: {
        clean: true,
        cursor: recoveredParityValue.cursor,
        stateHash: recoveredParityValue.replay.stateHash,
        authoritativeFamilies: recoveredParityValue.authoritative.families,
        restoredIngotRows: 0,
        recordDerivedIngotRows: 0,
        retainedIngotRows: 0,
        summary: recoveredParityValue.summary,
      },
      projectionCatchup: {
        schema: "systema.restored-projection-catchup.v1",
        releaseId: RELEASE_ID,
        environment,
        from: parityValue.cursor,
        to: recoveredParityValue.cursor,
        applied: recoveredParityValue.cursor.seq - parityValue.cursor.seq,
      },
      drillImages: {
        constructum: `${stackValue.components.constructum.images[environment].repository}@${stackValue.components.constructum.images[environment].digest}`,
        chain: `${stackValue.components.chain.images[environment].repository}@${stackValue.components.chain.images[environment].digest}`,
        postgres: `${stackValue.components.postgres.images[environment].repository}@${stackValue.components.postgres.images[environment].digest}`,
      },
    },
  })
  const prodRestoreStatusRef = artifact(
    dossier, "restore-full-prod.json", restoreStatus(
      "production", "prod", prodParityValue, prodParityRef,
      prodParityValue, prodRecoveredParityRef,
      prodRecovery.manifestRef, prodRecovery.inventoryRef,
    ),
  )
  const stagingRestoreStatusRef = artifact(
    dossier, "restore-full-staging.json",
    restoreStatus(
      "staging", "staging", stagingParityValue, stagingParityRef,
      stagingParityValue, stagingRecoveredParityRef,
      stagingRecovery.manifestRef, stagingRecovery.inventoryRef,
    ),
  )
  const manifest = {
    schema: "systema.release-evidence.v2",
    releaseId: RELEASE_ID,
    createdAt: AT,
    stackManifest: stackRef,
    stagingEvidence: "verified",
    tiers: {
      production: {
        reconstruction: prodReconstruction,
        shadowStatus: prodShadowStatus,
        shadowReport: prodShadowReport,
        migrations: prodMigrations,
      },
      staging: {
        reconstruction: stagingReconstruction,
        shadowStatus: stagingShadowStatus,
        shadowReport: stagingShadowReport,
        migrations: stagingMigrations,
      },
    },
    restore: {
      production: {
        recoveryManifest: prodRecovery.manifestRef,
        recoveryInventory: prodRecovery.inventoryRef,
        status: prodRestoreStatusRef,
        parity: prodParityRef,
        recoveredParity: prodRecoveredParityRef,
      },
      staging: {
        recoveryManifest: stagingRecovery.manifestRef,
        recoveryInventory: stagingRecovery.inventoryRef,
        status: stagingRestoreStatusRef,
        parity: stagingParityRef,
        recoveredParity: stagingRecoveredParityRef,
      },
    },
  }
  const manifestPath = join(dossier, "release-evidence.json")
  const manifestBody = json(manifestPath, manifest)
  const options: VerifyReleaseEvidenceOptions = {
    manifestPath,
    manifestSha256: hash(manifestBody),
    releaseId: RELEASE_ID,
    sourceRoot,
    stackManifestPath: join(dossier, stackRef.path),
    production: { seq: 1, hash: PROD_HASH, databaseInstance: PROD_DATABASE },
    productionRecordRoot: prodRecordRoot,
    recoveryRoot,
    productionChainGenesisHash: PROD_CHAIN_GENESIS,
    staging: { seq: 1, hash: STAGING_HASH, databaseInstance: STAGING_DATABASE },
    stagingRecordRoot,
    stagingChainGenesisHash: STAGING_CHAIN_GENESIS,
    now: NOW,
  }
  return { root: dossier, sourceRoot, manifestPath, manifest, options }
}

function replaceArtifact(
  fixture: Fixture,
  tier: "production" | "staging",
  field: "reconstruction" | "shadowReport" | "shadowStatus" | "migrations",
  value: unknown,
): ArtifactRef {
  const tiers = fixture.manifest.tiers as Record<string, Record<string, ArtifactRef>>
  const ref = tiers[tier][field]
  const next = artifact(fixture.root, ref.path, value)
  tiers[tier][field] = next
  return next
}

function rewriteManifest(fixture: Fixture): void {
  const body = json(fixture.manifestPath, fixture.manifest)
  fixture.options.manifestSha256 = hash(body)
}

function rewriteRestoreBundle(
  fixture: Fixture,
  tier: "production" | "staging",
  mutate: (values: { recovery: any; parity: any; recoveredParity: any; status: any }) => void,
): void {
  const restore = fixture.manifest.restore as Record<string, Record<string, ArtifactRef>>
  const selected = restore[tier]
  const recovery = JSON.parse(readFileSync(join(fixture.root, selected.recoveryManifest.path), "utf8"))
  const parity = JSON.parse(readFileSync(join(fixture.root, selected.parity.path), "utf8"))
  const recoveredParity = JSON.parse(
    readFileSync(join(fixture.root, selected.recoveredParity.path), "utf8"),
  )
  const status = JSON.parse(readFileSync(join(fixture.root, selected.status.path), "utf8"))
  mutate({ recovery, parity, recoveredParity, status })

  const recoveryRef = artifact(fixture.root, selected.recoveryManifest.path, recovery)
  const inventoryLines = readFileSync(join(fixture.root, selected.recoveryInventory.path), "utf8")
    .trimEnd().split("\n")
  inventoryLines[0] = `${recoveryRef.sha256}  RECOVERY.json`
  const inventoryRef = artifact(
    fixture.root, selected.recoveryInventory.path, `${inventoryLines.join("\n")}\n`,
  )
  const parityRef = artifact(fixture.root, selected.parity.path, parity)
  const recoveredParityRef = artifact(fixture.root, selected.recoveredParity.path, recoveredParity)
  status.facts.sourceDatabaseInstance = parity.sourceDatabaseInstance
  status.facts.recoveryGeneration = inventoryRef.sha256
  status.facts.recoveryManifestSha256 = recoveryRef.sha256
  status.facts.projectionReceiptSha256 = parityRef.sha256
  status.facts.projectionParity = {
    clean: parity.clean,
    cursor: parity.cursor,
    stateHash: parity.replay.stateHash,
    authoritativeFamilies: parity.authoritative.families,
    restoredIngotRows: parity.ingots.restoredRows,
    recordDerivedIngotRows: parity.ingots.recordDerivedRows,
    retainedIngotRows: parity.ingots.retainedRemainder.rows,
    summary: parity.summary,
  }
  status.facts.recoveredProjectionReceiptSha256 = recoveredParityRef.sha256
  status.facts.recoveredProjectionParity = {
    clean: recoveredParity.clean,
    cursor: recoveredParity.cursor,
    stateHash: recoveredParity.replay.stateHash,
    authoritativeFamilies: recoveredParity.authoritative.families,
    restoredIngotRows: recoveredParity.ingots.restoredRows,
    recordDerivedIngotRows: recoveredParity.ingots.recordDerivedRows,
    retainedIngotRows: recoveredParity.ingots.retainedRemainder.rows,
    summary: recoveredParity.summary,
  }
  status.facts.projectionCatchup = {
    schema: "systema.restored-projection-catchup.v1",
    releaseId: RELEASE_ID,
    environment: tier,
    from: parity.cursor,
    to: recoveredParity.cursor,
    applied: recoveredParity.cursor.seq - parity.cursor.seq,
  }
  selected.recoveryManifest = recoveryRef
  selected.recoveryInventory = inventoryRef
  selected.parity = parityRef
  selected.recoveredParity = recoveredParityRef
  selected.status = artifact(fixture.root, selected.status.path, status)
  rewriteManifest(fixture)
}

function rewriteProductionObservationDatabase(fixture: Fixture, databaseInstance: string): void {
  const tiers = fixture.manifest.tiers as Record<string, Record<string, ArtifactRef>>
  const report = JSON.parse(readFileSync(join(fixture.root, tiers.production.shadowReport.path), "utf8"))
  report.databaseInstance = databaseInstance
  const reportRef = replaceArtifact(fixture, "production", "shadowReport", report)
  const status = JSON.parse(readFileSync(join(fixture.root, tiers.production.shadowStatus.path), "utf8"))
  status.facts.databaseInstance = databaseInstance
  status.facts.reportSha256 = reportRef.sha256
  replaceArtifact(fixture, "production", "shadowStatus", status)
  const migrations = JSON.parse(readFileSync(join(fixture.root, tiers.production.migrations.path), "utf8"))
  migrations.databaseInstance = databaseInstance
  replaceArtifact(fixture, "production", "migrations", migrations)
  fixture.options.production.databaseInstance = databaseInstance
  rewriteManifest(fixture)
}

function advanceProductionCut(fixture: Fixture, nextHash: string): void {
  const recordRoot = fixture.options.productionRecordRoot
  const existing = readFileSync(join(recordRoot, "events.jsonl"), "utf8").trimEnd().split("\n")
  writeFileSync(join(recordRoot, "events.jsonl"), [
    ...existing,
    JSON.stringify({ seq: 2, hash: nextHash }),
  ].join("\n") + "\n")
  const tiers = fixture.manifest.tiers as Record<string, Record<string, ArtifactRef>>
  const reconstructionReceipt = JSON.parse(
    readFileSync(join(fixture.root, tiers.production.reconstruction.path), "utf8"),
  )
  reconstructionReceipt.cut.seq = 2
  reconstructionReceipt.cut.hash = nextHash
  reconstructionReceipt.verification.events = 3
  replaceArtifact(fixture, "production", "reconstruction", reconstructionReceipt)
  const report = JSON.parse(readFileSync(join(fixture.root, tiers.production.shadowReport.path), "utf8"))
  report.atSeq = 2
  report.atHash = nextHash
  report.events = 3
  const reportRef = replaceArtifact(fixture, "production", "shadowReport", report)
  const status = JSON.parse(readFileSync(join(fixture.root, tiers.production.shadowStatus.path), "utf8"))
  status.facts.cut = { seq: 2, hash: nextHash }
  status.facts.reportSha256 = reportRef.sha256
  replaceArtifact(fixture, "production", "shadowStatus", status)
  const migrations = JSON.parse(readFileSync(join(fixture.root, tiers.production.migrations.path), "utf8"))
  migrations.projection = { seq: 2, hash: nextHash }
  replaceArtifact(fixture, "production", "migrations", migrations)
  fixture.options.production.seq = 2
  fixture.options.production.hash = nextHash
  const stackRef = fixture.manifest.stackManifest as ArtifactRef
  const stack = JSON.parse(readFileSync(join(fixture.root, stackRef.path), "utf8"))
  stack.tiers.production.rulesetAuthorization.recordCut.head = { seq: 2, hash: nextHash }
  fixture.manifest.stackManifest = artifact(fixture.root, stackRef.path, stack)
  rewriteRestoreBundle(fixture, "production", ({ recovery, recoveredParity }) => {
    recovery.recordHead = { seq: 2, hash: nextHash }
    recoveredParity.cursor = { seq: 2, eventHash: nextHash }
    recoveredParity.record.events = 3
  })
}

describe("immutable release evidence", () => {
  it("accepts exact evidence bound to each selected live realm", () => {
    const fixture = makeFixture()

    expect(verifyReleaseEvidence(fixture.options)).toMatchObject({
      manifestSha256: fixture.options.manifestSha256,
      stackManifestPath: fixture.options.stackManifestPath,
    })
  })

  it("requires an intact currently available production recovery generation independently of the monthly drill", () => {
    const fixture = makeFixture()
    writeFileSync(
      join(fixture.options.recoveryRoot, "production", "current", "record-prod.tar.gz"),
      "corrupt after promotion\n",
    )

    expect(() => verifyReleaseEvidence(fixture.options)).toThrow(
      /current recovery component record-prod\.tar\.gz does not match its inventory/,
    )
  })

  it("requires the actually selected production recovery generation to meet the current 26-hour RPO", () => {
    const fixture = makeFixture()
    const manifestPath = join(
      fixture.options.recoveryRoot, "production", "current", "RECOVERY.json",
    )
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"))
    manifest.takenAt = "2026-09-10T00:00:00.000Z"
    json(manifestPath, manifest)

    expect(() => verifyReleaseEvidence(fixture.options)).toThrow(/current recovery manifest\.takenAt is stale/)
  })

  it("binds the production recovery Chain snapshot to the configured immutable realm genesis", () => {
    const fixture = makeFixture()
    rewriteRestoreBundle(fixture, "production", ({ recovery }) => {
      recovery.chainSnapshot.genesis.hash = STAGING_CHAIN_GENESIS
    })

    expect(() => verifyReleaseEvidence(fixture.options)).toThrow(/immutable realm Chain lineage/)
  })

  it("rejects arbitrary summary labels disguised as uncounted exceptions", () => {
    const fixture = makeFixture()
    const tiers = fixture.manifest.tiers as Record<string, Record<string, ArtifactRef>>
    const report = JSON.parse(readFileSync(join(fixture.root, tiers.production.shadowReport.path), "utf8"))
    report.summary["whatever(uncounted)"] = 1
    const reportRef = replaceArtifact(fixture, "production", "shadowReport", report)
    const status = JSON.parse(readFileSync(join(fixture.root, tiers.production.shadowStatus.path), "utf8"))
    status.facts.reportSha256 = reportRef.sha256
    replaceArtifact(fixture, "production", "shadowStatus", status)
    rewriteManifest(fixture)

    expect(() => verifyReleaseEvidence(fixture.options)).toThrow(/not one exact reviewed exclusion counter/)
  })

  it("rejects retained rows whose asserted baseline does not match the compared bytes", () => {
    const fixture = makeFixture()
    const tiers = fixture.manifest.tiers as Record<string, Record<string, ArtifactRef>>
    const report = JSON.parse(readFileSync(join(fixture.root, tiers.production.shadowReport.path), "utf8"))
    report.retained.aspect.baseline.digest = "9".repeat(64)
    const reportRef = replaceArtifact(fixture, "production", "shadowReport", report)
    const status = JSON.parse(readFileSync(join(fixture.root, tiers.production.shadowStatus.path), "utf8"))
    status.facts.reportSha256 = reportRef.sha256
    replaceArtifact(fixture, "production", "shadowStatus", status)
    rewriteManifest(fixture)

    expect(() => verifyReleaseEvidence(fixture.options)).toThrow(/does not bind the observed whole-set rows and digest/)
  })

  it("binds the dossier release id and record cut to the selected stack release", () => {
    const fixture = makeFixture()
    const stackRef = fixture.manifest.stackManifest as ArtifactRef
    const stack = JSON.parse(readFileSync(join(fixture.root, stackRef.path), "utf8"))
    stack.components.constructum.release.releaseId = "9".repeat(64)
    fixture.manifest.stackManifest = artifact(fixture.root, stackRef.path, stack)
    rewriteManifest(fixture)

    expect(() => verifyReleaseEvidence(fixture.options)).toThrow(/Constructum release id differs/)
  })

  it("requires the restored database tail to reach and exactly match the packaged record head", () => {
    const fixture = makeFixture()
    rewriteRestoreBundle(fixture, "production", ({ recoveredParity }) => {
      recoveredParity.cursor.eventHash = "9".repeat(64)
    })

    expect(() => verifyReleaseEvidence(fixture.options)).toThrow(
      /did not apply the exact packaged record tail|does not name its exact required recovery cut/,
    )
  })

  it("accepts a recovery prefix whose record archive is an authenticated prefix of a later live cut", () => {
    const fixture = makeFixture()
    advanceProductionCut(fixture, "6".repeat(64))

    expect(verifyReleaseEvidence(fixture.options).stagingEvidence).toBe("verified")
  })

  it("keeps a record-bound monthly recovery receipt valid across a database restart", () => {
    const fixture = makeFixture()
    rewriteProductionObservationDatabase(fixture, "6".repeat(64))

    expect(verifyReleaseEvidence(fixture.options).stagingEvidence).toBe("verified")
  })

  it("rejects recovery evidence from a record with a different genesis", () => {
    const fixture = makeFixture()
    const path = join(fixture.options.productionRecordRoot, "events.jsonl")
    const events = readFileSync(path, "utf8").trimEnd().split("\n")
    events[0] = JSON.stringify({ seq: 0, hash: "9".repeat(64) })
    writeFileSync(path, `${events.join("\n")}\n`)

    expect(() => verifyReleaseEvidence(fixture.options)).toThrow(
      /does not name the selected live record cut|does not share the selected live realm genesis/,
    )
  })

  it("rejects a restore cursor ahead of the selected live realm", () => {
    const fixture = makeFixture()
    rewriteRestoreBundle(fixture, "production", ({ recovery, parity }) => {
      const futureHash = "6".repeat(64)
      recovery.postgresSnapshot.cursor = { seq: 2, eventHash: futureHash }
      recovery.recordHead = { seq: 2, hash: futureHash }
      parity.cursor = { seq: 2, eventHash: futureHash }
      parity.record.events = 3
    })

    expect(() => verifyReleaseEvidence(fixture.options)).toThrow(/cursor is ahead of the selected live realm/)
  })

  it("rejects a recovery archive head from a fork beyond its valid database prefix", () => {
    const fixture = makeFixture()
    advanceProductionCut(fixture, "6".repeat(64))
    rewriteRestoreBundle(fixture, "production", ({ recovery }) => {
      recovery.recordHead = { seq: 2, hash: "7".repeat(64) }
    })

    expect(() => verifyReleaseEvidence(fixture.options)).toThrow(/record head is not a prefix/)
  })

  it("accepts an explicit production-only candidate without implying staging was verified", () => {
    const fixture = makeFixture()
    fixture.manifest.stagingEvidence = "not-supplied"
    const tiers = fixture.manifest.tiers as Record<string, unknown>
    tiers.staging = null
    const restore = fixture.manifest.restore as Record<string, unknown>
    restore.staging = null
    const stack = fixture.manifest.stackManifest as ArtifactRef
    const stackValue = JSON.parse(readFileSync(join(fixture.root, stack.path), "utf8"))
    stackValue.scope = "production"
    delete stackValue.tiers.staging
    delete stackValue.components.constructum.images.staging
    delete stackValue.components.chain.images.staging
    delete stackValue.components.postgres.images.staging
    fixture.manifest.stackManifest = artifact(fixture.root, stack.path, stackValue)
    delete fixture.options.staging
    delete fixture.options.stagingRecordRoot
    delete fixture.options.stagingChainGenesisHash
    rewriteManifest(fixture)

    expect(verifyReleaseEvidence(fixture.options).stagingEvidence).toBe("not-supplied")
  })

  it("rejects a stack scope that contradicts the dossier's explicit staging status", () => {
    const fixture = makeFixture()
    fixture.manifest.stagingEvidence = "not-supplied"
    const tiers = fixture.manifest.tiers as Record<string, unknown>
    tiers.staging = null
    const restore = fixture.manifest.restore as Record<string, unknown>
    restore.staging = null
    delete fixture.options.staging
    delete fixture.options.stagingRecordRoot
    delete fixture.options.stagingChainGenesisHash
    rewriteManifest(fixture)

    expect(() => verifyReleaseEvidence(fixture.options)).toThrow(/schema and scope do not match/)
  })

  it("rejects partial staging omission instead of silently treating it as verified", () => {
    const fixture = makeFixture()
    fixture.manifest.stagingEvidence = "not-supplied"
    const tiers = fixture.manifest.tiers as Record<string, unknown>
    tiers.staging = null
    rewriteManifest(fixture)

    expect(() => verifyReleaseEvidence(fixture.options)).toThrow(
      /stagingEvidence must exactly describe both staging evidence sections/,
    )
  })

  it("requires the exact command authentication profile", () => {
    const fixture = makeFixture()
    const tiers = fixture.manifest.tiers as Record<string, Record<string, ArtifactRef>>
    const receipt = JSON.parse(readFileSync(join(fixture.root, tiers.production.reconstruction.path), "utf8"))
    receipt.verification.commandAuthProfile = "systema.command-auth.v1"
    replaceArtifact(fixture, "production", "reconstruction", receipt)
    rewriteManifest(fixture)

    expect(() => verifyReleaseEvidence(fixture.options)).toThrow(/lacks retained-ruleset/)
  })

  it("rejects duplicate retained rulesets", () => {
    const fixture = makeFixture()
    const tiers = fixture.manifest.tiers as Record<string, Record<string, ArtifactRef>>
    const receipt = JSON.parse(readFileSync(join(fixture.root, tiers.production.reconstruction.path), "utf8"))
    receipt.verification.rulesets = [LEGACY_RULESET, LEGACY_RULESET]
    replaceArtifact(fixture, "production", "reconstruction", receipt)
    rewriteManifest(fixture)

    expect(() => verifyReleaseEvidence(fixture.options)).toThrow(/rulesets contain a duplicate/)
  })

  it("rejects a duplicate or non-lowercase release ruleset registry", () => {
    const fixture = makeFixture()
    const registryPath = join(fixture.sourceRoot, "rulesets", "index.json")
    const registry = JSON.parse(readFileSync(registryPath, "utf8"))
    registry.artifacts.push({ ...registry.artifacts[0] })
    json(registryPath, registry)

    expect(() => verifyReleaseEvidence(fixture.options)).toThrow(/registry entry 1 is duplicated or malformed/)

    registry.artifacts = [{
      ...registry.artifacts[0],
      rulesetHash: LEGACY_RULESET.toUpperCase(),
      path: `rulesets/${LEGACY_RULESET.toUpperCase()}`,
    }]
    json(registryPath, registry)
    expect(() => verifyReleaseEvidence(fixture.options)).toThrow(/must be lowercase SHA-256/)
  })

  it("rejects internally contradictory ruleset authorization", () => {
    const fixture = makeFixture()
    const tiers = fixture.manifest.tiers as Record<string, Record<string, ArtifactRef>>
    const receipt = JSON.parse(readFileSync(join(fixture.root, tiers.production.reconstruction.path), "utf8"))
    receipt.verification.rulesetAuthorization.active.source = "recorded-dial"
    replaceArtifact(fixture, "production", "reconstruction", receipt)
    rewriteManifest(fixture)

    expect(() => verifyReleaseEvidence(fixture.options)).toThrow(/active selector contradicts/)
  })

  it.each([
    ["unknown transition", "transitionCompatibilities", [{ profile: "unknown-transition" }]],
    ["duplicate transition", "transitionCompatibilities", [
      STAGING_SMELT_133187_COMPATIBILITY, STAGING_SMELT_133187_COMPATIBILITY,
    ]],
    ["unknown coin-effect", "coinEffectCompatibilities", [{ profile: "unknown-coin-effect" }]],
    ["duplicate coin-effect", "coinEffectCompatibilities", [
      COIN_EFFECT_COMPATIBILITY_PROFILES[0], COIN_EFFECT_COMPATIBILITY_PROFILES[0],
    ]],
    ["unknown ingot", "ingotManifestProfiles", ["unknown-ingot"]],
    ["duplicate ingot", "ingotManifestProfiles", [
      INGOT_MANIFEST_V2_PRE_RATIFICATION_PROFILE, INGOT_MANIFEST_V2_PRE_RATIFICATION_PROFILE,
    ]],
  ])("rejects %s compatibility evidence", (_label, field, value) => {
    const fixture = makeFixture()
    const tiers = fixture.manifest.tiers as Record<string, Record<string, ArtifactRef>>
    const receipt = JSON.parse(readFileSync(join(fixture.root, tiers.production.reconstruction.path), "utf8"))
    receipt.verification[field as string] = value
    replaceArtifact(fixture, "production", "reconstruction", receipt)
    rewriteManifest(fixture)

    expect(() => verifyReleaseEvidence(fixture.options)).toThrow(/unknown.*duplicate profile/)
  })

  it("rejects a registered compatibility profile outside its exact realm/cut boundary", () => {
    const fixture = makeFixture()
    const tiers = fixture.manifest.tiers as Record<string, Record<string, ArtifactRef>>
    const receipt = JSON.parse(readFileSync(join(fixture.root, tiers.production.reconstruction.path), "utf8"))
    receipt.verification.coinEffectCompatibilities = [COIN_EFFECT_COMPATIBILITY_PROFILES[0]]
    replaceArtifact(fixture, "production", "reconstruction", receipt)
    rewriteManifest(fixture)

    expect(() => verifyReleaseEvidence(fixture.options)).toThrow(/coinEffectCompatibilities omits/)
  })

  it("allows an empty retained-ruleset list only for a genesis-only reconstruction", () => {
    const fixture = makeFixture()
    const tiers = fixture.manifest.tiers as Record<string, Record<string, ArtifactRef>>
    const receipt = JSON.parse(readFileSync(join(fixture.root, tiers.production.reconstruction.path), "utf8"))
    receipt.verification.rulesets = []
    replaceArtifact(fixture, "production", "reconstruction", receipt)
    rewriteManifest(fixture)

    expect(() => verifyReleaseEvidence(fixture.options)).toThrow(/non-genesis cut names no retained ruleset/)
  })

  it("requires a realm-matching governance bedrock on a non-genesis reconstruction", () => {
    const fixture = makeFixture()
    const tiers = fixture.manifest.tiers as Record<string, Record<string, ArtifactRef>>
    const receipt = JSON.parse(readFileSync(join(fixture.root, tiers.production.reconstruction.path), "utf8"))
    receipt.verification.bedrockCommitment = null
    replaceArtifact(fixture, "production", "reconstruction", receipt)
    rewriteManifest(fixture)

    expect(() => verifyReleaseEvidence(fixture.options)).toThrow(/bedrockCommitment must be an object/)
  })

  it("binds bedrock commitment metadata to the canonical governance ATTESTATION", () => {
    const fixture = makeFixture()
    const tiers = fixture.manifest.tiers as Record<string, Record<string, ArtifactRef>>
    const receipt = JSON.parse(readFileSync(join(fixture.root, tiers.production.reconstruction.path), "utf8"))
    receipt.verification.bedrockCommitment.governanceAtCommit = "9".repeat(64)
    replaceArtifact(fixture, "production", "reconstruction", receipt)
    rewriteManifest(fixture)

    expect(() => verifyReleaseEvidence(fixture.options)).toThrow(/canonical governance ATTESTATION/)
  })

  it("rejects a cursor-current corrupt projection even when status still claims clean", () => {
    const fixture = makeFixture()
    const tiers = fixture.manifest.tiers as Record<string, Record<string, ArtifactRef>>
    const report = JSON.parse(readFileSync(join(fixture.root, tiers.production.shadowReport.path), "utf8"))
    report.ingots = [{ key: "forged", kind: "missingInShadow" }]
    const reportRef = replaceArtifact(fixture, "production", "shadowReport", report)
    const status = JSON.parse(readFileSync(join(fixture.root, tiers.production.shadowStatus.path), "utf8"))
    status.facts.reportSha256 = reportRef.sha256
    replaceArtifact(fixture, "production", "shadowStatus", status)
    rewriteManifest(fixture)

    expect(() => verifyReleaseEvidence(fixture.options)).toThrow(/contains ingots divergence evidence/)
  })

  it("rejects coin divergence evidence even when the report and summary claim clean", () => {
    const fixture = makeFixture()
    const tiers = fixture.manifest.tiers as Record<string, Record<string, ArtifactRef>>
    const report = JSON.parse(readFileSync(join(fixture.root, tiers.production.shadowReport.path), "utf8"))
    report.coins = [{ fingerprint: "forged", shadowBase: "1", liveBase: "0", deltaBase: "1" }]
    const reportRef = replaceArtifact(fixture, "production", "shadowReport", report)
    const status = JSON.parse(readFileSync(join(fixture.root, tiers.production.shadowStatus.path), "utf8"))
    status.facts.reportSha256 = reportRef.sha256
    replaceArtifact(fixture, "production", "shadowStatus", status)
    rewriteManifest(fixture)

    expect(() => verifyReleaseEvidence(fixture.options)).toThrow(
      /contains coins divergence evidence|unbound chain-freeze exclusion evidence/,
    )
  })

  it("requires the detailed shadow report's explicit empty dial-drift evidence", () => {
    const fixture = makeFixture()
    const tiers = fixture.manifest.tiers as Record<string, Record<string, ArtifactRef>>
    const report = JSON.parse(readFileSync(join(fixture.root, tiers.production.shadowReport.path), "utf8"))
    delete report.dialDrift
    replaceArtifact(fixture, "production", "shadowReport", report)
    rewriteManifest(fixture)

    expect(() => verifyReleaseEvidence(fixture.options)).toThrow(/must contain exactly/)
  })

  it("rejects valid-looking shadow provenance that differs from reconstruction", () => {
    const fixture = makeFixture()
    const tiers = fixture.manifest.tiers as Record<string, Record<string, ArtifactRef>>
    const report = JSON.parse(readFileSync(join(fixture.root, tiers.production.shadowReport.path), "utf8"))
    report.rulesetAuthorization.legacyUnboundDecisions = 1
    const reportRef = replaceArtifact(fixture, "production", "shadowReport", report)
    const status = JSON.parse(readFileSync(join(fixture.root, tiers.production.shadowStatus.path), "utf8"))
    status.facts.reportSha256 = reportRef.sha256
    replaceArtifact(fixture, "production", "shadowStatus", status)
    rewriteManifest(fixture)

    expect(() => verifyReleaseEvidence(fixture.options)).toThrow(
      /does not match the ruleset policy derived from the canonical record/,
    )
  })

  it("rejects a current-cut restore that drops provenance shared by reconstruction and shadow", () => {
    const fixture = makeFixture()
    const tiers = fixture.manifest.tiers as Record<string, Record<string, ArtifactRef>>
    const reconstructionReceipt = JSON.parse(
      readFileSync(join(fixture.root, tiers.production.reconstruction.path), "utf8"),
    )
    reconstructionReceipt.verification.rulesetAuthorization.legacyUnboundDecisions = 1
    replaceArtifact(fixture, "production", "reconstruction", reconstructionReceipt)
    const report = JSON.parse(readFileSync(join(fixture.root, tiers.production.shadowReport.path), "utf8"))
    report.rulesetAuthorization.legacyUnboundDecisions = 1
    const reportRef = replaceArtifact(fixture, "production", "shadowReport", report)
    const status = JSON.parse(readFileSync(join(fixture.root, tiers.production.shadowStatus.path), "utf8"))
    status.facts.reportSha256 = reportRef.sha256
    replaceArtifact(fixture, "production", "shadowStatus", status)
    rewriteManifest(fixture)

    expect(() => verifyReleaseEvidence(fixture.options)).toThrow(
      /does not match the ruleset policy derived from the canonical record/,
    )
  })

  it("rejects staging-only retained-ingot profiles injected into production evidence", () => {
    const fixture = makeFixture()
    const tiers = fixture.manifest.tiers as Record<string, Record<string, ArtifactRef>>
    const receipt = JSON.parse(readFileSync(join(fixture.root, tiers.production.reconstruction.path), "utf8"))
    receipt.verification.ingotManifestProfiles = [INGOT_MANIFEST_V2_PRE_RATIFICATION_PROFILE]
    replaceArtifact(fixture, "production", "reconstruction", receipt)
    rewriteManifest(fixture)

    expect(() => verifyReleaseEvidence(fixture.options)).toThrow(/exact retained realm profile set/)
  })

  it("rejects changed, omitted, or reordered replay exclusions", () => {
    const fixture = makeFixture()
    const tiers = fixture.manifest.tiers as Record<string, Record<string, ArtifactRef>>
    const receipt = JSON.parse(readFileSync(join(fixture.root, tiers.production.reconstruction.path), "utf8"))
    receipt.exclusions = [...receipt.exclusions].reverse()
    replaceArtifact(fixture, "production", "reconstruction", receipt)
    rewriteManifest(fixture)

    expect(() => verifyReleaseEvidence(fixture.options)).toThrow(/exclusions differ from the release comparator contract/)
  })

  it("rejects an open-ended comparator schema and a missing mismatch count", () => {
    const fixture = makeFixture()
    const tiers = fixture.manifest.tiers as Record<string, Record<string, ArtifactRef>>
    const receipt = JSON.parse(readFileSync(join(fixture.root, tiers.production.reconstruction.path), "utf8"))
    const table = RECONSTRUCTION_TABLES[0]
    delete receipt.tables[table].mismatchCount
    receipt.tables[table].unvalidatedClaim = "clean"
    replaceArtifact(fixture, "production", "reconstruction", receipt)
    rewriteManifest(fixture)

    expect(() => verifyReleaseEvidence(fixture.options)).toThrow(/must contain exactly/)
  })

  it("rejects evidence artifacts above the bounded read limit before loading them", () => {
    const fixture = makeFixture()
    const tiers = fixture.manifest.tiers as Record<string, Record<string, ArtifactRef>>
    truncateSync(join(fixture.root, tiers.production.reconstruction.path), 64 * 1024 * 1024 + 1)

    expect(() => verifyReleaseEvidence(fixture.options)).toThrow(/exceeds the .* evidence limit/)
  })

  it("rejects a current cursor when an expected release migration is absent", () => {
    const fixture = makeFixture()
    const tiers = fixture.manifest.tiers as Record<string, Record<string, ArtifactRef>>
    const receipt = JSON.parse(readFileSync(join(fixture.root, tiers.staging.migrations.path), "utf8"))
    receipt.rows = []
    replaceArtifact(fixture, "staging", "migrations", receipt)
    rewriteManifest(fixture)

    expect(() => verifyReleaseEvidence(fixture.options)).toThrow(/pending, absent, or applied more than once/)
  })

  it("rejects migration history timestamps later than the receipt's own check", () => {
    const fixture = makeFixture()
    const tiers = fixture.manifest.tiers as Record<string, Record<string, ArtifactRef>>
    const receipt = JSON.parse(readFileSync(join(fixture.root, tiers.production.migrations.path), "utf8"))
    receipt.rows[0].finishedAt = "2026-09-14T11:01:00.000Z"
    replaceArtifact(fixture, "production", "migrations", receipt)
    rewriteManifest(fixture)

    expect(() => verifyReleaseEvidence(fixture.options)).toThrow(/timestamp after the receipt was checked/)
  })

  it("rejects evidence bytes changed after the externally pinned manifest was formed", () => {
    const fixture = makeFixture()
    const tiers = fixture.manifest.tiers as Record<string, Record<string, ArtifactRef>>
    writeFileSync(join(fixture.root, tiers.production.reconstruction.path), "{}\n")

    expect(() => verifyReleaseEvidence(fixture.options)).toThrow(/bytes do not match their pinned SHA-256/)
  })

  it("rejects a recent drill that restored a recovery generation outside the 26-hour RPO", () => {
    const fixture = makeFixture()
    const restore = fixture.manifest.restore as Record<string, Record<string, ArtifactRef>>
    const recoveryManifest = restore.production.recoveryManifest
    const recoveryInventory = restore.production.recoveryInventory
    const recovery = JSON.parse(readFileSync(join(fixture.root, recoveryManifest.path), "utf8"))
    recovery.takenAt = "2026-09-10T10:00:00.000Z"
    const recoveryRef = artifact(fixture.root, recoveryManifest.path, recovery)
    restore.production.recoveryManifest = recoveryRef

    const inventoryLines = readFileSync(join(fixture.root, recoveryInventory.path), "utf8")
      .trimEnd().split("\n")
    inventoryLines[0] = `${recoveryRef.sha256}  RECOVERY.json`
    const inventoryRef = artifact(fixture.root, recoveryInventory.path, `${inventoryLines.join("\n")}\n`)
    restore.production.recoveryInventory = inventoryRef
    const status = JSON.parse(readFileSync(join(fixture.root, restore.production.status.path), "utf8"))
    status.facts.recoveryGeneration = inventoryRef.sha256
    status.facts.recoveryManifestSha256 = recoveryRef.sha256
    restore.production.status = artifact(fixture.root, restore.production.status.path, status)
    rewriteManifest(fixture)

    expect(() => verifyReleaseEvidence(fixture.options)).toThrow(/exceeded the 26-hour backup RPO/)
  })

  it("rejects a full-key restore receipt older than the monthly 32-day ceiling", () => {
    const fixture = makeFixture()
    const restore = fixture.manifest.restore as Record<string, Record<string, ArtifactRef>>
    const status = JSON.parse(readFileSync(join(fixture.root, restore.production.status.path), "utf8"))
    status.at = "2026-08-12T11:00:00.000Z"
    restore.production.status = artifact(fixture.root, restore.production.status.path, status)
    rewriteManifest(fixture)

    expect(() => verifyReleaseEvidence(fixture.options)).toThrow(/full restore receipt\.at is stale/)
  })

  it("rejects a record archive head that cannot contain its realm's PostgreSQL prefix", () => {
    const fixture = makeFixture()
    const restore = fixture.manifest.restore as Record<string, Record<string, ArtifactRef>>
    const recoveryRef = restore.production.recoveryManifest
    const inventoryRef = restore.production.recoveryInventory
    const recovery = JSON.parse(readFileSync(join(fixture.root, recoveryRef.path), "utf8"))
    recovery.recordHead.seq = 0
    const nextRecoveryRef = artifact(fixture.root, recoveryRef.path, recovery)
    restore.production.recoveryManifest = nextRecoveryRef
    const lines = readFileSync(join(fixture.root, inventoryRef.path), "utf8").trimEnd().split("\n")
    lines[0] = `${nextRecoveryRef.sha256}  RECOVERY.json`
    const nextInventoryRef = artifact(fixture.root, inventoryRef.path, `${lines.join("\n")}\n`)
    restore.production.recoveryInventory = nextInventoryRef
    const status = JSON.parse(readFileSync(join(fixture.root, restore.production.status.path), "utf8"))
    status.facts.recoveryGeneration = nextInventoryRef.sha256
    status.facts.recoveryManifestSha256 = nextRecoveryRef.sha256
    restore.production.status = artifact(fixture.root, restore.production.status.path, status)
    rewriteManifest(fixture)

    expect(() => verifyReleaseEvidence(fixture.options)).toThrow(/not bound to its recovery generation cut/)
  })

  it("does not let production restore parity stand in for staging recovery", () => {
    const fixture = makeFixture()
    const restore = fixture.manifest.restore as Record<string, Record<string, ArtifactRef>>
    const prodParity = JSON.parse(readFileSync(join(fixture.root, restore.production.parity.path), "utf8"))
    restore.staging.parity = artifact(fixture.root, restore.staging.parity.path, prodParity)
    const status = JSON.parse(readFileSync(join(fixture.root, restore.staging.status.path), "utf8"))
    status.facts.projectionReceiptSha256 = restore.staging.parity.sha256
    status.facts.projectionParity.cursor = prodParity.cursor
    restore.staging.status = artifact(fixture.root, restore.staging.status.path, status)
    rewriteManifest(fixture)

    expect(() => verifyReleaseEvidence(fixture.options)).toThrow(/not a clean v1 receipt/)
  })

  it("rejects a clean-labelled staging parity receipt proved against the production bedrock", () => {
    const fixture = makeFixture()
    const restore = fixture.manifest.restore as Record<string, Record<string, ArtifactRef>>
    const parity = JSON.parse(readFileSync(join(fixture.root, restore.staging.parity.path), "utf8"))
    parity.replay.bedrockCommitment.manifestHash = hash(readFileSync(
      join(fixture.sourceRoot, "records", "systema-bedrock-provenance-v1.json"),
    ))
    restore.staging.parity = artifact(fixture.root, restore.staging.parity.path, parity)
    const status = JSON.parse(readFileSync(join(fixture.root, restore.staging.status.path), "utf8"))
    status.facts.projectionReceiptSha256 = restore.staging.parity.sha256
    restore.staging.status = artifact(fixture.root, restore.staging.status.path, status)
    rewriteManifest(fixture)

    expect(() => verifyReleaseEvidence(fixture.options)).toThrow(/not bound to the realm's release bedrock manifest/)
  })

  it("rejects cross-realm database substitution across otherwise realm-labelled receipts", () => {
    const fixture = makeFixture()
    rewriteRestoreBundle(fixture, "staging", ({ recovery, parity, recoveredParity }) => {
      recovery.postgresSnapshot.databaseInstance = PROD_DATABASE
      parity.sourceDatabaseInstance = PROD_DATABASE
      recoveredParity.sourceDatabaseInstance = PROD_DATABASE
    })

    expect(() => verifyReleaseEvidence(fixture.options)).toThrow(/same source database instance/)
  })
})
