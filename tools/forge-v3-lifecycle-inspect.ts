import { existsSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import {
  BaseError,
  createPublicClient,
  encodeFunctionData,
  ExecutionRevertedError,
  http,
  HttpRequestError,
  TimeoutError,
  parseAbi,
  parseAbiItem,
  toEventSelector,
  type Address,
  type Hex,
} from "viem"
import { probeErc721Receiver, type ReceiverReader } from "../src/lib/erc721Receiver"

const REALMS = {
  staging: {
    chainId: 4801,
    rpcUrl: "https://worldchain-sepolia.g.alchemy.com/public",
  },
  prod: {
    chainId: 480,
    rpcUrl: "https://worldchain-mainnet.g.alchemy.com/public",
  },
} as const
type Environment = keyof typeof REALMS
const ADDRESS = /^0x[0-9a-f]{40}$/

interface DeploymentReceipt {
  environment?: unknown
  chainId?: unknown
  blockNumber?: unknown
  contracts?: { checkpoint?: unknown; ingot?: unknown; molt?: unknown }
}

interface TreeEntry {
  claim?: {
    eventSeq?: unknown; eventHash?: unknown; to?: unknown; manifestHash?: unknown; rulesetHash?: unknown
    consumedBase?: unknown; yieldBase?: unknown; drossBase?: unknown
  }
  proof?: unknown
}

interface StrandedClaim {
  eventSeq: string
  recipient: string
  reason: string
}

interface Candidate {
  environment?: unknown
  phase?: unknown
  recordHeadSeq?: unknown
  recordHeadHash?: unknown
  claimRoot?: unknown
  stateDigest?: unknown
  rulesetHash?: unknown
  deployment?: { previousSeq?: unknown }
  tree?: { entries?: unknown }
}

const checkpointAbi = parseAbi([
  "function latestSeq() view returns (uint64)",
  "function threshold() view returns (uint8)",
  "function verifiers() view returns (address[])",
  "function recordHeadHashAt(uint64) view returns (bytes32)",
  "function claimRootAt(uint64) view returns (bytes32)",
  "function stateDigestAt(uint64) view returns (bytes32)",
  "function rulesetHashAt(uint64) view returns (bytes32)",
])
const ingotAbi = parseAbi([
  "function sourceEventUsed(bytes32) view returns (bool)",
  "function forge((uint64 eventSeq,bytes32 eventHash,address to,bytes32 manifestHash,bytes32 rulesetHash,uint128 consumedBase,uint128 yieldBase,uint128 drossBase) claim,uint64 pinSeq,bytes32[] proof)",
])
// A run scans at most this many finalized blocks for receipts; the cursor advances only through
// what was scanned, so a long outage drains over several runs instead of one unbounded scan.
const DEFAULT_MAX_SCAN_BLOCKS = 20_000n
const FORGE_TOPIC = toEventSelector(parseAbiItem(
  "event Smelted(uint256 indexed tokenId, bytes32 indexed sourceId, address indexed to, uint64 eventSeq, bytes32 eventHash, bytes32 manifestHash, bytes32 rulesetHash, uint128 consumedBase, uint128 yieldBase, uint128 drossBase, uint64 pinSeq, bytes32 pinDigest)",
)).toLowerCase()
const MELT_TOPIC = toEventSelector(parseAbiItem(
  "event Melted(uint256 indexed tokenId, bytes32 indexed sourceId, address indexed by, uint128 yieldBase, bytes32 manifestHash)",
)).toLowerCase()

function option(args: string[], name: string): string | undefined {
  const index = args.indexOf(name)
  return index < 0 ? undefined : args[index + 1]
}

function canonicalUint(value: unknown, label: string, allowZero = false): bigint {
  const text = String(value)
  const pattern = allowZero ? /^(0|[1-9][0-9]*)$/ : /^[1-9][0-9]*$/
  if (!pattern.test(text)) throw new Error(`${label} must be a canonical integer`)
  return BigInt(text)
}

function address(value: unknown, label: string): Address {
  const text = String(value).toLowerCase()
  if (!ADDRESS.test(text) || /^0x0+$/.test(text)) throw new Error(`${label} is not a lowercase nonzero address`)
  return text as Address
}

function same(actual: unknown, expected: unknown, label: string): void {
  if (String(actual).toLowerCase() !== String(expected).toLowerCase()) {
    throw new Error(`${label} disagrees with the local witness artifact`)
  }
}

function candidateAt(outputDir: string, seq: bigint, environment: Environment): Candidate | null {
  const path = join(outputDir, `${seq}.json`)
  if (!existsSync(path)) return null
  const candidate = JSON.parse(readFileSync(path, "utf8")) as Candidate
  if (candidate.environment !== environment || candidate.phase !== "candidate" || String(candidate.recordHeadSeq) !== String(seq) ||
      !candidate.tree || !Array.isArray(candidate.tree.entries)) {
    throw new Error(`witness artifact ${path} is incomplete`)
  }
  return candidate
}

async function unusedClaims(client: ReturnType<typeof createPublicClient>, ingot: Address, candidate: Candidate) {
  const entries = candidate.tree!.entries as TreeEntry[]
  const results = await Promise.all(entries.map(async entry => {
    const eventSeq = canonicalUint(entry.claim?.eventSeq, "claim eventSeq")
    const eventHash = String(entry.claim?.eventHash).toLowerCase() as Hex
    if (!/^0x[0-9a-f]{64}$/.test(eventHash)) throw new Error(`claim ${eventSeq} has a malformed event hash`)
    const used = await client.readContract({ address: ingot, abi: ingotAbi, functionName: "sourceEventUsed", args: [eventHash] })
    return used ? null : { eventSeq, entry }
  }))
  return results.filter((value): value is { eventSeq: bigint; entry: TreeEntry } => value !== null)
}

const HASH = /^0x[0-9a-f]{64}$/
function hashField(value: unknown, label: string): Hex {
  const text = String(value).toLowerCase()
  if (!HASH.test(text)) throw new Error(`${label} is not a 32-byte hash`)
  return text as Hex
}

/**
 * Split a checkpoint's unused claims into those a relay can still mint and those no one ever can.
 * A claim is stranded only when both the chain refuses its forge in simulation AND its recipient
 * is a contract that refuses ERC-721 (`_safeMint` will always revert). Any other revert stays in
 * the relay list, so the relay fails loudly and a person looks; an RPC failure is thrown as
 * weather. Every run re-asks, so a recipient whose code changes is picked up again.
 */
async function classifyUnused(
  client: ReturnType<typeof createPublicClient>,
  ingot: Address,
  pinSeq: bigint,
  unused: { eventSeq: bigint; entry: TreeEntry }[],
) {
  const relayable: string[] = []
  const stranded: StrandedClaim[] = []
  for (const { eventSeq, entry } of unused) {
    const c = entry.claim!
    if (!Array.isArray(entry.proof)) throw new Error(`claim ${eventSeq} has no Merkle proof`)
    const claim = {
      eventSeq,
      eventHash: hashField(c.eventHash, `claim ${eventSeq} event hash`),
      to: address(c.to, `claim ${eventSeq} recipient`),
      manifestHash: hashField(c.manifestHash, `claim ${eventSeq} manifest hash`),
      rulesetHash: hashField(c.rulesetHash, `claim ${eventSeq} ruleset hash`),
      consumedBase: canonicalUint(c.consumedBase, `claim ${eventSeq} consumed`),
      yieldBase: canonicalUint(c.yieldBase, `claim ${eventSeq} yield`),
      drossBase: canonicalUint(c.drossBase, `claim ${eventSeq} dross`),
    }
    const proof = entry.proof.map((value, index) => hashField(value, `claim ${eventSeq} proof[${index}]`))
    let reverts = false
    try {
      await client.call({ to: ingot, data: encodeFunctionData({ abi: ingotAbi, functionName: "forge", args: [claim, pinSeq, proof] }) })
    } catch (error) {
      if (!(error instanceof BaseError && error.walk(cause => cause instanceof ExecutionRevertedError) !== null)) throw error
      reverts = true
    }
    if (reverts) {
      const verdict = await probeErc721Receiver(client as unknown as ReceiverReader, ingot, claim.to, eventSeq)
      if (!verdict.accepts) {
        stranded.push({ eventSeq: eventSeq.toString(), recipient: claim.to, reason: verdict.reason })
        continue
      }
    }
    relayable.push(eventSeq.toString())
  }
  return { relayable, stranded }
}

async function assertPinnedCandidate(
  client: ReturnType<typeof createPublicClient>,
  checkpoint: Address,
  seq: bigint,
  candidate: Candidate,
) {
  const [head, root, state, ruleset] = await Promise.all([
    client.readContract({ address: checkpoint, abi: checkpointAbi, functionName: "recordHeadHashAt", args: [seq] }),
    client.readContract({ address: checkpoint, abi: checkpointAbi, functionName: "claimRootAt", args: [seq] }),
    client.readContract({ address: checkpoint, abi: checkpointAbi, functionName: "stateDigestAt", args: [seq] }),
    client.readContract({ address: checkpoint, abi: checkpointAbi, functionName: "rulesetHashAt", args: [seq] }),
  ])
  same(head, candidate.recordHeadHash, "pinned record head")
  same(root, candidate.claimRoot, "pinned claim root")
  same(state, candidate.stateDigest, "pinned state digest")
  same(ruleset, candidate.rulesetHash, "pinned ruleset")
}

async function receiptTransactions(
  client: ReturnType<typeof createPublicClient>,
  ingot: Address,
  fromBlock: bigint,
  finalizedBlock: bigint,
) {
  if (fromBlock > finalizedBlock) return [] as string[]
  const found: { block: bigint; index: number; hash: string }[] = []
  // The public World Chain endpoints may cap eth_getLogs ranges. A deliberately small range
  // keeps the same finalized receipt scanner deterministic on Sepolia and mainnet.
  const chunk = 100n
  for (let start = fromBlock; start <= finalizedBlock; start += chunk) {
    const end = start + chunk - 1n > finalizedBlock ? finalizedBlock : start + chunk - 1n
    const logs = await client.getLogs({ address: ingot, fromBlock: start, toBlock: end })
    for (const log of logs) {
      const topic = log.topics[0]?.toLowerCase()
      if (topic !== FORGE_TOPIC && topic !== MELT_TOPIC) continue
      if (!log.transactionHash || log.logIndex === null) throw new Error("Forge event log has no transaction identity")
      found.push({ block: log.blockNumber ?? 0n, index: log.logIndex, hash: log.transactionHash.toLowerCase() })
    }
  }
  found.sort((a, b) => a.block === b.block ? a.index - b.index : a.block < b.block ? -1 : 1)
  return [...new Set(found.map(item => item.hash))]
}

async function main() {
  const args = process.argv.slice(2)
  const environment = option(args, "--environment") ?? "staging"
  if (environment !== "staging" && environment !== "prod") {
    throw new Error("--environment must be staging or prod")
  }
  const realm = REALMS[environment as Environment]
  const outputDir = resolve(option(args, "--output-dir") ?? `/var/lib/systema/witness/${environment}`)
  const deploymentPath = resolve(option(args, "--deployment") ?? join(outputDir, "deployment-v3.json"))
  const rpcUrl = option(args, "--rpc") ?? realm.rpcUrl
  const lastScannedBlock = canonicalUint(option(args, "--last-scanned-block") ?? "0", "--last-scanned-block", true)
  const maxScanBlocks = canonicalUint(option(args, "--max-scan-blocks") ?? DEFAULT_MAX_SCAN_BLOCKS.toString(), "--max-scan-blocks")

  const deployment = JSON.parse(readFileSync(deploymentPath, "utf8")) as DeploymentReceipt
  if (deployment.environment !== environment || Number(deployment.chainId) !== realm.chainId) {
    throw new Error(`deployment receipt does not name the ${environment} Forge realm`)
  }
  const checkpoint = address(deployment.contracts?.checkpoint, "checkpoint contract")
  const ingot = address(deployment.contracts?.ingot, "Ingot contract")
  address(deployment.contracts?.molt, "MOLT contract")
  const deploymentBlock = canonicalUint(deployment.blockNumber, "deployment block", true)

  const client = createPublicClient({ transport: http(rpcUrl, { timeout: 20_000, retryCount: 2 }) })
  const [chainId, finalized, latestCheckpointSeq, verifierThreshold, verifierRoster] = await Promise.all([
    client.getChainId(),
    client.getBlock({ blockTag: "finalized", includeTransactions: false }),
    client.readContract({ address: checkpoint, abi: checkpointAbi, functionName: "latestSeq" }),
    client.readContract({ address: checkpoint, abi: checkpointAbi, functionName: "threshold" }),
    client.readContract({ address: checkpoint, abi: checkpointAbi, functionName: "verifiers" }),
  ])
  if (chainId !== realm.chainId) throw new Error(`RPC serves chain ${chainId}, expected ${realm.chainId}`)

  let action: "idle" | "attest" | "relay" = "idle"
  let reason = "no unrelayed claims"
  let candidateSeq: string | null = null
  let unrelayedEventSeqs: string[] = []
  let strandedClaims: StrandedClaim[] = []
  let witnessPhase: string | null = null
  let witnessRecordHeadSeq: string | null = null

  // Recovery comes first: if a checkpoint was published before the process stopped, its immutable
  // artifact is enough to relay every still-unused claim without publishing another checkpoint.
  if (latestCheckpointSeq > 0n) {
    const pinned = candidateAt(outputDir, latestCheckpointSeq, environment as Environment)
    if (!pinned) throw new Error(`onchain checkpoint ${latestCheckpointSeq} has no local immutable witness artifact`)
    await assertPinnedCandidate(client, checkpoint, latestCheckpointSeq, pinned)
    const unused = await unusedClaims(client, ingot, pinned)
    const { relayable, stranded } = await classifyUnused(client, ingot, latestCheckpointSeq, unused)
    strandedClaims = stranded
    if (relayable.length) {
      action = "relay"
      reason = "published checkpoint contains unrelayed claims"
      candidateSeq = latestCheckpointSeq.toString()
      unrelayedEventSeqs = relayable
    } else if (stranded.length) {
      reason = "published checkpoint holds only stranded claims, which no relay can mint"
    }
  }

  if (action === "idle") {
    const latestPath = join(outputDir, "latest.json")
    if (existsSync(latestPath)) {
      const latest = JSON.parse(readFileSync(latestPath, "utf8")) as Candidate
      witnessPhase = typeof latest.phase === "string" ? latest.phase : null
      const active = /^(observing|verifying|replaying|deriving)$/.test(witnessPhase ?? "")
      if (latest.recordHeadSeq === undefined && active) {
        reason = `witness phase is ${witnessPhase}`
      } else {
        const seq = canonicalUint(latest.recordHeadSeq, "latest witness sequence")
        witnessRecordHeadSeq = seq.toString()
        if (latest.phase === "candidate" && seq > latestCheckpointSeq) {
          const candidate = candidateAt(outputDir, seq, environment as Environment)!
          const previous = canonicalUint(candidate.deployment?.previousSeq, "candidate predecessor", true)
          if (previous !== latestCheckpointSeq) throw new Error("candidate predecessor is no longer the live checkpoint")
          // Only a claim no checkpoint covers yet calls for a new one. A covered claim that is
          // still unused is the relay's (or stranded); re-pinning it would change nothing.
          const uncovered = (await unusedClaims(client, ingot, candidate))
            .filter(claim => claim.eventSeq > latestCheckpointSeq)
          if (uncovered.length) {
            action = "attest"
            reason = "verified record contains uncheckpointed Forge claims"
            candidateSeq = seq.toString()
            unrelayedEventSeqs = uncovered.map(claim => claim.eventSeq.toString())
          }
        } else if (latest.phase === "waiting_for_record_advance") {
          reason = "record head has not advanced beyond the published checkpoint"
        } else if (latest.phase !== "candidate" && latest.phase !== "published") {
          reason = `witness phase is ${String(latest.phase)}`
        }
      }
    } else {
      reason = "no witness artifact exists"
    }
  }

  const scanFrom = lastScannedBlock >= deploymentBlock ? lastScannedBlock + 1n : deploymentBlock
  const bounded = scanFrom + maxScanBlocks - 1n
  const scanThrough = bounded < finalized.number ? bounded : finalized.number
  const receiptTxHashes = await receiptTransactions(client, ingot, scanFrom, scanThrough)
  process.stdout.write(`${JSON.stringify({
    schema: "systema.forge-v3-lifecycle-inspection.v1",
    environment,
    checkedAt: new Date().toISOString(),
    chainId: String(chainId),
    contracts: { checkpoint, ingot },
    finalizedBlock: finalized.number.toString(),
    receiptScan: {
      fromBlock: scanFrom.toString(),
      // When behind, through stops short of the finalized head; the next run continues from it.
      throughBlock: (scanThrough >= scanFrom ? scanThrough : finalized.number).toString(),
      transactionHashes: receiptTxHashes,
    },
    witness: { phase: witnessPhase, recordHeadSeq: witnessRecordHeadSeq },
    checkpoint: {
      latestSeq: latestCheckpointSeq.toString(),
      verifierThreshold: Number(verifierThreshold),
      verifierRoster: verifierRoster.map(value => value.toLowerCase()),
      action,
      reason,
      candidateSeq,
      unrelayedEventSeqs,
      strandedClaims,
    },
  }, null, 2)}\n`)
}

// EX_TEMPFAIL: the RPC could not be reached or did not answer at the transport level. Every other
// refusal (wrong chain, a missing witness artifact, a malformed answer) stays exit 1, so callers
// may treat 75 as weather and anything else as a fault.
const RPC_UNREACHABLE = 75

main().catch(error => {
  process.stderr.write(`Forge V3 lifecycle inspection refused: ${error instanceof Error ? error.message : String(error)}\n`)
  const transport = error instanceof BaseError &&
    error.walk(cause => cause instanceof HttpRequestError || cause instanceof TimeoutError) !== null
  process.exitCode = transport ? RPC_UNREACHABLE : 1
})
