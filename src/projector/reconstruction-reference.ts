import { createHash } from "node:crypto"
import { readFileSync, realpathSync } from "node:fs"
import { join, relative, sep } from "node:path"
import {
  migrationsTreeSha256,
  reconstructionEvidenceStatementSha256,
  verifyReconstructionAttestations,
  verifyReconstructionRelease,
  type ReconstructionDatabaseBinding,
  type ReconstructionReleaseBinding,
  type ReconstructionReviewAttestation,
  type ReconstructionReviewPolicy,
} from "./reconstruction-baseline"

/** Self-authored legacy evidence. It is readable for diagnosis but can never authorize parity. */
export interface ReconstructionReferenceManifestV1 {
  schema: "systema.reconstruction-reference.v1"
  environment: string
  dumpSha256: string
  capturedAt: string
  recordCut: { seq: number; eventHash: string }
}

export interface ReconstructionReferenceManifestV2 {
  schema: "systema.reconstruction-reference.v2"
  environment: string
  status: "ready"
  basis: {
    kind: "stopped-writes-projection"
    databaseWritesStopped: true
    databaseWritesStoppedAt: string
    projectionCursor: { name: "canonical"; seq: number; eventHash: string }
  }
  dump: { format: "postgresql-custom"; sha256: string }
  capturedAt: string
  record: {
    genesisEventHash: string
    cut: { seq: number; ts: string; eventHash: string }
  }
  release: ReconstructionReleaseBinding
  database: ReconstructionDatabaseBinding
  reviewPolicy: ReconstructionReviewPolicy
  statementSha256: string
  attestations: ReconstructionReviewAttestation[]
}

export type ReconstructionReferenceManifest =
  | ReconstructionReferenceManifestV1
  | ReconstructionReferenceManifestV2

export interface ReferenceVerificationOptions {
  expectedSeq?: number
  expectedEnvironment?: string
  releaseRoot?: string
  trustedReviewerKeyPaths?: string[]
  requiredReviewerThreshold?: number
  /** Out-of-band acknowledgement that this realm's reconstruction evidence is reviewed by its one keeper. */
  singleKeeperReviewAcknowledged?: boolean
}

export interface ReferenceVerdict {
  clean: boolean
  code: "REFERENCE_READY" | "REFERENCE_INVALID"
  errors: string[]
  evidence: {
    manifest: string
    dumpSha256?: string
    recordSeq?: number
    recordEventHash?: string
    statementSha256?: string
    releaseId?: string
    validReviewerKeyIds?: string[]
    /** "single-keeper" when the one keeper reviewed alone, declared and acknowledged; never implied. */
    reviewMode?: "independent" | "single-keeper"
  }
}

const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex")
const isHex64 = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{64}$/.test(value)
const isHex40 = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{40}$/.test(value)
const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
const isCanonicalTimestamp = (value: unknown): value is string => {
  if (typeof value !== "string") return false
  const millis = Date.parse(value)
  return Number.isFinite(millis) && new Date(millis).toISOString() === value
}
const pathInside = (root: string, candidate: string): boolean => {
  const rel = relative(root, candidate)
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !rel.startsWith(sep))
}
const isSafeRelativePath = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && !value.startsWith("/") && !value.includes("\\") &&
  !value.includes("\r") && !value.includes("\n") && value.split("/").every(part => part && part !== "." && part !== "..")

export function reconstructionReferenceStatementSha256(manifest: ReconstructionReferenceManifestV2): string {
  return reconstructionEvidenceStatementSha256(manifest as unknown as Record<string, unknown>)
}

