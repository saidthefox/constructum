import {
  createHash,
  createPublicKey,
  verify as verifySignature,
  type KeyObject,
} from "node:crypto"
import {
  existsSync,
  lstatSync,
  readFileSync,
  readlinkSync,
  readdirSync,
  realpathSync,
} from "node:fs"
import { join, relative, resolve, sep } from "node:path"
import {
  validateRetainedStateBinding,
  type RetainedStateBinding,
} from "./retained-state"

export const REQUIRED_BASELINE_PRESERVES = [
  "pre-genesis-prose",
  "pre-genesis-audit-evidence",
  "snapshot-vote-prose",
  "authentication-and-custodial-control-plane",
] as const

export const REQUIRED_BASELINE_EXCLUDES = [
  "event-era-authoritative-projections",
  "projection-cursor-after-genesis",
] as const

interface GenesisBinding {
  seq: 0
  ts: string
  eventHash: string
  /** Byte hash of the exact retained genesis-state.json file. */
  stateFileSha256: string
  /** Canonical state hash carried inside the GENESIS event. */
  stateHash: string
}

interface BaselineContents {
  preserves: string[]
  excludes: string[]
}

/**
 * The legacy format is retained only so the known production evidence gap remains machine
 * readable. A v1 document can never authorize a reconstruction, even if it says `ready`: its
 * hashes are self-authored and do not establish who inspected the database at the claimed cut.
 */
export interface ReconstructionBaselineManifestV1 {
  schema: "systema.reconstruction-baseline.v1"
  environment: string
  status: "ready" | "gap"
  dumpSha256: string
  capturedAt: string
  genesis: GenesisBinding
  contents: BaselineContents
  gap?: {
    from: string
    to: string
    reason: string
    requiredArtifact: string
  }
}

export interface HashedFile {
  path: string
  sha256: string
}

export interface ReconstructionReleaseBinding {
  releaseId: string
  gitCommit: string
  gitTree: string
  packageLockSha256: string
  runtimeManifestSha256: string
}

export interface ReconstructionDatabaseBinding {
  prismaSchemaPath: "prisma/schema.prisma"
  prismaSchemaSha256: string
  migrationsPath: "prisma/migrations"
  migrationsTreeSha256: string
  migrationFiles: HashedFile[]
}

export interface ReconstructionReviewPolicy {
  scheme: "ed25519-detached-sha256-v1"
  threshold: number
  /** A review by the one human who keeps the kingdom, declared as such (keeper's decision 2026-10-06: there
   * is no second human reviewer, and a second key held by the same person, or by a model whose key the
   * operator holds, would only pretend to be one). Signed with the rest of the statement, so a single-keeper
   * review can never be read as a two-person review. It needs threshold 1 and an out-of-band acknowledgement. */
  singleKeeper?: true
}

export interface ReconstructionReviewAttestation {
  keyId: string
  signatureBase64: string
}

export interface ReconstructionReleaseEvidence {
  release: ReconstructionReleaseBinding
  database: ReconstructionDatabaseBinding
}

export interface ReconstructionBaselineManifestV2 {
  schema: "systema.reconstruction-baseline.v2"
  environment: string
  status: "ready"
  basis: {
    /** A gap supplement needs a separate, allowlisted importer and is intentionally unsupported. */
    kind: "exact-genesis-snapshot"
    databaseWritesStopped: true
    /** Writes stopped no later than genesis; capture may finish later while the database is frozen. */
    databaseWritesStoppedAt: string
    projectionCursor: "absent"
  }
  dump: {
    format: "postgresql-custom"
    sha256: string
  }
  capturedAt: string
  genesis: GenesisBinding
  contents: BaselineContents
  /** Signed digest and exhaustive schema inventory of the restored, pre-migration database. */
  retainedState: RetainedStateBinding
  release: ReconstructionReleaseBinding
  database: ReconstructionDatabaseBinding
  reviewPolicy: ReconstructionReviewPolicy
  /** Hash of canonical JSON for every field except statementSha256 and attestations. */
  statementSha256: string
  attestations: ReconstructionReviewAttestation[]
}

export type ReconstructionBaselineManifest =
  | ReconstructionBaselineManifestV1
  | ReconstructionBaselineManifestV2

