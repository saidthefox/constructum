import { parseAbi, type Address } from "viem"

/**
 * Law 35g: "public surfaces must disclose [the checkpoint contract's] signer roster, threshold, and
 * common control." The roster and threshold are read live from the contract; who controls the keys
 * is not on chain, so it is stated here, once, for every surface that serves it. Change this text
 * only when the custody of the verifier keys changes.
 */
export const FORGE_SIGNER_CONTROL = "one-operator" as const
export const FORGE_SIGNER_DISCLOSURE =
  "Every key on the Forge checkpoint's signer roster is held by one operator, the keeper who runs " +
  "this kingdom. The threshold stops fewer keys than it names from publishing a checkpoint; it does " +
  "not make the signers independent of each other (Law 35g)."

export interface ForgeCheckpointSigners {
  contract: string
  roster: string[]
  threshold: number
  control: typeof FORGE_SIGNER_CONTROL
}

interface SignerReader {
  readContract(args: Record<string, unknown>): Promise<unknown>
}

const ingotAbi = parseAbi(["function checkpointContract() view returns (address)"])
const checkpointAbi = parseAbi([
  "function verifiers() view returns (address[])",
  "function threshold() view returns (uint8)",
])
const ADDRESS = /^0x[0-9a-f]{40}$/

/** The live roster and threshold of the checkpoint the Ingot is bound to, or null if unreadable. */
export async function readCheckpointSigners(client: SignerReader, ingot: Address): Promise<ForgeCheckpointSigners | null> {
  try {
    const contract = String(await client.readContract({ address: ingot, abi: ingotAbi, functionName: "checkpointContract" })).toLowerCase()
    if (!ADDRESS.test(contract)) return null
    const [roster, threshold] = await Promise.all([
      client.readContract({ address: contract as Address, abi: checkpointAbi, functionName: "verifiers" }),
      client.readContract({ address: contract as Address, abi: checkpointAbi, functionName: "threshold" }),
    ])
    if (!Array.isArray(roster) || roster.length === 0) return null
    const signers = roster.map(value => String(value).toLowerCase())
    const count = Number(threshold)
    if (!signers.every(value => ADDRESS.test(value)) || !Number.isSafeInteger(count) || count < 1 || count > signers.length) return null
    return { contract, roster: signers, threshold: count, control: FORGE_SIGNER_CONTROL }
  } catch {
    return null
  }
}
