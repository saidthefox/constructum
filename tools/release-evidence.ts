import { createHash } from "node:crypto"
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  readdirSync,
  readFileSync,
  realpathSync,
} from "node:fs"
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { pathToFileURL } from "node:url"
import { canonical } from "../src/core/canonical"
import { BEDROCK_ATTESTATION_ID } from "../src/core/coin-lots"
import { commandIdentityV2, COMMAND_AUTH_V2_PROFILE } from "../src/core/protocol"
import {
  LEGACY_PROTOCOL_V2_RULESET_HASH,
  PROTOCOL_V2_ACTIVE_RULESET,
  PROTOCOL_V2_RULESET_AUTHORIZATION_PROFILE,
} from "../src/core/ruleset-policy"
import { REPLAY_COMPARISON_EXCLUSIONS, REPLAY_COMPARISON_SPECS } from "../src/projector/compare"
import { COIN_EFFECT_COMPATIBILITY_PROFILES } from "../src/projector/coin-assay"
import {
  INGOT_MANIFEST_V1_STAGING_PROFILE,
  INGOT_MANIFEST_V2_PRE_RATIFICATION_PROFILE,
} from "../src/projector/ingot-manifest-profiles"
import { AUTHORITATIVE_PARITY_SPECS } from "../src/record/authoritative-projection"
import { RETAINED_PROJECTION_NAMES } from "../src/record/projection-snapshot"
import {
  retainedAuthoritativeRemainderProfile,
  retainedIngotBaselineProfile,
  retainedProjectionProfile,
} from "../src/record/retained-projection-baselines"
import { STAGING_SMELT_133187_COMPATIBILITY } from "../src/verifier/transition-compatibility"

const HEX_64 = /^[0-9a-f]{64}$/
const MIGRATION_NAME = /^[0-9]{14}_[a-z0-9_]+$/
const MAX_ARTIFACT_BYTES = 64 * 1024 * 1024

export const RECONSTRUCTION_TABLES = Object.freeze(Object.keys(REPLAY_COMPARISON_SPECS).sort())
export const SHADOW_AUTHORITATIVE_FAMILIES = Object.freeze(Object.keys(AUTHORITATIVE_PARITY_SPECS).sort())
export const SHADOW_RETAINED_FAMILIES = Object.freeze([...RETAINED_PROJECTION_NAMES].sort())
export const RESTORE_AUTHORITATIVE_FAMILIES = SHADOW_AUTHORITATIVE_FAMILIES

const MAX_AGE_MS = {
  dossier: 6 * 60 * 60 * 1_000,
  reconstruction: 30 * 60 * 60 * 1_000,
  shadow: 30 * 60 * 60 * 1_000,
  migrations: 6 * 60 * 60 * 1_000,
  restore: 32 * 24 * 60 * 60 * 1_000,
  recoveryRpo: 26 * 60 * 60 * 1_000,
} as const
const FUTURE_SKEW_MS = 5 * 60 * 1_000

type JsonObject = Record<string, unknown>

export interface ReleaseTierObservation {
  seq: number
  hash: string
  databaseInstance: string
}

export interface VerifyReleaseEvidenceOptions {
  manifestPath: string
  manifestSha256: string
  releaseId: string
  sourceRoot: string
  stackManifestPath: string
  production: ReleaseTierObservation
  productionRecordRoot: string
  recoveryRoot: string
  productionChainGenesisHash: string
  staging?: ReleaseTierObservation
  stagingRecordRoot?: string
  stagingChainGenesisHash?: string
  now?: Date
}

export interface ReleaseEvidenceVerdict {
  manifestPath: string
  manifestSha256: string
  stackManifestPath: string
  stagingEvidence: "verified" | "not-supplied"
}

interface ArtifactReference {
  path: string
  sha256: string
}

function fail(message: string): never {
  throw new Error(`release evidence: ${message}`)
}

function object(value: unknown, label: string): JsonObject {
  if (value === null || typeof value !== "object" || Array.isArray(value)) fail(`${label} must be an object`)
  return value as JsonObject
}

function exactKeys(value: JsonObject, expected: readonly string[], label: string): void {
  const actual = Object.keys(value).sort()
  const wanted = [...expected].sort()
  if (actual.length !== wanted.length || actual.some((key, index) => key !== wanted[index])) {
    fail(`${label} must contain exactly ${wanted.join(", ")}`)
  }
}

function hex64(value: unknown, label: string): string {
  if (typeof value !== "string" || !HEX_64.test(value)) fail(`${label} must be lowercase SHA-256`)
  return value
}

function safeInteger(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) fail(`${label} must be a non-negative safe integer`)
  return value as number
}

function timestamp(value: unknown, label: string): number {
  if (typeof value !== "string") fail(`${label} must be a canonical timestamp`)
  const parsed = Date.parse(value)
  const canonical = Number.isFinite(parsed) ? new Date(parsed).toISOString() : ""
  if (!Number.isFinite(parsed) || (canonical !== value && canonical.replace(".000Z", "Z") !== value)) {
    fail(`${label} must be a canonical timestamp`)
  }
  return parsed
}

function currentTimestamp(value: unknown, label: string, now: number, maxAge: number): number {
  const parsed = timestamp(value, label)
  if (parsed > now + FUTURE_SKEW_MS) fail(`${label} is in the future`)
  if (now - parsed > maxAge) fail(`${label} is stale`)
  return parsed
}

function sha256(bytes: Buffer | string): string {
  return createHash("sha256").update(bytes).digest("hex")
}

function rejectSymlinkComponents(path: string): void {
  if (!isAbsolute(path)) fail(`path must be absolute: ${path}`)
  let current: string = sep
  for (const component of resolve(path).split(sep).filter(Boolean)) {
    current = join(current, component)
    try {
      if (lstatSync(current).isSymbolicLink()) fail(`path component is a symlink: ${current}`)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === "ENOENT" && current !== resolve(path)) continue
      throw error
    }
  }
}

function readRegularFile(path: string, label: string): Buffer {
  rejectSymlinkComponents(path)
  let fd: number | undefined
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
    const stat = fstatSync(fd)
    if (!stat.isFile()) fail(`${label} is not a regular file`)
    if (stat.size > MAX_ARTIFACT_BYTES) {
      fail(`${label} exceeds the ${MAX_ARTIFACT_BYTES}-byte evidence limit`)
    }
    return readFileSync(fd)
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("release evidence:")) throw error
    return fail(`${label} is unavailable or unsafe: ${error instanceof Error ? error.message : String(error)}`)
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function hashRegularFile(path: string, label: string): string {
  rejectSymlinkComponents(path)
  let fd: number | undefined
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
    if (!fstatSync(fd).isFile()) fail(`${label} is not a regular file`)
    const digest = createHash("sha256")
    const chunk = Buffer.allocUnsafe(1024 * 1024)
    for (;;) {
      const count = readSync(fd, chunk, 0, chunk.length, null)
      if (count === 0) break
      digest.update(chunk.subarray(0, count))
    }
    return digest.digest("hex")
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("release evidence:")) throw error
    return fail(`${label} is unavailable or unsafe: ${error instanceof Error ? error.message : String(error)}`)
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function assertRegularTree(root: string, label: string): string[] {
  const files: string[] = []
  const visit = (directory: string, prefix: string): void => {
    let entries
    try { entries = readdirSync(directory, { withFileTypes: true }) }
    catch (error) { fail(`${label} cannot be enumerated: ${error instanceof Error ? error.message : String(error)}`) }
    for (const entry of entries) {
      if (!/^[A-Za-z0-9._-]+$/.test(entry.name) || entry.name === "." || entry.name === "..") {
        fail(`${label} contains a non-portable entry name`)
      }
      const relativePath = prefix ? `${prefix}/${entry.name}` : entry.name
      const path = join(directory, entry.name)
      if (entry.isDirectory()) visit(path, relativePath)
      else if (entry.isFile()) files.push(relativePath)
      else fail(`${label} contains a link or special file: ${relativePath}`)
    }
  }
  visit(root, "")
  return files.sort()
}

function recordEventAt(recordRoot: string, seq: number, label: string): JsonObject {
  if (!isAbsolute(recordRoot) || resolve(recordRoot) !== recordRoot) {
    fail(`${label} record root must be one canonical absolute path`)
  }
  const path = join(recordRoot, "events.jsonl")
  rejectSymlinkComponents(path)
  let fd: number | undefined
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
    if (!fstatSync(fd).isFile()) fail(`${label} record is not a regular events file`)
    const chunk = Buffer.allocUnsafe(64 * 1024)
    const target: Buffer[] = []
    let targetBytes = 0
    let line = 0
    const append = (value: Buffer): void => {
      if (line !== seq || value.length === 0) return
      targetBytes += value.length
      if (targetBytes > 16 * 1024 * 1024) fail(`${label} record event exceeds the evidence line limit`)
      target.push(Buffer.from(value))
    }
    const parseTarget = (): JsonObject => {
      const bytes = Buffer.concat(target)
      if (bytes.includes(0x0d) || bytes.includes(0x0a)) fail(`${label} record event is not one JSON line`)
      const event = parseJson(bytes, `${label} record event at seq ${seq}`)
      if (safeInteger(event.seq, `${label} record event seq`) !== seq) {
        fail(`${label} record line ${seq + 1} does not name seq ${seq}`)
      }
      hex64(event.hash, `${label} record event hash`)
      return event
    }
    for (;;) {
      const count = readSync(fd, chunk, 0, chunk.length, null)
      if (count === 0) break
      let start = 0
      for (;;) {
        const newline = chunk.indexOf(0x0a, start)
        if (newline < 0 || newline >= count) break
        append(chunk.subarray(start, newline))
        if (line === seq) return parseTarget()
        line += 1
        start = newline + 1
      }
      append(chunk.subarray(start, count))
    }
    if (line === seq && targetBytes > 0) return parseTarget()
    return fail(`${label} record does not contain seq ${seq}`)
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("release evidence:")) throw error
    return fail(`${label} record prefix is unavailable or unsafe: ${error instanceof Error ? error.message : String(error)}`)
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function recordEventHashAt(recordRoot: string, seq: number, label: string): string {
  return hex64(recordEventAt(recordRoot, seq, label).hash, `${label} record event hash`)
}

function recordPrefix(recordRoot: string, cutSeq: number, label: string): JsonObject[] {
  if (!isAbsolute(recordRoot) || resolve(recordRoot) !== recordRoot) {
    fail(`${label} record root must be one canonical absolute path`)
  }
  const path = join(recordRoot, "events.jsonl")
  rejectSymlinkComponents(path)
  let fd: number | undefined
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size > 512 * 1024 * 1024) {
      fail(`${label} record is not one bounded regular events file`)
    }
    const bytes = readFileSync(fd)
    if (!bytes.length || bytes.at(-1) !== 0x0a || bytes.includes(0x0d)) {
      fail(`${label} record is empty, torn, or contains CR bytes`)
    }
    const lines = bytes.subarray(0, -1).toString("utf8").split("\n")
    if (lines.length <= cutSeq || lines.slice(0, cutSeq + 1).some(line => !line)) {
      fail(`${label} record does not contain the complete requested prefix`)
    }
    return lines.slice(0, cutSeq + 1).map((line, seq) => {
      const event = parseJson(Buffer.from(line, "utf8"), `${label} record event ${seq}`)
      if (safeInteger(event.seq, `${label} record event ${seq}.seq`) !== seq) {
        fail(`${label} record prefix is not zero-based and contiguous`)
      }
      return event
    })
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("release evidence:")) throw error
    return fail(`${label} record prefix is unavailable or unsafe: ${error instanceof Error ? error.message : String(error)}`)
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function parseJson(bytes: Buffer, label: string): JsonObject {
  try {
    return object(JSON.parse(bytes.toString("utf8")), label)
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("release evidence:")) throw error
    fail(`${label} is not one JSON object`)
  }
}

function safeRelativePath(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0 || value.startsWith("/") ||
      value.includes("\\") || value.includes("\r") || value.includes("\n") ||
      value.split("/").some(part => !part || part === "." || part === "..")) {
    fail(`${label} must be a safe relative path`)
  }
  return value
}

function artifactReference(value: unknown, label: string): ArtifactReference {
  const ref = object(value, label)
  exactKeys(ref, ["path", "sha256"], label)
  return {
    path: safeRelativePath(ref.path, `${label}.path`),
    sha256: hex64(ref.sha256, `${label}.sha256`),
  }
}

function readOpaqueArtifact(
  dossierRoot: string,
  reference: ArtifactReference,
  label: string,
): { path: string; bytes: Buffer } {
  const path = resolve(dossierRoot, reference.path)
  const rel = relative(dossierRoot, path)
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    fail(`${label} path escapes or aliases the evidence dossier`)
  }
  const bytes = readRegularFile(path, label)
  if (sha256(bytes) !== reference.sha256) fail(`${label} bytes do not match their pinned SHA-256`)
  return { path, bytes }
}

