import { createHash } from "node:crypto"
import {
  closeSync,
  constants,
  createReadStream,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  writeSync,
} from "node:fs"
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { Prisma, PrismaClient } from "@prisma/client"
import type { AnyEventEnvelope } from "../src/core/types"
import { canonical } from "../src/core/canonical"
import {
  expectedVoteRevision,
  planVoteRevisionRepair,
  type ExpectedVoteRevision,
  type UnrevisedCast,
  type VoteRevisionRepairOptions,
  type StoredVoteRevision,
  type VoteOwner,
  type VoteRevisionRepairPlan,
} from "../src/projector/revision-audit"
import {
  assertBackupReceiptForCut,
  assertExactRecordCut,
  assertVoteRevisionRepairApplicable,
  assertVoteRevisionRepairEvidence,
  assertVoteRevisionRepairPostcondition,
  assertVoteRevisionRestoreVerificationReceipt,
  attestedBaselineRevisionIds,
  buildVoteRevisionRepairBinding,
  createVoteRevisionRepairEvidence,
  createVoteRevisionRestoreVerificationReceipt,
  deriveKeeperAttestedDumpBaseline,
  KEEPER_ATTESTED_DUMP_ATTESTATION,
  proveCanonicalStandingVotes,
  repairSha256,
  serializeStoredCurrentVote,
  serializeStoredVoteRevision,
  voteRevisionAuthoritativeScopeDigest,
  type PostgresBackupReceiptV1,
  type RawVoteRevisionRow,
  type StoredCurrentVote,
  type VoteRevisionRepairBinding,
  type VoteRevisionRepairEvidence,
  type VoteRevisionRestoreVerificationReceipt,
} from "../src/projector/revision-repair"
import { projectionStakeFromMilli, VoteRevisionHistory } from "../src/projector/vote-revisions"
import {
  CanonicalJudgmentProjection,
  type CanonicalJudgmentPosition,
} from "../src/projector/judgment-projection"
import { auditReconstructionBaselineDatabase } from "../src/projector/reconstruction-database"
import {
  verifyReconstructionBaseline,
  type ReconstructionBaselineManifestV2,
} from "../src/projector/reconstruction-baseline"
import { auditRetainedState } from "../src/projector/retained-state"
import { loadFpMap, loadSnapshotVoteReasons } from "../src/projector/projector"
import { stateFromJson } from "../src/record/codec"
import { acquireWriterLease } from "../src/record/lease"
import { replayMixedRecord } from "../src/verifier/mixed-record"
import { applicationReleaseId } from "../src/lib/applicationRelease"
import { databaseInstanceId } from "../src/lib/databaseInstance"
import type { TransitionCompatibility } from "../src/verifier/transition-compatibility"

type Options = {
  apply: boolean
  databaseUrlFile: string
  restoredDatabaseUrlFile?: string
  baselineDatabaseUrlFile?: string
  baselineManifest?: string
  baselineDump?: string
  attestedDumpDatabaseUrlFile?: string
  attestedDump?: string
  attestedDumpSha256?: string
  attestedDumpCutSeq?: number
  releaseRoot: string
  releaseId: string
  expectedEnvironment?: string
  reviewThreshold?: number
  trustedReviewerKeys: string[]
  expectedDatabase: string
  expectedDatabaseInstance: string
  expectedRestoredDatabase?: string
  expectedRestoredDatabaseInstance?: string
  shadowDir: string
  rulesetRoot: string
  maxSeq: number
  expectedHeadHash: string
  backupReceipt: string
  backupArtifact: string
  evidenceIn?: string
  evidenceOut?: string
  restoreReceiptIn?: string
  restoreReceiptOut?: string
  allowedBaselineRows: string[]
  allowedBaselineCurrentVoteRows: string[]
  /** Keeper decision 2026-09-15: remove event-era legacy revision rows the record never backs. */
  deleteUnbackedLegacyRevisions: boolean
}

type DbSnapshot = {
  database: string
  databaseInstance: string
  cursor: { seq: number; eventHash: string }
  schemaFingerprint: string
  ownerByFingerprint: Map<string, VoteOwner>
  rawRevisionRows: RawVoteRevisionRow[]
  storedRevisionRows: StoredVoteRevision[]
  unmappableRows: Array<{ id: string; reason: string }>
  currentVotes: StoredCurrentVote[]
}

type RestoreGate = {
  mode: "create"
  restored: DbSnapshot
} | {
  mode: "consume"
  receipt: VoteRevisionRestoreVerificationReceipt
  receiptSha256: string
}

const valueFlags = new Set([
  "--database-url-file",
  "--restored-database-url-file",
  "--baseline-database-url-file",
  "--baseline-manifest",
  "--baseline-dump",
  "--attested-dump-database-url-file",
  "--attested-dump",
  "--attested-dump-sha256",
  "--attested-dump-cut-seq",
  "--release-root",
  "--release-id",
  "--environment",
  "--review-threshold",
  "--trusted-reviewer-key",
  "--expect-database-name",
  "--expect-database-instance",
  "--expect-restored-database-name",
  "--expect-restored-database-instance",
  "--shadow-dir",
  "--ruleset-root",
  "--max-seq",
  "--expect-head-hash",
  "--backup-receipt",
  "--backup-artifact",
  "--evidence-in",
  "--evidence-out",
  "--restore-receipt-in",
  "--restore-receipt-out",
  "--allow-baseline-row",
  "--allow-baseline-current-vote-row",
])
const booleanFlags = new Set(["--apply", "--acknowledge-stopped-writes", "--delete-unbacked-legacy-revisions"])

