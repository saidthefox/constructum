import { existsSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import {
  createPublicClient, decodeEventLog, decodeFunctionData, http, parseAbi, recoverAddress,
  type Address, type Hex,
} from "viem"
import { replaceDurableFile } from "../src/record/store"
import { checkpointTypedData } from "../contracts/tools/forge-v3-proof.mjs"

/**
 * Rebuild a missing `<seq>-attestation.json` for a checkpoint that is already on chain. Keyless.
 *
 * `forge-v3-attest.ts` writes the attestation only after its checkpoint transaction has two
 * confirmations. If that wait fails (an RPC hiccup, a restart), the checkpoint is live but the file
 * the relay needs (`forge-v3-calldata.ts` reads it) never appears, and every claim in the checkpoint
 * waits for a person. Everything in the file is public and on chain, so this rebuilds it:
 *
 *   - the transaction: the hint the attestor left in `<seq>-publication.json`, else the
 *     `Checkpointed(seq)` log, searched from the previous checkpoint's block;
 *   - finality: the transaction's block must be at or below the finalized head;
 *   - content: the event, the call arguments and the contract's pins must all equal the local
 *     candidate `<seq>.json`;
 *   - signers: the candidate's checkpoint digest is recomputed from the candidate, and every
 *     signature in the call must recover over it to a distinct member of the live verifier roster,
 *     in ascending order, at least `threshold` of them.
 *
 * The file is written with the same fields the attestor writes, and `latest.json` is marked
 * published only if it still names this checkpoint's candidate. An existing attestation is left
 * untouched.
 */

const CHAIN_IDS = { staging: 4801, prod: 480 } as const
type Environment = keyof typeof CHAIN_IDS
const HASH = /^0x[0-9a-f]{64}$/
const ADDRESS = /^0x[0-9a-f]{40}$/
const SCAN_CHUNK = 100n

const checkpointAbi = parseAbi([
  "function threshold() view returns (uint8)",
  "function verifiers() view returns (address[])",
  "function recordHeadHashAt(uint64) view returns (bytes32)",
  "function claimRootAt(uint64) view returns (bytes32)",
  "function stateDigestAt(uint64) view returns (bytes32)",
  "function rulesetHashAt(uint64) view returns (bytes32)",
  "function checkpoint(uint64 seq,bytes32 recordHeadHash,bytes32 claimRoot,bytes32 stateDigest,bytes32 rulesetHash,bytes[] signatures)",
  "event Checkpointed(uint64 indexed seq, bytes32 indexed recordHeadHash, bytes32 indexed claimRoot, bytes32 stateDigest, bytes32 rulesetHash, uint8 signatures, uint64 configurationNonce)",
])

function option(args: string[], name: string): string | undefined {
  const index = args.indexOf(name)
  return index < 0 ? undefined : args[index + 1]
}

function text(value: unknown, pattern: RegExp, label: string): string {
  const out = String(value).toLowerCase()
  if (!pattern.test(out)) throw new Error(`${label} is malformed`)
  return out
}

function same(actual: unknown, expected: unknown, label: string): void {
  if (String(actual).toLowerCase() !== String(expected).toLowerCase()) throw new Error(`${label} disagrees with the local candidate`)
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped JSON records read from the witness output dir
function readJson(path: string): Record<string, any> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, any>
}

async function main() {
  const args = process.argv.slice(2)
  const environment = (option(args, "--environment") ?? "staging") as Environment
  if (!(environment in CHAIN_IDS)) throw new Error("--environment must be staging or prod")
  const chainId = CHAIN_IDS[environment]
  const rpcUrl = option(args, "--rpc")
  if (!rpcUrl) throw new Error("--rpc is required")
  const outputDir = resolve(option(args, "--output-dir") ?? "")
  const seqText = option(args, "--seq") ?? ""
  if (!/^[1-9][0-9]*$/.test(seqText)) throw new Error("--seq must be a positive canonical integer")
  const seq = BigInt(seqText)

  const attestationPath = join(outputDir, `${seq}-attestation.json`)
  if (existsSync(attestationPath)) {
    process.stdout.write(`${JSON.stringify({ seq: seq.toString(), recovered: false, reason: "attestation already present" })}\n`)
    return
  }

  const candidate = readJson(join(outputDir, `${seq}.json`))
  if (candidate.environment !== environment || candidate.phase !== "candidate" || String(candidate.recordHeadSeq) !== seqText || !candidate.deployment) {
    throw new Error(`witness candidate ${seq}.json is incomplete or names another checkpoint`)
  }
  const deployment = candidate.deployment as Record<string, unknown>
  if (Number(deployment.chainId) !== chainId) throw new Error("candidate names another chain")
  const checkpoint = text(deployment.checkpointContract, ADDRESS, "checkpoint contract") as Address
  const recordHeadHash = text(candidate.recordHeadHash, HASH, "record head hash") as Hex
  const claimRoot = text(candidate.claimRoot, HASH, "claim root") as Hex
  const stateDigest = text(candidate.stateDigest, HASH, "state digest") as Hex
  const rulesetHash = text(candidate.rulesetHash, HASH, "ruleset hash") as Hex
  const computed = checkpointTypedData({
    chainId: deployment.chainId,
    checkpointContract: checkpoint,
    recordGenesisHash: candidate.recordGenesisHash,
    configurationNonce: deployment.configurationNonce,
    verifierSetHash: deployment.verifierSetHash,
    previousSeq: deployment.previousSeq,
    previousRecordHeadHash: deployment.previousRecordHeadHash,
    previousClaimRoot: deployment.previousClaimRoot,
    seq: seqText,
    recordHeadHash,
    claimRoot,
    stateDigest,
    rulesetHash,
  })
  same(computed.digest, candidate.checkpointDigest, "checkpoint digest")
  const digest = String(computed.digest).toLowerCase() as Hex

  const client = createPublicClient({ transport: http(rpcUrl, { timeout: 20_000, retryCount: 2 }) })
  const actualChainId = await client.getChainId()
  if (actualChainId !== chainId) throw new Error(`RPC serves chain ${actualChainId}, expected ${chainId}`)
  const finalized = await client.getBlock({ blockTag: "finalized", includeTransactions: false })

  const isCheckpointedLog = (log: { address: string; topics: readonly Hex[]; data: Hex }) => {
    if (log.address.toLowerCase() !== checkpoint) return null
    try {
      const decoded = decodeEventLog({ abi: checkpointAbi, eventName: "Checkpointed", topics: log.topics as [Hex, ...Hex[]], data: log.data, strict: true })
      return decoded.args.seq === seq ? decoded.args : null
    } catch {
      return null
    }
  }

  // 1. The attestor's own hint, when it survived; a dropped or replaced transaction falls through.
  let transactionHash: Hex | null = null
  const hintPath = join(outputDir, `${seq}-publication.json`)
  if (existsSync(hintPath)) {
    const hint = readJson(hintPath)
    if (String(hint.recordHeadSeq) === seqText && String(hint.checkpointContract).toLowerCase() === checkpoint && HASH.test(String(hint.transactionHash))) {
      const receipt = await client.getTransactionReceipt({ hash: hint.transactionHash as Hex }).catch(() => null)
      if (receipt?.status === "success" && receipt.logs.some(log => isCheckpointedLog(log))) transactionHash = receipt.transactionHash
    }
  }
  // 2. Otherwise the log itself, from the previous checkpoint forward.
  if (!transactionHash) {
    const previousSeq = String(deployment.previousSeq ?? "0")
    let fromBlock = 0n
    const previousAttestation = join(outputDir, `${previousSeq}-attestation.json`)
    if (previousSeq !== "0" && existsSync(previousAttestation)) fromBlock = BigInt(String(readJson(previousAttestation).blockNumber))
    else if (existsSync(join(outputDir, "deployment-v3.json"))) fromBlock = BigInt(String(readJson(join(outputDir, "deployment-v3.json")).blockNumber ?? "0"))
    const seqTopic = `0x${seq.toString(16).padStart(64, "0")}` as Hex
    for (let start = fromBlock; start <= finalized.number && !transactionHash; start += SCAN_CHUNK) {
      const end = start + SCAN_CHUNK - 1n > finalized.number ? finalized.number : start + SCAN_CHUNK - 1n
      const logs = await client.getLogs({ address: checkpoint, fromBlock: start, toBlock: end, topics: [null, seqTopic] } as never) as unknown as
        { address: string; topics: Hex[]; data: Hex; transactionHash: Hex }[]
      const hit = logs.find(log => isCheckpointedLog(log))
      if (hit) transactionHash = hit.transactionHash
    }
  }
  if (!transactionHash) throw new Error(`no finalized Checkpointed(${seq}) transaction was found`)

  const [receipt, transaction] = await Promise.all([
    client.getTransactionReceipt({ hash: transactionHash }),
    client.getTransaction({ hash: transactionHash }),
  ])
  if (receipt.status !== "success") throw new Error("checkpoint transaction reverted")
  if (receipt.blockNumber > finalized.number) throw new Error("checkpoint transaction is not finalized yet")
  if (String(transaction.to).toLowerCase() !== checkpoint) throw new Error("checkpoint transaction was not sent to the checkpoint contract")
  const event = receipt.logs.map(log => isCheckpointedLog(log)).find(Boolean)
  if (!event) throw new Error("checkpoint transaction carries no Checkpointed log for this sequence")
  same(event.recordHeadHash, recordHeadHash, "event record head")
  same(event.claimRoot, claimRoot, "event claim root")
  same(event.stateDigest, stateDigest, "event state digest")
  same(event.rulesetHash, rulesetHash, "event ruleset")
  same(event.configurationNonce, deployment.configurationNonce, "event configuration nonce")

  const call = decodeFunctionData({ abi: checkpointAbi, data: transaction.input })
  if (call.functionName !== "checkpoint") throw new Error("checkpoint transaction did not call checkpoint")
  const [callSeq, callHead, callRoot, callState, callRuleset, signatures] = call.args
  same(callSeq, seq, "call sequence")
  same(callHead, recordHeadHash, "call record head")
  same(callRoot, claimRoot, "call claim root")
  same(callState, stateDigest, "call state digest")
  same(callRuleset, rulesetHash, "call ruleset")

  const [threshold, roster, pinnedHead, pinnedRoot, pinnedState, pinnedRuleset, block] = await Promise.all([
    client.readContract({ address: checkpoint, abi: checkpointAbi, functionName: "threshold" }),
    client.readContract({ address: checkpoint, abi: checkpointAbi, functionName: "verifiers" }),
    client.readContract({ address: checkpoint, abi: checkpointAbi, functionName: "recordHeadHashAt", args: [seq] }),
    client.readContract({ address: checkpoint, abi: checkpointAbi, functionName: "claimRootAt", args: [seq] }),
    client.readContract({ address: checkpoint, abi: checkpointAbi, functionName: "stateDigestAt", args: [seq] }),
    client.readContract({ address: checkpoint, abi: checkpointAbi, functionName: "rulesetHashAt", args: [seq] }),
    client.getBlock({ blockNumber: receipt.blockNumber }),
  ])
  same(pinnedHead, recordHeadHash, "pinned record head")
  same(pinnedRoot, claimRoot, "pinned claim root")
  same(pinnedState, stateDigest, "pinned state digest")
  same(pinnedRuleset, rulesetHash, "pinned ruleset")
  const members = new Set(roster.map(value => value.toLowerCase()))
  const signers: string[] = []
  for (const signature of signatures) {
    const signer = (await recoverAddress({ hash: digest, signature })).toLowerCase()
    if (!members.has(signer)) throw new Error(`a checkpoint signature does not recover to a live verifier (${signer})`)
    if (signers.length && signer <= signers[signers.length - 1]) throw new Error("checkpoint signatures are not strictly ascending by signer")
    signers.push(signer)
  }
  if (signers.length < threshold) throw new Error(`only ${signers.length} verifier signature(s); threshold is ${threshold}`)

  const publishedAt = new Date(Number(block.timestamp) * 1000).toISOString()
  // Field for field what forge-v3-attest.ts writes.
  const attestation = {
    schema: "systema.mechanical-witness-attestation.v1",
    environment,
    chainId: String(chainId),
    checkpointContract: checkpoint,
    signer: signers.length === 1 ? signers[0] : null,
    signers,
    signatures: signers.length,
    recordHeadSeq: Number(seq),
    recordHeadHash,
    claimRoot,
    stateDigest,
    rulesetHash,
    checkpointDigest: computed.digest,
    transactionHash: receipt.transactionHash,
    blockNumber: receipt.blockNumber.toString(),
    blockHash: receipt.blockHash,
    publishedAt,
  }
  replaceDurableFile(attestationPath, `${JSON.stringify(attestation, null, 2)}\n`)

  const latestPath = join(outputDir, "latest.json")
  let latestUpdated = false
  if (existsSync(latestPath)) {
    const latest = readJson(latestPath)
    if (latest.phase === "candidate" && String(latest.recordHeadSeq) === seqText) {
      const published = {
        ...latest,
        phase: "published",
        generatedAt: publishedAt,
        transactionHash: receipt.transactionHash,
        blockNumber: receipt.blockNumber.toString(),
        attestation: `/api/witness/${seq}/attestation`,
      }
      replaceDurableFile(latestPath, `${JSON.stringify(published, null, 2)}\n`)
      latestUpdated = true
    }
  }
  process.stdout.write(`${JSON.stringify({ seq: seq.toString(), recovered: true, transactionHash: receipt.transactionHash, signers, latestUpdated })}\n`)
}

main().catch(error => {
  process.stderr.write(`Forge V3 attestation recovery refused: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
})