function validateReleaseShape(manifest: ReconstructionReferenceManifestV2, errors: string[]): boolean {
  if (!isObject(manifest.release)) errors.push("reference release binding is missing")
  else {
    if (!isHex64(manifest.release.releaseId)) errors.push("reference release id is invalid")
    if (!isHex40(manifest.release.gitCommit)) errors.push("reference release git commit is invalid")
    if (!isHex40(manifest.release.gitTree)) errors.push("reference release git tree is invalid")
    if (!isHex64(manifest.release.packageLockSha256)) errors.push("reference package-lock hash is invalid")
    if (!isHex64(manifest.release.runtimeManifestSha256)) errors.push("reference runtime-manifest hash is invalid")
  }
  if (!isObject(manifest.database)) errors.push("reference database-definition binding is missing")
  else {
    if (manifest.database.prismaSchemaPath !== "prisma/schema.prisma") errors.push("reference Prisma schema path is invalid")
    if (!isHex64(manifest.database.prismaSchemaSha256)) errors.push("reference Prisma schema hash is invalid")
    if (manifest.database.migrationsPath !== "prisma/migrations") errors.push("reference migrations path is invalid")
    if (!isHex64(manifest.database.migrationsTreeSha256)) errors.push("reference migrations tree hash is invalid")
    if (!Array.isArray(manifest.database.migrationFiles) || manifest.database.migrationFiles.some(file =>
      !isObject(file) || !isSafeRelativePath(file.path) || !isHex64(file.sha256)
    )) {
      errors.push("reference migration file inventory is invalid")
    } else {
      const paths = manifest.database.migrationFiles.map(file => file.path)
      if (new Set(paths).size !== paths.length || JSON.stringify(paths) !== JSON.stringify([...paths].sort())) {
        errors.push("reference migration file inventory must be unique and sorted")
      }
      if (migrationsTreeSha256(manifest.database.migrationFiles) !== manifest.database.migrationsTreeSha256) {
        errors.push("reference migration inventory does not produce its stated tree hash")
      }
    }
  }
  return isObject(manifest.release) && isObject(manifest.database)
}