function readArtifact(
  dossierRoot: string,
  reference: ArtifactReference,
  label: string,
): { path: string; json: JsonObject; bytes: Buffer } {
  const artifact = readOpaqueArtifact(dossierRoot, reference, label)
  return { ...artifact, json: parseJson(artifact.bytes, label) }
}

function exactRoster(value: unknown, expected: readonly string[], label: string): JsonObject {
  const result = object(value, label)
  const actual = Object.keys(result).sort()
  const wanted = [...expected].sort()
  if (actual.length !== wanted.length || actual.some((key, index) => key !== wanted[index])) {
    fail(`${label} does not cover the exact required roster`)
  }
  return result
}

function cleanComparator(value: unknown, label: string): void {
  const row = object(value, label)
  exactKeys(row, ["compared", "mismatches", "mismatchCount", "onlyInReal", "onlyInProjected"], label)
  safeInteger(row.compared, `${label}.compared`)
  const mismatchCount = safeInteger(row.mismatchCount, `${label}.mismatchCount`)
  const onlyInReal = safeInteger(row.onlyInReal, `${label}.onlyInReal`)
  const onlyInProjected = safeInteger(row.onlyInProjected, `${label}.onlyInProjected`)
  if (!Array.isArray(row.mismatches) || row.mismatches.length !== 0 ||
      onlyInReal !== 0 || onlyInProjected !== 0 || mismatchCount !== 0) {
    fail(`${label} contains a projection mismatch`)
  }
}

interface VerificationCommitment {
  rulesetAuthorization: string
  transitionCompatibilities: string
  coinEffectCompatibilities: string
  ingotManifestProfiles: string
  bedrockCommitment: string
}

function sameVerificationCommitment(
  actual: VerificationCommitment,
  expected: VerificationCommitment,
  label: string,
): void {
  if (canonical(actual) !== canonical(expected)) {
    fail(`${label} does not agree on exact replay authorization, compatibility, ingot, and bedrock provenance`)
  }
}

interface RegisteredRuleset {
  status: string
  protocols: number[]
}

function registeredRulesets(sourceRoot: string): Map<string, RegisteredRuleset> {
  const index = parseJson(
    readRegularFile(join(sourceRoot, "rulesets", "index.json"), "release ruleset registry"),
    "release ruleset registry",
  )
  if (index.format !== 1 || !Array.isArray(index.artifacts)) fail("release ruleset registry is malformed")
  const registered = new Map<string, RegisteredRuleset>()
  for (const [position, value] of index.artifacts.entries()) {
    const entry = object(value, `release ruleset registry entry ${position}`)
    const hash = hex64(entry.rulesetHash, `release ruleset registry entry ${position}.rulesetHash`)
    if (registered.has(hash) || entry.path !== `rulesets/${hash}` ||
        !["candidate", "compatibility-baseline", "unrecoverable"].includes(String(entry.status)) ||
        !Array.isArray(entry.protocols) || entry.protocols.some(protocol => protocol !== 1 && protocol !== 2) ||
        new Set(entry.protocols).size !== entry.protocols.length) {
      fail(`release ruleset registry entry ${position} is duplicated or malformed`)
    }
    registered.set(hash, { status: String(entry.status), protocols: [...entry.protocols] as number[] })
  }
  return registered
}

function requireUsableRuleset(
  hash: string,
  registered: ReadonlyMap<string, RegisteredRuleset>,
  label: string,
): void {
  const entry = registered.get(hash)
  if (!entry || entry.status === "unrecoverable" || !entry.protocols.includes(2)) {
    fail(`${label} is not one registered usable protocol-v2 ruleset`)
  }
}

function canonicalRulesetAuthorization(recordRoot: string, cutSeq: number, label: string): JsonObject {
  const events = recordPrefix(recordRoot, cutSeq, label)
  let firstPolicySeq: number | null = null
  let activeRuleset = LEGACY_PROTOCOL_V2_RULESET_HASH as string
  let legacyUnboundDecisions = 0
  const isPolicy = (event: JsonObject): boolean => {
    const payload = event.payload
    return event.kind === "DIAL_SET" && payload !== null && typeof payload === "object" &&
      !Array.isArray(payload) && (payload as JsonObject).key === PROTOCOL_V2_ACTIVE_RULESET
  }
  const applyPolicy = (event: JsonObject): void => {
    const payload = object(event.payload, `${label} ruleset policy payload`)
    const target = hex64(payload.value, `${label} ruleset policy target`)
    firstPolicySeq ??= safeInteger(event.seq, `${label} ruleset policy seq`)
    activeRuleset = target
  }
  for (let position = 1; position < events.length;) {
    const event = events[position]
    if (event.protocol !== 2) {
      if (isPolicy(event)) applyPolicy(event)
      position += 1
      continue
    }
    const cause = object(event.cause, `${label} protocol-v2 cause`)
    const command = object(cause.command, `${label} protocol-v2 command`)
    if (typeof command.actor !== "string" || typeof command.id !== "string") {
      fail(`${label} protocol-v2 command has no canonical identity`)
    }
    const identity = commandIdentityV2(command as { actor: string; id: string })
    const group: JsonObject[] = []
    while (position < events.length && events[position].protocol === 2) {
      const candidateCause = object(events[position].cause, `${label} protocol-v2 cause`)
      const candidateCommand = object(candidateCause.command, `${label} protocol-v2 command`)
      if (typeof candidateCommand.actor !== "string" || typeof candidateCommand.id !== "string" ||
          commandIdentityV2(candidateCommand as { actor: string; id: string }) !== identity) break
      group.push(events[position])
      position += 1
    }
    const policies = group.filter(isPolicy)
    if (policies.length > 1) fail(`${label} protocol-v2 decision changes the ruleset policy more than once`)
    if (policies.length) applyPolicy(policies[0])
    else if (firstPolicySeq === null) legacyUnboundDecisions += 1
  }
  return {
    profile: PROTOCOL_V2_RULESET_AUTHORIZATION_PROFILE,
    legacyFallback: LEGACY_PROTOCOL_V2_RULESET_HASH,
    legacyUnboundDecisions,
    firstPolicySeq,
    active: {
      rulesetHash: activeRuleset,
      source: firstPolicySeq === null ? "legacy-fallback" : "recorded-dial",
    },
  }
}

function validateRulesetAuthorization(
  value: unknown,
  cutSeq: number,
  recordRoot: string,
  registered: ReadonlyMap<string, RegisteredRuleset>,
  label: string,
): void {
  const policy = object(value, label)
  exactKeys(policy, [
    "profile", "legacyFallback", "legacyUnboundDecisions", "firstPolicySeq", "active",
  ], label)
  if (policy.profile !== PROTOCOL_V2_RULESET_AUTHORIZATION_PROFILE ||
      policy.legacyFallback !== LEGACY_PROTOCOL_V2_RULESET_HASH) {
    fail(`${label} names an unknown authorization profile or legacy fallback`)
  }
  const legacyUnbound = safeInteger(policy.legacyUnboundDecisions, `${label}.legacyUnboundDecisions`)
  if (legacyUnbound > cutSeq) fail(`${label}.legacyUnboundDecisions exceeds the record cut`)
  let firstPolicySeq: number | null = null
  if (policy.firstPolicySeq !== null) {
    firstPolicySeq = safeInteger(policy.firstPolicySeq, `${label}.firstPolicySeq`)
    if (firstPolicySeq < 1 || firstPolicySeq > cutSeq) fail(`${label}.firstPolicySeq is outside the record cut`)
  }
  const active = object(policy.active, `${label}.active`)
  exactKeys(active, ["rulesetHash", "source"], `${label}.active`)
  const activeHash = hex64(active.rulesetHash, `${label}.active.rulesetHash`)
  if (firstPolicySeq === null) {
    if (active.source !== "legacy-fallback" || activeHash !== LEGACY_PROTOCOL_V2_RULESET_HASH) {
      fail(`${label} active selector contradicts the absence of a recorded policy`)
    }
  } else if (active.source !== "recorded-dial") {
    fail(`${label} active selector contradicts its recorded policy sequence`)
  }
  requireUsableRuleset(LEGACY_PROTOCOL_V2_RULESET_HASH, registered, `${label}.legacyFallback`)
  requireUsableRuleset(activeHash, registered, `${label}.active.rulesetHash`)
  if (canonical(policy) !== canonical(canonicalRulesetAuthorization(recordRoot, cutSeq, label))) {
    fail(`${label} does not match the ruleset policy derived from the canonical record`)
  }
}

function validateExactProfileObjects(
  value: unknown,
  allowedValues: readonly object[],
  label: string,
): void {
  if (!Array.isArray(value)) fail(`${label} must be an array`)
  const allowed = new Map(allowedValues.map(profile => {
    const row = object(profile, `${label} registered profile`)
    if (typeof row.profile !== "string") fail(`${label} registry has a malformed profile`)
    return [row.profile, canonical(row)] as const
  }))
  const selected = new Set<string>()
  for (const [position, candidate] of value.entries()) {
    const row = object(candidate, `${label}[${position}]`)
    if (typeof row.profile !== "string" || selected.has(row.profile) ||
        allowed.get(row.profile) !== canonical(row)) {
      fail(`${label} contains an unknown, changed, or duplicate profile`)
    }
    selected.add(row.profile)
  }
}

function validateIngotProfiles(value: unknown, label: string): void {
  if (!Array.isArray(value)) fail(`${label} must be an array`)
  const allowed = new Set<string>([
    INGOT_MANIFEST_V1_STAGING_PROFILE,
    INGOT_MANIFEST_V2_PRE_RATIFICATION_PROFILE,
  ])
  const selected = new Set<string>()
  for (const profile of value) {
    if (typeof profile !== "string" || !allowed.has(profile) || selected.has(profile)) {
      fail(`${label} contains an unknown or duplicate profile`)
    }
    selected.add(profile)
  }
}

function releaseBedrockHash(
  sourceRoot: string,
  environment: "production" | "staging",
): string {
  const bedrockName = environment === "production"
    ? "systema-bedrock-provenance-v1.json"
    : "systema-staging-bedrock-provenance-v1.json"
  return sha256(readRegularFile(
    join(sourceRoot, "records", bedrockName), `${environment} release bedrock manifest`,
  ))
}

function validateBedrockCommitment(
  value: unknown,
  environment: "production" | "staging",
  cutSeq: number,
  sourceRoot: string,
  recordRoot: string,
  label: string,
): void {
  const commitment = object(value, label)
  exactKeys(
    commitment,
    ["attestationSeq", "attestationHash", "manifestHash", "governanceAtCommit"],
    label,
  )
  const attestationSeq = safeInteger(commitment.attestationSeq, `${label}.attestationSeq`)
  const attestationHash = hex64(commitment.attestationHash, `${label}.attestationHash`)
  const governanceAtCommit = hex64(commitment.governanceAtCommit, `${label}.governanceAtCommit`)
  const manifestHash = hex64(commitment.manifestHash, `${label}.manifestHash`)
  if (attestationSeq < 1 || attestationSeq > cutSeq ||
      manifestHash !== releaseBedrockHash(sourceRoot, environment)) {
    fail(`${label} is not bound to the realm's release bedrock manifest and record cut`)
  }
  const event = recordEventAt(recordRoot, attestationSeq, `${label} attestation`)
  const payload = object(event.payload, `${label} attestation payload`)
  if (event.hash !== attestationHash || event.kind !== "ATTESTATION" ||
      event.actor !== governanceAtCommit || payload.actId !== BEDROCK_ATTESTATION_ID ||
      payload.actHash !== manifestHash) {
    fail(`${label} does not match the canonical governance ATTESTATION event`)
  }
}

