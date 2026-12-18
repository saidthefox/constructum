import {
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs"
import { isAbsolute, join } from "node:path"
import { stateHashOf } from "../src/core/canonical"
import type { AnyEventEnvelope, CoreState } from "../src/core/types"
import { rebuildCoinAssayWithProof } from "../src/projector/coin-assay"
import {
  applyHouseCredentialFact,
  assertHouseCredentialProjectionMatchesFold,
  canonicalHouseCredentialProjection,
  genesisHouseCredentialClaims,
  type HouseCredentialProjection,
} from "../src/projector/house-credentials"
import { ingotManifestProfilesForRecord } from "../src/projector/ingot-manifest-profiles"
import { AuthoritativeProjectionLedger, AUTHORITATIVE_PARITY_SPECS } from "../src/record/authoritative-projection"
import { stateFromJson } from "../src/record/codec"
import { expectedIngotAtSmelt } from "../src/record/ingot-projection"
import {
  compareRestoredProjectionSnapshot,
  parseRestoredProjectionSnapshot,
} from "../src/record/restored-projection"

const usage = "usage: verify-restored-projection-parity.ts --environment production|staging --source-database-instance <sha256> --snapshot <mode-0600-json> --record-dir <dir> --ruleset-root <dir> --bedrock-manifest <file>"

type Arguments = Record<
  "environment" | "sourceDatabaseInstance" | "snapshot" | "recordDir" | "rulesetRoot" | "bedrockManifest",
  string
>

function argumentsOf(argv: string[]): Arguments {
  type ArgumentName = keyof Arguments
  const names = new Map<string, ArgumentName>([
    ["--environment", "environment"],
    ["--source-database-instance", "sourceDatabaseInstance"],
    ["--snapshot", "snapshot"],
    ["--record-dir", "recordDir"],
    ["--ruleset-root", "rulesetRoot"],
    ["--bedrock-manifest", "bedrockManifest"],
  ] as const)
  const result: Partial<Arguments> = {}
  for (let index = 0; index < argv.length; index += 2) {
    const key = names.get(argv[index])
    const value = argv[index + 1]
    if (!key || !value || value.startsWith("--") || result[key] !== undefined) throw new Error(usage)
    result[key] = value
  }
  if (argv.length !== 12 ||
      (result.environment !== "production" && result.environment !== "staging") ||
      !result.sourceDatabaseInstance || !/^[0-9a-f]{64}$/.test(result.sourceDatabaseInstance) ||
      !result.snapshot || !result.recordDir || !result.rulesetRoot || !result.bedrockManifest) {
    throw new Error(usage)
  }
  return result as Arguments
}

function safeRegularFile(path: string, label: string, requiredMode?: number): string {
  if (!isAbsolute(path) || !existsSync(path) || lstatSync(path).isSymbolicLink() || !statSync(path).isFile()) {
    throw new Error(`${label} must be an existing absolute non-symlink regular file`)
  }
  const resolved = realpathSync(path)
  const metadata = statSync(resolved)
  if (requiredMode !== undefined && (metadata.mode & 0o777) !== requiredMode) {
    throw new Error(`${label} must have mode ${requiredMode.toString(8)}`)
  }
  if (requiredMode !== undefined && metadata.uid !== process.getuid?.()) {
    throw new Error(`${label} must be owned by the restore-drill account`)
  }
  return resolved
}

function safeDirectory(path: string, label: string): string {
  if (!isAbsolute(path) || !existsSync(path) || lstatSync(path).isSymbolicLink() || !statSync(path).isDirectory()) {
    throw new Error(`${label} must be an existing absolute non-symlink directory`)
  }
  return realpathSync(path)
}

function loadRecord(recordDir: string, environment: string): AnyEventEnvelope[] {
  const path = safeRegularFile(join(recordDir, "events.jsonl"), `restored ${environment} event record`)
  const bytes = readFileSync(path, "utf8")
  if (!bytes.endsWith("\n")) throw new Error(`restored ${environment} event record is torn`)
  const lines = bytes.slice(0, -1).split("\n")
  if (!lines.length || lines.some(line => !line)) throw new Error(`restored ${environment} event record has an empty fact line`)
  return lines.map((line, index) => {
    try {
      return JSON.parse(line) as AnyEventEnvelope
    } catch {
      throw new Error(`restored ${environment} event record has invalid JSON at position ${index}`)
    }
  })
}

function loadGenesisSnapshot(recordDir: string, genesis: AnyEventEnvelope, environment: string): CoreState | undefined {
  if (typeof genesis.payload.stateHash !== "string") return undefined
  const path = safeRegularFile(join(recordDir, "genesis-state.json"), `restored ${environment} genesis sidecar`)
  return stateFromJson(readFileSync(path, "utf8"))
}

async function main(): Promise<void> {
  const args = argumentsOf(process.argv.slice(2))
  const snapshotPath = safeRegularFile(args.snapshot, "sanitized restored projection snapshot", 0o600)
  const recordDir = safeDirectory(args.recordDir, `restored ${args.environment} record directory`)
  const rulesetRoot = safeDirectory(args.rulesetRoot, "retained ruleset root")
  const bedrockManifest = safeRegularFile(args.bedrockManifest, `${args.environment} bedrock manifest`)
  process.env.BEDROCK_MANIFEST_PATH = bedrockManifest

  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(snapshotPath, "utf8")) as unknown
  } catch {
    throw new Error("sanitized restored projection snapshot is not one complete JSON value")
  }
  const snapshot = parseRestoredProjectionSnapshot(parsed)
  const allEvents = loadRecord(recordDir, args.environment)
  if (snapshot.cursor.seq >= allEvents.length) {
    throw new Error(`restored projection cursor ${snapshot.cursor.seq} is beyond the recovered ${args.environment} record`)
  }
  const events = allEvents.slice(0, snapshot.cursor.seq + 1)
  const head = events.at(-1)
  if (!head || head.seq !== snapshot.cursor.seq || head.hash !== snapshot.cursor.eventHash) {
    throw new Error(`restored projection cursor does not name the exact recovered ${args.environment} record fact`)
  }
  const genesis = events[0]
  if (!genesis || genesis.seq !== 0 || !/^[0-9a-f]{64}$/.test(genesis.hash)) {
    throw new Error(`recovered ${args.environment} record has no canonical genesis`)
  }
  const genesisState = loadGenesisSnapshot(recordDir, genesis, args.environment)
  let authoritativeLedger: AuthoritativeProjectionLedger | undefined
  let expectedCredentialClaims = new Map<string, HouseCredentialProjection>()
  const rebuilt = await rebuildCoinAssayWithProof(events, genesisState, rulesetRoot, {
    onGenesis: state => {
      authoritativeLedger = new AuthoritativeProjectionLedger(state)
      expectedCredentialClaims = genesisHouseCredentialClaims(state)
    },
    onFact: ({ event, outcome, state }) => {
      if (!authoritativeLedger) throw new Error("authoritative projection replay missed genesis")
      authoritativeLedger.observe(event, outcome, state)
      applyHouseCredentialFact(expectedCredentialClaims, event)
    },
  })
  if (!rebuilt) throw new Error(`${args.environment} bedrock manifest does not commit to the recovered record genesis`)
  if (!authoritativeLedger) throw new Error("authoritative projection replay was not initialized")
  const state = rebuilt.replay.state
  const expectedAuthoritative = authoritativeLedger.finish(state)
  const expectedCredentialRows = [...expectedCredentialClaims.values()]
  assertHouseCredentialProjectionMatchesFold(expectedCredentialRows, state)
  const expectedCredentials = canonicalHouseCredentialProjection(expectedCredentialRows)
  const expectedIngots = events.filter(event => event.kind === "SMELT").map(event =>
    expectedIngotAtSmelt(state, event, rebuilt.assay, { recordGenesisHash: genesis.hash }))
  if (new Set(expectedIngots.map(ingot => ingot.id)).size !== expectedIngots.length) {
    throw new Error("retained replay derived duplicate canonical ingot identifiers")
  }
  const comparison = compareRestoredProjectionSnapshot(
    snapshot,
    state,
    expectedIngots,
    expectedAuthoritative,
    expectedCredentials,
    new Date(genesis.ts),
    genesis.hash,
  )
  const remaindersBound = comparison.authoritativeRemainders.every(item => item.retained)
  const clean = comparison.clean && remaindersBound && comparison.retainedIngots.retained
  const families = Object.keys(AUTHORITATIVE_PARITY_SPECS).sort()
  const receipt = {
    schema: "systema.restored-projection-parity.v1",
    clean,
    environment: args.environment,
    sourceDatabaseInstance: args.sourceDatabaseInstance,
    cursor: snapshot.cursor,
    record: { genesisHash: genesis.hash, events: events.length },
    replay: {
      stateHash: stateHashOf(state),
      rulesetAuthorization: rebuilt.replay.verdict.rulesetAuthorization,
      transitionCompatibilities: rebuilt.replay.transitionCompatibilities,
      coinEffectCompatibilities: rebuilt.coinEffectCompatibilities,
      ingotManifestProfiles: ingotManifestProfilesForRecord(events),
      bedrockCommitment: rebuilt.bedrockCommitment,
    },
    authoritative: {
      families,
      everyFamilyCompared: Object.keys(comparison.report.authoritative).length === families.length,
      retainedRemainders: comparison.authoritativeRemainders,
    },
    ingots: {
      restoredRows: snapshot.ingots.length,
      recordDerivedRows: expectedIngots.length,
      retainedRemainder: comparison.retainedIngots,
    },
    rowCounts: comparison.rowCounts,
    summary: comparison.report.summary,
  }
  process.stdout.write(`${JSON.stringify(receipt)}\n`)
  if (!clean) {
    const red = Object.entries(comparison.report.summary)
      .filter(([name, count]) => count > 0 && name !== "total" && !name.endsWith("(uncounted)") && !name.endsWith("(expected)"))
      .map(([name, count]) => `${name}=${count}`)
      .join(", ")
    process.stderr.write(`restored projection parity is red${red ? `: ${red}` : ""}\n`)
    process.exitCode = 2
  }
}

main().catch(error => {
  process.stderr.write(`restored projection parity failed closed: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
})
