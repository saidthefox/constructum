import { existsSync, mkdirSync, readFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { createPublicClient, createWalletClient, http, parseAbi, recoverAddress } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { replaceDurableFile } from "../src/record/store"
import { checkpointTypedData, orderCheckpointSignatures, signingTypedData } from "../contracts/tools/forge-v3-proof.mjs"

const CHAIN_IDS = {
  staging: 4801,
  prod: 480,
} as const
type WitnessEnvironment = keyof typeof CHAIN_IDS
const PRIVATE_KEY = /^0x[0-9a-fA-F]{64}$/

interface WitnessDeployment {
  chainId?: unknown
  checkpointContract?: unknown
  configurationNonce?: unknown
  verifierSetHash?: unknown
  previousSeq?: unknown
  previousRecordHeadHash?: unknown
  previousClaimRoot?: unknown
}

interface WitnessCandidate {
  environment?: unknown
  phase?: unknown
  recordGenesisHash?: unknown
  recordHeadHash?: unknown
  claimRoot?: unknown
  stateDigest?: unknown
  rulesetHash?: unknown
  checkpointDigest?: unknown
  deployment?: WitnessDeployment
  tree?: unknown
  checkpoint?: { digest?: unknown }
}

const checkpointAbi = parseAbi([
  "function latestSeq() view returns (uint64)",
  "function threshold() view returns (uint8)",
  "function verifiers() view returns (address[])",
  "function isVerifier(address) view returns (bool)",
  "function checkpointDigest(uint64,bytes32,bytes32,bytes32,bytes32) view returns (bytes32)",
  "function recordHeadHashAt(uint64) view returns (bytes32)",
  "function claimRootAt(uint64) view returns (bytes32)",
  "function stateDigestAt(uint64) view returns (bytes32)",
  "function rulesetHashAt(uint64) view returns (bytes32)",
  "function checkpoint(uint64,bytes32,bytes32,bytes32,bytes32,bytes[])",
])

function option(args: string[], name: string): string | undefined {
  const index = args.indexOf(name)
  return index < 0 ? undefined : args[index + 1]
}

function options(args: string[], name: string): string[] {
  const values: string[] = []
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === name && args[index + 1]) values.push(args[index + 1])
  }
  return values
}

function hasFlag(args: string[], name: string): boolean {
  return args.includes(name)
}

function required(value: unknown, label: string): string {
  if (typeof value !== "string" || !value) throw new Error(`${label} is absent from the candidate`)
  return value
}

function same(actual: unknown, expected: unknown, label: string): void {
  if (String(actual).toLowerCase() !== String(expected).toLowerCase()) {
    throw new Error(`${label} changed between replay and attestation`)
  }
}

function writeImmutable(path: string, value: unknown): void {
  const bytes = `${JSON.stringify(value, null, 2)}\n`
  if (existsSync(path) && readFileSync(path, "utf8") !== bytes) {
    throw new Error(`immutable attestation receipt already exists with different bytes: ${path}`)
  }
  if (!existsSync(path)) replaceDurableFile(path, bytes)
}

