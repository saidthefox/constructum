import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import {
  createPublicClient,
  encodeFunctionData,
  getAddress,
  http,
  isAddress,
  parseAbi,
} from "viem"

const CHAIN_IDS = {
  staging: 4801,
  prod: 480,
} as const
type WitnessEnvironment = keyof typeof CHAIN_IDS
const BYTES32 = /^0x[0-9a-fA-F]{64}$/

interface TreeEntry {
  claim?: {
    eventSeq?: unknown
    eventHash?: unknown
    to?: unknown
    manifestHash?: unknown
    rulesetHash?: unknown
    consumedBase?: unknown
    yieldBase?: unknown
    drossBase?: unknown
  }
  tokenId?: unknown
  proof?: unknown
}

interface Candidate {
  environment?: unknown
  phase?: unknown
  recordHeadSeq?: unknown
  recordHeadHash?: unknown
  stateDigest?: unknown
  rulesetHash?: unknown
  claimRoot?: unknown
  deployment?: {
    chainId?: unknown
    checkpointContract?: unknown
    ingotContract?: unknown
  }
  tree?: { entries?: unknown }
  verification?: {
    constitutionalRecord?: unknown
    stateReplay?: unknown
    coinLotAssay?: unknown
    deploymentBindings?: unknown
  }
}

interface DeploymentReceipt {
  environment?: unknown
  chainId?: unknown
  contracts?: {
    checkpoint?: unknown
    ingot?: unknown
  }
}

const checkpointAbi = parseAbi([
  "function recordHeadHashAt(uint64) view returns (bytes32)",
  "function claimRootAt(uint64) view returns (bytes32)",
  "function stateDigestAt(uint64) view returns (bytes32)",
  "function rulesetHashAt(uint64) view returns (bytes32)",
])

const ingotAbi = parseAbi([
  "function sourceEventUsed(bytes32) view returns (bool)",
  "function forge((uint64 eventSeq,bytes32 eventHash,address to,bytes32 manifestHash,bytes32 rulesetHash,uint128 consumedBase,uint128 yieldBase,uint128 drossBase) claim,uint64 pinSeq,bytes32[] proof)",
])

function option(args: string[], name: string): string | undefined {
  const index = args.indexOf(name)
  return index < 0 ? undefined : args[index + 1]
}

function required(value: unknown, label: string): string {
  if (typeof value !== "string" || !value) throw new Error(`${label} is required`)
  return value
}

function uint(value: unknown, label: string): bigint {
  const text = String(value)
  if (!/^[1-9][0-9]*$/.test(text)) throw new Error(`${label} must be a positive canonical integer`)
  return BigInt(text)
}

function hash(value: unknown, label: string): `0x${string}` {
  const text = required(value, label)
  if (!BYTES32.test(text)) throw new Error(`${label} is not bytes32`)
  return text.toLowerCase() as `0x${string}`
}

function address(value: unknown, label: string): `0x${string}` {
  const text = required(value, label)
  if (!isAddress(text)) throw new Error(`${label} is not an EVM address`)
  return getAddress(text)
}

function same(actual: unknown, expected: unknown, label: string): void {
  if (String(actual).toLowerCase() !== String(expected).toLowerCase()) {
    throw new Error(`${label} disagrees with the published witness candidate`)
  }
}

