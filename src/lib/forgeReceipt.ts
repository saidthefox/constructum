import {
  createPublicClient, decodeEventLog, http, parseAbi,
  type Address, type Hex, type Log, type TransactionReceipt,
} from "viem"

const INGOT_EVENTS = parseAbi([
  "event Smelted(uint256 indexed tokenId, bytes32 indexed sourceId, address indexed to, uint64 eventSeq, bytes32 eventHash, bytes32 manifestHash, bytes32 rulesetHash, uint128 consumedBase, uint128 yieldBase, uint128 drossBase, uint64 pinSeq, bytes32 pinDigest)",
  "event Melted(uint256 indexed tokenId, bytes32 indexed sourceId, address indexed by, uint128 yieldBase, bytes32 manifestHash)",
])

const MOLT_EVENTS = parseAbi([
  "event Poured(uint256 indexed ingotId, bytes32 indexed sourceId, address indexed to, uint128 yieldBase, uint256 amount, bytes32 manifestHash)",
])

export interface ForgeChainConfig {
  chainId: number
  ingotContract: Address
  moltContract: Address
}

type ReceiptLog = Pick<Log, "address" | "data" | "topics" | "logIndex">

export type DecodedForgeReceipt =
  | { kind: "INGOT_FORGED"; logIndex: number; payload: Record<string, unknown> }
  | { kind: "INGOT_MELTED"; logIndex: number; payload: Record<string, unknown> }

/**
 * A fact about the transaction itself: retrying the same hash can never change the answer. A
 * caller may set such a transaction aside and move on. Every other error (RPC, finality, a
 * receipt the node has not indexed yet) is about this moment and must be retried, never skipped.
 */
export class ForgeReceiptMalformedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "ForgeReceiptMalformedError"
  }
}

const lower = (value: string): string => value.toLowerCase()
const decimal = (value: bigint | number): string => String(value)

function at(log: ReceiptLog): number {
  if (log.logIndex === null || log.logIndex === undefined) throw new ForgeReceiptMalformedError("receipt log has no logIndex")
  return Number(log.logIndex)
}

function decodedAll(
  logs: readonly ReceiptLog[],
  address: Address,
  abi: typeof INGOT_EVENTS | typeof MOLT_EVENTS,
  eventName: "Smelted" | "Melted" | "Poured",
) {
  const matches: { log: ReceiptLog; index: number; args: Record<string, unknown> }[] = []
  for (const log of logs) {
    if (lower(log.address) !== lower(address)) continue
    let decoded: ReturnType<typeof decodeEventLog>
    try {
      decoded = decodeEventLog({ abi, eventName, data: log.data, topics: log.topics, strict: true })
    } catch {
      // Another event from the expected contract is data, not an instruction and not this fact.
      continue
    }
    // viem selects by topic from the supplied ABI; `eventName` narrows TypeScript but is not
    // itself a runtime assertion when that ABI contains multiple events.
    if (decoded.eventName !== eventName) continue
    matches.push({ log, index: at(log), args: decoded.args as unknown as Record<string, unknown> })
  }
  return matches
}

/**
 * Decode every Forge fact in one transaction under the fixed V2/V3 receipt ABI, in log order.
 * Forging is permissionless, so one transaction may forge several claims (a batching contract)
 * or melt several owners' ingots (a 4337 bundle); each log is its own fact with its own
 * `forge-receipt:<chain>:<tx>:<logIndex>` identity. Every Melted must pair with exactly one
 * Poured for the same token and source, and every Poured with a Melted; anything else is a
 * malformed receipt. Public token metadata and log prose never enter here.
 */