export interface BaselineVerificationOptions {
  /** Root of the installed, content-addressed release that will execute reconstruction. */
  releaseRoot?: string
  /** Expected deployment realm; never trust the realm name solely from the evidence document. */
  expectedEnvironment?: string
  /** Out-of-band Ed25519 public keys. Keys embedded in the manifest are never trusted. */
  trustedReviewerKeyPaths?: string[]
  /** Out-of-band review policy. A manifest may not lower the operator-approved threshold. */
  requiredReviewerThreshold?: number
  /** Out-of-band acknowledgement that this realm's reconstruction evidence is reviewed by its one keeper. */
  singleKeeperReviewAcknowledged?: boolean
}

export interface BaselineVerdict {
  clean: boolean
  code: "BASELINE_READY" | "BASELINE_GAP" | "BASELINE_INVALID"
  errors: string[]
  gap?: ReconstructionBaselineManifestV1["gap"]
  evidence: {
    manifest: string
    dumpSha256?: string
    genesisStateSha256?: string
    genesisEventHash?: string
    statementSha256?: string
    releaseId?: string
    validReviewerKeyIds?: string[]
    /** "single-keeper" when the one keeper reviewed alone, declared and acknowledged; never implied. */
    reviewMode?: "independent" | "single-keeper"
  }
}

const sha256 = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex")
const isHex64 = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{64}$/.test(value)
const isHex40 = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{40}$/.test(value)
const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
const isCanonicalTimestamp = (value: unknown): value is string => {
  if (typeof value !== "string") return false
  const millis = Date.parse(value)
  return Number.isFinite(millis) && new Date(millis).toISOString() === value
}

function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable)
  if (isObject(value)) {
    return Object.keys(value).sort().reduce<Record<string, unknown>>((out, key) => {
      if (value[key] !== undefined) out[key] = stable(value[key])
      return out
    }, {})
  }
  return value
}

function exactStringSet(actual: unknown, required: readonly string[]): boolean {
  if (!Array.isArray(actual) || !actual.every(item => typeof item === "string")) return false
  return JSON.stringify([...actual].sort()) === JSON.stringify([...required].sort())
}

function isSafeRelativePath(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && !value.startsWith("/") &&
    !value.includes("\\") && !value.includes("\r") && !value.includes("\n") &&
    value.split("/").every(part => part !== "" && part !== "." && part !== "..")
}

/** The exact statement reviewers sign. Signature order and signature bytes are not self-signed. */
export function reconstructionEvidenceStatementSha256(
  manifest: Record<string, unknown>,
): string {
  const statement = { ...manifest }
  delete statement.statementSha256
  delete statement.attestations
  return sha256(JSON.stringify(stable(statement)))
}

export function reconstructionBaselineStatementSha256(manifest: ReconstructionBaselineManifestV2): string {
  return reconstructionEvidenceStatementSha256(manifest as unknown as Record<string, unknown>)
}

function pathInside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate)
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !rel.startsWith(sep))
}

function regularFile(path: string, label: string, errors: string[]): Buffer | undefined {
  try {
    if (!lstatSync(path).isFile()) {
      errors.push(`${label} is not a regular file`)
      return undefined
    }
    return readFileSync(path)
  } catch (error) {
    errors.push(`cannot read ${label}: ${error instanceof Error ? error.message : String(error)}`)
    return undefined
  }
}

function collectMigrationFiles(root: string, errors: string[]): HashedFile[] {
  const files: HashedFile[] = []
  const walk = (dir: string) => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch (error) {
      errors.push(`cannot read migrations directory: ${error instanceof Error ? error.message : String(error)}`)
      return
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const absolute = join(dir, entry.name)
      if (entry.isSymbolicLink()) {
        errors.push(`migrations tree contains a symbolic link: ${relative(root, absolute)}`)
      } else if (entry.isDirectory()) {
        walk(absolute)
      } else if (entry.isFile()) {
        const path = relative(root, absolute).split(sep).join("/")
        files.push({ path, sha256: sha256(readFileSync(absolute)) })
      } else {
        errors.push(`migrations tree contains a non-file entry: ${relative(root, absolute)}`)
      }
    }
  }
  walk(root)
  return files.sort((a, b) => a.path.localeCompare(b.path))
}