async function main() {
  const args = process.argv.slice(2)
  const environment = option(args, "--environment") ?? "staging"
  if (environment !== "staging" && environment !== "prod") {
    throw new Error("--environment must be staging or prod")
  }
  const witnessEnvironment = environment as WitnessEnvironment
  const expectedChainId = CHAIN_IDS[witnessEnvironment]
  const outputDir = resolve(option(args, "--output-dir") ?? `/var/lib/systema/witness/${environment}`)
  const rpcUrl = option(args, "--rpc")
  const requestedCandidateSeq = option(args, "--candidate-seq")
  const signatureOnly = hasFlag(args, "--signature-only")
  const noUpdateLatest = hasFlag(args, "--no-update-latest")
  const signatureOutput = option(args, "--signature-output")
  const signatureFiles = options(args, "--signature-file")
  if (!rpcUrl) throw new Error("--rpc is required")
  if (!signatureOnly && signatureOutput) throw new Error("--signature-output requires --signature-only")
  if (signatureOnly && signatureFiles.length) throw new Error("--signature-only does not accept --signature-file")
  if (signatureOnly && noUpdateLatest) throw new Error("--no-update-latest applies only to checkpoint publication")

  const rawKey = process.env.WITNESS_PRIVATE_KEY
  if (!rawKey || !PRIVATE_KEY.test(rawKey)) {
    throw new Error(`WITNESS_PRIVATE_KEY must be a dedicated 32-byte ${environment} key in the process environment`)
  }
  const account = privateKeyToAccount(rawKey as `0x${string}`)
  const latestPath = join(outputDir, "latest.json")
  let summary = JSON.parse(readFileSync(latestPath, "utf8")) as Record<string, unknown>
  let seq: bigint
  if (requestedCandidateSeq !== undefined) {
    if (!/^[1-9][0-9]*$/.test(requestedCandidateSeq)) throw new Error("--candidate-seq must be a positive canonical integer")
    seq = BigInt(requestedCandidateSeq)
  } else {
    if (summary.phase !== "candidate") throw new Error(`latest witness phase is ${String(summary.phase)}, not candidate`)
    seq = BigInt(required(summary.recordHeadSeq === undefined ? undefined : String(summary.recordHeadSeq), "recordHeadSeq"))
  }
  const candidatePath = join(outputDir, `${seq}.json`)
  const candidate = JSON.parse(readFileSync(candidatePath, "utf8")) as WitnessCandidate
  if (candidate.phase !== "candidate" || !candidate.deployment || !candidate.tree || !candidate.checkpoint) {
    throw new Error("full candidate receipt is incomplete")
  }
  if (candidate.environment !== environment) throw new Error("candidate environment does not match the requested environment")
  if (String((candidate as unknown as Record<string, unknown>).recordHeadSeq) !== String(seq)) {
    throw new Error("candidate file does not name its requested record sequence")
  }
  if (requestedCandidateSeq !== undefined) {
    const fields = candidate as unknown as Record<string, unknown>
    const entries = (candidate.tree as { entries?: unknown }).entries
    summary = {
      schema: fields.schema,
      phase: candidate.phase,
      environment: fields.environment,
      recordGenesisHash: candidate.recordGenesisHash,
      recordHeadSeq: Number(seq),
      recordHeadHash: candidate.recordHeadHash,
      recordHeadTimestamp: fields.recordHeadTimestamp,
      stateDigest: candidate.stateDigest,
      rulesetHash: candidate.rulesetHash,
      bedrockManifestHash: fields.bedrockManifestHash,
      eligibleClaims: Array.isArray(entries) ? entries.length : undefined,
      claimRoot: candidate.claimRoot,
      checkpointDigest: candidate.checkpointDigest,
      transactionHash: null,
      blockNumber: null,
      verification: fields.verification,
      receipt: `/api/witness/${seq}`,
    }
  }

  const deployment = candidate.deployment
  const checkpointAddress = required(deployment.checkpointContract, "checkpoint contract").toLowerCase() as `0x${string}`
  const recordHeadHash = required(candidate.recordHeadHash, "recordHeadHash") as `0x${string}`
  const claimRoot = required(candidate.claimRoot, "claimRoot") as `0x${string}`
  const stateDigest = required(candidate.stateDigest, "stateDigest") as `0x${string}`
  const rulesetHash = required(candidate.rulesetHash, "rulesetHash") as `0x${string}`
  const computed = checkpointTypedData({
    chainId: deployment.chainId,
    checkpointContract: checkpointAddress,
    recordGenesisHash: candidate.recordGenesisHash,
    configurationNonce: deployment.configurationNonce,
    verifierSetHash: deployment.verifierSetHash,
    previousSeq: deployment.previousSeq,
    previousRecordHeadHash: deployment.previousRecordHeadHash,
    previousClaimRoot: deployment.previousClaimRoot,
    seq: String(seq),
    recordHeadHash,
    claimRoot,
    stateDigest,
    rulesetHash,
  })
  same(computed.digest, candidate.checkpointDigest, "checkpoint digest")
  same(computed.digest, candidate.checkpoint.digest, "full checkpoint digest")

  const publicClient = createPublicClient({ transport: http(rpcUrl) })
  const actualChainId = await publicClient.getChainId()
  if (actualChainId !== expectedChainId || Number(deployment.chainId) !== expectedChainId) {
    throw new Error(`attestor requires ${environment} chain ${expectedChainId}; RPC/candidate are ${actualChainId}/${deployment.chainId}`)
  }
  const [latestSeq, threshold, verifierRoster, isVerifier, onchainDigest] = await Promise.all([
    publicClient.readContract({ address: checkpointAddress, abi: checkpointAbi, functionName: "latestSeq" }),
    publicClient.readContract({ address: checkpointAddress, abi: checkpointAbi, functionName: "threshold" }),
    publicClient.readContract({ address: checkpointAddress, abi: checkpointAbi, functionName: "verifiers" }),
    publicClient.readContract({ address: checkpointAddress, abi: checkpointAbi, functionName: "isVerifier", args: [account.address] }),
    publicClient.readContract({
      address: checkpointAddress,
      abi: checkpointAbi,
      functionName: "checkpointDigest",
      args: [seq, recordHeadHash, claimRoot, stateDigest, rulesetHash],
    }),
  ])
  if (threshold < 1 || threshold > verifierRoster.length) throw new Error(`the deployed verifier threshold ${threshold} is invalid`)
  if (!isVerifier) throw new Error(`the dedicated ${environment} witness key is not in the verifier set`)
  const previousSeq = BigInt(required(
    deployment.previousSeq === undefined ? undefined : String(deployment.previousSeq),
    "checkpoint predecessor sequence",
  ))
  if (latestSeq !== previousSeq) throw new Error("checkpoint predecessor advanced after replay")
  same(onchainDigest, computed.digest, "onchain checkpoint digest")

  const signature = await account.signTypedData(
    signingTypedData(computed.typedData) as unknown as Parameters<typeof account.signTypedData>[0],
  )
  const recoveredSigner = await recoverAddress({ hash: computed.digest as `0x${string}`, signature })
  if (recoveredSigner.toLowerCase() !== account.address.toLowerCase()) {
    throw new Error(`EIP-712 signature does not recover to the dedicated ${environment} verifier`)
  }
  const signatureReceipt = {
    schema: "systema.mechanical-witness-signature.v1",
    environment,
    chainId: String(expectedChainId),
    checkpointContract: checkpointAddress,
    recordHeadSeq: Number(seq),
    recordHeadHash,
    claimRoot,
    stateDigest,
    rulesetHash,
    checkpointDigest: computed.digest,
    signer: account.address.toLowerCase(),
    signature,
  }
  if (signatureOnly) {
    const destination = signatureOutput
      ? resolve(signatureOutput)
      : join(outputDir, "signatures", `${seq}-${account.address.toLowerCase()}.json`)
    mkdirSync(dirname(destination), { recursive: true })
    writeImmutable(destination, signatureReceipt)
    process.stdout.write(`${JSON.stringify(signatureReceipt, null, 2)}\n`)
    return
  }

  const suppliedSignatures = [] as `0x${string}`[]
  for (const path of signatureFiles) {
    const receipt = JSON.parse(readFileSync(resolve(path), "utf8")) as Record<string, unknown>
    if (receipt.schema !== "systema.mechanical-witness-signature.v1" || receipt.environment !== environment) {
      throw new Error(`signature receipt ${path} names another witness realm`)
    }
    same(receipt.chainId, expectedChainId, `signature receipt ${path} chain`)
    same(receipt.checkpointContract, checkpointAddress, `signature receipt ${path} checkpoint`)
    same(receipt.recordHeadSeq, seq, `signature receipt ${path} sequence`)
    same(receipt.recordHeadHash, recordHeadHash, `signature receipt ${path} record head`)
    same(receipt.claimRoot, claimRoot, `signature receipt ${path} claim root`)
    same(receipt.stateDigest, stateDigest, `signature receipt ${path} state digest`)
    same(receipt.rulesetHash, rulesetHash, `signature receipt ${path} ruleset`)
    same(receipt.checkpointDigest, computed.digest, `signature receipt ${path} checkpoint digest`)
    const supplied = required(receipt.signature, `signature receipt ${path} signature`) as `0x${string}`
    const suppliedSigner = (await recoverAddress({ hash: computed.digest as `0x${string}`, signature: supplied })).toLowerCase()
    same(receipt.signer, suppliedSigner, `signature receipt ${path} signer`)
    if (suppliedSigner === account.address.toLowerCase()) {
      same(supplied, signature, `duplicate local signature receipt ${path}`)
    } else {
      suppliedSignatures.push(supplied)
    }
  }
  const ordered = await orderCheckpointSignatures(computed.digest, [signature, ...suppliedSignatures])
  const roster = new Set(verifierRoster.map(value => value.toLowerCase()))
  for (const item of ordered) {
    if (!roster.has(item.signer)) throw new Error(`signature from unrecognized verifier ${item.signer}`)
  }
  if (ordered.length < threshold) {
    throw new Error(`collected ${ordered.length} verifier signature(s), but checkpoint threshold is ${threshold}`)
  }
  const checkpointSignatures = ordered.map(item => item.signature)
  const walletClient = createWalletClient({ account, transport: http(rpcUrl) })
  const { request } = await publicClient.simulateContract({
    account,
    address: checkpointAddress,
    abi: checkpointAbi,
    functionName: "checkpoint",
    args: [seq, recordHeadHash, claimRoot, stateDigest, rulesetHash, checkpointSignatures],
  })
  const transactionHash = await walletClient.writeContract(request)
  // Say what was sent before waiting on it. If the wait below fails, the checkpoint may land with
  // no attestation file; forge-v3-recover-attestation.ts starts from this hint (and can also find
  // the transaction without it). Replaced on every attempt: only the attestation is immutable.
  mkdirSync(outputDir, { recursive: true })
  replaceDurableFile(join(outputDir, `${seq}-publication.json`), `${JSON.stringify({
    schema: "systema.mechanical-witness-publication.v1",
    environment,
    chainId: String(expectedChainId),
    checkpointContract: checkpointAddress,
    recordHeadSeq: Number(seq),
    checkpointDigest: computed.digest,
    transactionHash,
  }, null, 2)}\n`)
  const receipt = await publicClient.waitForTransactionReceipt({ hash: transactionHash, confirmations: 2 })
  if (receipt.status !== "success") throw new Error("checkpoint transaction reverted")
  const [pinnedHead, pinnedRoot, pinnedState, pinnedRuleset, block] = await Promise.all([
    publicClient.readContract({ address: checkpointAddress, abi: checkpointAbi, functionName: "recordHeadHashAt", args: [seq] }),
    publicClient.readContract({ address: checkpointAddress, abi: checkpointAbi, functionName: "claimRootAt", args: [seq] }),
    publicClient.readContract({ address: checkpointAddress, abi: checkpointAbi, functionName: "stateDigestAt", args: [seq] }),
    publicClient.readContract({ address: checkpointAddress, abi: checkpointAbi, functionName: "rulesetHashAt", args: [seq] }),
    publicClient.getBlock({ blockNumber: receipt.blockNumber }),
  ])
  same(pinnedHead, recordHeadHash, "pinned record head")
  same(pinnedRoot, claimRoot, "pinned claim root")
  same(pinnedState, stateDigest, "pinned state digest")
  same(pinnedRuleset, rulesetHash, "pinned ruleset")

  const publishedAt = new Date(Number(block.timestamp) * 1000).toISOString()
  const attestation = {
    schema: "systema.mechanical-witness-attestation.v1",
    environment,
    chainId: String(expectedChainId),
    checkpointContract: checkpointAddress,
    signer: ordered.length === 1 ? ordered[0].signer : null,
    signers: ordered.map(item => item.signer),
    signatures: ordered.length,
    recordHeadSeq: Number(seq),
    recordHeadHash,
    claimRoot,
    stateDigest,
    rulesetHash,
    checkpointDigest: computed.digest,
    transactionHash,
    blockNumber: receipt.blockNumber.toString(),
    blockHash: receipt.blockHash,
    publishedAt,
  }
  mkdirSync(outputDir, { recursive: true })
  writeImmutable(join(outputDir, `${seq}-attestation.json`), attestation)
  const published = {
    ...summary,
    phase: "published",
    generatedAt: publishedAt,
    transactionHash,
    blockNumber: receipt.blockNumber.toString(),
    attestation: `/api/witness/${seq}/attestation`,
  }
  if (!noUpdateLatest) replaceDurableFile(latestPath, `${JSON.stringify(published, null, 2)}\n`)
  process.stdout.write(`${JSON.stringify(attestation, null, 2)}\n`)
}

main().catch(error => {
  process.stderr.write(`mechanical witness attestation refused: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
})