/** Bind a threshold-reviewed frozen projection dump to one exact record event and sealed release. */
export function verifyReconstructionReference(
  manifestPath: string,
  dumpPath: string,
  shadowDir: string,
  options: ReferenceVerificationOptions = {},
): ReferenceVerdict {
  const errors: string[] = []
  let manifest: ReconstructionReferenceManifest
  try {
    const parsed: unknown = JSON.parse(readFileSync(manifestPath, "utf8"))
    if (!isObject(parsed)) throw new Error("manifest is not an object")
    manifest = parsed as unknown as ReconstructionReferenceManifest
  } catch (error) {
    return {
      clean: false,
      code: "REFERENCE_INVALID",
      errors: [`cannot read reference manifest: ${error instanceof Error ? error.message : String(error)}`],
      evidence: { manifest: manifestPath },
    }
  }

  if (manifest.schema !== "systema.reconstruction-reference.v1" && manifest.schema !== "systema.reconstruction-reference.v2") {
    return {
      clean: false,
      code: "REFERENCE_INVALID",
      errors: ["unsupported reference manifest schema"],
      evidence: { manifest: manifestPath },
    }
  }
  if (typeof manifest.environment !== "string" || !/^[a-z][a-z0-9-]{0,62}$/.test(manifest.environment)) {
    errors.push("manifest environment is invalid")
  } else if (options.expectedEnvironment !== undefined && manifest.environment !== options.expectedEnvironment) {
    errors.push(`reference environment ${manifest.environment} does not match expected environment ${options.expectedEnvironment}`)
  }

  const expectedDumpHash = manifest.schema === "systema.reconstruction-reference.v2"
    ? manifest.dump?.sha256
    : manifest.dumpSha256
  if (!isHex64(expectedDumpHash)) errors.push("manifest dumpSha256 is not lowercase SHA-256")
  let dumpSha256: string | undefined
  try {
    const dump = readFileSync(dumpPath)
    dumpSha256 = sha256(dump)
    if (dumpSha256 !== expectedDumpHash) errors.push("reference dump hash does not match manifest")
    if (dump.subarray(0, 5).toString("ascii") !== "PGDMP") errors.push("reference is not a PostgreSQL custom archive")
  } catch (error) {
    errors.push(`cannot read reference dump: ${error instanceof Error ? error.message : String(error)}`)
  }

  if (manifest.schema === "systema.reconstruction-reference.v1") {
    errors.push("v1 reference manifests are retired because they contain no independent review evidence")
    return { clean: false, code: "REFERENCE_INVALID", errors, evidence: { manifest: manifestPath, dumpSha256 } }
  }

  const record = isObject(manifest.record) ? manifest.record : undefined
  const cut = record && isObject(record.cut) ? record.cut : undefined
  if (!record || !cut) errors.push("reference record binding is missing")
  if (manifest.status !== "ready") errors.push("v2 reference status must be ready")
  if (manifest.basis?.kind !== "stopped-writes-projection") errors.push("reference basis is unsupported")
  if (manifest.basis?.databaseWritesStopped !== true) errors.push("reference must attest that database writes were stopped")
  if (manifest.basis?.projectionCursor?.name !== "canonical") errors.push("reference must bind the canonical projection cursor")
  if (manifest.dump?.format !== "postgresql-custom") errors.push("ready reference must declare PostgreSQL custom archive format")
  if (!isCanonicalTimestamp(manifest.capturedAt) || !isCanonicalTimestamp(manifest.basis?.databaseWritesStoppedAt) ||
    !isCanonicalTimestamp(cut?.ts)) {
    errors.push("reference cut, stop, and capture timestamps must be canonical")
  } else if (Date.parse(cut.ts as string) > Date.parse(manifest.basis.databaseWritesStoppedAt) ||
    Date.parse(manifest.basis.databaseWritesStoppedAt) > Date.parse(manifest.capturedAt)) {
    errors.push("reference timestamps must satisfy record cut <= stopped writes <= capture")
  }
  if (!isHex64(record?.genesisEventHash)) errors.push("reference genesis event hash is invalid")
  if (!Number.isSafeInteger(cut?.seq) || (cut?.seq as number) < 0) {
    errors.push("manifest record cut is not a non-negative safe integer")
  }
  if (!isHex64(cut?.eventHash)) errors.push("manifest record cut event hash is invalid")
  if (manifest.basis?.projectionCursor?.seq !== cut?.seq ||
    manifest.basis?.projectionCursor?.eventHash !== cut?.eventHash) {
    errors.push("reference cursor binding does not match its record cut")
  }
  if (options.expectedSeq !== undefined && cut?.seq !== options.expectedSeq) {
    errors.push(`requested cut ${options.expectedSeq} does not match sealed reference cut ${cut?.seq}`)
  }

  let recordSeq: number | undefined
  let recordEventHash: string | undefined
  try {
    const lines = readFileSync(join(shadowDir, "events.jsonl"), "utf8").split("\n").filter(line => line.trim())
    const events = lines.map(line => JSON.parse(line) as { seq?: number; ts?: string; hash?: string })
    const genesis = events[0]
    if (genesis?.seq !== 0 || genesis.hash !== record?.genesisEventHash) {
      errors.push("record genesis does not match reference statement")
    }
    const matches = cut ? events.filter(event => event.seq === cut.seq) : []
    if (matches.length !== 1) errors.push(`sealed reference cut ${cut?.seq} is absent or duplicated in the record`)
    else {
      recordSeq = matches[0].seq
      recordEventHash = matches[0].hash
      if (matches[0].hash !== cut?.eventHash || matches[0].ts !== cut?.ts) {
        errors.push("record event does not match sealed reference cut")
      }
    }
  } catch (error) {
    errors.push(`cannot read reference cut from record: ${error instanceof Error ? error.message : String(error)}`)
  }

  const hasReleaseShape = validateReleaseShape(manifest, errors)
  if (options.releaseRoot) {
    try {
      const releaseRoot = realpathSync(options.releaseRoot)
      if (pathInside(releaseRoot, realpathSync(manifestPath))) {
        errors.push("v2 reference statement must be external to the release it addresses")
      }
      for (const keyPath of options.trustedReviewerKeyPaths ?? []) {
        if (pathInside(releaseRoot, realpathSync(keyPath))) {
          errors.push(`trusted reviewer key must be configured out of band, not inside the release: ${keyPath}`)
        }
      }
    } catch (error) {
      errors.push(`cannot establish external reference paths: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const releaseId = hasReleaseShape
    ? verifyReconstructionRelease(manifest, options.releaseRoot, errors, "reference")
    : undefined
  const statementSha256 = reconstructionReferenceStatementSha256(manifest)
  const reviews = verifyReconstructionAttestations(
    "reference", statementSha256, manifest.statementSha256, manifest.reviewPolicy, manifest.attestations,
    options.trustedReviewerKeyPaths ?? [], options.requiredReviewerThreshold, errors,
    options.singleKeeperReviewAcknowledged === true,
  )
  const evidence: ReferenceVerdict["evidence"] = {
    manifest: manifestPath,
    dumpSha256,
    recordSeq,
    recordEventHash,
    statementSha256: reviews.statementSha256,
    releaseId,
    validReviewerKeyIds: reviews.validReviewerKeyIds,
    reviewMode: reviews.reviewMode,
  }
  return errors.length
    ? { clean: false, code: "REFERENCE_INVALID", errors, evidence }
    : { clean: true, code: "REFERENCE_READY", errors: [], evidence }
}
