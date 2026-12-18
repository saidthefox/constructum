import { existsSync, mkdirSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { createPublicClient, http, parseAbi } from "viem"
import { stateHashOf } from "../src/core/canonical"
import { protocolV2RulesetSelection } from "../src/core/ruleset-policy"
import type { AnyEventEnvelope } from "../src/core/types"
import { rebuildCoinAssayWithProof } from "../src/projector/coin-assay"
import {
  buildProjectedIngotManifest,
  ingotManifestProfilesForRecord,
} from "../src/projector/ingot-manifest-profiles"
import { stateFromJson } from "../src/record/codec"
import { JsonlLog, replaceDurableFile } from "../src/record/store"
import { assertExtendsWitnessedHead, assertRecordExtends, readWitnessedHead, recordThrough, recordWitnessedHead } from "../src/verifier/witness-continuity"
// The proof builder is deliberately executable plain ESM as well as imported witness law.
import { buildClaimTree, checkpointTypedData, deriveClaimFromSmelt } from "../contracts/tools/forge-v3-proof.mjs"

const ZERO32 = `0x${"0".repeat(64)}` as const
const ADDRESS = /^0x[0-9a-f]{40}$/
const BYTES32 = /^0x[0-9a-f]{64}$/

interface Options {
  recordDir: string
  outputDir: string
  environment: string
  releaseId: string
  rulesetsDir: string
  bedrockManifest: string
  rpcUrl?: string
  chainId?: number
  checkpointContract?: `0x${string}`
  ingotContract?: `0x${string}`
  throughSeq?: number
}

let activeOptions: Options | null = null
let activeProgress: Record<string, unknown> = {}

/**
 * In-flight phases go to `progress.json`; only a finished proof or an outright failure belongs in
 * `latest.json`. A run takes minutes, and every reader of `latest.json` — the watchdog, the
 * attestor, the calldata builder, the public Window copy — wants the last complete candidate. While
 * progress was published there, each run left an incomplete document in place for its whole
 * duration and the watchdog paged for a witness that was simply working (production, 2026-09-18).
 * A failure still replaces `latest.json`, so a broken witness is never mistaken for a healthy one.
 */
function publishProgress(
  options: Options,
  phase: string,
  fields: Record<string, unknown> = {},
  target: "progress" | "latest" = "progress",
): void {
  activeProgress = {
    schema: "systema.mechanical-witness.v1",
    environment: options.environment,
    ...activeProgress,
    ...fields,
    releaseId: options.releaseId,
    phase,
    generatedAt: new Date().toISOString(),
  }
  mkdirSync(options.outputDir, { recursive: true })
  const name = target === "latest" ? "latest.json" : "progress.json"
  replaceDurableFile(join(options.outputDir, name), `${JSON.stringify(activeProgress, null, 2)}\n`)
}

const checkpointAbi = parseAbi([
  "function recordGenesisHash() view returns (bytes32)",
  "function latestSeq() view returns (uint64)",
  "function configurationNonce() view returns (uint64)",
  "function currentVerifierSetHash() view returns (bytes32)",
  "function recordHeadHashAt(uint64) view returns (bytes32)",
  "function claimRootAt(uint64) view returns (bytes32)",
])
const ingotAbi = parseAbi([
  "function recordGenesisHash() view returns (bytes32)",
  "function bedrockManifestHash() view returns (bytes32)",
  "function checkpointContract() view returns (address)",
])

function option(args: string[], name: string): string | undefined {
  const index = args.indexOf(name)
  return index < 0 ? undefined : args[index + 1]
}

function addressOption(value: string | undefined, name: string): `0x${string}` | undefined {
  if (value === undefined) return undefined
  const normalized = value.toLowerCase()
  if (!ADDRESS.test(normalized) || /^0x0+$/.test(normalized)) throw new Error(`${name} must be a lowercase nonzero EVM address`)
  return normalized as `0x${string}`
}

function argsOf(args: string[]): Options {
  const root = resolve(new URL("..", import.meta.url).pathname)
  const environment = option(args, "--environment") ?? "staging"
  const releaseId = option(args, "--release-id") ?? process.env.SYSTEMA_RELEASE_ID
  if (!releaseId || !/^[0-9a-f]{64}$/.test(releaseId)) {
    throw new Error("--release-id or SYSTEMA_RELEASE_ID must name the immutable release")
  }
  const recordDir = resolve(option(args, "--record-dir") ?? `/var/lib/systema/records/${environment}`)
  const outputDir = resolve(option(args, "--output-dir") ?? `/var/lib/systema/witness/${environment}`)
  const rulesetsDir = resolve(option(args, "--rulesets-dir") ?? join(root, "rulesets"))
  const bedrockManifest = resolve(option(args, "--bedrock-manifest") ?? join(
    root,
    environment === "prod" ? "records/systema-bedrock-provenance-v1.json" : "records/systema-staging-bedrock-provenance-v1.json",
  ))
  const rawChainId = option(args, "--chain-id")
  const chainId = rawChainId === undefined ? undefined : Number(rawChainId)
  if (chainId !== undefined && (!Number.isSafeInteger(chainId) || chainId <= 0)) throw new Error("--chain-id must be a positive safe integer")
  const rpcUrl = option(args, "--rpc")
  const checkpointContract = addressOption(option(args, "--checkpoint"), "--checkpoint")
  const ingotContract = addressOption(option(args, "--ingot"), "--ingot")
  const contractFields = [rpcUrl, chainId, checkpointContract, ingotContract]
  if (contractFields.some(Boolean) && contractFields.some(value => value === undefined)) {
    throw new Error("--rpc, --chain-id, --checkpoint, and --ingot must be supplied together")
  }
  // --through-seq: derive the candidate at a past position of a record that has since moved on, so
  // a signer can reproduce exactly the candidate another witness published (the record is
  // append-only, so its prefix through that position is the record that candidate saw).
  const rawThrough = option(args, "--through-seq")
  if (rawThrough !== undefined && !/^[1-9][0-9]*$/.test(rawThrough)) throw new Error("--through-seq must be a positive canonical integer")
  const throughSeq = rawThrough === undefined ? undefined : Number(rawThrough)
  if (throughSeq !== undefined && !Number.isSafeInteger(throughSeq)) throw new Error("--through-seq is out of range")
  return { recordDir, outputDir, environment, releaseId, rulesetsDir, bedrockManifest, rpcUrl, chainId, checkpointContract, ingotContract, throughSeq }
}

function checkpointRuleset(state: Parameters<typeof protocolV2RulesetSelection>[0], head: AnyEventEnvelope): string {
  if (!("protocol" in head) || head.protocol !== 2) throw new Error("Forge V3 witness requires a protocol-v2 record head")
  return protocolV2RulesetSelection(state).rulesetHash
}

async function readDeployment(options: Options, recordGenesisHash: `0x${string}`, bedrockManifestHash: `0x${string}`) {
  if (!options.rpcUrl || !options.chainId || !options.checkpointContract || !options.ingotContract) return null
  const client = createPublicClient({ transport: http(options.rpcUrl) })
  const actualChain = await client.getChainId()
  if (actualChain !== options.chainId) throw new Error(`RPC serves chain ${actualChain}, expected ${options.chainId}`)
  const [checkpointGenesis, ingotGenesis, ingotBedrock, boundCheckpoint, latestSeq, configurationNonce, verifierSetHash] = await Promise.all([
    client.readContract({ address: options.checkpointContract, abi: checkpointAbi, functionName: "recordGenesisHash" }),
    client.readContract({ address: options.ingotContract, abi: ingotAbi, functionName: "recordGenesisHash" }),
    client.readContract({ address: options.ingotContract, abi: ingotAbi, functionName: "bedrockManifestHash" }),
    client.readContract({ address: options.ingotContract, abi: ingotAbi, functionName: "checkpointContract" }),
    client.readContract({ address: options.checkpointContract, abi: checkpointAbi, functionName: "latestSeq" }),
    client.readContract({ address: options.checkpointContract, abi: checkpointAbi, functionName: "configurationNonce" }),
    client.readContract({ address: options.checkpointContract, abi: checkpointAbi, functionName: "currentVerifierSetHash" }),
  ])
  if (checkpointGenesis !== recordGenesisHash || ingotGenesis !== recordGenesisHash) throw new Error("deployed Forge names a different record genesis")
  if (ingotBedrock !== bedrockManifestHash) throw new Error("deployed Forge names a different bedrock reconstruction")
  if (boundCheckpoint.toLowerCase() !== options.checkpointContract) throw new Error("Ingot is bound to a different checkpoint contract")
  const [previousRecordHeadHash, previousClaimRoot] = latestSeq === 0n
    ? [ZERO32, ZERO32]
    : await Promise.all([
      client.readContract({ address: options.checkpointContract, abi: checkpointAbi, functionName: "recordHeadHashAt", args: [latestSeq] }),
      client.readContract({ address: options.checkpointContract, abi: checkpointAbi, functionName: "claimRootAt", args: [latestSeq] }),
    ])
  return {
    chainId: String(options.chainId),
    checkpointContract: options.checkpointContract,
    ingotContract: options.ingotContract,
    configurationNonce: String(configurationNonce),
    verifierSetHash,
    previousSeq: String(latestSeq),
    previousRecordHeadHash,
    previousClaimRoot,
  }
}

async function main() {
  const options = argsOf(process.argv.slice(2))
  activeOptions = options
  publishProgress(options, "observing", { startedAt: new Date().toISOString() })
  if (!existsSync(options.bedrockManifest)) throw new Error(`bedrock manifest not found: ${options.bedrockManifest}`)
  process.env.BEDROCK_MANIFEST_PATH = options.bedrockManifest

  const fullRecord = new JsonlLog<AnyEventEnvelope>(join(options.recordDir, "events.jsonl")).load()
  if (!fullRecord.length) throw new Error("witness refuses an empty record")
  // Refuse a record that no longer holds the head this witness last accepted. Checked before the
  // minutes-long replay; sound because that replay proves the hash chain or throws.
  assertExtendsWitnessedHead(fullRecord, options.environment, options.outputDir)
  const events = recordThrough(fullRecord, options.throughSeq)
  const observedHead = events.at(-1)!
  publishProgress(options, "verifying", {
    recordHeadSeq: observedHead.seq,
    recordHeadHash: `0x${observedHead.hash}`,
    recordHeadTimestamp: observedHead.ts,
  })
  const snapshotJson = readFileSync(join(options.recordDir, "genesis-state.json"), "utf8")
  publishProgress(options, "replaying", { verification: { constitutionalRecord: true } })
  const rebuilt = await rebuildCoinAssayWithProof(
    events,
    stateFromJson(snapshotJson),
    options.rulesetsDir,
  )
  if (!rebuilt) throw new Error("selected bedrock manifest belongs to a different record genesis")
  const { assay, replay, bedrockCommitment, coinEffectCompatibilities } = rebuilt
  const { state, verdict } = replay
  const ingotManifestProfiles = ingotManifestProfilesForRecord(events)
  const head = events.at(-1)!
  if (state.seq !== head.seq || assay.throughSeq !== head.seq) throw new Error("record, replay, and coin assay did not reach one head")

  const recordGenesisHash = `0x${events[0].hash}` as `0x${string}`
  const recordHeadHash = `0x${head.hash}` as `0x${string}`
  const stateDigest = `0x${stateHashOf(state)}` as `0x${string}`
  const bedrockManifestHash = `0x${assay.bedrockManifestHash}` as `0x${string}`
  // A checkpoint names the policy in force after its folded head: the artifact authorized to
  // decide the next command. Individual SMELT claims continue to name their own cause ruleset.
  const rulesetHash = `0x${checkpointRuleset(state, head)}` as `0x${string}`
  for (const value of [recordGenesisHash, recordHeadHash, stateDigest, bedrockManifestHash, rulesetHash]) {
    if (!BYTES32.test(value)) throw new Error("witness derived a malformed bytes32 commitment")
  }

  const deployment = await readDeployment(options, recordGenesisHash, bedrockManifestHash)
  // The next checkpoint's signatures bind the on-chain pin as their predecessor. Sign only a record
  // that still holds that pin's head; otherwise a rewritten history would inherit its standing.
  if (deployment && BigInt(deployment.previousSeq) > 0n) {
    assertRecordExtends(
      events,
      Number(deployment.previousSeq),
      deployment.previousRecordHeadHash,
      `the last on-chain checkpoint (seq ${deployment.previousSeq})`,
    )
  }
  publishProgress(options, "deriving", {
    recordGenesisHash,
    stateDigest,
    rulesetHash,
    bedrockManifestHash,
    verification: {
      constitutionalRecord: true,
      commandAuthProfile: verdict.commandAuthProfile,
      retainedRulesets: verdict.rulesets,
      rulesetAuthorization: verdict.rulesetAuthorization,
      transitionCompatibilities: replay.transitionCompatibilities,
      coinEffectCompatibilities,
      ingotManifestProfiles,
      bedrockCommitment,
      stateReplay: true,
      coinLotAssay: true,
      deploymentBindings: deployment !== null,
    },
  })
  const claims = []
  const manifests = []
  for (const event of events) {
    if (event.kind !== "SMELT" || typeof event.payload.claimTo !== "string") continue
    const built = buildProjectedIngotManifest(state, event, assay, {
      recordGenesisHash: events[0].hash,
    })
    claims.push(deriveClaimFromSmelt({
      event,
      metadata: { manifest: built.manifest, manifestSha256: built.manifestHash },
      expectedBedrock: bedrockManifestHash,
    }))
    manifests.push({ sourceEventSeq: event.seq, manifest: built.manifest, manifestSha256: built.manifestHash })
  }

  let tree = null
  let checkpoint = null
  const checkpointCanAdvance = deployment === null || BigInt(head.seq) > BigInt(deployment.previousSeq)
  if (deployment && claims.length && checkpointCanAdvance) {
    tree = buildClaimTree(claims, {
      recordGenesisHash,
      bedrockManifestHash,
      chainId: deployment.chainId,
      ingotContract: deployment.ingotContract,
    })
    checkpoint = checkpointTypedData({
      chainId: deployment.chainId,
      checkpointContract: deployment.checkpointContract,
      recordGenesisHash,
      configurationNonce: deployment.configurationNonce,
      verifierSetHash: deployment.verifierSetHash,
      previousSeq: deployment.previousSeq,
      previousRecordHeadHash: deployment.previousRecordHeadHash,
      previousClaimRoot: deployment.previousClaimRoot,
      seq: String(head.seq),
      recordHeadHash,
      claimRoot: tree.claimRoot,
      stateDigest,
      rulesetHash,
    })
  }

  const generatedAt = new Date().toISOString()
  const phase = !deployment
    ? "waiting_for_deployment"
    : !claims.length
      ? "waiting_for_claim"
      : !checkpointCanAdvance
        ? "waiting_for_record_advance"
        : "candidate"
  const artifact = {
    schema: "systema.mechanical-witness.v1",
    phase,
    environment: options.environment,
    recordGenesisHash,
    recordHeadSeq: head.seq,
    recordHeadHash,
    recordHeadTimestamp: head.ts,
    stateDigest,
    rulesetHash,
    bedrockManifestHash,
    eligibleClaims: claims.length,
    claimRoot: tree?.claimRoot ?? null,
    checkpointDigest: checkpoint?.digest ?? null,
    transactionHash: null,
    blockNumber: null,
    verification: {
      constitutionalRecord: true,
      commandAuthProfile: verdict.commandAuthProfile,
      retainedRulesets: verdict.rulesets,
      rulesetAuthorization: verdict.rulesetAuthorization,
      transitionCompatibilities: replay.transitionCompatibilities,
      coinEffectCompatibilities,
      ingotManifestProfiles,
      bedrockCommitment,
      stateReplay: true,
      coinLotAssay: true,
      deploymentBindings: deployment !== null,
    },
    deployment,
    checkpoint,
    tree,
    manifests,
  }
  const summary = {
    schema: artifact.schema,
    phase: artifact.phase,
    environment: artifact.environment,
    releaseId: options.releaseId,
    generatedAt,
    recordGenesisHash,
    recordHeadSeq: head.seq,
    recordHeadHash,
    recordHeadTimestamp: head.ts,
    stateDigest,
    rulesetHash,
    bedrockManifestHash,
    eligibleClaims: claims.length,
    claimRoot: artifact.claimRoot,
    checkpointDigest: artifact.checkpointDigest,
    transactionHash: artifact.transactionHash,
    blockNumber: artifact.blockNumber,
    verification: artifact.verification,
    receipt: tree ? `/api/witness/${head.seq}` : null,
  }

  mkdirSync(options.outputDir, { recursive: true })
  if (tree) {
    const receiptPath = join(options.outputDir, `${head.seq}.json`)
    const bytes = `${JSON.stringify(artifact, null, 2)}\n`
    if (existsSync(receiptPath) && readFileSync(receiptPath, "utf8") !== bytes) {
      throw new Error(`immutable witness receipt already exists with different bytes: ${receiptPath}`)
    }
    if (!existsSync(receiptPath)) replaceDurableFile(receiptPath, bytes)
  }
  replaceDurableFile(join(options.outputDir, "latest.json"), `${JSON.stringify(summary, null, 2)}\n`)
  // A past position proves only its prefix; never move the accepted head backwards.
  const accepted = readWitnessedHead(options.outputDir)
  if (!accepted || accepted.seq < head.seq) recordWitnessedHead(options.outputDir, options.environment, events)
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`)
}

main().catch(error => {
  if (activeOptions) {
    try {
      publishProgress(activeOptions, "failed", {
        failedAt: new Date().toISOString(),
        error: error instanceof Error ? error.message : String(error),
      }, "latest")
    } catch { /* preserve the original failure */ }
  }
  process.stderr.write(`mechanical witness refused: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
})