function validateVerificationCommitment(
  value: JsonObject,
  environment: "production" | "staging",
  cutSeq: number,
  sourceRoot: string,
  recordRoot: string,
  registered: ReadonlyMap<string, RegisteredRuleset>,
  label: string,
): VerificationCommitment {
  validateRulesetAuthorization(
    value.rulesetAuthorization,
    cutSeq,
    recordRoot,
    registered,
    `${label}.rulesetAuthorization`,
  )
  validateExactProfileObjects(
    value.transitionCompatibilities,
    [STAGING_SMELT_133187_COMPATIBILITY],
    `${label}.transitionCompatibilities`,
  )
  validateExactProfileObjects(
    value.coinEffectCompatibilities,
    COIN_EFFECT_COMPATIBILITY_PROFILES,
    `${label}.coinEffectCompatibilities`,
  )
  validateIngotProfiles(value.ingotManifestProfiles, `${label}.ingotManifestProfiles`)
  const expectedTransition = environment === "staging" && cutSeq >= STAGING_SMELT_133187_COMPATIBILITY.eventSeq
    ? [STAGING_SMELT_133187_COMPATIBILITY]
    : []
  if (canonical(value.transitionCompatibilities) !== canonical(expectedTransition)) {
    fail(`${label}.transitionCompatibilities omits, adds, or reorders the exact realm/cut profile set`)
  }
  const realmCoinProfile = COIN_EFFECT_COMPATIBILITY_PROFILES.find(profile =>
    profile.profile === `systema.coin-effects.${environment === "production" ? "prod" : "staging"}-pretrace.v1`)
  if (!realmCoinProfile) fail(`${label} has no registered realm coin-effect compatibility profile`)
  const coinBoundary = realmCoinProfile.spans.at(-1)?.throughSeq ?? Number.MAX_SAFE_INTEGER
  const expectedCoinProfiles = cutSeq >= coinBoundary ? [realmCoinProfile] : []
  if (canonical(value.coinEffectCompatibilities) !== canonical(expectedCoinProfiles)) {
    fail(`${label}.coinEffectCompatibilities omits, adds, or reorders the exact realm/cut profile set`)
  }
  const expectedIngotProfiles = environment === "staging"
    ? [
      ...(cutSeq >= 17_563 ? [INGOT_MANIFEST_V1_STAGING_PROFILE] : []),
      ...(cutSeq >= 114_160 ? [INGOT_MANIFEST_V2_PRE_RATIFICATION_PROFILE] : []),
    ]
    : []
  if (canonical(value.ingotManifestProfiles) !== canonical(expectedIngotProfiles)) {
    fail(`${label}.ingotManifestProfiles omits, adds, or reorders the exact retained realm profile set`)
  }
  if (cutSeq === 0) {
    if (value.bedrockCommitment !== null) {
      fail(`${label}.bedrockCommitment must be null at a genesis-only cut`)
    }
  } else {
    validateBedrockCommitment(
      value.bedrockCommitment,
      environment,
      cutSeq,
      sourceRoot,
      recordRoot,
      `${label}.bedrockCommitment`,
    )
  }
  return {
    rulesetAuthorization: canonical(value.rulesetAuthorization),
    transitionCompatibilities: canonical(value.transitionCompatibilities),
    coinEffectCompatibilities: canonical(value.coinEffectCompatibilities),
    ingotManifestProfiles: canonical(value.ingotManifestProfiles),
    bedrockCommitment: canonical(value.bedrockCommitment),
  }
}

function validateReconstruction(
  receipt: JsonObject,
  kingdom: "prod" | "staging",
  observation: ReleaseTierObservation,
  releaseId: string,
  sourceRoot: string,
  recordRoot: string,
  now: number,
): VerificationCommitment {
  exactKeys(receipt, [
    "schema", "kingdom", "completedAt", "clean", "cut", "tables", "exclusions",
    "verification", "evidence",
  ], `${kingdom} reconstruction`)
  if (receipt.schema !== "systema.replay-parity.v1" || receipt.kingdom !== kingdom || receipt.clean !== true) {
    fail(`${kingdom} reconstruction is not one clean replay-parity v1 receipt`)
  }
  currentTimestamp(receipt.completedAt, `${kingdom} reconstruction.completedAt`, now, MAX_AGE_MS.reconstruction)
  const cut = object(receipt.cut, `${kingdom} reconstruction.cut`)
  exactKeys(cut, ["seq", "hash", "ts", "stable"], `${kingdom} reconstruction.cut`)
  const cutSeq = safeInteger(cut.seq, `${kingdom} reconstruction.cut.seq`)
  timestamp(cut.ts, `${kingdom} reconstruction.cut.ts`)
  if (cut.stable !== true || cutSeq !== observation.seq ||
      hex64(cut.hash, `${kingdom} reconstruction.cut.hash`) !== observation.hash) {
    fail(`${kingdom} reconstruction does not name the exact stable observed record cut`)
  }
  const evidence = object(receipt.evidence, `${kingdom} reconstruction.evidence`)
  exactKeys(evidence, [
    "baselineStatementSha256", "referenceStatementSha256", "releaseId",
    "referenceDumpSha256", "scratchDatabaseIdentity", "reviewMode",
  ], `${kingdom} reconstruction.evidence`)
  if (evidence.releaseId !== releaseId) fail(`${kingdom} reconstruction names another release`)
  if (evidence.reviewMode !== "independent" && evidence.reviewMode !== "single-keeper") {
    fail(`${kingdom} reconstruction.evidence.reviewMode must say whether one keeper reviewed alone`)
  }
  for (const field of [
    "baselineStatementSha256", "referenceStatementSha256", "referenceDumpSha256",
    "scratchDatabaseIdentity",
  ]) hex64(evidence[field], `${kingdom} reconstruction.evidence.${field}`)
  const verification = object(receipt.verification, `${kingdom} reconstruction.verification`)
  exactKeys(verification, [
    "events", "rulesets", "mode", "commandAuthProfile", "rulesetAuthorization",
    "transitionCompatibilities", "coinEffectCompatibilities", "ingotManifestProfiles",
    "bedrockCommitment",
  ], `${kingdom} reconstruction.verification`)
  const registered = registeredRulesets(sourceRoot)
  if (verification.mode !== "constitutional-mixed" ||
      safeInteger(verification.events, `${kingdom} reconstruction.verification.events`) !== observation.seq + 1 ||
      verification.commandAuthProfile !== COMMAND_AUTH_V2_PROFILE ||
      !Array.isArray(verification.rulesets)) {
    fail(`${kingdom} reconstruction lacks retained-ruleset and projection verification evidence`)
  }
  const selectedRulesets = new Set<string>()
  for (const [position, value] of verification.rulesets.entries()) {
    const hash = hex64(value, `${kingdom} reconstruction.verification.rulesets[${position}]`)
    if (selectedRulesets.has(hash)) fail(`${kingdom} reconstruction rulesets contain a duplicate`)
    selectedRulesets.add(hash)
    requireUsableRuleset(hash, registered, `${kingdom} reconstruction ruleset ${hash}`)
  }
  if (cutSeq > 0 && selectedRulesets.size === 0) {
    fail(`${kingdom} reconstruction for a non-genesis cut names no retained ruleset`)
  }
  const environment = kingdom === "prod" ? "production" : "staging"
  const commitment = validateVerificationCommitment(
    verification,
    environment,
    cutSeq,
    sourceRoot,
    recordRoot,
    registered,
    `${kingdom} reconstruction.verification`,
  )
  if (canonical(receipt.exclusions) !== canonical(REPLAY_COMPARISON_EXCLUSIONS)) {
    fail(`${kingdom} reconstruction.exclusions differ from the release comparator contract`)
  }
  const tables = exactRoster(receipt.tables, RECONSTRUCTION_TABLES, `${kingdom} reconstruction.tables`)
  for (const name of RECONSTRUCTION_TABLES) cleanComparator(tables[name], `${kingdom} reconstruction.tables.${name}`)
  return commitment
}

function cleanShadowComparator(value: unknown, label: string): void {
  const row = object(value, label)
  exactKeys(row, ["compared", "mismatches", "mismatchCount", "onlyInReal", "onlyInProjected"], label)
  if (safeInteger(row.compared, `${label}.compared`) < 0 ||
      safeInteger(row.onlyInReal, `${label}.onlyInReal`) !== 0 ||
      safeInteger(row.onlyInProjected, `${label}.onlyInProjected`) !== 0 ||
      safeInteger(row.mismatchCount, `${label}.mismatchCount`) !== 0 ||
      !Array.isArray(row.mismatches) || row.mismatches.length !== 0) {
    fail(`${label} contains a projection mismatch`)
  }
}

function validateRetainedBaseline(
  value: JsonObject,
  expectedProfile: { rows: number; digest: string } | undefined,
  label: string,
): void {
  const rows = safeInteger(value.rows, `${label}.rows`)
  const digest = hex64(value.digest, `${label}.digest`)
  if (value.retained !== true) fail(`${label} is not an exact retained whole set`)
  const baseline = object(value.baseline, `${label}.baseline`)
  exactKeys(baseline, ["rows", "digest"], `${label}.baseline`)
  const baselineRows = safeInteger(baseline.rows, `${label}.baseline.rows`)
  const baselineDigest = hex64(baseline.digest, `${label}.baseline.digest`)
  if (baselineRows !== rows || baselineDigest !== digest) {
    fail(`${label}.baseline does not bind the observed whole-set rows and digest`)
  }
  if (expectedProfile && canonical(baseline) !== canonical(expectedProfile)) {
    fail(`${label}.baseline differs from this release's genesis-bound retained profile`)
  }
}

const fixedUncountedSummaryNames = new Set([
  "acts.retainedMissingProjection(uncounted)",
  "canonicalLabels.preLayerEntry(uncounted)",
  "identities.noKeyGenesisRelic(uncounted)",
  "coins.chainFreeze(uncounted)",
  "gallery.retainedBaseline(uncounted)",
  "ingots.retainedBaseline(uncounted)",
  "projectionIntegrity.historicalAccountWithoutKey(uncounted)",
  "projectionIntegrity.orphanKey(uncounted)",
])

function validateCleanSummaryNames(summary: JsonObject, label: string): void {
  const allowed = new Set(fixedUncountedSummaryNames)
  for (const family of SHADOW_RETAINED_FAMILIES) allowed.add(`retained.${family}(uncounted)`)
  for (const family of SHADOW_AUTHORITATIVE_FAMILIES) {
    allowed.add(`authoritative.${family}.retainedRemainder(uncounted)`)
  }
  for (const [name, value] of Object.entries(summary)) {
    if (name === "total") continue
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
      fail(`${label}.${name} is not a generator-emitted positive counter`)
    }
    if (name.endsWith("(expected)") || (!allowed.has(name) && name !== "rep.overMilliTolerance")) {
      fail(`${label}.${name} is not one exact reviewed exclusion counter`)
    }
  }
}

