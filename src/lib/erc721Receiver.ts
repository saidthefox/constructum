import { BaseError, ExecutionRevertedError, encodeFunctionData, parseAbi, type Address, type Hex } from "viem"

/**
 * Can this address ever receive a Forge ingot?
 *
 * `IngotV3.forge` mints with `_safeMint`, which calls `onERC721Received` on any recipient that has
 * code and reverts the whole forge unless it answers `0x150b7a02`. The claim's recipient is fixed
 * before the coins burn and nobody can change it afterwards, so a SMELT to a contract that does
 * not answer can never be forged by anyone. This probe asks the same question the contract will
 * ask, read-only, with the Ingot as the caller:
 *
 *   - no code (an EOA, or a World App wallet not deployed yet): `_safeMint` makes no call; accepted.
 *   - code that answers the selector: accepted.
 *   - code that reverts or answers anything else: refused.
 *
 * A transport or RPC failure is not an answer and is thrown to the caller, which must then refuse
 * to burn (the door) or treat the run as weather (the lifecycle), never guess.
 */
export const ERC721_RECEIVED = "0x150b7a02"

const receiverAbi = parseAbi([
  "function onERC721Received(address operator, address from, uint256 tokenId, bytes data) returns (bytes4)",
])

export interface ReceiverReader {
  getCode(args: { address: Address }): Promise<Hex | undefined>
  call(args: { account: Address; to: Address; data: Hex }): Promise<{ data?: Hex }>
}

export type ReceiverVerdict =
  | { accepts: true; kind: "no-code" | "receiver" }
  | { accepts: false; reason: string }

export async function probeErc721Receiver(
  client: ReceiverReader,
  ingot: Address,
  recipient: Address,
  tokenId = 0n,
): Promise<ReceiverVerdict> {
  const code = await client.getCode({ address: recipient })
  if (!code || code === "0x") return { accepts: true, kind: "no-code" }
  const data = encodeFunctionData({
    abi: receiverAbi,
    functionName: "onERC721Received",
    args: [ingot, "0x0000000000000000000000000000000000000000", tokenId, "0x"],
  })
  let answer: Hex | undefined
  try {
    answer = (await client.call({ account: ingot, to: recipient, data })).data
  } catch (error) {
    if (error instanceof BaseError && error.walk(cause => cause instanceof ExecutionRevertedError) !== null) {
      return { accepts: false, reason: "the recipient is a contract that refuses ERC-721 tokens (onERC721Received reverts)" }
    }
    throw error
  }
  if (typeof answer === "string" && answer.toLowerCase().startsWith(ERC721_RECEIVED)) return { accepts: true, kind: "receiver" }
  return { accepts: false, reason: "the recipient is a contract that does not accept ERC-721 tokens (no onERC721Received answer)" }
}
