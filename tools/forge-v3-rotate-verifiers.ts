import { existsSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import { createPublicClient, createWalletClient, http, parseAbi, recoverAddress } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { replaceDurableFile } from "../src/record/store"
import { signingTypedData, verifierSetTypedData } from "../contracts/tools/forge-v3-proof.mjs"

const ADDRESS = /^0x[0-9a-f]{40}$/
const PRIVATE_KEY = /^0x[0-9a-fA-F]{64}$/
const ZERO32 = `0x${"0".repeat(64)}` as const
const abi = parseAbi([
  "function recordGenesisHash() view returns (bytes32)",
  "function latestSeq() view returns (uint64)",
  "function configurationNonce() view returns (uint64)",
  "function currentVerifierSetHash() view returns (bytes32)",
  "function threshold() view returns (uint8)",
  "function verifiers() view returns (address[])",
  "function isVerifier(address) view returns (bool)",
  "function recordHeadHashAt(uint64) view returns (bytes32)",
  "function claimRootAt(uint64) view returns (bytes32)",
  "function verifierSetDigest(address[],uint8) view returns (bytes32)",
  "function replaceVerifierSet(address[],uint8,bytes[])",
])

function option(args: string[], name: string): string | undefined {
  const index = args.indexOf(name)
  return index < 0 ? undefined : args[index + 1]
}

function required(value: string | undefined, label: string): string {
  if (!value) throw new Error(`${label} is required`)
  return value
}

function address(value: string, label: string): `0x${string}` {
  const normalized = value.toLowerCase()
  if (!ADDRESS.test(normalized) || /^0x0+$/.test(normalized)) throw new Error(`${label} must be a nonzero EVM address`)
  return normalized as `0x${string}`
}

function same(actual: unknown, expected: unknown, label: string): void {
  if (String(actual).toLowerCase() !== String(expected).toLowerCase()) throw new Error(`${label} changed during the ceremony`)
}

function writeImmutable(path: string, value: unknown): void {
  const bytes = `${JSON.stringify(value, null, 2)}\n`
  if (existsSync(path) && readFileSync(path, "utf8") !== bytes) throw new Error(`rotation receipt already exists with different bytes: ${path}`)
  if (!existsSync(path)) replaceDurableFile(path, bytes)
}

async function main() {
  const args = process.argv.slice(2)
  const rpc = required(option(args, "--rpc"), "--rpc")
  const checkpoint = address(required(option(args, "--checkpoint"), "--checkpoint"), "--checkpoint")
  const rawVerifiers = required(option(args, "--new-verifiers"), "--new-verifiers")
  const verifiers = rawVerifiers.split(",").map((value, index) => address(value, `--new-verifiers[${index}]`))
  if (new Set(verifiers).size !== verifiers.length) throw new Error("new verifier roster contains a duplicate")
  const sorted = [...verifiers].sort()
  if (verifiers.some((value, index) => value !== sorted[index])) throw new Error("new verifier roster must be sorted ascending")
  const threshold = Number(required(option(args, "--threshold"), "--threshold"))
  if (!Number.isSafeInteger(threshold) || threshold < 1 || threshold > verifiers.length) throw new Error("new threshold is invalid")
  const output = option(args, "--output")
  const rawKey = process.env.WITNESS_PRIVATE_KEY
  if (!rawKey || !PRIVATE_KEY.test(rawKey)) throw new Error("WITNESS_PRIVATE_KEY must be the current production verifier key")
  const account = privateKeyToAccount(rawKey as `0x${string}`)

  const publicClient = createPublicClient({ transport: http(rpc) })
  const chainId = await publicClient.getChainId()
  if (chainId !== 480) throw new Error(`production verifier rotation requires World Chain 480, not ${chainId}`)
  const [
    recordGenesisHash,
    latestSeq,
    configurationNonce,
    currentVerifierSetHash,
    currentThreshold,
    currentVerifiers,
    isCurrentVerifier,
  ] = await Promise.all([
    publicClient.readContract({ address: checkpoint, abi, functionName: "recordGenesisHash" }),
    publicClient.readContract({ address: checkpoint, abi, functionName: "latestSeq" }),
    publicClient.readContract({ address: checkpoint, abi, functionName: "configurationNonce" }),
    publicClient.readContract({ address: checkpoint, abi, functionName: "currentVerifierSetHash" }),
    publicClient.readContract({ address: checkpoint, abi, functionName: "threshold" }),
    publicClient.readContract({ address: checkpoint, abi, functionName: "verifiers" }),
    publicClient.readContract({ address: checkpoint, abi, functionName: "isVerifier", args: [account.address] }),
  ])
  if (currentThreshold !== 1 || currentVerifiers.length !== 1) {
    throw new Error("this bounded ceremony only upgrades the initial one-of-one production roster")
  }
  if (!isCurrentVerifier || currentVerifiers[0].toLowerCase() !== account.address.toLowerCase()) {
    throw new Error("the supplied key is not the sole current production verifier")
  }
  if (!verifiers.includes(account.address.toLowerCase() as `0x${string}`)) throw new Error("new roster would remove the authorizing verifier")
  if (verifiers.length !== 2 || threshold !== 2) throw new Error("this production ceremony requires exactly two distinct verifiers at threshold two")

  const [currentRecordHeadHash, currentClaimRoot] = latestSeq === 0n
    ? [ZERO32, ZERO32]
    : await Promise.all([
      publicClient.readContract({ address: checkpoint, abi, functionName: "recordHeadHashAt", args: [latestSeq] }),
      publicClient.readContract({ address: checkpoint, abi, functionName: "claimRootAt", args: [latestSeq] }),
    ])
  const computed = verifierSetTypedData({
    chainId: String(chainId),
    checkpointContract: checkpoint,
    recordGenesisHash,
    configurationNonce: configurationNonce.toString(),
    currentVerifierSetHash,
    latestSeq: latestSeq.toString(),
    currentRecordHeadHash,
    currentClaimRoot,
    newVerifiers: verifiers,
    newThreshold: String(threshold),
  })
  const onchainDigest = await publicClient.readContract({
    address: checkpoint,
    abi,
    functionName: "verifierSetDigest",
    args: [verifiers, threshold],
  })
  same(onchainDigest, computed.digest, "onchain verifier-set digest")
  const signature = await account.signTypedData(
    signingTypedData(computed.typedData) as unknown as Parameters<typeof account.signTypedData>[0],
  )
  const recovered = await recoverAddress({ hash: computed.digest as `0x${string}`, signature })
  same(recovered, account.address, "rotation signature")

  const walletClient = createWalletClient({ account, transport: http(rpc) })
  const { request } = await publicClient.simulateContract({
    account,
    address: checkpoint,
    abi,
    functionName: "replaceVerifierSet",
    args: [verifiers, threshold, [signature]],
  })
  const transactionHash = await walletClient.writeContract(request)
  const receipt = await publicClient.waitForTransactionReceipt({ hash: transactionHash, confirmations: 2 })
  if (receipt.status !== "success") throw new Error("verifier-set rotation reverted")
  const [newNonce, newSetHash, actualThreshold, actualVerifiers] = await Promise.all([
    publicClient.readContract({ address: checkpoint, abi, functionName: "configurationNonce" }),
    publicClient.readContract({ address: checkpoint, abi, functionName: "currentVerifierSetHash" }),
    publicClient.readContract({ address: checkpoint, abi, functionName: "threshold" }),
    publicClient.readContract({ address: checkpoint, abi, functionName: "verifiers" }),
  ])
  same(newNonce, configurationNonce + 1n, "configuration nonce")
  same(newSetHash, computed.typedData.message.newVerifierSetHash, "new verifier-set hash")
  same(actualThreshold, threshold, "new threshold")
  actualVerifiers.forEach((value, index) => same(value, verifiers[index], `new verifier ${index}`))

  const result = {
    schema: "systema.forge-v3-verifier-rotation.v1",
    environment: "prod",
    chainId: "480",
    checkpointContract: checkpoint,
    prior: {
      configurationNonce: configurationNonce.toString(),
      verifiers: currentVerifiers.map(value => value.toLowerCase()),
      threshold: Number(currentThreshold),
      verifierSetHash: currentVerifierSetHash,
      latestSeq: latestSeq.toString(),
      recordHeadHash: currentRecordHeadHash,
      claimRoot: currentClaimRoot,
    },
    current: {
      configurationNonce: newNonce.toString(),
      verifiers,
      threshold,
      verifierSetHash: newSetHash,
    },
    rotationDigest: computed.digest,
    transactionHash,
    blockNumber: receipt.blockNumber.toString(),
    blockHash: receipt.blockHash,
  }
  if (output) writeImmutable(resolve(output), result)
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
}

main().catch(error => {
  process.stderr.write(`production verifier rotation refused: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
})