export function parseVoteRevisionRepairOptions(argv: string[]): Options {
  const values = new Map<string, string>()
  const repeated = new Map<string, string[]>()
  const booleans = new Set<string>()
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]
    if (valueFlags.has(token)) {
      const value = argv[++index]
      if (!value || value.startsWith("--")) throw new Error(`${token} requires a value`)
      if (token === "--allow-baseline-row" || token === "--allow-baseline-current-vote-row" ||
          token === "--trusted-reviewer-key") {
        repeated.set(token, [...(repeated.get(token) ?? []), value])
      } else {
        if (values.has(token)) throw new Error(`duplicate ${token}`)
        values.set(token, value)
      }
    } else if (booleanFlags.has(token)) {
      if (booleans.has(token)) throw new Error(`duplicate ${token}`)
      booleans.add(token)
    } else {
      throw new Error(`unknown argument ${token}`)
    }
  }
  const required = (name: string): string => {
    const value = values.get(name)
    if (!value) throw new Error(`${name} is required`)
    return value
  }
  const maxSeqText = required("--max-seq")
  if (!/^(?:0|[1-9][0-9]*)$/.test(maxSeqText) || !Number.isSafeInteger(Number(maxSeqText))) {
    throw new Error("--max-seq must be a canonical non-negative safe integer")
  }
  const expectedHeadHash = required("--expect-head-hash")
  if (!/^[0-9a-f]{64}$/.test(expectedHeadHash)) throw new Error("--expect-head-hash must be lowercase SHA-256")
  const expectedDatabase = required("--expect-database-name")
  if (!/^[A-Za-z_][A-Za-z0-9_-]{0,62}$/.test(expectedDatabase)) {
    throw new Error("--expect-database-name is invalid")
  }
  const expectedDatabaseInstance = required("--expect-database-instance")
  if (!/^[0-9a-f]{64}$/.test(expectedDatabaseInstance)) {
    throw new Error("--expect-database-instance must be lowercase SHA-256")
  }
  const releaseId = required("--release-id")
  if (!/^[0-9a-f]{64}$/.test(releaseId)) throw new Error("--release-id must be lowercase SHA-256")
  const apply = booleans.has("--apply")
  if (apply && !booleans.has("--acknowledge-stopped-writes")) {
    throw new Error("--apply requires --acknowledge-stopped-writes")
  }
  if (apply && (!values.has("--evidence-in") || values.has("--evidence-out"))) {
    throw new Error("--apply requires --evidence-in and forbids --evidence-out")
  }
  if (!apply && (!values.has("--evidence-out") || values.has("--evidence-in"))) {
    throw new Error("dry-run requires --evidence-out and forbids --evidence-in")
  }
  const restoreDryFlags = [
    "--restored-database-url-file", "--expect-restored-database-name",
    "--expect-restored-database-instance", "--restore-receipt-out",
  ]
  if (apply) {
    if (!values.has("--restore-receipt-in") || restoreDryFlags.some(name => values.has(name))) {
      throw new Error("--apply requires --restore-receipt-in and forbids disposable-restore dry-run options")
    }
  } else if (values.has("--restore-receipt-in") || restoreDryFlags.some(name => !values.has(name))) {
    throw new Error("dry-run requires the disposable restored database and --restore-receipt-out")
  }
  const allowedBaselineRows = [...new Set(repeated.get("--allow-baseline-row") ?? [])].sort()
  const allowedBaselineCurrentVoteRows = [
    ...new Set(repeated.get("--allow-baseline-current-vote-row") ?? []),
  ].sort()
  for (const id of allowedBaselineRows) {
    if (!id || /[\r\n]/.test(id)) throw new Error("--allow-baseline-row contains an invalid row id")
  }
  for (const id of allowedBaselineCurrentVoteRows) {
    if (!id || /[\r\n]/.test(id)) throw new Error("--allow-baseline-current-vote-row contains an invalid row id")
  }
  const baselineDatabaseUrlFile = values.get("--baseline-database-url-file")
  const baselineCompanions = ["--baseline-manifest", "--baseline-dump", "--environment", "--review-threshold"]
  if (baselineDatabaseUrlFile && baselineCompanions.some(name => !values.has(name))) {
    throw new Error("exact-genesis hydration requires manifest, dump, sealed release, environment, and review threshold")
  }
  if (!baselineDatabaseUrlFile && (baselineCompanions.some(name => values.has(name)) ||
      (repeated.get("--trusted-reviewer-key")?.length ?? 0) > 0)) {
    throw new Error("exact-genesis evidence options require --baseline-database-url-file")
  }
  const attestedDumpFlags = [
    "--attested-dump-database-url-file", "--attested-dump", "--attested-dump-sha256", "--attested-dump-cut-seq",
  ]
  const attestedDump = attestedDumpFlags.some(name => values.has(name))
  if (attestedDump && attestedDumpFlags.some(name => !values.has(name))) {
    throw new Error("the keeper-attested dump baseline requires its database URL file, dump, pinned SHA-256, and record cut")
  }
  if (attestedDump && baselineDatabaseUrlFile) {
    throw new Error("choose either exact-genesis hydration or the keeper-attested dump baseline, not both")
  }
  let attestedDumpCutSeq: number | undefined
  if (attestedDump) {
    if (!/^[0-9a-f]{64}$/.test(values.get("--attested-dump-sha256")!)) {
      throw new Error("--attested-dump-sha256 must be lowercase SHA-256")
    }
    const cutText = values.get("--attested-dump-cut-seq")!
    if (!/^(?:0|[1-9][0-9]*)$/.test(cutText) || Number(cutText) >= Number(maxSeqText)) {
      throw new Error("--attested-dump-cut-seq must be a canonical record seq before the repair cut")
    }
    attestedDumpCutSeq = Number(cutText)
  }
  let reviewThreshold: number | undefined
  if (baselineDatabaseUrlFile) {
    const text = values.get("--review-threshold")!
    if (!/^[2-9][0-9]*$/.test(text) || !Number.isSafeInteger(Number(text))) {
      throw new Error("--review-threshold must be a canonical integer of at least two")
    }
    reviewThreshold = Number(text)
    const trustedCount = new Set(repeated.get("--trusted-reviewer-key") ?? []).size
    if (trustedCount < reviewThreshold) {
      throw new Error("exact-genesis hydration requires at least the threshold number of trusted reviewer keys")
    }
    if (!/^[a-z][a-z0-9-]{0,62}$/.test(values.get("--environment")!)) {
      throw new Error("--environment is invalid")
    }
  }
  const expectedRestoredDatabase = values.get("--expect-restored-database-name")
  const expectedRestoredDatabaseInstance = values.get("--expect-restored-database-instance")
  if (expectedRestoredDatabase && !/^[A-Za-z_][A-Za-z0-9_-]{0,62}$/.test(expectedRestoredDatabase)) {
    throw new Error("--expect-restored-database-name is invalid")
  }
  if (expectedRestoredDatabaseInstance && !/^[0-9a-f]{64}$/.test(expectedRestoredDatabaseInstance)) {
    throw new Error("--expect-restored-database-instance must be lowercase SHA-256")
  }
  if (expectedRestoredDatabase === expectedDatabase) {
    throw new Error("disposable restore database name must differ from the repair target")
  }
  return {
    apply,
    databaseUrlFile: required("--database-url-file"),
    ...(values.get("--restored-database-url-file")
      ? { restoredDatabaseUrlFile: values.get("--restored-database-url-file")! }
      : {}),
    ...(baselineDatabaseUrlFile
      ? {
          baselineDatabaseUrlFile,
          baselineManifest: values.get("--baseline-manifest")!,
          baselineDump: values.get("--baseline-dump")!,
          expectedEnvironment: values.get("--environment")!,
          reviewThreshold: reviewThreshold!,
        }
      : {}),
    ...(attestedDump
      ? {
          attestedDumpDatabaseUrlFile: values.get("--attested-dump-database-url-file")!,
          attestedDump: values.get("--attested-dump")!,
          attestedDumpSha256: values.get("--attested-dump-sha256")!,
          attestedDumpCutSeq: attestedDumpCutSeq!,
        }
      : {}),
    releaseRoot: required("--release-root"),
    releaseId,
    expectedDatabase,
    expectedDatabaseInstance,
    ...(expectedRestoredDatabase ? { expectedRestoredDatabase } : {}),
    ...(expectedRestoredDatabaseInstance ? { expectedRestoredDatabaseInstance } : {}),
    shadowDir: required("--shadow-dir"),
    rulesetRoot: values.get("--ruleset-root") ?? resolve(__dirname, "..", "rulesets"),
    maxSeq: Number(maxSeqText),
    expectedHeadHash,
    backupReceipt: required("--backup-receipt"),
    backupArtifact: required("--backup-artifact"),
    ...(values.get("--evidence-in") ? { evidenceIn: values.get("--evidence-in")! } : {}),
    ...(values.get("--evidence-out") ? { evidenceOut: values.get("--evidence-out")! } : {}),
    ...(values.get("--restore-receipt-in") ? { restoreReceiptIn: values.get("--restore-receipt-in")! } : {}),
    ...(values.get("--restore-receipt-out") ? { restoreReceiptOut: values.get("--restore-receipt-out")! } : {}),
    allowedBaselineRows,
    allowedBaselineCurrentVoteRows,
    deleteUnbackedLegacyRevisions: booleans.has("--delete-unbacked-legacy-revisions"),
    trustedReviewerKeys: [...new Set(repeated.get("--trusted-reviewer-key") ?? [])].sort(),
  }
}

function readPinnedRegularFile(path: string, label: string, privateMode = false): Buffer {
  const named = lstatSync(path)
  if (!named.isFile() || named.isSymbolicLink()) throw new Error(`${label} must be a regular non-symlink file`)
  if (privateMode && (named.mode & 0o077) !== 0) throw new Error(`${label} must have mode 0400 or 0600`)
  const descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const before = fstatSync(descriptor)
    if (!before.isFile() || before.dev !== named.dev || before.ino !== named.ino) {
      throw new Error(`${label} changed while it was opened`)
    }
    const bytes = readFileSync(descriptor)
    const after = fstatSync(descriptor)
    if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size ||
        before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) {
      throw new Error(`${label} changed while it was read`)
    }
    return bytes
  } finally {
    closeSync(descriptor)
  }
}