function validateShadowReport(
  report: JsonObject,
  tier: "prod" | "staging",
  observation: ReleaseTierObservation,
  releaseId: string,
  sourceRoot: string,
  recordRoot: string,
  now: number,
): { generatedAt: number; commitment: VerificationCommitment } {
  exactKeys(report, [
    "atSeq", "summary", "caps", "acts", "canonicalLabels", "houses", "lineages",
    "identities", "projectionIntegrity", "coins", "rep", "votes", "stakes", "gallery",
    "ingots", "credentials", "authoritative", "retained", "clean", "releaseId", "generatedAt",
    "atHash", "databaseInstance", "events", "dialDrift", "rulesetAuthorization",
    "transitionCompatibilities", "coinEffectCompatibilities", "ingotManifestProfiles",
    "bedrockCommitment", "keylessVotersExcluded", "authoritativeRemainders",
  ], `${tier} shadow report`)
  if (report.clean !== true || report.releaseId !== releaseId ||
      safeInteger(report.atSeq, `${tier} shadow report.atSeq`) !== observation.seq ||
      hex64(report.atHash, `${tier} shadow report.atHash`) !== observation.hash ||
      hex64(report.databaseInstance, `${tier} shadow report.databaseInstance`) !== observation.databaseInstance) {
    fail(`${tier} shadow report is not clean at the exact observed projection and database instance`)
  }
  const generatedAt = currentTimestamp(
    report.generatedAt, `${tier} shadow report.generatedAt`, now, MAX_AGE_MS.shadow,
  )
  const caps = object(report.caps, `${tier} shadow report.caps`)
  exactKeys(caps, ["perCategory"], `${tier} shadow report.caps`)
  if (safeInteger(caps.perCategory, `${tier} shadow report.caps.perCategory`) < 1) {
    fail(`${tier} shadow report has an invalid category evidence cap`)
  }
  safeInteger(report.keylessVotersExcluded, `${tier} shadow report.keylessVotersExcluded`)
  const summary = object(report.summary, `${tier} shadow report.summary`)
  if (summary.total !== 0 || Object.values(summary).some(value =>
    typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)) {
    fail(`${tier} shadow report contains a counted projection divergence`)
  }
  validateCleanSummaryNames(summary, `${tier} shadow report.summary`)
  const computedTotal = Object.entries(summary).filter(([name]) =>
    name !== "total" && name !== "rep.overMilliTolerance" &&
    !name.endsWith("(uncounted)") && !name.endsWith("(expected)"))
    .reduce((total, [, value]) => total + (value as number), 0)
  if (computedTotal !== summary.total || report.events !== observation.seq + 1) {
    fail(`${tier} shadow report is incomplete or its total is not reproducible`)
  }
  if (!Array.isArray(report.dialDrift) || report.dialDrift.length !== 0) {
    fail(`${tier} shadow report contains runtime dial drift`)
  }
  const environment = tier === "prod" ? "production" : "staging"
  const commitment = validateVerificationCommitment(
    report,
    environment,
    observation.seq,
    sourceRoot,
    recordRoot,
    registeredRulesets(sourceRoot),
    `${tier} shadow report`,
  )
  for (const field of [
    "canonicalLabels", "houses", "lineages", "identities", "rep", "votes",
    "stakes", "gallery", "ingots", "credentials",
  ]) {
    if (!Array.isArray(report[field]) || (report[field] as unknown[]).length !== 0) {
      fail(`${tier} shadow report contains ${field} divergence evidence despite its clean flag`)
    }
  }
  if (!Array.isArray(report.coins) || (report.coins as unknown[]).some(value => {
    const row = object(value, `${tier} shadow report.coins`)
    exactKeys(row, ["fingerprint", "shadowBase", "liveBase", "deltaBase"], `${tier} shadow report.coins`)
    return typeof row.fingerprint !== "string" || typeof row.shadowBase !== "string" ||
      typeof row.liveBase !== "string" || typeof row.deltaBase !== "string"
  }) || (summary["coins.chainFreeze(uncounted)"] ?? 0) !== report.coins.length) {
    fail(`${tier} shadow report has unbound chain-freeze exclusion evidence`)
  }
  if (!Array.isArray(report.projectionIntegrity)) {
    fail(`${tier} shadow report projection-integrity evidence must be an array`)
  }
  const integrityCounts = new Map<string, number>()
  for (const value of report.projectionIntegrity) {
    const row = object(value, `${tier} shadow report.projectionIntegrity`)
    exactKeys(row, ["key", "kind", "detail", "counted"], `${tier} shadow report.projectionIntegrity`)
    if (row.counted !== false || (row.kind !== "historicalAccountWithoutKey" && row.kind !== "orphanKey") ||
        typeof row.key !== "string" || typeof row.detail !== "string") {
      fail(`${tier} shadow report contains an unreviewed projection-integrity exclusion`)
    }
    const counter = `projectionIntegrity.${row.kind}(uncounted)`
    integrityCounts.set(counter, (integrityCounts.get(counter) ?? 0) + 1)
  }
  for (const [counter, count] of integrityCounts) {
    const reported = safeInteger(summary[counter], `${tier} shadow report.summary.${counter}`)
    if (reported < count || count !== Math.min(reported, caps.perCategory as number)) {
      fail(`${tier} shadow report projection-integrity evidence is not cap/count consistent`)
    }
  }
  for (const counter of [
    "projectionIntegrity.historicalAccountWithoutKey(uncounted)",
    "projectionIntegrity.orphanKey(uncounted)",
  ]) {
    if (summary[counter] !== undefined && !integrityCounts.has(counter)) {
      fail(`${tier} shadow report summary names omitted projection-integrity evidence`)
    }
  }
  const acts = object(report.acts, `${tier} shadow report.acts`)
  exactKeys(acts, ["missingInShadow", "missingInLive", "statusMismatch", "shapeMismatch"], `${tier} shadow report.acts`)
  for (const field of ["missingInShadow", "missingInLive", "statusMismatch", "shapeMismatch"]) {
    if (!Array.isArray(acts[field]) || (acts[field] as unknown[]).length !== 0) {
      fail(`${tier} shadow report contains act divergence evidence despite its clean flag`)
    }
  }
  const authoritative = exactRoster(
    report.authoritative, SHADOW_AUTHORITATIVE_FAMILIES, `${tier} shadow report.authoritative`,
  )
  for (const family of SHADOW_AUTHORITATIVE_FAMILIES) {
    cleanShadowComparator(authoritative[family], `${tier} shadow report.authoritative.${family}`)
  }
  const retained = exactRoster(report.retained, SHADOW_RETAINED_FAMILIES, `${tier} shadow report.retained`)
  const genesisHash = recordEventHashAt(recordRoot, 0, `${tier} canonical genesis`)
  for (const family of SHADOW_RETAINED_FAMILIES) {
    const status = object(retained[family], `${tier} shadow report.retained.${family}`)
    exactKeys(status, ["category", "rows", "digest", "retained", "baseline"], `${tier} shadow report.retained.${family}`)
    if (status.category !== family) {
      fail(`${tier} shadow report has unproved retained ${family} rows`)
    }
    validateRetainedBaseline(
      status,
      retainedProjectionProfile(genesisHash, family as Parameters<typeof retainedProjectionProfile>[1]),
      `${tier} shadow report.retained.${family}`,
    )
    const counter = `retained.${family}(uncounted)`
    const rows = status.rows as number
    if ((summary[counter] ?? 0) !== (rows > 0 ? rows : 0)) {
      fail(`${tier} shadow report retained ${family} summary does not bind its baseline rows`)
    }
  }
  if (!Array.isArray(report.authoritativeRemainders) ||
      report.authoritativeRemainders.length !== SHADOW_AUTHORITATIVE_FAMILIES.length) {
    fail(`${tier} shadow report lacks the exact authoritative-remainder roster`)
  }
  const remainders = new Map<string, JsonObject>()
  for (const value of report.authoritativeRemainders) {
    const row = object(value, `${tier} shadow authoritative remainder`)
    exactKeys(row, ["category", "rows", "digest", "retained", "baseline"], `${tier} shadow authoritative remainder`)
    if (typeof row.category !== "string" || remainders.has(row.category)) {
      fail(`${tier} shadow authoritative remainder categories are malformed or duplicated`)
    }
    remainders.set(row.category, row)
  }
  for (const family of SHADOW_AUTHORITATIVE_FAMILIES) {
    const row = remainders.get(family)
    if (!row) {
      fail(`${tier} shadow report has unproved authoritative ${family} remainder rows`)
    }
    validateRetainedBaseline(
      row,
      retainedAuthoritativeRemainderProfile(
        genesisHash,
        family as Parameters<typeof retainedAuthoritativeRemainderProfile>[1],
      ),
      `${tier} shadow authoritative remainder.${family}`,
    )
    const counter = `authoritative.${family}.retainedRemainder(uncounted)`
    const rows = row.rows as number
    if ((summary[counter] ?? 0) !== (rows > 0 ? rows : 0)) {
      fail(`${tier} shadow authoritative ${family} summary does not bind its baseline rows`)
    }
  }
  return { generatedAt, commitment }
}

function validateShadowStatus(
  status: JsonObject,
  reportSha256: string,
  tier: "prod" | "staging",
  observation: ReleaseTierObservation,
  releaseId: string,
  now: number,
  reportAt: number,
): void {
  exactKeys(status, ["schema", "check", "outcome", "at", "releaseId", "detail", "facts"], `${tier} shadow status`)
  if (status.schema !== "systema.ops-status.v1" || status.check !== `shadow-diff-${tier}` ||
      status.outcome !== "ok" || status.releaseId !== releaseId) {
    fail(`${tier} shadow status is not a successful release-bound ops receipt`)
  }
  const statusAt = currentTimestamp(status.at, `${tier} shadow status.at`, now, MAX_AGE_MS.shadow)
  if (statusAt < reportAt) fail(`${tier} shadow status predates its detailed report`)
  const facts = object(status.facts, `${tier} shadow status.facts`)
  exactKeys(
    facts,
    ["tier", "clean", "cut", "databaseInstance", "reportSha256", "total", "retentionLimit"],
    `${tier} shadow status.facts`,
  )
  const cut = object(facts.cut, `${tier} shadow status.facts.cut`)
  exactKeys(cut, ["seq", "hash"], `${tier} shadow status.facts.cut`)
  if (facts.tier !== tier || facts.clean !== true || facts.total !== 0 ||
      safeInteger(cut.seq, `${tier} shadow status cut.seq`) !== observation.seq ||
      hex64(cut.hash, `${tier} shadow status cut.hash`) !== observation.hash ||
      hex64(facts.databaseInstance, `${tier} shadow status databaseInstance`) !== observation.databaseInstance ||
      hex64(facts.reportSha256, `${tier} shadow status reportSha256`) !== reportSha256 ||
      safeInteger(facts.retentionLimit, `${tier} shadow status retentionLimit`) < 1) {
    fail(`${tier} shadow status does not bind the exact clean detailed projection report`)
  }
}

export interface MigrationInventoryRow {
  migrationName: string
  checksum: string
}

export function migrationInventory(sourceRoot: string): MigrationInventoryRow[] {
  const migrationsRoot = resolve(sourceRoot, "prisma", "migrations")
  rejectSymlinkComponents(migrationsRoot)
  let entries
  try { entries = readdirSync(migrationsRoot, { withFileTypes: true }) }
  catch (error) { fail(`cannot read release migrations: ${error instanceof Error ? error.message : String(error)}`) }
  const unexpected = entries.filter(entry => entry.name !== "migration_lock.toml" && !entry.isDirectory())
  if (unexpected.length) fail(`release migrations contain unexpected entries: ${unexpected.map(row => row.name).join(", ")}`)
  const rows = entries.filter(entry => entry.isDirectory()).map(entry => {
    if (!MIGRATION_NAME.test(entry.name)) fail(`release migration has a non-canonical name: ${entry.name}`)
    const directory = join(migrationsRoot, entry.name)
    if (lstatSync(directory).isSymbolicLink()) fail(`release migration directory is a symlink: ${entry.name}`)
    const children = readdirSync(directory, { withFileTypes: true })
    if (children.length !== 1 || children[0].name !== "migration.sql" || !children[0].isFile()) {
      fail(`release migration ${entry.name} must contain exactly one regular migration.sql`)
    }
    const sql = readRegularFile(join(directory, "migration.sql"), `release migration ${entry.name}`)
    return { migrationName: entry.name, checksum: sha256(sql) }
  }).sort((a, b) => a.migrationName.localeCompare(b.migrationName))
  if (!rows.length) fail("release migration inventory is empty")
  return rows
}

function nullableTimestamp(value: unknown, label: string): number | null {
  return value === null ? null : timestamp(value, label)
}

function validateMigrations(
  receipt: JsonObject,
  environment: "production" | "staging",
  observation: ReleaseTierObservation,
  releaseId: string,
  expected: readonly MigrationInventoryRow[],
  now: number,
): void {
  exactKeys(receipt, [
    "schema", "environment", "releaseId", "checkedAt", "databaseInstance", "projection", "rows",
  ], `${environment} migration receipt`)
  if (receipt.schema !== "systema.migration-parity.v1" || receipt.environment !== environment ||
      receipt.releaseId !== releaseId ||
      hex64(receipt.databaseInstance, `${environment} migration databaseInstance`) !== observation.databaseInstance) {
    fail(`${environment} migration receipt is not bound to the observed release and database`)
  }
  const checkedAt = currentTimestamp(
    receipt.checkedAt, `${environment} migration checkedAt`, now, MAX_AGE_MS.migrations,
  )
  const projection = object(receipt.projection, `${environment} migration projection`)
  exactKeys(projection, ["seq", "hash"], `${environment} migration projection`)
  if (safeInteger(projection.seq, `${environment} migration projection.seq`) !== observation.seq ||
      hex64(projection.hash, `${environment} migration projection.hash`) !== observation.hash) {
    fail(`${environment} migration receipt does not name the exact observed projection cut`)
  }
  if (!Array.isArray(receipt.rows)) fail(`${environment} migration rows must be an array`)
  const expectedByName = new Map(expected.map(row => [row.migrationName, row.checksum]))
  const active = new Map<string, number>()
  let previous = ""
  for (const [index, value] of receipt.rows.entries()) {
    const row = object(value, `${environment} migration row ${index}`)
    exactKeys(row, [
      "id", "migrationName", "checksum", "startedAt", "finishedAt", "rolledBackAt", "appliedStepsCount",
    ], `${environment} migration row ${index}`)
    if (typeof row.id !== "string" || !row.id || typeof row.migrationName !== "string" || !row.migrationName ||
        typeof row.checksum !== "string" || !HEX_64.test(row.checksum)) {
      fail(`${environment} migration row ${index} has malformed identity or checksum`)
    }
    const started = timestamp(row.startedAt, `${environment} migration row ${index}.startedAt`)
    const finished = nullableTimestamp(row.finishedAt, `${environment} migration row ${index}.finishedAt`)
    const rolledBack = nullableTimestamp(row.rolledBackAt, `${environment} migration row ${index}.rolledBackAt`)
    const steps = safeInteger(row.appliedStepsCount, `${environment} migration row ${index}.appliedStepsCount`)
    const sortKey = `${row.migrationName}\0${new Date(started).toISOString()}\0${row.id}`
    if (sortKey <= previous) fail(`${environment} migration rows are not uniquely and canonically sorted`)
    previous = sortKey
    if (finished !== null && finished < started) fail(`${environment} migration row ${index} finished before it started`)
    if (rolledBack !== null && rolledBack < started) fail(`${environment} migration row ${index} rolled back before it started`)
    if (started > checkedAt || (finished !== null && finished > checkedAt) ||
        (rolledBack !== null && rolledBack > checkedAt)) {
      fail(`${environment} migration row ${index} contains a timestamp after the receipt was checked`)
    }
    if (rolledBack === null) {
      if (finished === null || steps < 1) fail(`${environment} has an unresolved or incomplete migration: ${row.migrationName}`)
      const expectedChecksum = expectedByName.get(row.migrationName)
      if (!expectedChecksum || expectedChecksum !== row.checksum) {
        fail(`${environment} has an applied migration absent from or divergent with this release: ${row.migrationName}`)
      }
      active.set(row.migrationName, (active.get(row.migrationName) ?? 0) + 1)
    }
  }
  for (const row of expected) {
    if (active.get(row.migrationName) !== 1) {
      fail(`${environment} migration ${row.migrationName} is pending, absent, or applied more than once`)
    }
  }
  if (active.size !== expected.length) fail(`${environment} applied migration roster differs from this release`)
}

