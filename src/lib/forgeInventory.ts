import {
  createPublicClient, http, parseAbi,
  type Address,
} from "viem"
import { dialBool } from "@/core/dials"
import {
  FORGE_CHAIN_ID, FORGE_INGOT_CONTRACT, FORGE_MOLT_CONTRACT,
  FORGE_PROOF_V3, FORGE_RECEIPTS_OPEN, ingotStatus,
} from "@/core/forge-receipts"
import type { CoreState, IngotState } from "@/core/types"
import { probeErc721Receiver, type ReceiverReader } from "@/lib/erc721Receiver"
import { FORGE_SIGNER_DISCLOSURE, readCheckpointSigners, type ForgeCheckpointSigners } from "@/lib/forgeDisclosure"

const ADDRESS = /^0x[0-9a-f]{40}$/

const ingotAbi = parseAbi([
  "function ownerOf(uint256 tokenId) view returns (address)",
  "function provenanceOf(uint256 tokenId) view returns ((uint64 eventSeq,uint64 pinSeq,uint128 consumedBase,uint128 yieldBase,uint128 drossBase,bytes32 eventHash,bytes32 manifestHash,bytes32 rulesetHash,bytes32 claimRoot,bytes32 sourceId))",
])
const moltAbi = parseAbi([
  "function poured(uint256 ingotId) view returns (bool)",
  "function balanceOf(address account) view returns (uint256)",
])

export interface ForgeInventoryRow {
  id: string
  serial: number
  houseId: string
  entityFp: string
  entityLabel: string
  coins: bigint
  amountBase: string
  manifest: string
  manifestHash: string
  claimTo: string | null
  status: string
  createdAt: Date
}

interface ForgeReader {
  getChainId(): Promise<number>
  getBlock(args: { blockTag: "latest" | "finalized"; includeTransactions: false }): Promise<{ number: bigint }>
  readContract(args: Record<string, unknown>): Promise<unknown>
  // Present on a live client; a reader without them simply never reports STRANDED.
  getCode?: ReceiverReader["getCode"]
  call?: ReceiverReader["call"]
}

export interface ForgeInventoryItem {
  id: string
  serial: number
  tokenId: string
  sourceSequence: number | null
  entity: string
  burnedCoins: number
  yieldCoins: number
  drossCoins: number
  recordStatus: string
  chainStatus: "UNMINTED" | "FORGED" | "MELTED" | "UNAVAILABLE"
  displayStatus: "RECORD ONLY" | "SMELTED" | "VERIFYING" | "FINALIZING" | "FORGED" | "MELT FINALIZING" | "MELTED" | "MISMATCH" | "CHAIN UNAVAILABLE" | "STRANDED"
  claimTo: string | null
  owner: string | null
  moltRecipient: string | null
  provenanceVerified: boolean
  provenanceError: string | null
  moltYield: number
  vintage: string
  manifestHash: string
  manifest: Record<string, unknown>
}

export interface ForgeInventory {
  chain: {
    available: boolean
    chainId: number | null
    name: string | null
    contracts: { ingot: string | null; molt: string | null }
    /** Law 35g: the checkpoint's live signer roster and threshold (null when unreadable)... */
    checkpoint: ForgeCheckpointSigners | null
    /** ...and, always, who controls those keys. */
    signerDisclosure: string
    latestBlock: string | null
    finalizedBlock: string | null
    error: string | null
  }
  wallets: Array<{ address: string; moltAtomic: string | null; molt: string | null }>
  ingots: ForgeInventoryItem[]
}

function manifestOf(row: ForgeInventoryRow): Record<string, unknown> {
  try {
    const value = JSON.parse(row.manifest)
    return value && typeof value === "object" ? value as Record<string, unknown> : {}
  } catch {
    return {}
  }
}

function nested(record: Record<string, unknown>, key: string): Record<string, unknown> {
  const value = record[key]
  return value && typeof value === "object" ? value as Record<string, unknown> : {}
}

function whole(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : fallback
}

function decimalField(value: unknown): string | null {
  const rendered = String(value)
  return /^(0|[1-9][0-9]*)$/.test(rendered) ? rendered : null
}

