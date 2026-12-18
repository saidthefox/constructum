import { existsSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import {
  createPublicClient,
  getAddress,
  http,
  isAddress,
  parseAbi,
  sha256,
  stringToBytes,
} from "viem"
import { replaceDurableFile } from "../src/record/store"

const REALMS = {
  staging: {
    chainId: 4801,
    baseURI: "https://staging.quartermachines.website/api/ingot/manifest/source/",
  },
  prod: {
    chainId: 480,
    baseURI: "https://systema.quartermachines.website/api/ingot/manifest/source/",
  },
} as const
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000"
const ZERO_HASH = `0x${"0".repeat(64)}`
const BYTES32 = /^0x[0-9a-fA-F]{64}$/

const checkpointAbi = parseAbi([
  "function recordGenesisHash() view returns (bytes32)",
  "function latestSeq() view returns (uint64)",
  "function configurationNonce() view returns (uint64)",
  "function verifierCount() view returns (uint8)",
  "function threshold() view returns (uint8)",
  "function currentVerifierSetHash() view returns (bytes32)",
  "function verifiers() view returns (address[])",
  "function verifierSetHashOf(address[],uint8) view returns (bytes32)",
  "function claimRootAt(uint64) view returns (bytes32)",
])

const ingotAbi = parseAbi([
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function baseURI() view returns (string)",
  "function recordGenesisHash() view returns (bytes32)",
  "function bedrockManifestHash() view returns (bytes32)",
  "function manifestSchemaHash() view returns (bytes32)",
  "function checkpointContract() view returns (address)",
  "function molt() view returns (address)",
])

const moltenAbi = parseAbi([
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function totalSupply() view returns (uint256)",
  "function recordGenesisHash() view returns (bytes32)",
  "function ingot() view returns (address)",
  "function owner() view returns (address)",
])

function option(args: string[], name: string): string | undefined {
  const index = args.indexOf(name)
  return index < 0 ? undefined : args[index + 1]
}

function hasFlag(args: string[], name: string): boolean {
  return args.includes(name)
}

function required(value: string | undefined, label: string): string {
  if (!value) throw new Error(`${label} is required`)
  return value
}

function address(value: string | undefined, label: string): `0x${string}` {
  const candidate = required(value, label)
  if (!isAddress(candidate)) throw new Error(`${label} is not an EVM address`)
  return getAddress(candidate)
}

function verifierAddresses(args: string[], environment: keyof typeof REALMS): `0x${string}`[] {
  const plural = option(args, "--verifiers")
  const singular = option(args, "--verifier")
  if (plural && singular) throw new Error("use --verifiers or --verifier, not both")
  const raw = required(plural ?? singular, "--verifiers")
  const verifiers = raw.split(",").map((value, index) =>
    address(value, `--verifiers[${index}]`).toLowerCase() as `0x${string}`,
  )
  if (verifiers.length === 0 || verifiers.length > 16) throw new Error("verifier count must be between 1 and 16")
  if (new Set(verifiers).size !== verifiers.length) throw new Error("verifier addresses must be unique")
  const sorted = [...verifiers].sort()
  if (verifiers.some((value, index) => value !== sorted[index])) {
    throw new Error("verifier addresses must be sorted ascending")
  }
  if (environment === "staging" && verifiers.length !== 1) {
    throw new Error("the first staging ceremony requires exactly one verifier")
  }
  return verifiers
}

function bytes32(value: string | undefined, label: string): `0x${string}` {
  const candidate = required(value, label)
  if (!BYTES32.test(candidate)) throw new Error(`${label} is not bytes32`)
  if (candidate.toLowerCase() === ZERO_HASH) throw new Error(`${label} cannot be zero`)
  return candidate.toLowerCase() as `0x${string}`
}

function same(actual: unknown, expected: unknown, label: string): void {
  if (String(actual).toLowerCase() !== String(expected).toLowerCase()) {
    throw new Error(`${label}: expected ${String(expected)}, received ${String(actual)}`)
  }
}

function writeImmutable(path: string, value: unknown): void {
  const bytes = `${JSON.stringify(value, null, 2)}\n`
  if (existsSync(path) && readFileSync(path, "utf8") !== bytes) {
    throw new Error(`deployment read-back already exists with different bytes: ${path}`)
  }
  if (!existsSync(path)) replaceDurableFile(path, bytes)
}

async function main() {
  const args = process.argv.slice(2)
  const environmentInput = option(args, "--environment") ?? "staging"
  if (!(environmentInput in REALMS)) throw new Error("--environment must be staging or prod")
  const environment = environmentInput as keyof typeof REALMS
  const realm = REALMS[environment]
  const rpcUrl = required(option(args, "--rpc"), "--rpc")
  const checkpoint = address(option(args, "--checkpoint"), "--checkpoint")
  const molt = address(option(args, "--molt"), "--molt")
  const ingot = address(option(args, "--ingot"), "--ingot")
  const expectedVerifiers = verifierAddresses(args, environment)
  const expectedGenesis = bytes32(option(args, "--record-genesis"), "--record-genesis")
  const expectedBedrock = bytes32(option(args, "--bedrock"), "--bedrock")
  const baseURI = required(option(args, "--base-uri"), "--base-uri")
  const threshold = Number(option(args, "--threshold") ?? "1")
  const output = option(args, "--output")

  if (baseURI !== realm.baseURI) throw new Error(`--base-uri is not the permanent ${environment} manifest route`)
  if (!Number.isSafeInteger(threshold) || threshold < 1 || threshold > expectedVerifiers.length) {
    throw new Error("threshold must be a positive integer no greater than the verifier count")
  }
  if (environment === "staging" && threshold !== 1) {
    throw new Error("the first staging ceremony requires a one-of-one threshold")
  }
  if (new Set([checkpoint.toLowerCase(), molt.toLowerCase(), ingot.toLowerCase()]).size !== 3) {
    throw new Error("checkpoint, MOLT, and Ingot addresses must be distinct")
  }

  const client = createPublicClient({ transport: http(rpcUrl) })
  const chainId = await client.getChainId()
  if (chainId !== realm.chainId) {
    throw new Error(`RPC serves chain ${chainId}, expected ${environment} chain ${realm.chainId}`)
  }

  const [blockNumber, checkpointCode, moltCode, ingotCode] = await Promise.all([
    client.getBlockNumber(),
    client.getCode({ address: checkpoint }),
    client.getCode({ address: molt }),
    client.getCode({ address: ingot }),
  ])
  for (const [label, code] of [["checkpoint", checkpointCode], ["MOLT", moltCode], ["Ingot", ingotCode]] as const) {
    if (!code || code === "0x") throw new Error(`${label} address has no deployed bytecode`)
  }

  const [
    checkpointGenesis,
    latestSeq,
    configurationNonce,
    verifierCount,
    actualThreshold,
    verifierSetHash,
    verifiers,
    recomputedVerifierSetHash,
    zeroClaimRoot,
    ingotName,
    ingotSymbol,
    actualBaseURI,
    ingotGenesis,
    bedrock,
    manifestSchemaHash,
    boundCheckpoint,
    boundMolt,
    moltName,
    moltSymbol,
    moltDecimals,
    moltSupply,
    moltGenesis,
    moltIngot,
    moltOwner,
  ] = await Promise.all([
    client.readContract({ address: checkpoint, abi: checkpointAbi, functionName: "recordGenesisHash" }),
    client.readContract({ address: checkpoint, abi: checkpointAbi, functionName: "latestSeq" }),
    client.readContract({ address: checkpoint, abi: checkpointAbi, functionName: "configurationNonce" }),
    client.readContract({ address: checkpoint, abi: checkpointAbi, functionName: "verifierCount" }),
    client.readContract({ address: checkpoint, abi: checkpointAbi, functionName: "threshold" }),
    client.readContract({ address: checkpoint, abi: checkpointAbi, functionName: "currentVerifierSetHash" }),
    client.readContract({ address: checkpoint, abi: checkpointAbi, functionName: "verifiers" }),
    client.readContract({
      address: checkpoint,
      abi: checkpointAbi,
      functionName: "verifierSetHashOf",
      args: [expectedVerifiers, threshold],
    }),
    client.readContract({ address: checkpoint, abi: checkpointAbi, functionName: "claimRootAt", args: [0n] }),
    client.readContract({ address: ingot, abi: ingotAbi, functionName: "name" }),
    client.readContract({ address: ingot, abi: ingotAbi, functionName: "symbol" }),
    client.readContract({ address: ingot, abi: ingotAbi, functionName: "baseURI" }),
    client.readContract({ address: ingot, abi: ingotAbi, functionName: "recordGenesisHash" }),
    client.readContract({ address: ingot, abi: ingotAbi, functionName: "bedrockManifestHash" }),
    client.readContract({ address: ingot, abi: ingotAbi, functionName: "manifestSchemaHash" }),
    client.readContract({ address: ingot, abi: ingotAbi, functionName: "checkpointContract" }),
    client.readContract({ address: ingot, abi: ingotAbi, functionName: "molt" }),
    client.readContract({ address: molt, abi: moltenAbi, functionName: "name" }),
    client.readContract({ address: molt, abi: moltenAbi, functionName: "symbol" }),
    client.readContract({ address: molt, abi: moltenAbi, functionName: "decimals" }),
    client.readContract({ address: molt, abi: moltenAbi, functionName: "totalSupply" }),
    client.readContract({ address: molt, abi: moltenAbi, functionName: "recordGenesisHash" }),
    client.readContract({ address: molt, abi: moltenAbi, functionName: "ingot" }),
    client.readContract({ address: molt, abi: moltenAbi, functionName: "owner" }),
  ])

  same(checkpointGenesis, expectedGenesis, "checkpoint record genesis")
  same(ingotGenesis, expectedGenesis, "Ingot record genesis")
  same(moltGenesis, expectedGenesis, "MOLT record genesis")
  same(bedrock, expectedBedrock, "bedrock manifest")
  same(actualBaseURI, baseURI, "permanent base URI")
  same(ingotName, "Systema Constructum Ingot", "Ingot name")
  same(ingotSymbol, "INGOT", "Ingot symbol")
  same(moltName, "Systema Molten", "MOLT name")
  same(moltSymbol, "MOLT", "MOLT symbol")
  same(moltDecimals, 18, "MOLT decimals")
  same(boundCheckpoint, checkpoint, "Ingot checkpoint binding")
  same(boundMolt, molt, "Ingot MOLT binding")
  same(moltIngot, ingot, "MOLT Ingot binding")
  same(moltOwner, ZERO_ADDRESS, "renounced MOLT owner")
  same(actualThreshold, threshold, "checkpoint threshold")
  same(verifierCount, expectedVerifiers.length, "verifier count")
  same(verifiers.length, expectedVerifiers.length, "verifier array length")
  expectedVerifiers.forEach((verifier, index) => same(verifiers[index], verifier, `verifier ${index}`))
  same(verifierSetHash, recomputedVerifierSetHash, "verifier-set hash")
  same(manifestSchemaHash, sha256(stringToBytes("systema.ingot-manifest.v2")), "manifest schema hash")

  if (hasFlag(args, "--expect-fresh")) {
    same(latestSeq, 0, "fresh checkpoint sequence")
    same(zeroClaimRoot, ZERO_HASH, "fresh checkpoint root")
    same(configurationNonce, 0, "fresh verifier configuration")
    same(moltSupply, 0, "fresh MOLT supply")
  }

  const result = {
    schema: "systema.forge-v3-deployment-readback.v1",
    environment,
    checkedAt: new Date().toISOString(),
    chainId: String(chainId),
    blockNumber: blockNumber.toString(),
    contracts: {
      checkpoint: checkpoint.toLowerCase(),
      molt: molt.toLowerCase(),
      ingot: ingot.toLowerCase(),
    },
    realm: {
      recordGenesisHash: expectedGenesis,
      bedrockManifestHash: expectedBedrock,
      manifestSchemaHash,
      baseURI,
    },
    verifierPolicy: {
      configurationNonce: configurationNonce.toString(),
      verifiers: expectedVerifiers,
      ...(expectedVerifiers.length === 1 ? { verifier: expectedVerifiers[0] } : {}),
      verifierSetHash,
      threshold: Number(actualThreshold),
    },
    state: {
      latestCheckpointSeq: latestSeq.toString(),
      moltenSupply: moltSupply.toString(),
      moltenOwner: moltOwner.toLowerCase(),
    },
    checks: "all immutable realm, binding, policy, metadata, and fresh-deployment checks passed",
  }

  if (output) writeImmutable(resolve(output), result)
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
}

main().catch(error => {
  process.stderr.write(`Forge V3 deployment read-back refused: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 1
})