function readPrivateDatabaseUrl(path: string, label: string): string {
  const value = readPinnedRegularFile(path, label, true).toString("utf8").trim()
  if (!value || /[\r\n]/.test(value)) throw new Error(`${label} is empty or ambiguous`)
  let parsed: URL
  try { parsed = new URL(value) } catch { throw new Error(`${label} is not a URL`) }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new Error(`${label} must contain a PostgreSQL URL`)
  }
  return value
}

async function hashPinnedPostgresCustomDump(path: string): Promise<string> {
  const named = lstatSync(path)
  if (!named.isFile() || named.isSymbolicLink()) {
    throw new Error("PostgreSQL backup artifact must be a regular non-symlink file")
  }
  const descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const before = fstatSync(descriptor)
    const magic = Buffer.alloc(5)
    if (!before.isFile() || before.dev !== named.dev || before.ino !== named.ino || before.size <= 1024 ||
        readSync(descriptor, magic, 0, magic.length, 0) !== magic.length || magic.toString("ascii") !== "PGDMP") {
      throw new Error("PostgreSQL backup artifact is not a non-empty custom-format archive")
    }
    const hash = createHash("sha256")
    const stream = createReadStream(path, { fd: descriptor, autoClose: false, start: 0 })
    for await (const chunk of stream) hash.update(chunk as Buffer)
    const after = fstatSync(descriptor)
    if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size ||
        before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) {
      throw new Error("PostgreSQL backup artifact changed while it was validated")
    }
    return hash.digest("hex")
  } finally {
    closeSync(descriptor)
  }
}

export function assertPostgresCustomDump(path: string): void {
  const descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const stat = fstatSync(descriptor)
    const magic = Buffer.alloc(5)
    if (!stat.isFile() || stat.size <= 1024 || readSync(descriptor, magic, 0, magic.length, 0) !== magic.length ||
        magic.toString("ascii") !== "PGDMP") {
      throw new Error("PostgreSQL backup artifact is not a non-empty custom-format archive")
    }
  } finally {
    closeSync(descriptor)
  }
}

function parseJson<T>(bytes: Buffer, label: string): T {
  try { return JSON.parse(bytes.toString("utf8")) as T } catch { throw new Error(`${label} is invalid JSON`) }
}

function writePrivateJson(path: string, value: unknown, label: string): void {
  if (!isAbsolute(path)) throw new Error(`${label} must be an absolute path`)
  const parent = dirname(path)
  const namedParent = lstatSync(parent)
  if (!namedParent.isDirectory() || namedParent.isSymbolicLink() || realpathSync(parent) !== parent) {
    throw new Error(`${label} parent must be a canonical, existing, non-symlink directory`)
  }
  const descriptor = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
  try {
    const bytes = privateJsonBytes(value)
    let offset = 0
    while (offset < bytes.length) offset += writeSync(descriptor, bytes, offset)
    fsyncSync(descriptor)
  } finally {
    closeSync(descriptor)
  }
  const parentDescriptor = openSync(parent, constants.O_RDONLY | constants.O_DIRECTORY)
  try { fsyncSync(parentDescriptor) } finally { closeSync(parentDescriptor) }
}

function writePrivateEvidence(path: string, evidence: VoteRevisionRepairEvidence): void {
  writePrivateJson(path, evidence, "--evidence-out")
}

function loadCanonicalRecord(shadowDir: string, maxSeq: number, expectedHash: string) {
  const named = lstatSync(shadowDir)
  if (!named.isDirectory() || named.isSymbolicLink()) throw new Error("--shadow-dir must be a non-symlink directory")
  const root = realpathSync(shadowDir)
  const eventsPath = join(root, "events.jsonl")
  const genesisPath = join(root, "genesis-state.json")
  const eventsBytes = readPinnedRegularFile(eventsPath, "canonical event record")
  if (!eventsBytes.length || eventsBytes.at(-1) !== 0x0a) throw new Error("canonical event record is empty or has a torn tail")
  const lines = eventsBytes.toString("utf8").slice(0, -1).split("\n")
  const events = lines.map((line, index) => {
    try { return JSON.parse(line) as AnyEventEnvelope } catch {
      throw new Error(`canonical event record line ${index + 1} is invalid JSON`)
    }
  })
  assertExactRecordCut(events, maxSeq, expectedHash)
  const genesisBytes = readPinnedRegularFile(genesisPath, "canonical genesis sidecar")
  return {
    root,
    eventsPath,
    genesisPath,
    events,
    snapshot: stateFromJson(genesisBytes.toString("utf8")),
    eventsSha256: repairSha256(eventsBytes),
    genesisStateSha256: repairSha256(genesisBytes),
  }
}

function assertRecordUnchanged(record: ReturnType<typeof loadCanonicalRecord>, options: Options): void {
  const current = loadCanonicalRecord(record.root, options.maxSeq, options.expectedHeadHash)
  if (current.eventsSha256 !== record.eventsSha256 || current.genesisStateSha256 !== record.genesisStateSha256) {
    throw new Error("canonical record bytes changed during the stopped-door repair")
  }
}