function hexField(value: unknown): string | null {
  const rendered = String(value).toLowerCase()
  return /^0x[0-9a-f]{64}$/.test(rendered) ? rendered : null
}

function decimal18(atoms: bigint): string {
  const wholePart = atoms / 1_000_000_000_000_000_000n
  const fraction = (atoms % 1_000_000_000_000_000_000n).toString().padStart(18, "0").replace(/0+$/, "")
  return fraction ? `${wholePart}.${fraction}` : wholePart.toString()
}

function realm(state: CoreState | null) {
  if (!state || !dialBool(state.dials, FORGE_RECEIPTS_OPEN) || !dialBool(state.dials, FORGE_PROOF_V3)) return null
  const chainId = state.dials[FORGE_CHAIN_ID]
  const ingot = state.dials[FORGE_INGOT_CONTRACT]
  const molt = state.dials[FORGE_MOLT_CONTRACT]
  if (typeof chainId !== "number" || !Number.isSafeInteger(chainId) || chainId <= 0 ||
      typeof ingot !== "string" || !ADDRESS.test(ingot) ||
      typeof molt !== "string" || !ADDRESS.test(molt)) return null
  return { chainId, ingot: ingot as Address, molt: molt as Address }
}

function baseItem(row: ForgeInventoryRow, cast: IngotState): ForgeInventoryItem {
  const canonicalStatus = ingotStatus(cast)
  const expectedClaim = cast.claimTo?.toLowerCase() ?? null
  if (row.entityFp !== cast.entityFp || row.coins !== BigInt(cast.yieldWhole) ||
      row.amountBase !== String(BigInt(cast.yieldWhole) * 100_000_000n) ||
      row.createdAt.getTime() !== Date.parse(cast.ts) || row.status !== canonicalStatus ||
      (row.claimTo?.toLowerCase() ?? null) !== expectedClaim) {
    throw new Error(`ingot ${row.id} projection disagrees with canonical fold`)
  }
  const manifest = manifestOf(row)
  const logAtSmelt = nested(manifest, "logAtSmelt")
  const dross = nested(manifest, "dross")
  if (whole(manifest.smelted, -1) !== cast.yieldWhole + cast.drossWhole ||
      whole(dross.coins, -1) !== cast.drossWhole ||
      (cast.id.startsWith("ingot:") && typeof logAtSmelt.seq === "number" && `ingot:${logAtSmelt.seq}` !== cast.id)) {
    throw new Error(`ingot ${row.id} manifest disagrees with canonical fold`)
  }
  const sourceSequence = typeof logAtSmelt.seq === "number" && Number.isSafeInteger(logAtSmelt.seq) ? logAtSmelt.seq : null
  const yieldCoins = cast.yieldWhole
  const drossCoins = cast.drossWhole
  const burnedCoins = yieldCoins + drossCoins
  return {
    id: row.id,
    serial: row.serial,
    tokenId: String(sourceSequence ?? row.serial),
    sourceSequence,
    entity: row.entityLabel,
    burnedCoins,
    yieldCoins,
    drossCoins,
    recordStatus: canonicalStatus,
    chainStatus: "UNAVAILABLE",
    displayStatus: "CHAIN UNAVAILABLE",
    claimTo: expectedClaim,
    owner: null,
    moltRecipient: null,
    provenanceVerified: false,
    provenanceError: null,
    moltYield: yieldCoins,
    vintage: cast.ts,
    manifestHash: row.manifestHash,
    manifest,
  }
}

function provenanceField(provenance: unknown, key: string, index: number): unknown {
  if (provenance && typeof provenance === "object" && key in provenance) {
    return (provenance as Record<string, unknown>)[key]
  }
  return Array.isArray(provenance) ? provenance[index] : undefined
}

/**
 * Join House-owned record provenance to live V3 contract state. Chain reads are display and
 * owner-action guards only: the record's FORGED/MELTED status still advances exclusively through
 * finalized, fixed-ABI receipt admission.
 */