function collectReleaseTreePaths(root: string, relativeRoot: string, errors: string[]): string[] {
  const paths: string[] = []
  const start = join(root, relativeRoot)
  if (!existsSync(start)) {
    errors.push(`installed release is missing runtime path ${relativeRoot}`)
    return paths
  }
  const walk = (absolute: string) => {
    const stat = lstatSync(absolute)
    const path = relative(root, absolute).split(sep).join("/")
    if (stat.isSymbolicLink() || stat.isFile()) {
      paths.push(path)
      return
    }
    if (!stat.isDirectory()) {
      errors.push(`installed release runtime tree contains a non-file entry: ${path}`)
      return
    }
    for (const entry of readdirSync(absolute).sort()) walk(join(absolute, entry))
  }
  try {
    walk(start)
  } catch (error) {
    errors.push(`cannot inventory release runtime path ${relativeRoot}: ${error instanceof Error ? error.message : String(error)}`)
  }
  return paths.sort()
}

export function migrationsTreeSha256(files: readonly HashedFile[]): string {
  return sha256(files.map(file => `${file.path}\0${file.sha256}\n`).join(""))
}

interface ParsedChecksumManifest {
  entries: Map<string, { sha256: string; kind: "file" | "link" }>
  malformed: string[]
}

function parseChecksumManifest(bytes: Buffer, label: string): ParsedChecksumManifest {
  const entries = new Map<string, { sha256: string; kind: "file" | "link" }>()
  const malformed: string[] = []
  const text = bytes.toString("utf8")
  if (text.includes("\0")) return { entries, malformed: [`${label} contains NUL bytes`] }
  const lines = text.split("\n")
  for (const [index, line] of lines.entries()) {
    if (!line && index === lines.length - 1) continue
    const match = /^([0-9a-f]{64}) ([ *])([^\\\r\n]+)$/.exec(line)
    if (!match) {
      malformed.push(`${label} line ${index + 1} is malformed`)
      continue
    }
    const path = match[3]
    if (path.startsWith("/") || path.split("/").some(part => part === "" || part === "." || part === "..")) {
      malformed.push(`${label} line ${index + 1} has an unsafe path`)
    } else if (entries.has(path)) {
      malformed.push(`${label} names ${path} more than once`)
    } else {
      entries.set(path, { sha256: match[1], kind: match[2] === "*" ? "link" : "file" })
    }
  }
  return { entries, malformed }
}