async function inspectRevisionSchema(tx: Prisma.TransactionClient): Promise<string> {
  const rows = await tx.$queryRawUnsafe<Array<{
    dataType: string
    nullable: string
    positiveDefinition: string | null
    uniqueColumns: string | null
    migrationApplied: boolean
  }>>(`
    SELECT c.data_type AS "dataType",
           c.is_nullable AS "nullable",
           (
             SELECT pg_catalog.pg_get_constraintdef(k.oid)
               FROM pg_catalog.pg_constraint k
               JOIN pg_catalog.pg_class t ON t.oid = k.conrelid
               JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
              WHERE n.nspname = 'public' AND t.relname = 'judge_vote_revision'
                AND k.conname = 'judge_vote_revision_event_seq_positive'
                AND k.contype = 'c' AND k.convalidated
           ) AS "positiveDefinition",
           (
             SELECT string_agg(a.attname, ',' ORDER BY keys.ordinality)
               FROM pg_catalog.pg_index i
               JOIN pg_catalog.pg_class x ON x.oid = i.indexrelid
               JOIN pg_catalog.pg_class t ON t.oid = i.indrelid
               JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
               CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS keys(attnum, ordinality)
               JOIN pg_catalog.pg_attribute a ON a.attrelid = t.oid AND a.attnum = keys.attnum
              WHERE n.nspname = 'public' AND t.relname = 'judge_vote_revision'
                AND x.relname = 'judge_vote_revision_event_seq_key'
                AND i.indisunique AND i.indisvalid AND i.indisready
                AND i.indpred IS NULL AND i.indexprs IS NULL
                AND i.indnkeyatts = 1 AND i.indnatts = 1
           ) AS "uniqueColumns",
           EXISTS (
             SELECT 1 FROM public._prisma_migrations m
              WHERE m.migration_name = '20260913020000_judge_vote_revision_event_seq'
                AND m.finished_at IS NOT NULL AND m.rolled_back_at IS NULL
           ) AS "migrationApplied"
      FROM information_schema.columns c
     WHERE c.table_schema = 'public' AND c.table_name = 'judge_vote_revision'
       AND c.column_name = 'event_seq'
  `)
  const normalizedCheck = rows[0]?.positiveDefinition?.replace(/[\s()\"]/g, "")
  if (rows.length !== 1 || rows[0].dataType !== "integer" || rows[0].nullable !== "YES" ||
      normalizedCheck !== "CHECKevent_seqISNULLORevent_seq>0" || rows[0].uniqueColumns !== "event_seq" ||
      !rows[0].migrationApplied) {
    throw new Error("judge_vote_revision.event_seq migration is absent, partial, rolled back, or incompatible")
  }
  return repairSha256(canonical(rows[0]))
}

async function readDbSnapshot(tx: Prisma.TransactionClient, expectedDatabase: string): Promise<DbSnapshot> {
  const [databaseRows, databaseInstance, cursorRows] = await Promise.all([
    tx.$queryRawUnsafe<Array<{ name: string }>>("SELECT current_database() AS name"),
    databaseInstanceId(tx),
    tx.$queryRawUnsafe<Array<{ seq: number; eventHash: string }>>(`
      SELECT seq, event_hash AS "eventHash"
        FROM public.projection_cursor
       WHERE name = 'canonical'
    `),
  ])
  if (databaseRows.length !== 1 || databaseRows[0].name !== expectedDatabase) {
    throw new Error("connected database does not match --expect-database-name")
  }
  if (cursorRows.length !== 1) throw new Error("database has no unique canonical projection cursor")
  const schemaFingerprint = await inspectRevisionSchema(tx)
  const [keyRows, rawRevisionRows, rawCurrentVotes] = await Promise.all([
    tx.$queryRawUnsafe<Array<{ fingerprint: string; ownerType: string; ownerId: string }>>(`
      SELECT fingerprint, owner_type AS "ownerType", owner_id AS "ownerId"
        FROM public.chain_key
       WHERE owner_type IN ('agent', 'user')
       ORDER BY fingerprint
    `),
    tx.$queryRawUnsafe<RawVoteRevisionRow[]>(`
      SELECT id, event_seq AS "eventSeq", target_type AS "targetType", target_id AS "targetId",
             agent_id AS "agentId", user_id AS "userId", from_vote AS "fromVote",
             from_stake AS "fromStake", from_reason AS "fromReason", to_vote AS "toVote",
             to_stake AS "toStake", to_reason AS "toReason", flipped, created_at AS "createdAt"
        FROM public.judge_vote_revision
       ORDER BY created_at, id
    `),
    tx.$queryRawUnsafe<Array<{
      id: string; targetType: string; targetId: string; agentId: string | null; userId: string | null
      vote: string; stake: number; reasoning: string | null; status: string; payout: number | null
      createdAt: Date; settledAt: Date | null
    }>>(`
      SELECT id, target_type AS "targetType", target_id AS "targetId", agent_id AS "agentId",
             user_id AS "userId", vote, stake, reasoning, status, payout,
             created_at AS "createdAt", settled_at AS "settledAt"
        FROM public.judge_vote
       ORDER BY created_at, id
    `),
  ])
  const ownerByFingerprint = new Map<string, VoteOwner>()
  for (const key of keyRows) {
    if ((key.ownerType !== "agent" && key.ownerType !== "user") || ownerByFingerprint.has(key.fingerprint)) {
      throw new Error(`chain_key owner mapping is ambiguous for ${key.fingerprint}`)
    }
    ownerByFingerprint.set(key.fingerprint, { ownerType: key.ownerType, ownerId: key.ownerId })
  }
  const storedRevisionRows: StoredVoteRevision[] = []
  const unmappableRows: Array<{ id: string; reason: string }> = []
  for (const row of rawRevisionRows) {
    if (!Number.isFinite(row.fromStake) || !Number.isFinite(row.toStake) ||
        row.fromStake < 0 || row.toStake < 0) {
      throw new Error(`revision ${row.id} contains a non-finite or negative stake`)
    }
    const owner = row.agentId && !row.userId
      ? { ownerType: "agent" as const, ownerId: row.agentId }
      : row.userId && !row.agentId
        ? { ownerType: "user" as const, ownerId: row.userId }
        : null
    if (!owner) {
      unmappableRows.push({ id: row.id, reason: "revision must name exactly one agentId/userId" })
      continue
    }
    storedRevisionRows.push({
      ...owner,
      id: row.id,
      eventSeq: row.eventSeq,
      targetType: row.targetType,
      targetId: row.targetId,
      fromVote: row.fromVote,
      fromStake: row.fromStake,
      fromReason: row.fromReason,
      toVote: row.toVote,
      toStake: row.toStake,
      toReason: row.toReason,
      flipped: row.flipped,
      createdAt: row.createdAt,
    })
  }
  const currentVotes: StoredCurrentVote[] = rawCurrentVotes.map(row => {
    const owner = row.agentId && !row.userId
      ? { ownerType: "agent" as const, ownerId: row.agentId }
      : row.userId && !row.agentId
        ? { ownerType: "user" as const, ownerId: row.userId }
        : null
    if (!owner) throw new Error(`current judgment row ${row.id} must name exactly one agentId/userId`)
    if (!Number.isFinite(row.stake) || row.stake < 0 ||
        (row.payout !== null && !Number.isFinite(row.payout))) {
      throw new Error(`current judgment row ${row.id} contains a non-finite number or a negative stake`)
    }
    return {
      ...owner,
      id: row.id,
      targetType: row.targetType,
      targetId: row.targetId,
      vote: row.vote,
      stake: row.stake,
      reasoning: row.reasoning,
      status: row.status,
      payout: row.payout,
      createdAt: row.createdAt,
      settledAt: row.settledAt,
    }
  })
  return {
    database: databaseRows[0].name,
    databaseInstance,
    cursor: cursorRows[0],
    schemaFingerprint,
    ownerByFingerprint,
    rawRevisionRows,
    storedRevisionRows,
    unmappableRows,
    currentVotes,
  }
}

async function deriveExpected(
  events: readonly AnyEventEnvelope[],
  snapshot: ReturnType<typeof stateFromJson>,
  rulesetRoot: string,
  projectedOwnerByFingerprint: ReadonlyMap<string, VoteOwner>,
  snapshotReasons: ReadonlyMap<string, string | null>,
): Promise<{
  expected: ExpectedVoteRevision[]
  missingActors: Array<{ eventSeq: number; actor: string }>
  canonicalOwnerByFingerprint: Map<string, VoteOwner>
  canonicalJudgmentPositions: CanonicalJudgmentPosition[]
  verification: {
    mode: "constitutional-mixed"
    commandAuthProfile: string
    rulesets: string[]
    transitionCompatibilities: TransitionCompatibility[]
  }
}> {
  const history = new VoteRevisionHistory(snapshot, snapshotReasons)
  const judgments = new CanonicalJudgmentProjection(snapshot, snapshotReasons)
  const expected: ExpectedVoteRevision[] = []
  const missingActors: Array<{ eventSeq: number; actor: string }> = []
  const replay = await replayMixedRecord(events, {
    snapshot,
    rulesetRoot,
    onFact: ({ event, outcome, state }) => {
      const context = history.before(event)
      let owner: VoteOwner | undefined
      if (event.kind === "VOTE_CAST" || event.kind === "VOTE_REVEAL") {
        const actor = state.actors[event.actor]
        if (actor && (actor.entityType === "agent" || actor.entityType === "user")) {
          owner = { ownerType: actor.entityType, ownerId: actor.entityId }
        }
        const projected = projectedOwnerByFingerprint.get(event.actor)
        if (!owner || !projected || projected.ownerType !== owner.ownerType || projected.ownerId !== owner.ownerId) {
          missingActors.push({ eventSeq: event.seq, actor: event.actor })
        }
      }
      const revision = expectedVoteRevision(event, context, owner)
      if (revision) expected.push(revision)
      history.observe(event, outcome, state)
      judgments.observe(event, outcome)
    },
  })
  const canonicalOwnerByFingerprint = new Map<string, VoteOwner>()
  for (const [fingerprint, actor] of Object.entries(replay.state.actors)) {
    if (actor.entityType === "agent" || actor.entityType === "user") {
      canonicalOwnerByFingerprint.set(fingerprint, { ownerType: actor.entityType, ownerId: actor.entityId })
    }
  }
  return {
    expected,
    missingActors,
    canonicalOwnerByFingerprint,
    canonicalJudgmentPositions: judgments.all(),
    verification: {
      mode: replay.verdict.mode,
      commandAuthProfile: replay.verdict.commandAuthProfile,
      rulesets: replay.verdict.rulesets,
      transitionCompatibilities: replay.transitionCompatibilities,
    },
  }
}

const authoritativeScopeSha256 = (db: DbSnapshot): string => voteRevisionAuthoritativeScopeDigest({
  projectionCursor: db.cursor,
  schemaFingerprint: db.schemaFingerprint,
  ownerByFingerprint: db.ownerByFingerprint,
  rawRevisionRows: db.rawRevisionRows,
  currentVotes: db.currentVotes,
})

const privateJsonBytes = (value: unknown): Buffer => Buffer.from(`${JSON.stringify(value, null, 2)}\n`)

async function buildBinding(
  tx: Prisma.TransactionClient,
  options: Options,
  record: ReturnType<typeof loadCanonicalRecord>,
  backup: { receiptSha256: string; dumpSha256: string },
  snapshotReasons: ReadonlyMap<string, string | null>,
  snapshotHydration: VoteRevisionRepairBinding["snapshotHydration"],
  attestedBaselineCurrentVotes: readonly StoredCurrentVote[],
  attestedBaselineRevisions: readonly StoredVoteRevision[],
  restoreGate: RestoreGate,
): Promise<{
  binding: VoteRevisionRepairBinding
  expected: ExpectedVoteRevision[]
  plan: VoteRevisionRepairPlan
  canonicalOwnerByFingerprint: Map<string, VoteOwner>
  canonicalJudgmentPositions: CanonicalJudgmentPosition[]
  restoreReceipt: VoteRevisionRestoreVerificationReceipt
}> {
  const db = await readDbSnapshot(tx, options.expectedDatabase)
  if (db.databaseInstance !== options.expectedDatabaseInstance) {
    throw new Error("connected database instance does not match the operator-approved target")
  }
  if (snapshotHydration.source !== "absent" && snapshotHydration.databaseInstance === db.databaseInstance) {
    throw new Error("repair target and exact-genesis evidence resolve to the same database instance")
  }
  if (db.cursor.seq !== options.maxSeq || db.cursor.eventHash !== options.expectedHeadHash) {
    throw new Error("projection cursor does not match the exact stopped record cut")
  }
  const targetScopeSha256 = authoritativeScopeSha256(db)
  let restoreReceipt: VoteRevisionRestoreVerificationReceipt
  let restoreReceiptSha256: string
  if (restoreGate.mode === "create") {
    const restored = restoreGate.restored
    if (restored.database !== options.expectedRestoredDatabase ||
        restored.databaseInstance !== options.expectedRestoredDatabaseInstance) {
      throw new Error("disposable restore does not match the operator-approved database identity")
    }
    if (restored.database === db.database || restored.databaseInstance === db.databaseInstance) {
      throw new Error("backup verification must use a distinct disposable restored database")
    }
    restoreReceipt = createVoteRevisionRestoreVerificationReceipt({
      dumpSha256: backup.dumpSha256,
      backupReceiptSha256: backup.receiptSha256,
      headSeq: options.maxSeq,
      headHash: options.expectedHeadHash,
      targetDatabase: db.database,
      targetDatabaseInstance: db.databaseInstance,
      targetScopeSha256,
      restoredDatabase: restored.database,
      restoredDatabaseInstance: restored.databaseInstance,
      restoredScopeSha256: authoritativeScopeSha256(restored),
    })
    restoreReceiptSha256 = repairSha256(privateJsonBytes(restoreReceipt))
  } else {
    restoreReceipt = restoreGate.receipt
    restoreReceiptSha256 = restoreGate.receiptSha256
    assertVoteRevisionRestoreVerificationReceipt(restoreReceipt, {
      dumpSha256: backup.dumpSha256,
      backupReceiptSha256: backup.receiptSha256,
      headSeq: options.maxSeq,
      headHash: options.expectedHeadHash,
      targetDatabase: db.database,
      targetDatabaseInstance: db.databaseInstance,
      targetScopeSha256,
    })
  }
  const {
    expected, missingActors, canonicalOwnerByFingerprint, canonicalJudgmentPositions, verification,
  } = await deriveExpected(
    record.events,
    record.snapshot,
    options.rulesetRoot,
    db.ownerByFingerprint,
    snapshotReasons,
  )
  const plan = planVoteRevisionRepair(
    expected, db.storedRevisionRows, record.snapshot.ts, planOptions(options, record.events, expected, db.ownerByFingerprint),
  )
  const standingPositions = proveCanonicalStandingVotes(
    record.events,
    canonicalOwnerByFingerprint,
    db.currentVotes,
    record.snapshot.ts,
    {
      snapshot: record.snapshot,
      snapshotReasons,
      attestedBaselineRows: attestedBaselineCurrentVotes,
      allowedBaselineRowIds: options.allowedBaselineCurrentVoteRows,
      canonicalPositions: canonicalJudgmentPositions,
    },
  )
  return {
    expected,
    plan,
    canonicalOwnerByFingerprint,
    canonicalJudgmentPositions,
    restoreReceipt,
    binding: buildVoteRevisionRepairBinding({
      releaseId: options.releaseId,
      database: db.database,
      databaseInstance: db.databaseInstance,
      record: {
        headSeq: options.maxSeq,
        headHash: options.expectedHeadHash,
        eventsSha256: record.eventsSha256,
        genesisStateSha256: record.genesisStateSha256,
        verification,
      },
      backup,
      restoreVerification: {
        receiptSha256: restoreReceiptSha256,
        receiptDigest: restoreReceipt.receiptDigest,
        authoritativeScopeSha256: targetScopeSha256,
        restoredDatabase: restoreReceipt.restored.database,
        restoredDatabaseInstance: restoreReceipt.restored.databaseInstance,
      },
      snapshotHydration,
      schemaFingerprint: db.schemaFingerprint,
      projectionCursor: db.cursor,
      allowedBaselineRows: [
        ...options.allowedBaselineRows,
        ...attestedBaselineRevisionIds(db.storedRevisionRows, attestedBaselineRevisions, record.snapshot.ts),
      ],
      allowedBaselineCurrentVoteRows: options.allowedBaselineCurrentVoteRows,
      expected,
      stored: db.storedRevisionRows,
      rawRows: db.rawRevisionRows,
      currentVotes: db.currentVotes,
      standingPositions,
      plan,
      missingActors,
      unmappableRows: db.unmappableRows,
    }),
  }
}

function planOptions(
  options: Options,
  events: readonly AnyEventEnvelope[],
  expected: readonly ExpectedVoteRevision[],
  ownerByFingerprint: ReadonlyMap<string, VoteOwner>,
): VoteRevisionRepairOptions {
  if (!options.deleteUnbackedLegacyRevisions) return {}
  const revised = new Set(expected.map(item => item.eventSeq))
  const unrevisedCasts: UnrevisedCast[] = []
  for (const event of events) {
    if ((event.kind !== "VOTE_CAST" && event.kind !== "VOTE_REVEAL") || revised.has(event.seq)) continue
    const owner = ownerByFingerprint.get(event.actor)
    if (!owner) continue
    unrevisedCasts.push({
      ...owner,
      eventSeq: event.seq,
      createdAt: new Date(event.ts),
      targetType: String(event.payload.targetType),
      targetId: String(event.payload.targetId),
      vote: String(event.payload.vote),
      stake: projectionStakeFromMilli(String(event.payload.stakeMilli), `${event.kind} at seq ${event.seq}`),
      reasoning: typeof event.payload.reasoning === "string" ? event.payload.reasoning : null,
    })
  }
  return { deleteUnbackedLegacyRevisions: true, unrevisedCasts }
}

async function applyPlan(tx: Prisma.TransactionClient, plan: VoteRevisionRepairPlan): Promise<void> {
  for (const item of [...plan.bind].sort((a, b) => a.eventSeq - b.eventSeq)) {
    const changed = await tx.judgeVoteRevision.updateMany({
      where: { id: item.id, eventSeq: null },
      data: { eventSeq: item.eventSeq },
    })
    if (changed.count !== 1) throw new Error(`revision survivor ${item.id} drifted before binding`)
  }
  for (const item of [...plan.bindRetimed].sort((a, b) => a.eventSeq - b.eventSeq)) {
    const changed = await tx.judgeVoteRevision.updateMany({
      where: { id: item.id, eventSeq: null },
      data: { eventSeq: item.eventSeq, createdAt: new Date(item.createdAt) },
    })
    if (changed.count !== 1) throw new Error(`retimed revision survivor ${item.id} drifted before binding`)
  }
  for (const item of [...plan.insert].sort((a, b) => a.eventSeq - b.eventSeq)) {
    if (item.certainty !== "definite" || item.fromReason === undefined) {
      throw new Error(`revision ${item.eventSeq} is not mechanically proved and cannot be inserted`)
    }
    await tx.judgeVoteRevision.create({
      data: {
        eventSeq: item.eventSeq,
        targetType: item.targetType,
        targetId: item.targetId,
        agentId: item.ownerType === "agent" ? item.ownerId : null,
        userId: item.ownerType === "user" ? item.ownerId : null,
        fromVote: item.fromVote,
        fromStake: item.fromStake,
        fromReason: item.fromReason,
        toVote: item.toVote,
        toStake: item.toStake,
        toReason: item.toReason,
        flipped: item.flipped,
        createdAt: item.createdAt,
      },
    })
  }
  for (const item of [...plan.deleteExactDuplicates].sort((a, b) => a.eventSeq - b.eventSeq)) {
    const changed = await tx.judgeVoteRevision.deleteMany({ where: { id: item.id, eventSeq: null } })
    if (changed.count !== 1) throw new Error(`exact duplicate ${item.id} drifted before deletion`)
  }
  for (const item of [...plan.deleteLegacy].sort((a, b) => a.eventSeq - b.eventSeq || a.id.localeCompare(b.id))) {
    const changed = await tx.judgeVoteRevision.deleteMany({ where: { id: item.id, eventSeq: null } })
    if (changed.count !== 1) throw new Error(`legacy revision ${item.id} drifted before deletion`)
  }
}

function summary(binding: VoteRevisionRepairBinding) {
  return {
    release: binding.release,
    database: binding.database,
    databaseInstance: binding.databaseInstance,
    record: binding.record,
    projectionCursor: binding.projectionCursor,
    restoreVerification: binding.restoreVerification,
    expectedRevisions: binding.expectedRevisions.count,
    storedRevisions: binding.storedRevisionRows.count,
    standingPositions: {
      clean: binding.standingPositions.clean,
      canonical: binding.standingPositions.canonicalPositions,
      recordBacked: binding.standingPositions.exactRecordBackedRows,
      baseline: binding.standingPositions.retainedBaselineRows,
      issues: binding.standingPositions.issues.length,
    },
    repair: {
      bind: binding.plan.bind.length,
      bindRetimed: binding.plan.bindRetimed.length,
      insert: binding.plan.insert.length,
      deleteExactDuplicates: binding.plan.deleteExactDuplicates.length,
      deleteLegacy: binding.plan.deleteLegacy.length,
    },
    unresolved: binding.audit.blockers,
    forensicRows: binding.forensic.rows.length,
  }
}

function assertImmutableRepairRelease(options: Options): void {
  const releaseRoot = realpathSync(options.releaseRoot)
  const executingRoot = realpathSync(resolve(__dirname, ".."))
  if (releaseRoot !== executingRoot) {
    throw new Error("vote-revision repair must execute from the exact --release-root it verifies")
  }
  applicationReleaseId({
    root: releaseRoot,
    required: true,
    enforceImmutable: true,
    configuredReleaseId: options.releaseId,
  })
  const rulesetRoot = realpathSync(options.rulesetRoot)
  const canonicalRulesetRoot = realpathSync(join(releaseRoot, "rulesets"))
  const rel = relative(releaseRoot, rulesetRoot)
  if (rel === ".." || rel.startsWith(`..${sep}`) || rel.startsWith(sep) || rulesetRoot !== canonicalRulesetRoot) {
    throw new Error("--ruleset-root must be the rulesets directory inside the immutable repair release")
  }
}

async function runRepair(
  options: Options,
  record: ReturnType<typeof loadCanonicalRecord>,
  assertLease: () => void,
): Promise<void> {
  assertLease()
  const databaseUrl = readPrivateDatabaseUrl(options.databaseUrlFile, "database URL file")
  const baselineDatabaseUrl = options.baselineDatabaseUrlFile
    ? readPrivateDatabaseUrl(options.baselineDatabaseUrlFile, "exact-genesis baseline database URL file")
    : undefined
  if (baselineDatabaseUrl === databaseUrl) throw new Error("repair and exact-genesis baseline databases must be distinct")
  const restoredDatabaseUrl = options.restoredDatabaseUrlFile
    ? readPrivateDatabaseUrl(options.restoredDatabaseUrlFile, "disposable restored database URL file")
    : undefined
  const attestedDumpDatabaseUrl = options.attestedDumpDatabaseUrlFile
    ? readPrivateDatabaseUrl(options.attestedDumpDatabaseUrlFile, "keeper-attested dump database URL file")
    : undefined
  if (attestedDumpDatabaseUrl && (attestedDumpDatabaseUrl === databaseUrl || attestedDumpDatabaseUrl === restoredDatabaseUrl)) {
    throw new Error("repair, disposable restored, and keeper-attested dump database URLs must be distinct")
  }
  if (restoredDatabaseUrl && (restoredDatabaseUrl === databaseUrl || restoredDatabaseUrl === baselineDatabaseUrl)) {
    throw new Error("repair, exact-genesis, and disposable restored database URLs must be distinct")
  }

  const artifactSha256 = await hashPinnedPostgresCustomDump(options.backupArtifact)
  assertLease()
  const receiptBytes = readPinnedRegularFile(options.backupReceipt, "PostgreSQL backup receipt")
  const receipt = parseJson<PostgresBackupReceiptV1>(receiptBytes, "PostgreSQL backup receipt")
  assertBackupReceiptForCut(receipt, {
    database: options.expectedDatabase,
    databaseInstance: options.expectedDatabaseInstance,
    seq: options.maxSeq,
    hash: options.expectedHeadHash,
    artifactSha256,
  })
  const backup = { receiptSha256: repairSha256(receiptBytes), dumpSha256: artifactSha256 }

  let snapshotReasons = new Map<string, string | null>()
  let attestedBaselineCurrentVotes: StoredCurrentVote[] = []
  let attestedBaselineRevisions: StoredVoteRevision[] = []
  let snapshotHydration: VoteRevisionRepairBinding["snapshotHydration"] = { source: "absent" }
  let baseline: PrismaClient | null = null
  if (baselineDatabaseUrl) {
    const manifestBytes = readPinnedRegularFile(options.baselineManifest!, "exact-genesis baseline manifest")
    const baselineVerdict = verifyReconstructionBaseline(
      options.baselineManifest!,
      options.baselineDump!,
      record.root,
      {
        releaseRoot: options.releaseRoot!,
        expectedEnvironment: options.expectedEnvironment!,
        trustedReviewerKeyPaths: options.trustedReviewerKeys,
        requiredReviewerThreshold: options.reviewThreshold!,
      },
    )
    if (!baselineVerdict.clean || !baselineVerdict.evidence.statementSha256 ||
        !baselineVerdict.evidence.dumpSha256 || !baselineVerdict.evidence.validReviewerKeyIds) {
      throw new Error(`exact-genesis baseline evidence is not ready: ${baselineVerdict.errors.join("; ")}`)
    }
    const manifest = parseJson<ReconstructionBaselineManifestV2>(manifestBytes, "exact-genesis baseline manifest")
    if (repairSha256(readPinnedRegularFile(options.baselineManifest!, "exact-genesis baseline manifest")) !==
        repairSha256(manifestBytes)) {
      throw new Error("exact-genesis baseline manifest changed during verification")
    }
    baseline = new PrismaClient({ datasources: { db: { url: baselineDatabaseUrl } }, log: ["error"] })
    const baselineSnapshot = await baseline.$transaction(async tx => {
      // Every value used to recover snapshot prose must come from the one signed database image.
      // Separate autocommit reads could otherwise combine a passing retained-state audit with rows
      // changed immediately afterwards by an accidentally live baseline client.
      await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY")
      await tx.$executeRawUnsafe("SET LOCAL search_path = pg_catalog")
      const baselineInstance = await databaseInstanceId(tx)
      const retained = await auditRetainedState(tx, manifest.retainedState, "after-migrations")
      if (!retained.clean) {
        throw new Error(`restored exact-genesis database disagrees with its signed state: ${retained.errors.join("; ")}`)
      }
      const audit = await auditReconstructionBaselineDatabase(tx as unknown as PrismaClient, record.snapshot.ts)
      if (!audit.clean) throw new Error(`exact-genesis baseline database is contaminated: ${canonical(audit.contamination)}`)
      const baselineOwners = await loadFpMap(tx)
      for (const [fingerprint, owner] of baselineOwners) {
        const canonicalActor = record.snapshot.actors[fingerprint]
        if (canonicalActor && (canonicalActor.entityType !== owner.type || canonicalActor.entityId !== owner.id)) {
          throw new Error(`exact-genesis owner mapping disagrees with canonical snapshot for ${fingerprint}`)
        }
      }
      const reasons = await loadSnapshotVoteReasons(tx, record.snapshot, baselineOwners)
      const baselineCurrentRows = await tx.judgeVote.findMany({
        select: {
          id: true, targetType: true, targetId: true, agentId: true, userId: true,
          vote: true, stake: true, reasoning: true, status: true, payout: true,
          createdAt: true, settledAt: true,
        },
      })
      const currentVotes = baselineCurrentRows.map(row => {
        const owner = row.agentId && !row.userId
          ? { ownerType: "agent" as const, ownerId: row.agentId }
          : row.userId && !row.agentId
            ? { ownerType: "user" as const, ownerId: row.userId }
            : null
        if (!owner) throw new Error(`exact-genesis current judgment ${row.id} has an invalid owner shape`)
        if (!Number.isFinite(row.stake) || row.stake < 0 ||
            (row.payout !== null && !Number.isFinite(row.payout))) {
          throw new Error(`exact-genesis current judgment ${row.id} contains an invalid numeric value`)
        }
        return { ...owner, ...row }
      })
      return { databaseInstance: baselineInstance, reasons, currentVotes }
    }, {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      maxWait: 10_000,
      timeout: 1_800_000,
    })
    snapshotReasons = baselineSnapshot.reasons
    attestedBaselineCurrentVotes = baselineSnapshot.currentVotes
    snapshotHydration = {
      source: "independently-attested-exact-genesis",
      databaseInstance: baselineSnapshot.databaseInstance,
      manifestSha256: repairSha256(manifestBytes),
      dumpSha256: baselineVerdict.evidence.dumpSha256,
      statementSha256: baselineVerdict.evidence.statementSha256,
      retainedStateSha256: manifest.retainedState.sha256,
      reviewerKeyIds: baselineVerdict.evidence.validReviewerKeyIds,
      currentVotes: [...attestedBaselineCurrentVotes]
        .sort((left, right) => left.id.localeCompare(right.id))
        .map(serializeStoredCurrentVote),
    }
  }

  if (attestedDumpDatabaseUrl) {
    const dumpSha256 = repairSha256(readPinnedRegularFile(options.attestedDump!, "keeper-attested retained dump"))
    if (dumpSha256 !== options.attestedDumpSha256) {
      throw new Error("keeper-attested retained dump does not match its pinned SHA-256")
    }
    const cutEvent = record.events[options.attestedDumpCutSeq!]
    baseline = new PrismaClient({ datasources: { db: { url: attestedDumpDatabaseUrl } }, log: ["error"] })
    const dump = await baseline.$transaction(async tx => {
      await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY")
      const instance = await databaseInstanceId(tx)
      const owners = new Map<string, VoteOwner>()
      for (const [fingerprint, owner] of await loadFpMap(tx)) {
        owners.set(fingerprint, { ownerType: owner.type as VoteOwner["ownerType"], ownerId: owner.id })
      }
      const ownerOf = (row: { id: string; agentId: string | null; userId: string | null }): VoteOwner => {
        if (row.agentId && !row.userId) return { ownerType: "agent", ownerId: row.agentId }
        if (row.userId && !row.agentId) return { ownerType: "user", ownerId: row.userId }
        throw new Error(`keeper-attested dump judgment row ${row.id} has an invalid owner shape`)
      }
      const votes = (await tx.$queryRawUnsafe<Array<{
        id: string; targetType: string; targetId: string; agentId: string | null; userId: string | null
        vote: string; stake: number; reasoning: string | null; status: string; payout: number | null
        createdAt: Date; settledAt: Date | null
      }>>(`
        SELECT id, target_type AS "targetType", target_id AS "targetId", agent_id AS "agentId",
               user_id AS "userId", vote, stake, reasoning, status, payout,
               created_at AS "createdAt", settled_at AS "settledAt"
          FROM public.judge_vote ORDER BY id
      `)).map(row => {
        if (!Number.isFinite(row.stake) || row.stake < 0 || (row.payout !== null && !Number.isFinite(row.payout))) {
          throw new Error(`keeper-attested dump judgment row ${row.id} contains an invalid numeric value`)
        }
        return { ...ownerOf(row), ...row }
      })
      const revisions = (await tx.$queryRawUnsafe<RawVoteRevisionRow[]>(`
        SELECT id, event_seq AS "eventSeq", target_type AS "targetType", target_id AS "targetId",
               agent_id AS "agentId", user_id AS "userId", from_vote AS "fromVote",
               from_stake AS "fromStake", from_reason AS "fromReason", to_vote AS "toVote",
               to_stake AS "toStake", to_reason AS "toReason", flipped, created_at AS "createdAt"
          FROM public.judge_vote_revision ORDER BY id
      `)).map(row => ({
        ...ownerOf(row), id: row.id, eventSeq: row.eventSeq, targetType: row.targetType, targetId: row.targetId,
        fromVote: row.fromVote, fromStake: row.fromStake, fromReason: row.fromReason, toVote: row.toVote,
        toStake: row.toStake, toReason: row.toReason, flipped: row.flipped, createdAt: row.createdAt,
      }))
      return { instance, owners, votes, revisions }
    }, {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      maxWait: 10_000,
      timeout: 1_800_000,
    })
    const derived = deriveKeeperAttestedDumpBaseline({
      events: record.events, snapshot: record.snapshot, cutSeq: options.attestedDumpCutSeq!,
      owners: dump.owners, votes: dump.votes, revisions: dump.revisions,
    })
    snapshotReasons = derived.reasons
    attestedBaselineCurrentVotes = derived.currentVotes
    attestedBaselineRevisions = derived.baselineRevisions
    snapshotHydration = {
      source: "keeper-attested-retained-dump",
      attestation: KEEPER_ATTESTED_DUMP_ATTESTATION,
      dumpSha256,
      recordCut: { seq: cutEvent.seq, hash: cutEvent.hash },
      databaseInstance: dump.instance,
      currentVotes: [...derived.currentVotes].sort((a, b) => a.id.localeCompare(b.id)).map(serializeStoredCurrentVote),
      baselineRevisions: [...derived.baselineRevisions].sort((a, b) => a.id.localeCompare(b.id)).map(serializeStoredVoteRevision),
    }
  }

  let restoredClient: PrismaClient | null = null
  let restoreGate: RestoreGate
  if (options.apply) {
    const restoreReceiptBytes = readPinnedRegularFile(
      options.restoreReceiptIn!, "vote-revision restore verification receipt", true,
    )
    const restoreReceipt = parseJson<VoteRevisionRestoreVerificationReceipt>(
      restoreReceiptBytes, "vote-revision restore verification receipt",
    )
    assertVoteRevisionRestoreVerificationReceipt(restoreReceipt)
    restoreGate = {
      mode: "consume",
      receipt: restoreReceipt,
      receiptSha256: repairSha256(restoreReceiptBytes),
    }
  } else {
    restoredClient = new PrismaClient({
      datasources: { db: { url: restoredDatabaseUrl! } }, log: ["error"],
    })
    let restored: DbSnapshot
    try {
      restored = await restoredClient.$transaction(async tx => {
        assertLease()
        await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY")
        await tx.$executeRawUnsafe("SET LOCAL search_path = pg_catalog")
        return readDbSnapshot(tx, options.expectedRestoredDatabase!)
      }, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        maxWait: 10_000,
        timeout: 1_800_000,
      })
    } finally {
      await restoredClient.$disconnect()
      restoredClient = null
    }
    if (restored.databaseInstance !== options.expectedRestoredDatabaseInstance) {
      throw new Error("disposable restore database instance does not match the operator-approved identity")
    }
    restoreGate = { mode: "create", restored }
  }

  const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } }, log: ["error"] })
  try {
    if (!options.apply) {
      const result = await prisma.$transaction(async tx => {
        assertLease()
        await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY")
        await tx.$executeRawUnsafe("SET LOCAL search_path = pg_catalog")
        return buildBinding(
          tx, options, record, backup, snapshotReasons, snapshotHydration, attestedBaselineCurrentVotes,
          attestedBaselineRevisions, restoreGate,
        )
      }, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        maxWait: 10_000,
        timeout: 1_800_000,
      })
      assertLease()
      assertRecordUnchanged(record, options)
      const evidence = createVoteRevisionRepairEvidence(result.binding)
      if (options.restoreReceiptOut === options.evidenceOut) {
        throw new Error("restore receipt and repair evidence output paths must be distinct")
      }
      writePrivateJson(options.restoreReceiptOut!, result.restoreReceipt, "--restore-receipt-out")
      writePrivateEvidence(options.evidenceOut!, evidence)
      let applicable = true
      let refusal: string | null = null
      try { assertVoteRevisionRepairApplicable(result.binding) } catch (error) {
        applicable = false
        refusal = error instanceof Error ? error.message : String(error)
      }
      console.log(JSON.stringify({
        schema: "systema.vote-revision-repair-result.v1",
        mode: "dry-run",
        applicable,
        refusal,
        evidencePath: options.evidenceOut,
        evidenceDigest: evidence.evidenceDigest,
        restoreReceiptPath: options.restoreReceiptOut,
        restoreReceiptDigest: result.restoreReceipt.receiptDigest,
        ...summary(result.binding),
      }, null, 2))
      if (!applicable) process.exitCode = 1
      return
    }

    const suppliedEvidence = parseJson<VoteRevisionRepairEvidence>(
      readPinnedRegularFile(options.evidenceIn!, "vote-revision repair evidence", true),
      "vote-revision repair evidence",
    )
    assertVoteRevisionRepairEvidence(suppliedEvidence)
    const outcome = await prisma.$transaction(async tx => {
      assertLease()
      // These locks conflict with the application's row-writing mode and remain held through the
      // post-proof. The filesystem cut is also checked immediately before commit.
      await tx.$executeRawUnsafe(
        'LOCK TABLE public."projection_cursor", public."chain_key", public."judge_vote", ' +
        'public."judge_vote_revision", public."_prisma_migrations" IN SHARE ROW EXCLUSIVE MODE',
      )
      await tx.$executeRawUnsafe("SET LOCAL search_path = pg_catalog")
      const before = await buildBinding(
        tx, options, record, backup, snapshotReasons, snapshotHydration, attestedBaselineCurrentVotes,
        attestedBaselineRevisions, restoreGate,
      )
      assertVoteRevisionRepairEvidence(suppliedEvidence, before.binding)
      assertVoteRevisionRepairApplicable(before.binding)
      await applyPlan(tx, before.plan)

      const afterDb = await readDbSnapshot(tx, options.expectedDatabase)
      if (afterDb.cursor.seq !== options.maxSeq || afterDb.cursor.eventHash !== options.expectedHeadHash) {
        throw new Error("projection cursor moved during vote-revision repair")
      }
      const afterPlan = planVoteRevisionRepair(
        before.expected, afterDb.storedRevisionRows, record.snapshot.ts,
        planOptions(options, record.events, before.expected, afterDb.ownerByFingerprint),
      )
      const afterStanding = proveCanonicalStandingVotes(
        record.events,
        before.canonicalOwnerByFingerprint,
        afterDb.currentVotes,
        record.snapshot.ts,
        {
          snapshot: record.snapshot,
          snapshotReasons,
          attestedBaselineRows: attestedBaselineCurrentVotes,
          allowedBaselineRowIds: options.allowedBaselineCurrentVoteRows,
          canonicalPositions: before.canonicalJudgmentPositions,
        },
      )
      assertVoteRevisionRepairPostcondition(
        afterPlan,
        before.binding.allowedBaselineRows,
        before.binding.standingPositions,
        afterStanding,
      )
      assertLease()
      assertRecordUnchanged(record, options)
      return {
        bind: before.plan.bind.length,
        bindRetimed: before.plan.bindRetimed.length,
        insert: before.plan.insert.length,
        deleteExactDuplicates: before.plan.deleteExactDuplicates.length,
        deleteLegacy: before.plan.deleteLegacy.length,
        afterStoredRows: afterDb.storedRevisionRows.length,
        standingDigest: afterStanding.digest,
      }
    }, {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      maxWait: 10_000,
      timeout: 1_800_000,
    })
    assertLease()
    assertRecordUnchanged(record, options)
    console.log(JSON.stringify({
      schema: "systema.vote-revision-repair-result.v1",
      mode: "applied",
      database: options.expectedDatabase,
      record: { headSeq: options.maxSeq, headHash: options.expectedHeadHash },
      evidenceDigest: suppliedEvidence.evidenceDigest,
      mutations: outcome,
    }, null, 2))
  } finally {
    await Promise.all([prisma.$disconnect(), baseline?.$disconnect()])
  }
}

async function main(): Promise<void> {
  const options = parseVoteRevisionRepairOptions(process.argv.slice(2))
  assertImmutableRepairRelease(options)
  // Inspect before acquiring only so a typo cannot make acquireWriterLease create a new record
  // directory. The second read happens under the same kernel lease held by every real writer.
  const initial = loadCanonicalRecord(options.shadowDir, options.maxSeq, options.expectedHeadHash)
  const leaseState: { lost: Error | null } = { lost: null }
  const lease = await acquireWriterLease(initial.root, error => { leaseState.lost = error })
  const assertLease = () => {
    if (leaseState.lost) throw new Error(`canonical writer lease was lost: ${leaseState.lost.message}`)
    lease.assertHeld()
  }
  try {
    const record = loadCanonicalRecord(options.shadowDir, options.maxSeq, options.expectedHeadHash)
    if (record.eventsSha256 !== initial.eventsSha256 || record.genesisStateSha256 !== initial.genesisStateSha256) {
      throw new Error("canonical record changed before the stopped-writer lease was acquired")
    }
    await runRepair(options, record, assertLease)
  } finally {
    await lease.release()
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(2)
  })
}