interface ChainSnapshotCommitment {
  genesis: { idx: number; hash: string }
  head: { idx: number; hash: string }
}

function validateChainSnapshot(
  value: unknown,
  expectedGenesisHash: string,
  label: string,
): ChainSnapshotCommitment {
  const snapshot = object(value, label)
  exactKeys(snapshot, ["genesis", "head"], label)
  const genesis = object(snapshot.genesis, `${label}.genesis`)
  const head = object(snapshot.head, `${label}.head`)
  exactKeys(genesis, ["idx", "hash"], `${label}.genesis`)
  exactKeys(head, ["idx", "hash"], `${label}.head`)
  const genesisIdx = safeInteger(genesis.idx, `${label}.genesis.idx`)
  const genesisHash = hex64(genesis.hash, `${label}.genesis.hash`)
  const headIdx = safeInteger(head.idx, `${label}.head.idx`)
  const headHash = hex64(head.hash, `${label}.head.hash`)
  if (genesisIdx !== 0 || genesisHash !== expectedGenesisHash || headIdx < genesisIdx) {
    fail(`${label} does not name the configured immutable realm Chain lineage`)
  }
  return { genesis: { idx: genesisIdx, hash: genesisHash }, head: { idx: headIdx, hash: headHash } }
}

function recoveryShape(environment: "production" | "staging"): {
  kingdom: "prod" | "staging"
  components: string[]
  capabilities: string[]
  officeKeyScope: "global-production" | null
} {
  return environment === "production"
    ? {
      kingdom: "prod",
      components: ["chain-prod.tar.gz", "office-keys-prod.enc", "postgres-prod.tar.gz", "record-prod.tar.gz"],
      capabilities: ["chainkey-master-prod", "office-key-password-prod"],
      officeKeyScope: "global-production",
    }
    : {
      kingdom: "staging",
      components: ["chain-staging.tar.gz", "postgres-staging.tar.gz", "record-staging.tar.gz"],
      capabilities: ["chainkey-master-staging"],
      officeKeyScope: null,
    }
}

function validateCurrentRecoveryAvailability(
  recoveryRoot: string,
  environment: "production" | "staging",
  observation: ReleaseTierObservation,
  recordRoot: string,
  releaseId: string,
  expectedChainGenesisHash: string,
  now: number,
): void {
  if (!isAbsolute(recoveryRoot) || resolve(recoveryRoot) !== recoveryRoot) {
    fail("recovery root must be one canonical absolute path")
  }
  rejectSymlinkComponents(recoveryRoot)
  const realmRoot = join(recoveryRoot, environment)
  const generationsRoot = join(realmRoot, ".generations")
  const current = join(realmRoot, "current")
  rejectSymlinkComponents(generationsRoot)
  let resolved: string
  try { resolved = realpathSync(current) }
  catch (error) {
    fail(`${environment} current recovery generation is unavailable: ${error instanceof Error ? error.message : String(error)}`)
  }
  const generation = relative(generationsRoot, resolved)
  if (!/^[0-9a-f]{64}$/.test(generation) || generation.includes(sep) ||
      !lstatSync(resolved).isDirectory() || lstatSync(resolved).isSymbolicLink()) {
    fail(`${environment} current recovery pointer does not select one immutable generation leaf`)
  }
  const files = assertRegularTree(resolved, `${environment} current recovery generation`)
  const manifestBytes = readRegularFile(join(resolved, "RECOVERY.json"), `${environment} current RECOVERY.json`)
  const inventoryBytes = readRegularFile(join(resolved, "SHA256SUMS"), `${environment} current SHA256SUMS`)
  if (sha256(inventoryBytes) !== generation) {
    fail(`${environment} current recovery generation name does not bind its inventory bytes`)
  }
  const manifest = parseJson(manifestBytes, `${environment} current RECOVERY.json`)
  exactKeys(manifest, [
    "schema", "environment", "kingdom", "takenAt", "backupDate", "releaseId", "components",
    "externalCapabilities", "officeKeyScope", "recordHead", "postgresSnapshot", "chainSnapshot",
  ], `${environment} current RECOVERY.json`)
  const shape = recoveryShape(environment)
  if (manifest.schema !== "systema.recovery-set.v3" || manifest.environment !== environment ||
      manifest.kingdom !== shape.kingdom || manifest.releaseId !== releaseId ||
      canonical(manifest.components) !== canonical(shape.components) ||
      canonical(manifest.externalCapabilities) !== canonical(shape.capabilities) ||
      manifest.officeKeyScope !== shape.officeKeyScope) {
    fail(`${environment} current recovery manifest is not the exact realm/release recovery set`)
  }
  currentTimestamp(
    manifest.takenAt,
    `${environment} current recovery manifest.takenAt`,
    now,
    MAX_AGE_MS.recoveryRpo,
  )
  validateChainSnapshot(
    manifest.chainSnapshot,
    expectedChainGenesisHash,
    `${environment} current recovery chainSnapshot`,
  )
  const recordHead = object(manifest.recordHead, `${environment} current recovery recordHead`)
  exactKeys(recordHead, ["seq", "hash"], `${environment} current recovery recordHead`)
  const headSeq = safeInteger(recordHead.seq, `${environment} current recovery recordHead.seq`)
  const headHash = hex64(recordHead.hash, `${environment} current recovery recordHead.hash`)
  if (headSeq > observation.seq || recordEventHashAt(recordRoot, headSeq, `${environment} current recovery`) !== headHash) {
    fail(`${environment} current recovery record is not a prefix of the selected live realm`)
  }
  const postgres = object(manifest.postgresSnapshot, `${environment} current recovery postgresSnapshot`)
  exactKeys(postgres, ["databaseInstance", "cursor"], `${environment} current recovery postgresSnapshot`)
  hex64(postgres.databaseInstance, `${environment} current recovery postgresSnapshot.databaseInstance`)
  const cursor = object(postgres.cursor, `${environment} current recovery postgresSnapshot.cursor`)
  exactKeys(cursor, ["seq", "eventHash"], `${environment} current recovery postgresSnapshot.cursor`)
  const cursorSeq = safeInteger(cursor.seq, `${environment} current recovery postgresSnapshot.cursor.seq`)
  const cursorHash = hex64(cursor.eventHash, `${environment} current recovery postgresSnapshot.cursor.eventHash`)
  if (cursorSeq > headSeq || recordEventHashAt(recordRoot, cursorSeq, `${environment} current recovery cursor`) !== cursorHash) {
    fail(`${environment} current recovery PostgreSQL cursor is not bound to its record archive prefix`)
  }
  const inventory = new Map<string, string>()
  const body = inventoryBytes.toString("utf8")
  const rows = body.endsWith("\n") ? body.slice(0, -1).split("\n") : []
  for (const row of rows) {
    const match = /^([0-9a-f]{64}) [ *]([A-Za-z0-9._-]+)$/.exec(row)
    if (!match || inventory.has(match[2])) fail(`${environment} current recovery inventory is malformed`)
    inventory.set(match[2], match[1])
  }
  const roster = ["RECOVERY.json", ...shape.components].sort()
  if (canonical([...inventory.keys()].sort()) !== canonical(roster) ||
      canonical(files.filter(path => path !== "SHA256SUMS")) !== canonical(roster)) {
    fail(`${environment} current recovery inventory does not exhaustively cover its component bytes`)
  }
  for (const [name, expected] of inventory) {
    if (hashRegularFile(join(resolved, name), `${environment} current recovery ${name}`) !== expected) {
      fail(`${environment} current recovery component ${name} does not match its inventory`)
    }
  }
}

function validateRestoredParityArtifact(
  parity: JsonObject,
  environment: "production" | "staging",
  sourceDatabaseInstance: string,
  expectedCursor: { seq: number; eventHash: string },
  recordRoot: string,
  sourceRoot: string,
  label: string,
): { commitment: VerificationCommitment; summary: JsonObject; facts: JsonObject } {
  exactKeys(parity, [
    "schema", "environment", "sourceDatabaseInstance", "clean", "cursor", "record", "replay",
    "authoritative", "ingots", "rowCounts", "summary",
  ], label)
  if (parity.schema !== "systema.restored-projection-parity.v1" || parity.clean !== true ||
      parity.environment !== environment || parity.sourceDatabaseInstance !== sourceDatabaseInstance) {
    fail(`${label} is not a clean realm/source-bound parity receipt`)
  }
  const cursor = object(parity.cursor, `${label}.cursor`)
  exactKeys(cursor, ["seq", "eventHash"], `${label}.cursor`)
  const cursorSeq = safeInteger(cursor.seq, `${label}.cursor.seq`)
  const cursorHash = hex64(cursor.eventHash, `${label}.cursor.eventHash`)
  if (cursorSeq !== expectedCursor.seq || cursorHash !== expectedCursor.eventHash) {
    fail(`${label} does not name its exact required recovery cut`)
  }
  const record = object(parity.record, `${label}.record`)
  exactKeys(record, ["genesisHash", "events"], `${label}.record`)
  const genesisHash = hex64(record.genesisHash, `${label}.record.genesisHash`)
  if (genesisHash !== recordEventHashAt(recordRoot, 0, `${label} canonical genesis`) ||
      safeInteger(record.events, `${label}.record.events`) !== cursorSeq + 1 ||
      recordEventHashAt(recordRoot, cursorSeq, `${label} canonical cursor`) !== cursorHash) {
    fail(`${label} is not bound to the selected realm's canonical record prefix`)
  }
  const summary = object(parity.summary, `${label}.summary`)
  if (summary.total !== 0 || Object.values(summary).some(value =>
    typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)) {
    fail(`${label}.summary contains a counted or malformed divergence`)
  }
  validateCleanSummaryNames(summary, `${label}.summary`)
  const authoritative = object(parity.authoritative, `${label}.authoritative`)
  exactKeys(authoritative, ["families", "everyFamilyCompared", "retainedRemainders"], `${label}.authoritative`)
  if (authoritative.everyFamilyCompared !== true || !Array.isArray(authoritative.families) ||
      canonical([...authoritative.families].sort()) !== canonical([...RESTORE_AUTHORITATIVE_FAMILIES].sort()) ||
      !Array.isArray(authoritative.retainedRemainders)) {
    fail(`${label} does not cover every authoritative projection family`)
  }
  const remainderRows = authoritative.retainedRemainders as unknown[]
  const remainderNames = new Set<string>()
  for (const value of remainderRows) {
    const row = object(value, `${label}.authoritative retained remainder`)
    exactKeys(row, ["category", "rows", "digest", "retained", "baseline"], `${label}.authoritative retained remainder`)
    if (typeof row.category !== "string" || remainderNames.has(row.category) ||
        !RESTORE_AUTHORITATIVE_FAMILIES.includes(row.category)) {
      fail(`${label} has a malformed or duplicate authoritative remainder category`)
    }
    remainderNames.add(row.category)
    validateRetainedBaseline(
      row,
      retainedAuthoritativeRemainderProfile(
        genesisHash,
        row.category as Parameters<typeof retainedAuthoritativeRemainderProfile>[1],
      ),
      `${label}.authoritative.${row.category}`,
    )
    const rows = row.rows as number
    if ((summary[`authoritative.${row.category}.retainedRemainder(uncounted)`] ?? 0) !==
        (rows > 0 ? rows : 0)) {
      fail(`${label}.summary does not bind authoritative ${row.category} retained rows`)
    }
  }
  if (canonical([...remainderNames].sort()) !== canonical([...RESTORE_AUTHORITATIVE_FAMILIES].sort())) {
    fail(`${label} lacks the exact authoritative remainder roster`)
  }
  const ingots = object(parity.ingots, `${label}.ingots`)
  exactKeys(ingots, ["restoredRows", "recordDerivedRows", "retainedRemainder"], `${label}.ingots`)
  safeInteger(ingots.restoredRows, `${label}.ingots.restoredRows`)
  safeInteger(ingots.recordDerivedRows, `${label}.ingots.recordDerivedRows`)
  const retainedIngot = object(ingots.retainedRemainder, `${label}.ingots.retainedRemainder`)
  exactKeys(retainedIngot, ["rows", "digest", "retained", "baseline"], `${label}.ingots.retainedRemainder`)
  validateRetainedBaseline(
    retainedIngot,
    retainedIngotBaselineProfile(genesisHash),
    `${label}.ingots.retainedRemainder`,
  )
  const retainedIngotRows = retainedIngot.rows as number
  if ((summary["ingots.retainedBaseline(uncounted)"] ?? 0) !==
      (retainedIngotRows > 0 ? retainedIngotRows : 0)) {
    fail(`${label}.summary does not bind retained Ingot rows`)
  }
  const replay = object(parity.replay, `${label}.replay`)
  exactKeys(replay, [
    "stateHash", "rulesetAuthorization", "transitionCompatibilities",
    "coinEffectCompatibilities", "ingotManifestProfiles", "bedrockCommitment",
  ], `${label}.replay`)
  hex64(replay.stateHash, `${label}.replay.stateHash`)
  const commitment = validateVerificationCommitment(
    replay,
    environment,
    cursorSeq,
    sourceRoot,
    recordRoot,
    registeredRulesets(sourceRoot),
    `${label}.replay`,
  )
  const rowCounts = object(parity.rowCounts, `${label}.rowCounts`)
  if (Object.values(rowCounts).some(value =>
    typeof value !== "number" && typeof value !== "string")) {
    fail(`${label}.rowCounts is malformed`)
  }
  return {
    commitment,
    summary,
    facts: {
      clean: true,
      cursor: { seq: cursorSeq, eventHash: cursorHash },
      stateHash: replay.stateHash,
      authoritativeFamilies: authoritative.families,
      restoredIngotRows: ingots.restoredRows,
      recordDerivedIngotRows: ingots.recordDerivedRows,
      retainedIngotRows: retainedIngot.rows,
      summary,
    },
  }
}