function verifyManifestEntry(
  root: string,
  entries: Map<string, { sha256: string; kind: "file" | "link" }>,
  path: string,
  errors: string[],
  label: string,
): void {
  const expected = entries.get(path)
  if (!expected) {
    errors.push(`${label} does not bind ${path}`)
    return
  }
  const absolute = resolve(root, path)
  if (!pathInside(root, absolute)) {
    errors.push(`${label} path escapes release root: ${path}`)
    return
  }
  try {
    const stat = lstatSync(absolute)
    if ((expected.kind === "link") !== stat.isSymbolicLink()) {
      errors.push(`${label} entry type mismatch for ${path}`)
      return
    }
    const resolved = realpathSync(absolute)
    if (!pathInside(root, resolved)) {
      errors.push(`${label} symlink escapes release root: ${path}`)
      return
    }
    let actual: string
    if (stat.isSymbolicLink()) {
      const target = readlinkSync(absolute)
      if (target.startsWith("/") || /[\\\r\n]/.test(target)) {
        errors.push(`${label} symlink is not portable: ${path}`)
        return
      }
      actual = sha256(Buffer.concat([
        Buffer.from("systema.release.symlink.v1"), Buffer.from([0]), Buffer.from(target),
      ]))
    } else if (stat.isFile()) {
      actual = sha256(readFileSync(absolute))
    } else {
      errors.push(`${label} entry is not a regular file or symbolic link: ${path}`)
      return
    }
    if (actual !== expected.sha256) errors.push(`${label} hash mismatch for ${path}`)
  } catch (error) {
    errors.push(`cannot verify ${label} entry ${path}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

export function verifyReconstructionRelease(
  evidence: ReconstructionReleaseEvidence,
  releaseRootInput: string | undefined,
  errors: string[],
  label: "baseline" | "reference",
): string | undefined {
  if (!releaseRootInput) {
    errors.push(`v2 ${label} verification requires an installed sealed release root`)
    return undefined
  }
  let root: string
  try {
    root = realpathSync(releaseRootInput)
  } catch (error) {
    errors.push(`cannot resolve release root: ${error instanceof Error ? error.message : String(error)}`)
    return undefined
  }

  const idBytes = regularFile(join(root, ".release-id"), "release id", errors)
  const metadataBytes = regularFile(join(root, "RELEASE.json"), "release metadata", errors)
  const runtimeBytes = regularFile(join(root, "RELEASE.runtime.sha256"), "runtime checksum manifest", errors)
  const fullBytes = regularFile(join(root, "RELEASE.sha256"), "full release checksum manifest", errors)
  if (!idBytes || !metadataBytes || !runtimeBytes || !fullBytes) return undefined

  const releaseId = idBytes.toString("utf8")
  if (!/^[0-9a-f]{64}\n$/.test(releaseId)) errors.push("release id must be one lowercase SHA-256 line")
  const trimmedId = releaseId.trim()
  if (sha256(fullBytes) !== trimmedId) errors.push("release id does not address the installed full checksum manifest")
  if (trimmedId !== evidence.release.releaseId) errors.push(`installed release id does not match ${label} statement`)
  if (sha256(runtimeBytes) !== evidence.release.runtimeManifestSha256) {
    errors.push(`runtime checksum manifest does not match ${label} statement`)
  }

  let metadata: Record<string, unknown> | undefined
  try {
    const parsed: unknown = JSON.parse(metadataBytes.toString("utf8"))
    if (!isObject(parsed)) throw new Error("metadata is not an object")
    metadata = parsed
  } catch (error) {
    errors.push(`release metadata is invalid: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (metadata) {
    if (metadata.schema !== "systema.release.v2") errors.push("release metadata schema is unsupported")
    if (metadata.gitCommit !== evidence.release.gitCommit) errors.push(`release git commit does not match ${label} statement`)
    if (metadata.gitTree !== evidence.release.gitTree) errors.push(`release git tree does not match ${label} statement`)
    if (metadata.packageLockSha256 !== evidence.release.packageLockSha256) {
      errors.push(`release package-lock hash does not match ${label} statement`)
    }
  }

  const full = parseChecksumManifest(fullBytes, "full release checksum manifest")
  errors.push(...full.malformed)
  verifyManifestEntry(root, full.entries, "RELEASE.json", errors, "full release checksum manifest")
  verifyManifestEntry(root, full.entries, "RELEASE.runtime.sha256", errors, "full release checksum manifest")

  const runtime = parseChecksumManifest(runtimeBytes, "runtime checksum manifest")
  errors.push(...runtime.malformed)
  for (const path of runtime.entries.keys()) verifyManifestEntry(root, runtime.entries, path, errors, "runtime checksum manifest")
  const requiredRuntimePaths = [
    "package.json",
    "package-lock.json",
    "RELEASE.json",
    "prisma/schema.prisma",
    "node_modules/.bin/prisma",
    "node_modules/.bin/tsx",
    "src/projector/replay-cli.ts",
    "src/projector/reconstruction-baseline.ts",
    "src/projector/reconstruction-reference.ts",
    "src/projector/retained-state.ts",
    "tools/clean-reconstruction-test.sh",
    "tools/audit-retained-state.ts",
    "tools/verify-reconstruction-baseline.ts",
    "tools/verify-reconstruction-reference.ts",
  ]
  for (const tree of ["tools", "src", "rulesets", "prisma", "records", ".next/server", ".next/BUILD_ID"]) {
    requiredRuntimePaths.push(...collectReleaseTreePaths(root, tree, errors))
  }
  for (const required of new Set(requiredRuntimePaths)) {
    if (!runtime.entries.has(required)) errors.push(`runtime checksum manifest does not bind required input ${required}`)
  }

  const packageLock = regularFile(join(root, "package-lock.json"), "release package lock", errors)
  if (packageLock && sha256(packageLock) !== evidence.release.packageLockSha256) {
    errors.push(`installed package-lock does not match ${label} statement`)
  }

  const schemaPath = evidence.database.prismaSchemaPath
  if (schemaPath !== "prisma/schema.prisma") errors.push(`v2 ${label} must use the canonical Prisma schema path`)
  const schema = regularFile(join(root, "prisma", "schema.prisma"), "Prisma schema", errors)
  if (schema && sha256(schema) !== evidence.database.prismaSchemaSha256) {
    errors.push(`installed Prisma schema does not match ${label} statement`)
  }

  if (evidence.database.migrationsPath !== "prisma/migrations") {
    errors.push(`v2 ${label} must use the canonical migrations path`)
  }
  const migrationRoot = join(root, "prisma", "migrations")
  const actualFiles = collectMigrationFiles(migrationRoot, errors)
  if (!actualFiles.length) errors.push("installed migrations tree is empty")
  if (!actualFiles.some(file => file.path === "migration_lock.toml")) {
    errors.push("installed migrations tree has no migration_lock.toml")
  }
  if (JSON.stringify(actualFiles) !== JSON.stringify(evidence.database.migrationFiles)) {
    errors.push(`installed migration file inventory does not match ${label} statement`)
  }
  if (migrationsTreeSha256(actualFiles) !== evidence.database.migrationsTreeSha256) {
    errors.push(`installed migrations tree digest does not match ${label} statement`)
  }
  for (const file of actualFiles) {
    const runtimePath = `prisma/migrations/${file.path}`
    if (runtime.entries.get(runtimePath)?.sha256 !== file.sha256) {
      errors.push(`runtime checksum manifest does not bind migration ${file.path}`)
    }
  }
  if (runtime.entries.get("prisma/schema.prisma")?.sha256 !== evidence.database.prismaSchemaSha256) {
    errors.push("runtime checksum manifest does not bind the stated Prisma schema")
  }
  return trimmedId
}

export function loadTrustedReviewerKeys(paths: readonly string[], errors: string[]): Map<string, KeyObject> {
  const keys = new Map<string, KeyObject>()
  for (const path of paths) {
    try {
      const key = createPublicKey(readFileSync(path))
      if (key.type !== "public" || key.asymmetricKeyType !== "ed25519") {
        errors.push(`trusted reviewer key is not an Ed25519 public key: ${path}`)
        continue
      }
      const keyId = sha256(key.export({ type: "spki", format: "der" }))
      if (keys.has(keyId)) errors.push(`trusted reviewer key is duplicated: ${keyId}`)
      else keys.set(keyId, key)
    } catch (error) {
      errors.push(`cannot read trusted reviewer key ${path}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return keys
}

export function verifyReconstructionAttestations(
  label: "baseline" | "reference",
  statementSha256: string,
  statedStatementSha256: string,
  reviewPolicy: ReconstructionReviewPolicy,
  attestations: ReconstructionReviewAttestation[],
  trustedPaths: readonly string[],
  requiredThreshold: number | undefined,
  errors: string[],
  singleKeeperAcknowledged = false,
): { statementSha256: string; validReviewerKeyIds: string[]; reviewMode: "independent" | "single-keeper" } {
  if (statedStatementSha256 !== statementSha256) errors.push(`${label} statement digest is invalid`)
  if (reviewPolicy?.scheme !== "ed25519-detached-sha256-v1") {
    errors.push(`${label} review signature scheme is unsupported`)
  }
  // A single-keeper review must be declared in the signed statement AND acknowledged out of band. Either alone
  // is refused, so neither the evidence nor the operator can quietly lower the bar the other set.
  const singleKeeper = reviewPolicy?.singleKeeper === true
  if (reviewPolicy?.singleKeeper !== undefined && !singleKeeper) errors.push(`${label} review policy has a malformed singleKeeper field`)
  if (singleKeeper && !singleKeeperAcknowledged) {
    errors.push(`${label} declares a single-keeper review, which this verification did not acknowledge out of band`)
  }
  if (!singleKeeper && singleKeeperAcknowledged) {
    errors.push(`single-keeper review was acknowledged out of band, but the ${label} does not declare one`)
  }
  const reviewMode = singleKeeper && singleKeeperAcknowledged ? "single-keeper" : "independent"
  const floor = reviewMode === "single-keeper" ? 1 : 2
  const threshold = reviewPolicy?.threshold
  if (reviewMode === "single-keeper") {
    if (threshold !== 1) errors.push(`a single-keeper ${label} must state a threshold of exactly one reviewer`)
    if (requiredThreshold !== 1) errors.push(`single-keeper ${label} verification requires an out-of-band reviewer threshold of exactly one`)
  } else {
    if (!Number.isSafeInteger(threshold) || threshold < 2) {
      errors.push(`a ready ${label} must state a threshold of at least two reviewers`)
    }
    if (!Number.isSafeInteger(requiredThreshold) || (requiredThreshold ?? 0) < 2) {
      errors.push(`v2 ${label} verification requires an out-of-band reviewer threshold of at least two`)
    } else if (threshold !== requiredThreshold) {
      errors.push(`${label} review threshold ${threshold} does not match out-of-band threshold ${requiredThreshold}`)
    }
  }

  const trusted = loadTrustedReviewerKeys(trustedPaths, errors)
  if (reviewMode === "single-keeper") {
    if (trusted.size !== 1) errors.push("a single-keeper review takes exactly one out-of-band trusted reviewer key")
  } else if (trusted.size < floor) {
    errors.push("at least two distinct out-of-band trusted reviewer keys are required")
  }
  const seen = new Set<string>()
  const validReviewerKeyIds: string[] = []
  if (!Array.isArray(attestations)) {
    errors.push(`${label} attestations are missing`)
    return { statementSha256, validReviewerKeyIds, reviewMode }
  }
  for (const attestation of attestations) {
    if (!isObject(attestation) || !isHex64(attestation.keyId) || typeof attestation.signatureBase64 !== "string") {
      errors.push(`${label} contains a malformed reviewer attestation`)
      continue
    }
    if (seen.has(attestation.keyId)) {
      errors.push(`${label} repeats reviewer attestation ${attestation.keyId}`)
      continue
    }
    seen.add(attestation.keyId)
    const key = trusted.get(attestation.keyId)
    if (!key) {
      errors.push(`${label} reviewer is not trusted out of band: ${attestation.keyId}`)
      continue
    }
    if (!/^[A-Za-z0-9+/]{86}==$/.test(attestation.signatureBase64)) {
      errors.push(`${label} reviewer signature is not canonical Ed25519 base64: ${attestation.keyId}`)
      continue
    }
    const signature = Buffer.from(attestation.signatureBase64, "base64")
    if (signature.length !== 64 || signature.toString("base64") !== attestation.signatureBase64) {
      errors.push(`${label} reviewer signature has the wrong encoding: ${attestation.keyId}`)
      continue
    }
    if (!verifySignature(null, Buffer.from(statementSha256, "hex"), key, signature)) {
      errors.push(`${label} reviewer signature is invalid: ${attestation.keyId}`)
      continue
    }
    validReviewerKeyIds.push(attestation.keyId)
  }
  if (Number.isSafeInteger(threshold) && validReviewerKeyIds.length < threshold) {
    errors.push(`${label} has ${validReviewerKeyIds.length} valid trusted reviews; ${threshold} required`)
  }
  return { statementSha256, validReviewerKeyIds: validReviewerKeyIds.sort(), reviewMode }
}

function verifyBaselineAttestations(
  manifest: ReconstructionBaselineManifestV2,
  trustedPaths: readonly string[],
  requiredThreshold: number | undefined,
  errors: string[],
  singleKeeperAcknowledged = false,
): { statementSha256: string; validReviewerKeyIds: string[]; reviewMode: "independent" | "single-keeper" } {
  const statementSha256 = reconstructionBaselineStatementSha256(manifest)
  return verifyReconstructionAttestations(
    "baseline",
    statementSha256,
    manifest.statementSha256,
    manifest.reviewPolicy,
    manifest.attestations,
    trustedPaths,
    requiredThreshold,
    errors,
    singleKeeperAcknowledged,
  )
}

function validateCommon(manifest: ReconstructionBaselineManifest, errors: string[]): void {
  if (typeof manifest.environment !== "string" || !/^[a-z][a-z0-9-]{0,62}$/.test(manifest.environment)) {
    errors.push("manifest environment is invalid")
  }
  if (!manifest.genesis || manifest.genesis.seq !== 0) errors.push("baseline must bind canonical genesis seq 0")
  if (!isHex64(manifest.genesis?.eventHash)) errors.push("manifest genesis eventHash is invalid")
  if (!isHex64(manifest.genesis?.stateFileSha256)) errors.push("manifest genesis stateFileSha256 is invalid")
  if (!isHex64(manifest.genesis?.stateHash)) errors.push("manifest genesis stateHash is invalid")
  if (!exactStringSet(manifest.contents?.preserves, REQUIRED_BASELINE_PRESERVES)) {
    errors.push("baseline preserved-content declaration is incomplete or contains unknown claims")
  }
  if (!exactStringSet(manifest.contents?.excludes, REQUIRED_BASELINE_EXCLUDES)) {
    errors.push("baseline exclusion declaration is incomplete or contains unknown claims")
  }
}

/** Validate that a sealed baseline names exact dump bytes and exact public genesis evidence. */
export function verifyReconstructionBaseline(
  manifestPath: string,
  dumpPath: string,
  shadowDir: string,
  options: BaselineVerificationOptions = {},
): BaselineVerdict {
  const errors: string[] = []
  let manifest: ReconstructionBaselineManifest
  try {
    const parsed: unknown = JSON.parse(readFileSync(manifestPath, "utf8"))
    if (!isObject(parsed)) throw new Error("manifest is not an object")
    manifest = parsed as unknown as ReconstructionBaselineManifest
  } catch (error) {
    return {
      clean: false,
      code: "BASELINE_INVALID",
      errors: [`cannot read baseline manifest: ${error instanceof Error ? error.message : String(error)}`],
      evidence: { manifest: manifestPath },
    }
  }
  if (manifest.schema !== "systema.reconstruction-baseline.v1" && manifest.schema !== "systema.reconstruction-baseline.v2") {
    errors.push("unsupported baseline manifest schema")
  }
  validateCommon(manifest, errors)
  if (options.expectedEnvironment !== undefined && manifest.environment !== options.expectedEnvironment) {
    errors.push(`baseline environment ${manifest.environment} does not match expected environment ${options.expectedEnvironment}`)
  }

  const expectedDumpHash = manifest.schema === "systema.reconstruction-baseline.v2"
    ? manifest.dump?.sha256
    : manifest.dumpSha256
  if (!isHex64(expectedDumpHash)) errors.push("manifest dump SHA-256 is invalid")

  let dumpSha256: string | undefined
  let genesisStateSha256: string | undefined
  let genesisEventHash: string | undefined
  try {
    const dump = readFileSync(dumpPath)
    dumpSha256 = sha256(dump)
    if (dumpSha256 !== expectedDumpHash) errors.push("baseline dump hash does not match manifest")
    if (manifest.schema === "systema.reconstruction-baseline.v2") {
      if (manifest.dump?.format !== "postgresql-custom") errors.push("ready baseline must declare PostgreSQL custom archive format")
      if (dump.subarray(0, 5).toString("ascii") !== "PGDMP") errors.push("ready baseline is not a PostgreSQL custom archive")
    }
  } catch (error) {
    errors.push(`cannot read baseline dump: ${error instanceof Error ? error.message : String(error)}`)
  }
  try {
    const genesisBytes = readFileSync(join(shadowDir, "genesis-state.json"))
    genesisStateSha256 = sha256(genesisBytes)
    if (genesisStateSha256 !== manifest.genesis?.stateFileSha256) errors.push("genesis sidecar byte hash does not match manifest")
  } catch (error) {
    errors.push(`cannot read genesis sidecar: ${error instanceof Error ? error.message : String(error)}`)
  }
  try {
    const lines = readFileSync(join(shadowDir, "events.jsonl"), "utf8").split("\n").filter(line => line.trim())
    const genesis = JSON.parse(lines[0]) as { seq?: number; ts?: string; hash?: string; payload?: { stateHash?: string } }
    genesisEventHash = genesis.hash
    if (genesis.seq !== 0 || genesis.ts !== manifest.genesis?.ts || genesis.hash !== manifest.genesis?.eventHash) {
      errors.push("record genesis does not match baseline manifest")
    }
    if (genesis.payload?.stateHash !== manifest.genesis?.stateHash) {
      errors.push("GENESIS semantic stateHash does not match the manifest")
    }
  } catch (error) {
    errors.push(`cannot read record genesis: ${error instanceof Error ? error.message : String(error)}`)
  }

  const evidence: BaselineVerdict["evidence"] = {
    manifest: manifestPath,
    dumpSha256,
    genesisStateSha256,
    genesisEventHash,
  }

  if (manifest.schema === "systema.reconstruction-baseline.v1") {
    if (manifest.status === "ready") {
      errors.push("v1 ready baselines are retired because they contain no independent review evidence")
    } else if (!manifest.gap || !isCanonicalTimestamp(manifest.gap.from) ||
      !isCanonicalTimestamp(manifest.gap.to) ||
      typeof manifest.gap.reason !== "string" || !manifest.gap.reason.trim() ||
      typeof manifest.gap.requiredArtifact !== "string" || !manifest.gap.requiredArtifact.trim() ||
      Date.parse(manifest.gap.from) > Date.parse(manifest.gap.to)) {
      errors.push("v1 gap baseline needs a complete, chronological gap description")
    }
    if (errors.length) return { clean: false, code: "BASELINE_INVALID", errors, evidence }
    return {
      clean: false,
      code: "BASELINE_GAP",
      errors: ["no independently attested exact genesis/control-plane baseline is available"],
      gap: manifest.gap,
      evidence,
    }
  }

  if (manifest.status !== "ready") errors.push("v2 baseline status must be ready")
  if (manifest.basis?.kind !== "exact-genesis-snapshot") {
    errors.push("only an exact genesis snapshot is supported; an attested gap supplement needs a separate allowlisted importer")
  }
  if (manifest.basis?.databaseWritesStopped !== true) errors.push("exact snapshot must attest that database writes were stopped")
  if (!isCanonicalTimestamp(manifest.basis?.databaseWritesStoppedAt) ||
    (isCanonicalTimestamp(manifest.genesis?.ts) &&
      Date.parse(manifest.basis.databaseWritesStoppedAt) > Date.parse(manifest.genesis.ts))) {
    errors.push("exact snapshot must state a canonical database stop time no later than genesis")
  }
  if (manifest.basis?.projectionCursor !== "absent") errors.push("exact snapshot must attest that the projection cursor was absent")
  if (!isCanonicalTimestamp(manifest.capturedAt) || !isCanonicalTimestamp(manifest.genesis?.ts)) {
    errors.push("baseline capture/genesis timestamps are invalid")
  } else if (Date.parse(manifest.capturedAt) < Date.parse(manifest.genesis.ts)) {
    errors.push("an exact genesis snapshot cannot have been captured before canonical genesis")
  }
  if (!isHex64(manifest.release?.releaseId)) errors.push("baseline release id is invalid")
  if (!isHex40(manifest.release?.gitCommit)) errors.push("baseline release git commit is invalid")
  if (!isHex40(manifest.release?.gitTree)) errors.push("baseline release git tree is invalid")
  if (!isHex64(manifest.release?.packageLockSha256)) errors.push("baseline package-lock hash is invalid")
  if (!isHex64(manifest.release?.runtimeManifestSha256)) errors.push("baseline runtime-manifest hash is invalid")
  if (!isHex64(manifest.database?.prismaSchemaSha256)) errors.push("baseline Prisma schema hash is invalid")
  if (!isHex64(manifest.database?.migrationsTreeSha256)) errors.push("baseline migrations tree hash is invalid")
  errors.push(...validateRetainedStateBinding(manifest.retainedState).map(error => `baseline ${error}`))
  if (!Array.isArray(manifest.database?.migrationFiles) || manifest.database.migrationFiles.some(file =>
    !isObject(file) || !isSafeRelativePath(file.path) || !isHex64(file.sha256)
  )) {
    errors.push("baseline migration file inventory is invalid")
  } else {
    const paths = manifest.database.migrationFiles.map(file => file.path)
    if (new Set(paths).size !== paths.length || JSON.stringify(paths) !== JSON.stringify([...paths].sort())) {
      errors.push("baseline migration file inventory must be unique and sorted")
    }
    if (migrationsTreeSha256(manifest.database.migrationFiles) !== manifest.database.migrationsTreeSha256) {
      errors.push("baseline migration inventory does not produce its stated tree hash")
    }
  }

  const hasReleaseShape = isObject(manifest.release)
  const hasDatabaseShape = isObject(manifest.database)
  if (!hasReleaseShape) errors.push("baseline release binding is missing")
  if (!hasDatabaseShape) errors.push("baseline database-definition binding is missing")
  if (options.releaseRoot) {
    try {
      const releaseRoot = realpathSync(options.releaseRoot)
      const manifestReal = realpathSync(manifestPath)
      if (pathInside(releaseRoot, manifestReal)) {
        errors.push("v2 baseline statement must be external to the release it addresses (embedding its release id would be circular)")
      }
      for (const keyPath of options.trustedReviewerKeyPaths ?? []) {
        if (pathInside(releaseRoot, realpathSync(keyPath))) {
          errors.push(`trusted reviewer key must be configured out of band, not inside the release: ${keyPath}`)
        }
      }
    } catch (error) {
      errors.push(`cannot establish external evidence paths: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const releaseId = hasReleaseShape && hasDatabaseShape
    ? verifyReconstructionRelease(manifest, options.releaseRoot, errors, "baseline")
    : undefined
  const attestation = verifyBaselineAttestations(
    manifest,
    options.trustedReviewerKeyPaths ?? [],
    options.requiredReviewerThreshold,
    errors,
    options.singleKeeperReviewAcknowledged === true,
  )
  evidence.releaseId = releaseId
  evidence.statementSha256 = attestation.statementSha256
  evidence.validReviewerKeyIds = attestation.validReviewerKeyIds
  evidence.reviewMode = attestation.reviewMode

  return errors.length
    ? { clean: false, code: "BASELINE_INVALID", errors, evidence }
    : { clean: true, code: "BASELINE_READY", errors: [], evidence }
}