export async function readForgeInventory(
  rows: ForgeInventoryRow[],
  state: CoreState,
  rpcUrl = process.env.FORGE_RPC_URL,
  reader?: ForgeReader,
): Promise<ForgeInventory> {
  const items = rows.map(row => {
    const cast = state.ingots[row.id]
    if (!cast) throw new Error(`ingot ${row.id} exists only in the projection`)
    const item = baseItem(row, cast)
    const meltedBy = cast.melt?.by?.toLowerCase()
    return { ...item, moltRecipient: meltedBy && ADDRESS.test(meltedBy) ? meltedBy : null }
  })
  const configured = realm(state)
  const empty = (error: string): ForgeInventory => ({
    chain: { available: false, chainId: configured?.chainId ?? null, name: null,
      contracts: { ingot: configured?.ingot ?? null, molt: configured?.molt ?? null },
      checkpoint: null, signerDisclosure: FORGE_SIGNER_DISCLOSURE,
      latestBlock: null, finalizedBlock: null, error },
    wallets: [], ingots: items,
  })
  if (!configured) return empty("the proof-gated Forge realm is not active")
  if (!rpcUrl && !reader) return empty("the Forge RPC is not configured")

  const client = reader ?? createPublicClient({ transport: http(rpcUrl!, { timeout: 15_000, retryCount: 1 }) }) as unknown as ForgeReader
  try {
    const [actualChainId, latest, finalized] = await Promise.all([
      client.getChainId(),
      client.getBlock({ blockTag: "latest", includeTransactions: false }),
      client.getBlock({ blockTag: "finalized", includeTransactions: false }),
    ])
    if (actualChainId !== configured.chainId) throw new Error("the Forge RPC serves a different chain")

    const populated = await Promise.all(items.map(async (item): Promise<ForgeInventoryItem> => {
      // SMELTs before V3 did not precommit a recipient and can never become V3 claims. Keep them
      // visible as historical record ingots, but never probe an unrelated token number or imply
      // that waiting longer will mint one.
      if (!item.claimTo || !ADDRESS.test(item.claimTo)) {
        return { ...item, chainStatus: "UNMINTED", displayStatus: "RECORD ONLY" }
      }
      const tokenId = BigInt(item.tokenId)
      const [provenance, owner, poured] = await Promise.all([
        client.readContract({ address: configured.ingot, abi: ingotAbi, functionName: "provenanceOf", args: [tokenId] }).catch(() => null),
        client.readContract({ address: configured.ingot, abi: ingotAbi, functionName: "ownerOf", args: [tokenId] }).catch(() => null),
        client.readContract({ address: configured.molt, abi: moltAbi, functionName: "poured", args: [tokenId] }).catch(() => false),
      ])
      if (!provenance && item.recordStatus === "SMELTED" && client.getCode && client.call) {
        // An unminted claim whose recipient refuses ERC-721 can never be forged by anyone: say
        // so instead of "verifying" forever. A probe that cannot be answered says nothing.
        const verdict = await probeErc721Receiver(
          client as ReceiverReader, configured.ingot, item.claimTo as Address, tokenId,
        ).catch(() => null)
        if (verdict && !verdict.accepts) {
          return {
            ...item,
            chainStatus: "UNMINTED",
            displayStatus: "STRANDED",
            provenanceError: `${verdict.reason}; this claim cannot be forged, and the burned coins stay burned`,
          }
        }
      }
      if (!provenance) {
        return {
          ...item,
          chainStatus: "UNMINTED",
          displayStatus: item.recordStatus === "SMELTED" ? "VERIFYING" : "MISMATCH",
          provenanceError: item.recordStatus === "SMELTED"
            ? null
            : "the canonical record names a receipt that is absent from the configured contract",
        }
      }
      const eventSeq = decimalField(provenanceField(provenance, "eventSeq", 0))
      const pinSeq = decimalField(provenanceField(provenance, "pinSeq", 1))
      const consumedBase = decimalField(provenanceField(provenance, "consumedBase", 2))
      const yieldBase = decimalField(provenanceField(provenance, "yieldBase", 3))
      const drossBase = decimalField(provenanceField(provenance, "drossBase", 4))
      const eventHash = hexField(provenanceField(provenance, "eventHash", 5))
      const manifestHash = hexField(provenanceField(provenance, "manifestHash", 6))
      const rulesetHash = hexField(provenanceField(provenance, "rulesetHash", 7))
      const claimRoot = hexField(provenanceField(provenance, "claimRoot", 8))
      const sourceId = hexField(provenanceField(provenance, "sourceId", 9))
      const expectedManifest = `0x${item.manifestHash}`.toLowerCase()
      const expectedYield = rows.find(row => row.id === item.id)?.amountBase ?? ""
      const manifestLog = nested(item.manifest, "logAtSmelt")
      const lotAccounting = nested(item.manifest, "lotAccounting")
      const expectedConsumed = decimalField(lotAccounting.consumedBase)
      const expectedDross = String(BigInt(item.drossCoins) * 100_000_000n)
      const expectedEventHash = hexField(`0x${String(manifestLog.eventHash ?? "")}`)
      const expectedRulesetHash = hexField(`0x${String(manifestLog.rulesetHash ?? "")}`)
      const admitted = state.ingots[item.id]?.forge
      const contentMatches = eventSeq === item.tokenId && consumedBase === expectedConsumed &&
        yieldBase === expectedYield && drossBase === expectedDross && manifestHash === expectedManifest &&
        eventHash === expectedEventHash && rulesetHash === expectedRulesetHash
      // Once the receipt is admitted, compare every remaining checkpoint/domain field too. Before
      // finality the manifest is authoritative for claim content, while the root and source ID do
      // not yet exist in the record projection.
      const receiptMatches = !admitted || (
        pinSeq === admitted.pinSeq && claimRoot === admitted.pinDigest && sourceId === admitted.sourceId &&
        eventSeq === admitted.sourceEventSeq && consumedBase === admitted.consumedBase &&
        yieldBase === admitted.yieldBase && drossBase === admitted.drossBase &&
        eventHash === admitted.sourceEventHash && manifestHash === admitted.manifestHash &&
        rulesetHash === admitted.rulesetHash
      )
      const provenanceVerified = contentMatches && receiptMatches
      const chainStatus = poured === true ? "MELTED" as const : "FORGED" as const
      const joinedStatus = chainStatus === "MELTED"
        ? (item.recordStatus === "MELTED" ? "MELTED" as const : "MELT FINALIZING" as const)
        : (item.recordStatus === "FORGED" ? "FORGED" as const
          : item.recordStatus === "SMELTED" ? "FINALIZING" as const : "MISMATCH" as const)
      return {
        ...item,
        chainStatus,
        displayStatus: provenanceVerified ? joinedStatus : "MISMATCH",
        owner: typeof owner === "string" && ADDRESS.test(owner.toLowerCase()) ? owner.toLowerCase() : null,
        provenanceVerified,
        provenanceError: provenanceVerified ? null : "on-chain provenance disagrees with the canonical manifest",
      }
    }))

    const signers = await readCheckpointSigners(client, configured.ingot)
    const addresses = [...new Set(populated.flatMap(item => [item.claimTo, item.owner, item.moltRecipient]).filter((value): value is string => !!value && ADDRESS.test(value)))]
    const wallets = await Promise.all(addresses.map(async address => {
      const balance = await client.readContract({ address: configured.molt, abi: moltAbi, functionName: "balanceOf", args: [address as Address] }).catch(() => null)
      const atoms = typeof balance === "bigint" ? balance : null
      return { address, moltAtomic: atoms?.toString() ?? null, molt: atoms === null ? null : decimal18(atoms) }
    }))
    return {
      chain: {
        available: true,
        chainId: configured.chainId,
        name: configured.chainId === 480 ? "World Chain" : configured.chainId === 4801 ? "World Chain Sepolia" : `chain ${configured.chainId}`,
        contracts: { ingot: configured.ingot, molt: configured.molt },
        checkpoint: signers,
        signerDisclosure: FORGE_SIGNER_DISCLOSURE,
        latestBlock: latest.number.toString(),
        finalizedBlock: finalized.number.toString(),
        error: null,
      },
      wallets,
      ingots: populated,
    }
  } catch {
    return empty("live Forge chain state is temporarily unavailable")
  }
}