export function decodeForgeReceipts(
  receipt: Pick<TransactionReceipt, "status" | "transactionHash" | "blockNumber" | "blockHash" | "logs">,
  finalizedBlock: bigint,
  config: ForgeChainConfig,
): DecodedForgeReceipt[] {
  if (receipt.status !== "success") throw new ForgeReceiptMalformedError("transaction reverted")
  if (receipt.blockNumber > finalizedBlock) {
    throw new Error(`transaction block ${receipt.blockNumber} is not finalized (finalized head ${finalizedBlock})`)
  }
  const txHash = lower(receipt.transactionHash)
  const blockHash = lower(receipt.blockHash)
  const common = {
    chainId: String(config.chainId),
    contract: lower(config.ingotContract),
    txHash,
    blockNumber: decimal(receipt.blockNumber),
    blockHash,
  }

  const smelted = decodedAll(receipt.logs, config.ingotContract, INGOT_EVENTS, "Smelted")
  const melted = decodedAll(receipt.logs, config.ingotContract, INGOT_EVENTS, "Melted")
  const poured = decodedAll(receipt.logs, config.moltContract, MOLT_EVENTS, "Poured")
  if (!smelted.length && !melted.length && !poured.length) {
    throw new ForgeReceiptMalformedError("transaction has no v2/v3 Smelted or atomic Melted/Poured receipt")
  }

  const out: DecodedForgeReceipt[] = []
  for (const forged of smelted) {
    const a = forged.args as {
      tokenId: bigint; sourceId: Hex; to: Address; eventSeq: bigint; eventHash: Hex;
      manifestHash: Hex; rulesetHash: Hex; consumedBase: bigint; yieldBase: bigint;
      drossBase: bigint; pinSeq: bigint; pinDigest: Hex;
    }
    out.push({
      kind: "INGOT_FORGED",
      logIndex: forged.index,
      payload: {
        ingotId: `ingot:${a.eventSeq}`,
        ...common,
        logIndex: decimal(forged.index),
        tokenId: decimal(a.tokenId),
        to: lower(a.to),
        sourceEventSeq: decimal(a.eventSeq),
        sourceEventHash: lower(a.eventHash),
        manifestHash: lower(a.manifestHash),
        rulesetHash: lower(a.rulesetHash),
        consumedBase: decimal(a.consumedBase),
        yieldBase: decimal(a.yieldBase),
        drossBase: decimal(a.drossBase),
        pinSeq: decimal(a.pinSeq),
        pinDigest: lower(a.pinDigest),
        sourceId: lower(a.sourceId),
      },
    })
  }

  type MeltArgs = { tokenId: bigint; sourceId: Hex; by: Address; yieldBase: bigint; manifestHash: Hex }
  type PourArgs = { ingotId: bigint; sourceId: Hex; to: Address; yieldBase: bigint; amount: bigint; manifestHash: Hex }
  const unpaired = new Set(poured.map(p => p.index))
  for (const melt of melted) {
    const m = melt.args as MeltArgs
    // MOLT pours inside Ingot.melt, before Ingot emits Melted; a token melts at most once, so
    // its id and source pick out exactly one Poured whatever else the transaction did.
    const candidates = poured.filter(p => unpaired.has(p.index) &&
      (p.args as PourArgs).ingotId === m.tokenId && lower((p.args as PourArgs).sourceId) === lower(m.sourceId))
    if (!candidates.length) {
      const sameToken = poured.find(p => unpaired.has(p.index) && (p.args as PourArgs).ingotId === m.tokenId)
      if (sameToken) throw new ForgeReceiptMalformedError("Melted and Poured logs disagree")
      throw new ForgeReceiptMalformedError("melt receipt is incomplete: both Ingot Melted and MOLT Poured logs are required")
    }
    if (candidates.length > 1) throw new ForgeReceiptMalformedError("one melt answers to several Poured logs")
    const pour = candidates[0]
    const p = pour.args as PourArgs
    if (lower(m.by) !== lower(p.to) || m.yieldBase !== p.yieldBase || lower(m.manifestHash) !== lower(p.manifestHash)) {
      throw new ForgeReceiptMalformedError("Melted and Poured logs disagree")
    }
    unpaired.delete(pour.index)
    out.push({
      kind: "INGOT_MELTED",
      logIndex: melt.index,
      payload: {
        ...common,
        moltContract: lower(config.moltContract),
        ingotLogIndex: decimal(melt.index),
        moltLogIndex: decimal(pour.index),
        tokenId: decimal(m.tokenId),
        by: lower(m.by),
        sourceId: lower(m.sourceId),
        yieldBase: decimal(m.yieldBase),
        manifestHash: lower(m.manifestHash),
        moltAmount: decimal(p.amount),
      },
    })
  }
  if (unpaired.size) {
    const sourceMismatch = melted.length > 0
    throw new ForgeReceiptMalformedError(sourceMismatch
      ? "Melted and Poured logs disagree"
      : "melt receipt is incomplete: both Ingot Melted and MOLT Poured logs are required")
  }
  return out.sort((a, b) => a.logIndex - b.logIndex)
}

export async function fetchFinalizedForgeReceipts(
  txHash: Hex,
  rpcUrl: string,
  config: ForgeChainConfig,
): Promise<DecodedForgeReceipt[]> {
  const client = createPublicClient({ transport: http(rpcUrl, { timeout: 15_000, retryCount: 1 }) })
  const actualChainId = await client.getChainId()
  if (actualChainId !== config.chainId) throw new Error(`forge RPC serves chain ${actualChainId}, expected ${config.chainId}`)
  const [receipt, finalized] = await Promise.all([
    client.getTransactionReceipt({ hash: txHash }),
    client.getBlock({ blockTag: "finalized", includeTransactions: false }),
  ])
  return decodeForgeReceipts(receipt, finalized.number, config)
}