function validateRestore(
  environment: "production" | "staging",
  kingdom: "prod" | "staging",
  observation: ReleaseTierObservation,
  recordRoot: string,
  receipt: JsonObject,
  parity: JsonObject,
  paritySha256: string,
  recoveredParity: JsonObject,
  recoveredParitySha256: string,
  recoveryManifest: JsonObject,
  recoveryManifestSha256: string,
  recoveryInventory: Buffer,
  recoveryInventorySha256: string,
  releaseId: string,
  sourceRoot: string,
  expectedChainGenesisHash: string,
  expectedDrillImages: { constructum: string; chain: string; postgres: string },
  now: number,
): {
  sourceDatabaseInstance: string
  cursorSeq: number
  commitment: VerificationCommitment
  recoveryHeadSeq: number
  recoveredCommitment: VerificationCommitment
} {
  exactKeys(
    receipt,
    ["schema", "check", "outcome", "at", "releaseId", "detail", "facts"],
    `${environment} full restore receipt`,
  )
  if (receipt.schema !== "systema.ops-status.v1" || receipt.check !== `restore-full-${kingdom}` ||
      receipt.outcome !== "ok" || receipt.releaseId !== releaseId) {
    fail(`${environment} full restore evidence is not a successful release-bound ops receipt`)
  }
  const restoreAt = currentTimestamp(receipt.at, `${environment} full restore receipt.at`, now, MAX_AGE_MS.restore)
  const facts = object(receipt.facts, `${environment} full restore receipt.facts`)
  exactKeys(facts, [
    "environment", "sourceDatabaseInstance", "mode", "passedChecks", "requiredChecks",
    "recoveryGeneration", "recoveryManifestSha256", "projectionReceiptSha256", "projectionParity",
    "recoveredProjectionReceiptSha256", "recoveredProjectionParity", "projectionCatchup", "drillImages",
  ], `${environment} full restore receipt.facts`)
  const requiredChecks = environment === "production" ? 8 : 7
  if (facts.environment !== environment || facts.mode !== "full" ||
      facts.passedChecks !== requiredChecks || facts.requiredChecks !== requiredChecks) {
    fail(`${environment} full restore receipt did not execute its exact realm-scoped data and key checks`)
  }
  const generation = hex64(facts.recoveryGeneration, "full restore recovery generation")
  if (generation !== recoveryInventorySha256 ||
      hex64(facts.recoveryManifestSha256, "full restore recovery manifest hash") !== recoveryManifestSha256 ||
      hex64(facts.projectionReceiptSha256, "full restore projection receipt hash") !== paritySha256 ||
      hex64(
        facts.recoveredProjectionReceiptSha256,
        "full restore recovered projection receipt hash",
      ) !== recoveredParitySha256) {
    fail("full restore receipt does not bind its frozen recovery and parity artifacts")
  }
  const drillImages = object(facts.drillImages, `${environment} full restore drillImages`)
  exactKeys(drillImages, ["constructum", "chain", "postgres"], `${environment} full restore drillImages`)
  if (canonical(drillImages) !== canonical(expectedDrillImages)) {
    fail(`${environment} full restore did not use the stack-selected immutable drill images`)
  }
  exactKeys(recoveryManifest, [
    "schema", "environment", "kingdom", "takenAt", "backupDate", "releaseId", "components",
    "externalCapabilities", "officeKeyScope", "recordHead", "postgresSnapshot", "chainSnapshot",
  ], "full restore recovery manifest")
  const recoveryAt = timestamp(recoveryManifest.takenAt, "full restore recovery manifest.takenAt")
  if (recoveryAt > restoreAt || restoreAt - recoveryAt > MAX_AGE_MS.recoveryRpo) {
    fail("full restore recovery generation exceeded the 26-hour backup RPO at drill time")
  }
  const expectedComponents = environment === "production"
    ? ["chain-prod.tar.gz", "office-keys-prod.enc", "postgres-prod.tar.gz", "record-prod.tar.gz"]
    : ["chain-staging.tar.gz", "postgres-staging.tar.gz", "record-staging.tar.gz"]
  const expectedCapabilities = environment === "production"
    ? ["chainkey-master-prod", "office-key-password-prod"]
    : ["chainkey-master-staging"]
  const expectedOfficeScope = environment === "production" ? "global-production" : null
  if (recoveryManifest.schema !== "systema.recovery-set.v3" ||
      recoveryManifest.environment !== environment || recoveryManifest.kingdom !== kingdom ||
      recoveryManifest.releaseId !== releaseId ||
      typeof recoveryManifest.backupDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(recoveryManifest.backupDate) ||
      !Array.isArray(recoveryManifest.components) ||
      JSON.stringify([...recoveryManifest.components].sort()) !== JSON.stringify(expectedComponents) ||
      !Array.isArray(recoveryManifest.externalCapabilities) ||
      JSON.stringify([...recoveryManifest.externalCapabilities].sort()) !== JSON.stringify(expectedCapabilities) ||
      recoveryManifest.officeKeyScope !== expectedOfficeScope) {
    fail(`${environment} full restore recovery manifest does not name its exact realm recovery set`)
  }
  validateChainSnapshot(
    recoveryManifest.chainSnapshot,
    expectedChainGenesisHash,
    `${environment} full restore recovery chainSnapshot`,
  )
  const inventoryText = recoveryInventory.toString("utf8")
  const inventoryRows = inventoryText.endsWith("\n") ? inventoryText.split("\n").slice(0, -1) : []
  const inventory = new Map<string, string>()
  for (const line of inventoryRows) {
    const match = /^([0-9a-f]{64}) [ *]([^\\\r\n]+)$/.exec(line)
    if (!match || match[2].startsWith("/") || match[2].split("/").some(part => !part || part === "." || part === "..") ||
        inventory.has(match[2])) fail("full restore recovery checksum inventory is malformed")
    inventory.set(match[2], match[1])
  }
  const recoveryRoster = ["RECOVERY.json", ...expectedComponents].sort()
  if (!inventoryRows.length || JSON.stringify([...inventory.keys()].sort()) !== JSON.stringify(recoveryRoster) ||
      inventory.get("RECOVERY.json") !== recoveryManifestSha256) {
    fail("full restore recovery checksum inventory is malformed")
  }
  const sourceSnapshot = object(
    recoveryManifest.postgresSnapshot, `${environment} full restore recovery postgresSnapshot`,
  )
  exactKeys(sourceSnapshot, ["databaseInstance", "cursor"], `${environment} full restore recovery postgresSnapshot`)
  const sourceDatabaseInstance = hex64(
    sourceSnapshot.databaseInstance, `${environment} full restore recovery database instance`,
  )
  const captured = object(sourceSnapshot.cursor, `${environment} full restore recovery captured cursor`)
  exactKeys(captured, ["seq", "eventHash"], `${environment} full restore recovery captured cursor`)
  const capturedSeq = safeInteger(captured.seq, `${environment} full restore recovery captured cursor.seq`)
  const capturedHash = hex64(captured.eventHash, `${environment} full restore recovery captured cursor.eventHash`)
  if (capturedSeq > observation.seq) {
    fail(`${environment} full restore cursor is ahead of the selected live realm`)
  }
  if (recordEventHashAt(recordRoot, capturedSeq, `${environment} canonical`) !== capturedHash) {
    fail(`${environment} full restore cursor hash does not match the current canonical record prefix`)
  }
  if (facts.sourceDatabaseInstance !== sourceDatabaseInstance) {
    fail(`${environment} full restore status is not bound to its source database instance`)
  }
  if (parity.schema !== "systema.restored-projection-parity.v1" || parity.clean !== true ||
      parity.environment !== environment || parity.sourceDatabaseInstance !== sourceDatabaseInstance) {
    fail("full restore preserved parity artifact is not a clean v1 receipt")
  }
  exactKeys(parity, [
    "schema", "environment", "sourceDatabaseInstance", "clean", "cursor", "record", "replay",
    "authoritative", "ingots", "rowCounts", "summary",
  ], "full restore preserved parity artifact")
  const parityRecord = object(parity.record, "full restore parity record")
  exactKeys(parityRecord, ["genesisHash", "events"], "full restore parity record")
  const restoredGenesisHash = hex64(parityRecord.genesisHash, "full restore parity record.genesisHash")
  if (restoredGenesisHash !== recordEventHashAt(recordRoot, 0, `${environment} canonical genesis`)) {
    fail(`${environment} full restore does not share the selected live realm genesis`)
  }
  const cursor = object(parity.cursor, "full restore projection cursor")
  exactKeys(cursor, ["seq", "eventHash"], "full restore projection cursor")
  const cursorSeq = safeInteger(cursor.seq, "full restore projection cursor.seq")
  const cursorHash = hex64(cursor.eventHash, "full restore projection cursor.eventHash")
  if (parityRecord.events !== cursorSeq + 1) fail("full restore parity record is ragged")
  const environmentHead = object(
    recoveryManifest.recordHead, `${environment} full restore recovery recordHead`,
  )
  exactKeys(environmentHead, ["seq", "hash"], `${environment} full restore recovery recordHead`)
  const recoveryHeadSeq = safeInteger(
    environmentHead.seq, `${environment} full restore recovery recordHead.seq`,
  )
  const recoveryHeadHash = hex64(
    environmentHead.hash, `${environment} full restore recovery recordHead.hash`,
  )
  if (cursorSeq !== capturedSeq || cursorHash !== capturedHash ||
      recoveryHeadSeq < cursorSeq ||
      (recoveryHeadSeq === cursorSeq && recoveryHeadHash !== cursorHash)) {
    fail(`${environment} full restore parity cursor is not bound to its recovery generation cut`)
  }
  if (recoveryHeadSeq > observation.seq ||
      recordEventHashAt(recordRoot, recoveryHeadSeq, `${environment} canonical recovery head`) !== recoveryHeadHash) {
    fail(`${environment} recovery record head is not a prefix of the selected live realm`)
  }
  const summary = object(parity.summary, "full restore projection summary")
  if (Object.values(summary).some(value => typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)) {
    fail("full restore projection summary is malformed")
  }
  validateCleanSummaryNames(summary, "full restore projection summary")
  const restoreComputedTotal = Object.entries(summary).filter(([name]) =>
    name !== "total" && name !== "rep.overMilliTolerance" &&
    !name.endsWith("(uncounted)") && !name.endsWith("(expected)"))
    .reduce((total, [, value]) => total + (value as number), 0)
  const authoritative = object(parity.authoritative, "full restore authoritative parity")
  exactKeys(
    authoritative,
    ["families", "everyFamilyCompared", "retainedRemainders"],
    "full restore authoritative parity",
  )
  const families = authoritative.families
  const remainderRows = authoritative.retainedRemainders
  const remainderCategories = Array.isArray(remainderRows)
    ? remainderRows.map(value => object(value, "full restore authoritative remainder").category).sort()
    : []
  if (summary.total !== 0 || restoreComputedTotal !== 0 || authoritative.everyFamilyCompared !== true || !Array.isArray(families) ||
      JSON.stringify([...families].sort()) !== JSON.stringify([...RESTORE_AUTHORITATIVE_FAMILIES].sort()) ||
      !Array.isArray(remainderRows) || remainderRows.length !== RESTORE_AUTHORITATIVE_FAMILIES.length ||
      JSON.stringify(remainderCategories) !== JSON.stringify([...RESTORE_AUTHORITATIVE_FAMILIES].sort())) {
    fail("full restore receipt lacks exact authoritative projection and ingot parity")
  }
  for (const value of remainderRows) {
    const row = object(value, "full restore authoritative remainder")
    exactKeys(row, ["category", "rows", "digest", "retained", "baseline"], "full restore authoritative remainder")
    const family = row.category as Parameters<typeof retainedAuthoritativeRemainderProfile>[1]
    validateRetainedBaseline(
      row,
      retainedAuthoritativeRemainderProfile(restoredGenesisHash, family),
      `full restore authoritative remainder.${String(row.category)}`,
    )
    const counter = `authoritative.${String(row.category)}.retainedRemainder(uncounted)`
    const rows = row.rows as number
    if ((summary[counter] ?? 0) !== (rows > 0 ? rows : 0)) {
      fail(`full restore authoritative ${String(row.category)} summary does not bind its baseline rows`)
    }
  }
  const ingots = object(parity.ingots, "full restore ingot parity")
  exactKeys(ingots, ["restoredRows", "recordDerivedRows", "retainedRemainder"], "full restore ingot parity")
  const retainedIngot = object(ingots.retainedRemainder, "full restore retained ingot parity")
  exactKeys(retainedIngot, ["rows", "digest", "retained", "baseline"], "full restore retained ingot parity")
  if (!Number.isSafeInteger(ingots.restoredRows) || (ingots.restoredRows as number) < 0 ||
      !Number.isSafeInteger(ingots.recordDerivedRows) || (ingots.recordDerivedRows as number) < 0) {
    fail("full restore receipt lacks exact authoritative projection and ingot parity")
  }
  validateRetainedBaseline(
    retainedIngot,
    retainedIngotBaselineProfile(restoredGenesisHash),
    "full restore retained ingot parity",
  )
  const retainedIngotRows = retainedIngot.rows as number
  if ((summary["ingots.retainedBaseline(uncounted)"] ?? 0) !==
      (retainedIngotRows > 0 ? retainedIngotRows : 0)) {
    fail("full restore retained ingot summary does not bind its baseline rows")
  }
  const replay = object(parity.replay, "full restore replay")
  exactKeys(replay, [
    "stateHash", "rulesetAuthorization", "transitionCompatibilities",
    "coinEffectCompatibilities", "ingotManifestProfiles", "bedrockCommitment",
  ], "full restore replay")
  hex64(replay.stateHash, "full restore replay.stateHash")
  const registered = registeredRulesets(sourceRoot)
  const commitment = validateVerificationCommitment(
    replay,
    environment,
    cursorSeq,
    sourceRoot,
    recordRoot,
    registered,
    "full restore replay",
  )
  const summaryFacts = object(facts.projectionParity, "full restore summarized projection parity")
  exactKeys(summaryFacts, [
    "clean", "cursor", "stateHash", "authoritativeFamilies", "restoredIngotRows",
    "recordDerivedIngotRows", "retainedIngotRows", "summary",
  ], "full restore summarized projection parity")
  if (summaryFacts.clean !== true || JSON.stringify(summaryFacts.cursor) !== JSON.stringify(parity.cursor) ||
      summaryFacts.stateHash !== replay.stateHash ||
      JSON.stringify(summaryFacts.authoritativeFamilies) !== JSON.stringify(families) ||
      summaryFacts.restoredIngotRows !== ingots.restoredRows ||
      summaryFacts.recordDerivedIngotRows !== ingots.recordDerivedRows ||
      summaryFacts.retainedIngotRows !== retainedIngot.rows ||
      JSON.stringify(summaryFacts.summary) !== JSON.stringify(parity.summary)) {
    fail("full restore status summary differs from its frozen complete parity receipt")
  }
  const catchup = object(facts.projectionCatchup, `${environment} full restore projectionCatchup`)
  exactKeys(
    catchup,
    ["schema", "releaseId", "environment", "from", "to", "applied"],
    `${environment} full restore projectionCatchup`,
  )
  const catchupFrom = object(catchup.from, `${environment} full restore projectionCatchup.from`)
  const catchupTo = object(catchup.to, `${environment} full restore projectionCatchup.to`)
  exactKeys(catchupFrom, ["seq", "eventHash"], `${environment} full restore projectionCatchup.from`)
  exactKeys(catchupTo, ["seq", "eventHash"], `${environment} full restore projectionCatchup.to`)
  if (catchup.schema !== "systema.restored-projection-catchup.v1" || catchup.releaseId !== releaseId ||
      catchup.environment !== environment || canonical(catchupFrom) !== canonical({ seq: capturedSeq, eventHash: capturedHash }) ||
      canonical(catchupTo) !== canonical({ seq: recoveryHeadSeq, eventHash: recoveryHeadHash }) ||
      safeInteger(catchup.applied, `${environment} full restore projectionCatchup.applied`) !==
        recoveryHeadSeq - capturedSeq) {
    fail(`${environment} full restore did not apply the exact packaged record tail with this release`)
  }
  const recovered = validateRestoredParityArtifact(
    recoveredParity,
    environment,
    sourceDatabaseInstance,
    { seq: recoveryHeadSeq, eventHash: recoveryHeadHash },
    recordRoot,
    sourceRoot,
    `${environment} full restore recovered-head parity`,
  )
  const recoveredFacts = object(
    facts.recoveredProjectionParity,
    `${environment} full restore recoveredProjectionParity`,
  )
  if (canonical(recoveredFacts) !== canonical(recovered.facts)) {
    fail(`${environment} full restore status differs from its frozen recovered-head parity receipt`)
  }
  return {
    sourceDatabaseInstance,
    cursorSeq,
    commitment,
    recoveryHeadSeq,
    recoveredCommitment: recovered.commitment,
  }
}