async function main() {
  const args = process.argv.slice(2)
  const environment = option(args, "--environment") ?? "staging"
  if (environment !== "staging" && environment !== "prod") {
    throw new Error("--environment must be staging or prod")
  }
  const witnessEnvironment = environment as WitnessEnvironment
  const expectedChainId = CHAIN_IDS[witnessEnvironment]
  const rpcUrl = required(option(args, "--rpc"), "--rpc")
  const outputDir = resolve(option(args, "--output-dir") ?? `/var/lib/systema/witness/${environment}`)
  const deploymentPath = resolve(option(args, "--deployment") ?? join(outputDir, "deployment-v3.json"))
  const requestedEventSeq = uint(option(args, "--event-seq"), "--event-seq")
  const requestedPinSeq = option(args, "--pin-seq")

  let latest: Record<string, unknown> | null = null
  let pinSeq: bigint
  if (requestedPinSeq) {
    // An immutable, explicitly named checkpoint remains usable while a later witness replay is
    // updating latest.json. Its candidate is still checked against the live contract below.
    pinSeq = uint(requestedPinSeq, "--pin-seq")
  } else {
    latest = JSON.parse(readFileSync(join(outputDir, "latest.json"), "utf8")) as Record<string, unknown>
    if (latest.phase !== "published") throw new Error(`latest witness phase is ${String(latest.phase)}, not published; pass --pin-seq for an immutable published checkpoint`)
    pinSeq = uint(latest.recordHeadSeq, "recordHeadSeq")
  }
  const candidate = JSON.parse(readFileSync(join(outputDir, `${pinSeq}.json`), "utf8")) as Candidate
  const attestation = JSON.parse(readFileSync(join(outputDir, `${pinSeq}-attestation.json`), "utf8")) as Record<string, unknown>
  const deploymentReceipt = JSON.parse(readFileSync(deploymentPath, "utf8")) as DeploymentReceipt
  if (candidate.phase !== "candidate" || !candidate.deployment || !candidate.tree || !Array.isArray(candidate.tree.entries)) {
    throw new Error("published witness candidate is incomplete")
  }
  if (candidate.environment !== witnessEnvironment) throw new Error("candidate environment does not match the requested environment")
  if (candidate.verification?.constitutionalRecord !== true || candidate.verification.stateReplay !== true ||
      candidate.verification.coinLotAssay !== true || candidate.verification.deploymentBindings !== true) {
    throw new Error("candidate did not pass every required production-shaped witness check")
  }
  if (deploymentReceipt.environment !== witnessEnvironment || String(deploymentReceipt.chainId) !== String(expectedChainId)) {
    throw new Error("deployment receipt belongs to another environment or chain")
  }
  same(attestation.recordHeadSeq, pinSeq, "attestation sequence")
  same(attestation.environment, witnessEnvironment, "attested environment")
  same(attestation.chainId, expectedChainId, "attested chain")
  same(attestation.checkpointContract, candidate.deployment.checkpointContract, "attested checkpoint contract")
  same(candidate.deployment.checkpointContract, deploymentReceipt.contracts?.checkpoint, "checkpoint deployment")
  same(candidate.deployment.ingotContract, deploymentReceipt.contracts?.ingot, "Ingot deployment")
  if (latest) same(attestation.transactionHash, latest.transactionHash, "attestation transaction")

  const chainId = Number(candidate.deployment.chainId)
  if (chainId !== expectedChainId) throw new Error(`candidate chain is ${chainId}, not ${witnessEnvironment} chain ${expectedChainId}`)
  const checkpoint = address(candidate.deployment.checkpointContract, "checkpoint contract")
  const ingot = address(candidate.deployment.ingotContract, "Ingot contract")
  const entries = candidate.tree.entries as TreeEntry[]
  const matches = entries.filter(entry => String(entry.claim?.eventSeq) === String(requestedEventSeq))
  if (matches.length !== 1) throw new Error(`SMELT sequence ${requestedEventSeq} resolves to ${matches.length} witness claims`)
  const entry = matches[0]
  if (!entry.claim || !Array.isArray(entry.proof)) throw new Error("claim or Merkle proof is absent")
  const claim = {
    eventSeq: uint(entry.claim.eventSeq, "claim event sequence"),
    eventHash: hash(entry.claim.eventHash, "claim event hash"),
    to: address(entry.claim.to, "claim recipient"),
    manifestHash: hash(entry.claim.manifestHash, "claim manifest hash"),
    rulesetHash: hash(entry.claim.rulesetHash, "claim ruleset hash"),
    consumedBase: uint(entry.claim.consumedBase, "claim consumed amount"),
    yieldBase: uint(entry.claim.yieldBase, "claim yield amount"),
    drossBase: uint(entry.claim.drossBase, "claim dross amount"),
  }
  same(entry.tokenId, claim.eventSeq, "token identity")
  const proof = entry.proof.map((value, index) => hash(value, `proof[${index}]`))

  const client = createPublicClient({ transport: http(rpcUrl) })
  const actualChainId = await client.getChainId()
  if (actualChainId !== expectedChainId) throw new Error(`RPC serves chain ${actualChainId}, expected ${expectedChainId}`)
  const [recordHeadHash, claimRoot, stateDigest, rulesetHash, sourceUsed] = await Promise.all([
    client.readContract({ address: checkpoint, abi: checkpointAbi, functionName: "recordHeadHashAt", args: [pinSeq] }),
    client.readContract({ address: checkpoint, abi: checkpointAbi, functionName: "claimRootAt", args: [pinSeq] }),
    client.readContract({ address: checkpoint, abi: checkpointAbi, functionName: "stateDigestAt", args: [pinSeq] }),
    client.readContract({ address: checkpoint, abi: checkpointAbi, functionName: "rulesetHashAt", args: [pinSeq] }),
    client.readContract({ address: ingot, abi: ingotAbi, functionName: "sourceEventUsed", args: [claim.eventHash] }),
  ])
  same(recordHeadHash, candidate.recordHeadHash, "pinned record head")
  same(claimRoot, candidate.claimRoot, "pinned claim root")
  same(stateDigest, candidate.stateDigest, "pinned state digest")
  same(rulesetHash, candidate.rulesetHash, "pinned ruleset")
  if (sourceUsed) throw new Error("this source event has already forged")

  const data = encodeFunctionData({
    abi: ingotAbi,
    functionName: "forge",
    args: [claim, pinSeq, proof],
  })
  const gas = await client.estimateGas({ account: claim.to, to: ingot, data })
  const result = {
    schema: "systema.forge-v3-canary-calldata.v1",
    environment,
    chainId: String(chainId),
    contract: ingot.toLowerCase(),
    data,
    value: "0",
    tokenId: claim.eventSeq.toString(),
    recipient: claim.to.toLowerCase(),
    sourceEventHash: claim.eventHash,
    pinSeq: pinSeq.toString(),
    claimRoot,
    estimatedGas: gas.toString(),
    note: `This is permissionless relay calldata for one already checkpointed ${witnessEnvironment} claim; sending it will mint the NFT to the precommitted recipient.`,
  }
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
}

main().catch(error => {
  process.stderr.write(`Forge V3 canary calldata refused: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
})