function tierEvidence(value: unknown, label: string): {
  reconstruction: ArtifactReference
  shadowStatus: ArtifactReference
  shadowReport: ArtifactReference
  migrations: ArtifactReference
} {
  const tier = object(value, label)
  exactKeys(tier, ["reconstruction", "shadowStatus", "shadowReport", "migrations"], label)
  return {
    reconstruction: artifactReference(tier.reconstruction, `${label}.reconstruction`),
    shadowStatus: artifactReference(tier.shadowStatus, `${label}.shadowStatus`),
    shadowReport: artifactReference(tier.shadowReport, `${label}.shadowReport`),
    migrations: artifactReference(tier.migrations, `${label}.migrations`),
  }
}

function restoreTierEvidence(value: unknown, label: string): {
  recoveryManifest: ArtifactReference
  recoveryInventory: ArtifactReference
  status: ArtifactReference
  parity: ArtifactReference
  recoveredParity: ArtifactReference
} {
  const tier = object(value, label)
  exactKeys(tier, ["recoveryManifest", "recoveryInventory", "status", "parity", "recoveredParity"], label)
  return {
    recoveryManifest: artifactReference(tier.recoveryManifest, `${label}.recoveryManifest`),
    recoveryInventory: artifactReference(tier.recoveryInventory, `${label}.recoveryInventory`),
    status: artifactReference(tier.status, `${label}.status`),
    parity: artifactReference(tier.parity, `${label}.parity`),
    recoveredParity: artifactReference(tier.recoveredParity, `${label}.recoveredParity`),
  }
}

function restoreEvidence(value: unknown): {
  production: ReturnType<typeof restoreTierEvidence>
  staging: ReturnType<typeof restoreTierEvidence> | null
} {
  const restore = object(value, "release evidence restore")
  exactKeys(restore, ["production", "staging"], "release evidence restore")
  return {
    production: restoreTierEvidence(restore.production, "release evidence restore.production"),
    staging: restore.staging === null
      ? null
      : restoreTierEvidence(restore.staging, "release evidence restore.staging"),
  }
}

function stackImageReference(
  stack: JsonObject,
  componentName: "constructum" | "chain" | "postgres",
  environment: "production" | "staging",
): string {
  const components = object(stack.components, "stack release components")
  const component = object(components[componentName], `stack release component ${componentName}`)
  const images = object(component.images, `stack release component ${componentName}.images`)
  const image = object(images[environment], `stack release component ${componentName}.images.${environment}`)
  exactKeys(image, ["repository", "digest"], `stack release component ${componentName}.images.${environment}`)
  if (typeof image.repository !== "string" || !image.repository ||
      typeof image.digest !== "string" || !/^sha256:[0-9a-f]{64}$/.test(image.digest)) {
    fail(`stack release component ${componentName} has no immutable ${environment} image`)
  }
  return `${image.repository}@${image.digest}`
}

function validateStackTierBinding(
  stack: JsonObject,
  environment: "production" | "staging",
  observation: ReleaseTierObservation,
  recordRoot: string,
  commitment: VerificationCommitment,
  releaseId: string,
): void {
  const components = object(stack.components, "stack release components")
  const constructum = object(components.constructum, "stack release Constructum component")
  const constructumRelease = object(constructum.release, "stack release Constructum release")
  if (constructumRelease.releaseId !== releaseId) {
    fail("stack release Constructum release id differs from the live application and dossier")
  }
  const tiers = object(stack.tiers, "stack release tiers")
  const tier = object(tiers[environment], `stack release ${environment} tier`)
  const authorization = object(tier.rulesetAuthorization, `stack release ${environment} rulesetAuthorization`)
  const recordCut = object(authorization.recordCut, `stack release ${environment} recordCut`)
  const head = object(recordCut.head, `stack release ${environment} recordCut.head`)
  if (safeInteger(head.seq, `stack release ${environment} recordCut.head.seq`) !== observation.seq ||
      hex64(head.hash, `stack release ${environment} recordCut.head.hash`) !== observation.hash ||
      hex64(recordCut.genesisHash, `stack release ${environment} recordCut.genesisHash`) !==
        recordEventHashAt(recordRoot, 0, `${environment} canonical genesis`)) {
    fail(`stack release ${environment} ruleset evidence does not name the selected live record cut`)
  }
  let current: JsonObject
  try { current = object(JSON.parse(commitment.rulesetAuthorization), `${environment} replay authorization`) }
  catch { return fail(`${environment} replay authorization is not canonical JSON`) }
  const active = object(current.active, `${environment} replay authorization.active`)
  const stackPolicy = {
    profile: authorization.profile,
    legacyFallback: authorization.legacyFallbackSha256,
    legacyUnboundDecisions: authorization.legacyUnboundDecisions,
    firstPolicySeq: authorization.firstPolicySeq,
    active: {
      rulesetHash: object(
        authorization.nextCommand,
        `stack release ${environment} rulesetAuthorization.nextCommand`,
      ).rulesetSha256,
      source: object(
        authorization.nextCommand,
        `stack release ${environment} rulesetAuthorization.nextCommand`,
      ).source,
    },
  }
  if (canonical(stackPolicy) !== canonical({
    profile: current.profile,
    legacyFallback: current.legacyFallback,
    legacyUnboundDecisions: current.legacyUnboundDecisions,
    firstPolicySeq: current.firstPolicySeq,
    active: { rulesetHash: active.rulesetHash, source: active.source },
  })) {
    fail(`stack release ${environment} ruleset authorization differs from canonical replay`)
  }
}

export function verifyReleaseEvidence(options: VerifyReleaseEvidenceOptions): ReleaseEvidenceVerdict {
  hex64(options.manifestSha256, "configured manifest hash")
  hex64(options.releaseId, "configured release id")
  hex64(options.productionChainGenesisHash, "configured production Chain genesis hash")
  for (const [name, observation] of Object.entries({
    production: options.production, ...(options.staging ? { staging: options.staging } : {}),
  })) {
    safeInteger(observation.seq, `${name} observed seq`)
    hex64(observation.hash, `${name} observed hash`)
    hex64(observation.databaseInstance, `${name} observed database instance`)
  }
  const manifestPath = resolve(options.manifestPath)
  if (!isAbsolute(options.manifestPath)) fail("manifest path must be absolute")
  const manifestBytes = readRegularFile(manifestPath, "release evidence manifest")
  if (sha256(manifestBytes) !== options.manifestSha256) {
    fail("manifest bytes do not match SYSTEMA_RELEASE_EVIDENCE_SHA256")
  }
  const manifest = parseJson(manifestBytes, "release evidence manifest")
  exactKeys(manifest, [
    "schema", "releaseId", "createdAt", "stackManifest", "stagingEvidence", "tiers", "restore",
  ], "release evidence manifest")
  if (manifest.schema !== "systema.release-evidence.v2" || manifest.releaseId !== options.releaseId ||
      (manifest.stagingEvidence !== "verified" && manifest.stagingEvidence !== "not-supplied")) {
    fail("manifest schema or release id is wrong")
  }
  const stagingEvidence = manifest.stagingEvidence as ReleaseEvidenceVerdict["stagingEvidence"]
  const now = (options.now ?? new Date()).getTime()
  currentTimestamp(manifest.createdAt, "release evidence manifest.createdAt", now, MAX_AGE_MS.dossier)
  const dossierRoot = dirname(manifestPath)
  const stackRef = artifactReference(manifest.stackManifest, "release evidence stackManifest")
  const restoreRefs = restoreEvidence(manifest.restore)
  const tiers = object(manifest.tiers, "release evidence tiers")
  exactKeys(tiers, ["production", "staging"], "release evidence tiers")
  const production = tierEvidence(tiers.production, "release evidence production")
  const staging = tiers.staging === null
    ? null
    : tierEvidence(tiers.staging, "release evidence staging")
  if ((stagingEvidence === "verified") !== Boolean(staging && restoreRefs.staging) ||
      (stagingEvidence === "not-supplied" && (staging !== null || restoreRefs.staging !== null))) {
    fail("stagingEvidence must exactly describe both staging evidence sections")
  }
  if (stagingEvidence === "verified" && !options.staging) {
    fail("verified staging evidence requires an observed staging record and database instance")
  }
  if (stagingEvidence === "verified" && !options.stagingRecordRoot) {
    fail("verified staging evidence requires the selected staging record root")
  }
  if (stagingEvidence === "verified" && !options.stagingChainGenesisHash) {
    fail("verified staging evidence requires its configured Chain genesis hash")
  }
  if (stagingEvidence === "not-supplied" && (options.staging || options.stagingRecordRoot)) {
    fail("not-supplied staging evidence cannot consume ambient staging observations or records")
  }
  if (stagingEvidence === "not-supplied" && options.stagingChainGenesisHash) {
    fail("not-supplied staging evidence cannot consume an ambient staging Chain identity")
  }
  validateCurrentRecoveryAvailability(
    options.recoveryRoot,
    "production",
    options.production,
    options.productionRecordRoot,
    options.releaseId,
    options.productionChainGenesisHash,
    now,
  )
  if (stagingEvidence === "verified" && options.staging && options.stagingRecordRoot &&
      options.stagingChainGenesisHash) {
    validateCurrentRecoveryAvailability(
      options.recoveryRoot,
      "staging",
      options.staging,
      options.stagingRecordRoot,
      options.releaseId,
      options.stagingChainGenesisHash,
      now,
    )
  }
  const refs = [
    stackRef,
    ...Object.values(restoreRefs.production),
    ...(restoreRefs.staging ? Object.values(restoreRefs.staging) : []),
    ...Object.values(production), ...(staging ? Object.values(staging) : []),
  ]
  if (new Set(refs.map(ref => ref.path)).size !== refs.length) fail("every evidence artifact must have a distinct path")

  const stack = readArtifact(dossierRoot, stackRef, "stack release manifest")
  const expectedStackScope = stagingEvidence === "verified" ? "both" : "production"
  if (stack.json.schema !== "systema.stack-release.v2" || stack.json.scope !== expectedStackScope) {
    fail("stack artifact schema and scope do not match the dossier's explicit staging evidence")
  }
  const configuredStackPath = resolve(options.stackManifestPath)
  if (!isAbsolute(options.stackManifestPath) || configuredStackPath !== stack.path) {
    fail("SYSTEMA_STACK_RELEASE_MANIFEST must name the dossier-pinned stack manifest")
  }

  const expectedMigrations = migrationInventory(options.sourceRoot)
  const currentCommitments = new Map<"production" | "staging", VerificationCommitment>()
  const tierChecks: Array<[
    "production" | "staging",
    "prod" | "staging",
    ReturnType<typeof tierEvidence>,
    ReleaseTierObservation,
  ]> = [["production", "prod", production, options.production]]
  if (staging && options.staging) tierChecks.push(["staging", "staging", staging, options.staging])
  for (const [environment, kingdom, refsForTier, observation] of tierChecks) {
    const recordRoot = environment === "production" ? options.productionRecordRoot : options.stagingRecordRoot
    if (!recordRoot) fail(`${environment} current evidence has no selected record root`)
    const reconstruction = readArtifact(dossierRoot, refsForTier.reconstruction, `${environment} reconstruction`)
    const reconstructionCommitment = validateReconstruction(
      reconstruction.json, kingdom, observation, options.releaseId, options.sourceRoot, recordRoot, now,
    )
    const shadowReport = readArtifact(dossierRoot, refsForTier.shadowReport, `${environment} shadow report`)
    const shadow = validateShadowReport(
      shadowReport.json, kingdom, observation, options.releaseId, options.sourceRoot, recordRoot, now,
    )
    sameVerificationCommitment(
      shadow.commitment,
      reconstructionCommitment,
      `${environment} reconstruction and shadow evidence`,
    )
    currentCommitments.set(environment, reconstructionCommitment)
    validateStackTierBinding(
      stack.json,
      environment,
      observation,
      recordRoot,
      reconstructionCommitment,
      options.releaseId,
    )
    const shadowStatus = readArtifact(dossierRoot, refsForTier.shadowStatus, `${environment} shadow status`)
    validateShadowStatus(
      shadowStatus.json, refsForTier.shadowReport.sha256, kingdom, observation,
      options.releaseId, now, shadow.generatedAt,
    )
    const migrations = readArtifact(dossierRoot, refsForTier.migrations, `${environment} migration receipt`)
    validateMigrations(migrations.json, environment, observation, options.releaseId, expectedMigrations, now)
  }
  const restoreChecks: Array<[
    "production" | "staging",
    "prod" | "staging",
    ReturnType<typeof restoreTierEvidence>,
  ]> = [["production", "prod", restoreRefs.production]]
  if (restoreRefs.staging) restoreChecks.push(["staging", "staging", restoreRefs.staging])
  const restoredDatabaseInstances = new Map<string, string>()
  for (const [environment, kingdom, restoreTier] of restoreChecks) {
    const observation = environment === "production" ? options.production : options.staging
    const recordRoot = environment === "production" ? options.productionRecordRoot : options.stagingRecordRoot
    if (!observation || !recordRoot) fail(`${environment} restore has no selected live realm binding`)
    const recoveryManifest = readArtifact(
      dossierRoot, restoreTier.recoveryManifest, `${environment} full restore recovery manifest`,
    )
    const recoveryInventory = readOpaqueArtifact(
      dossierRoot, restoreTier.recoveryInventory, `${environment} full restore recovery inventory`,
    )
    const restore = readArtifact(dossierRoot, restoreTier.status, `${environment} full restore receipt`)
    const restoreParity = readArtifact(dossierRoot, restoreTier.parity, `${environment} full restore parity receipt`)
    const recoveredParity = readArtifact(
      dossierRoot,
      restoreTier.recoveredParity,
      `${environment} full restore recovered-head parity receipt`,
    )
    const expectedDrillImages = {
      constructum: stackImageReference(stack.json, "constructum", environment),
      chain: stackImageReference(stack.json, "chain", environment),
      postgres: stackImageReference(stack.json, "postgres", environment),
    }
    const restoreVerdict = validateRestore(
      environment, kingdom, observation, recordRoot,
      restore.json, restoreParity.json, restoreTier.parity.sha256,
      recoveredParity.json, restoreTier.recoveredParity.sha256,
      recoveryManifest.json, restoreTier.recoveryManifest.sha256,
      recoveryInventory.bytes, restoreTier.recoveryInventory.sha256,
      options.releaseId, options.sourceRoot,
      environment === "production" ? options.productionChainGenesisHash : options.stagingChainGenesisHash!,
      expectedDrillImages,
      now,
    )
    if (restoreVerdict.cursorSeq === observation.seq) {
      const currentCommitment = currentCommitments.get(environment)
      if (!currentCommitment) fail(`${environment} current replay provenance was not validated`)
      sameVerificationCommitment(
        restoreVerdict.commitment,
        currentCommitment,
        `${environment} current-cut restore and live evidence`,
      )
    }
    if (restoreVerdict.recoveryHeadSeq === observation.seq) {
      const currentCommitment = currentCommitments.get(environment)
      if (!currentCommitment) fail(`${environment} current replay provenance was not validated`)
      sameVerificationCommitment(
        restoreVerdict.recoveredCommitment,
        currentCommitment,
        `${environment} recovered-head restore and live evidence`,
      )
    }
    const priorRealm = restoredDatabaseInstances.get(restoreVerdict.sourceDatabaseInstance)
    if (priorRealm) {
      fail(`${environment} and ${priorRealm} restore evidence name the same source database instance`)
    }
    restoredDatabaseInstances.set(restoreVerdict.sourceDatabaseInstance, environment)
  }
  return {
    manifestPath,
    manifestSha256: options.manifestSha256,
    stackManifestPath: stack.path,
    stagingEvidence,
  }
}

function env(name: string): string {
  const value = process.env[name]
  if (!value) fail(`${name} is required`)
  return value
}

function envSeq(name: string): number {
  const value = env(name)
  if (!/^(?:0|[1-9][0-9]*)$/.test(value)) fail(`${name} must be a canonical non-negative integer`)
  return safeInteger(Number(value), name)
}

function optionalStagingObservation(): ReleaseTierObservation | undefined {
  const values = [
    process.env.SYSTEMA_OBSERVED_STAGING_SEQ,
    process.env.SYSTEMA_OBSERVED_STAGING_HASH,
    process.env.SYSTEMA_OBSERVED_STAGING_DATABASE_INSTANCE,
  ]
  const supplied = values.map(value => typeof value === "string" && value.length > 0)
  if (!supplied.some(Boolean)) return undefined
  if (!supplied.every(Boolean)) fail("observed staging configuration must be supplied all-or-none")
  return {
    seq: envSeq("SYSTEMA_OBSERVED_STAGING_SEQ"),
    hash: env("SYSTEMA_OBSERVED_STAGING_HASH"),
    databaseInstance: env("SYSTEMA_OBSERVED_STAGING_DATABASE_INSTANCE"),
  }
}

function main(): void {
  const staging = optionalStagingObservation()
  const verdict = verifyReleaseEvidence({
    manifestPath: env("SYSTEMA_RELEASE_EVIDENCE_MANIFEST"),
    manifestSha256: env("SYSTEMA_RELEASE_EVIDENCE_SHA256"),
    releaseId: env("SYSTEMA_RELEASE_ID"),
    sourceRoot: env("SYSTEMA_RELEASE_SOURCE_ROOT"),
    stackManifestPath: env("SYSTEMA_STACK_RELEASE_MANIFEST"),
    production: {
      seq: envSeq("SYSTEMA_OBSERVED_PROD_SEQ"),
      hash: env("SYSTEMA_OBSERVED_PROD_HASH"),
      databaseInstance: env("SYSTEMA_OBSERVED_PROD_DATABASE_INSTANCE"),
    },
    productionRecordRoot: env("SYSTEMA_PROD_RECORD_ROOT"),
    recoveryRoot: env("SYSTEMA_RECOVERY_SET_ROOT"),
    productionChainGenesisHash: env("SYSTEMA_PROD_CHAIN_GENESIS_HASH"),
    staging,
    stagingRecordRoot: staging ? env("SYSTEMA_STAGING_RECORD_ROOT") : undefined,
    stagingChainGenesisHash: staging ? env("SYSTEMA_STAGING_CHAIN_GENESIS_HASH") : undefined,
  })
  process.stdout.write(
    `release evidence: OK ${verdict.manifestSha256} stack=${verdict.stackManifestPath} ` +
    `staging=${verdict.stagingEvidence}\n`,
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { main() }
  catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
