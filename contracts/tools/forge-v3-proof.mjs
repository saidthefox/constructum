#!/usr/bin/env node

import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { pathToFileURL } from "node:url"
import {
  concatHex,
  encodeAbiParameters,
  encodePacked,
  getAddress,
  hashTypedData,
  keccak256,
  parseAbiParameters,
  recoverAddress,
  stringToHex,
} from "viem"

const ZERO_ADDRESS = `0x${"0".repeat(40)}`
const HEX32 = /^0x[0-9a-f]{64}$/
const DECIMAL = /^(0|[1-9][0-9]*)$/
const UINT64_MAX = (1n << 64n) - 1n
const UINT128_MAX = (1n << 128n) - 1n

export const MANIFEST_SCHEMA = "systema.ingot-manifest.v2"
export const MANIFEST_SCHEMA_HASH = `0x${createHash("sha256").update(MANIFEST_SCHEMA).digest("hex")}`
export const CLAIM_TYPE = "SystemaSmeltClaimV3(bytes32 recordGenesisHash,bytes32 claimHash,uint256 chainId,address ingotContract,bytes32 bedrockManifestHash,bytes32 manifestSchemaHash)"
export const CLAIM_CONTENT_TYPE = "SystemaSmeltContentV3(uint64 eventSeq,bytes32 eventHash,address to,bytes32 manifestHash,bytes32 rulesetHash,uint128 consumedBase,uint128 yieldBase,uint128 drossBase)"
export const CLAIM_TYPEHASH = keccak256(stringToHex(CLAIM_TYPE))
export const CLAIM_CONTENT_TYPEHASH = keccak256(stringToHex(CLAIM_CONTENT_TYPE))
export const VERIFIER_SET_HASH_TYPE = "SystemaVerifierSetHashV3(address[] verifiers,uint8 threshold)"
export const VERIFIER_SET_HASH_TYPEHASH = keccak256(stringToHex(VERIFIER_SET_HASH_TYPE))

/** The manifest hash is over Systema's canonical JSON bytes, not whatever property insertion
 * order a particular JavaScript process happens to retain. Keep this plain ESM implementation
 * byte-for-byte equivalent to src/core/canonical.ts so an independent witness can reconstruct
 * the projector's commitment without trusting its database row. */
function stableJsonValue(value) {
  if (typeof value === "bigint") return value.toString()
  if (Array.isArray(value)) return value.map(stableJsonValue)
  if (value && typeof value === "object") {
    return Object.keys(value).sort().reduce((result, key) => {
      if (value[key] !== undefined) result[key] = stableJsonValue(value[key])
      return result
    }, {})
  }
  return value
}

export function canonicalJson(value) {
  return JSON.stringify(stableJsonValue(value))
}

function hex32(value, field) {
  if (typeof value !== "string" || !HEX32.test(value)) {
    throw new Error(`${field} must be lowercase 0x-prefixed bytes32`)
  }
  return value
}

function uint(value, field, max) {
  const text = typeof value === "bigint" ? value.toString() : String(value)
  if (!DECIMAL.test(text)) throw new Error(`${field} must be a canonical unsigned decimal integer`)
  const parsed = BigInt(text)
  if (parsed <= 0n || parsed > max) throw new Error(`${field} must be between 1 and ${max}`)
  return parsed
}

function address(value, field) {
  if (typeof value !== "string") throw new Error(`${field} must be an EVM address`)
  let parsed
  try { parsed = getAddress(value) } catch { throw new Error(`${field} must be an EVM address`) }
  if (parsed.toLowerCase() === ZERO_ADDRESS) throw new Error(`${field} must not be zero`)
  return parsed
}

export function normalizeClaim(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("claim must be an object")
  const eventSeq = uint(raw.eventSeq, "eventSeq", UINT64_MAX)
  const consumedBase = uint(raw.consumedBase, "consumedBase", UINT128_MAX)
  const yieldBase = uint(raw.yieldBase, "yieldBase", UINT128_MAX)
  const drossBase = uint(raw.drossBase, "drossBase", UINT128_MAX)
  if (yieldBase + drossBase !== consumedBase) throw new Error("claim amounts do not conserve exactly")
  return {
    eventSeq,
    eventHash: hex32(raw.eventHash, "eventHash"),
    to: address(raw.to, "to"),
    manifestHash: hex32(raw.manifestHash, "manifestHash"),
    rulesetHash: hex32(raw.rulesetHash, "rulesetHash"),
    consumedBase,
    yieldBase,
    drossBase,
  }
}

function unprefixedHex32(value, field) {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/.test(value)) {
    throw new Error(`${field} must be 64 lowercase hex characters`)
  }
  return `0x${value}`
}

/** Derive the economically authoritative claim only from a canonical SMELT event and the exact
 * manifest bytes it names. The recipient and consumed amount come from the event; metadata may
 * describe the asset but cannot redirect or enlarge it. Callers must verify the enclosing record
 * and retained ruleset before treating the result as signable. */
export function deriveClaimFromSmelt({ event, metadata, expectedBedrock }) {
  if (!event || typeof event !== "object" || event.kind !== "SMELT") throw new Error("event must be a SMELT")
  const eventSeq = uint(event.seq, "event.seq", UINT64_MAX)
  const eventHash = unprefixedHex32(event.hash, "event.hash")
  if (event.protocol !== 2 || !event.cause || typeof event.cause !== "object") {
    throw new Error("V3 claims require a protocol-v2 SMELT with a retained ruleset")
  }
  const rulesetHash = unprefixedHex32(event.cause.rulesetHash, "event.cause.rulesetHash")
  if (!event.payload || typeof event.payload !== "object") throw new Error("SMELT event has no payload")
  const to = address(event.payload.claimTo, "event.payload.claimTo")
  const coinsWhole = uint(event.payload.coinsWhole, "event.payload.coinsWhole", UINT128_MAX)
  const consumedBase = coinsWhole * 100_000_000n
  if (consumedBase > UINT128_MAX) throw new Error("SMELT consumed amount exceeds uint128")

  if (!metadata || typeof metadata !== "object" || !metadata.manifest || typeof metadata.manifest !== "object") {
    throw new Error("metadata has no manifest object")
  }
  const manifest = metadata.manifest
  if (manifest.schema !== MANIFEST_SCHEMA) throw new Error(`manifest schema must be ${MANIFEST_SCHEMA}`)
  const manifestBytes = canonicalJson(manifest)
  const calculatedManifest = `0x${createHash("sha256").update(manifestBytes).digest("hex")}`
  if (hex32(`0x${metadata.manifestSha256}`, "metadata.manifestSha256") !== calculatedManifest) {
    throw new Error("manifestSha256 does not match the manifest bytes")
  }
  if (manifest.logAtSmelt?.seq !== Number(eventSeq) || manifest.logAtSmelt?.eventHash !== event.hash) {
    throw new Error("manifest does not name the supplied SMELT event")
  }
  if (manifest.logAtSmelt?.rulesetHash !== event.cause.rulesetHash) {
    throw new Error("manifest ruleset does not match the SMELT event")
  }
  const bedrock = unprefixedHex32(manifest.lotAccounting?.bedrockManifestHash, "manifest.lotAccounting.bedrockManifestHash")
  if (bedrock !== hex32(expectedBedrock, "expectedBedrock")) {
    throw new Error("manifest belongs to a different bedrock reconstruction")
  }
  if (manifest.lotAccounting?.consumedBase !== consumedBase.toString()) {
    throw new Error("manifest consumed amount does not match the SMELT event")
  }
  const yieldBase = uint(manifest.coins, "manifest.coins", UINT128_MAX) * 100_000_000n
  const drossBase = uint(manifest.dross?.coins, "manifest.dross.coins", UINT128_MAX) * 100_000_000n
  if (yieldBase > UINT128_MAX || drossBase > UINT128_MAX || yieldBase + drossBase !== consumedBase) {
    throw new Error("manifest yield and dross do not conserve the SMELT amount")
  }
  return wireClaim(normalizeClaim({
    eventSeq,
    eventHash,
    to,
    manifestHash: calculatedManifest,
    rulesetHash,
    consumedBase,
    yieldBase,
    drossBase,
  }))
}

function normalizeDomain(raw) {
  if (!raw || typeof raw !== "object") throw new Error("domain must be an object")
  return {
    recordGenesisHash: hex32(raw.recordGenesisHash, "recordGenesisHash"),
    chainId: uint(raw.chainId, "chainId", (1n << 256n) - 1n),
    ingotContract: address(raw.ingotContract, "ingotContract"),
    bedrockManifestHash: hex32(raw.bedrockManifestHash, "bedrockManifestHash"),
    manifestSchemaHash: raw.manifestSchemaHash
      ? hex32(raw.manifestSchemaHash, "manifestSchemaHash")
      : MANIFEST_SCHEMA_HASH,
  }
}

export function claimLeaf(rawClaim, rawDomain) {
  const claim = normalizeClaim(rawClaim)
  const domain = normalizeDomain(rawDomain)
  const contentHash = keccak256(encodeAbiParameters(
    parseAbiParameters("bytes32,uint64,bytes32,address,bytes32,bytes32,uint128,uint128,uint128"),
    [
      CLAIM_CONTENT_TYPEHASH,
      claim.eventSeq,
      claim.eventHash,
      claim.to,
      claim.manifestHash,
      claim.rulesetHash,
      claim.consumedBase,
      claim.yieldBase,
      claim.drossBase,
    ],
  ))
  const inner = keccak256(encodeAbiParameters(
    parseAbiParameters("bytes32,bytes32,bytes32,uint256,address,bytes32,bytes32"),
    [
      CLAIM_TYPEHASH,
      domain.recordGenesisHash,
      contentHash,
      domain.chainId,
      domain.ingotContract,
      domain.bedrockManifestHash,
      domain.manifestSchemaHash,
    ],
  ))
  return keccak256(inner)
}

export function hashPair(a, b) {
  hex32(a, "left node")
  hex32(b, "right node")
  return keccak256(BigInt(a) < BigInt(b) ? concatHex([a, b]) : concatHex([b, a]))
}

function treeLevels(leaves) {
  const levels = [leaves]
  while (levels.at(-1).length > 1) {
    const prior = levels.at(-1)
    const next = []
    for (let i = 0; i < prior.length; i += 2) {
      next.push(i + 1 < prior.length ? hashPair(prior[i], prior[i + 1]) : prior[i])
    }
    levels.push(next)
  }
  return levels
}

function proofAt(levels, leafIndex) {
  const proof = []
  let index = leafIndex
  for (let level = 0; level < levels.length - 1; level += 1) {
    const sibling = index % 2 === 0 ? index + 1 : index - 1
    if (sibling < levels[level].length) proof.push(levels[level][sibling])
    index = Math.floor(index / 2)
  }
  return proof
}

export function verifyClaimProof(leaf, proof, root) {
  return proof.reduce((node, sibling) => hashPair(node, sibling), leaf) === root
}

/** Build one deterministic tree: claims ordered by canonical SMELT sequence; pair hashing is
 * commutative and an unpaired final node is promoted. Leaves are StandardMerkleTree-style
 * double hashes, so no internal node can be confused for a typed leaf. */
export function buildClaimTree(rawClaims, rawDomain) {
  if (!Array.isArray(rawClaims) || rawClaims.length === 0) throw new Error("claims must be a non-empty array")
  const domain = normalizeDomain(rawDomain)
  const claims = rawClaims.map(normalizeClaim).sort((a, b) => a.eventSeq < b.eventSeq ? -1 : 1)
  for (let i = 1; i < claims.length; i += 1) {
    if (claims[i - 1].eventSeq === claims[i].eventSeq) throw new Error(`duplicate eventSeq ${claims[i].eventSeq}`)
    if (claims.slice(0, i).some(claim => claim.eventHash === claims[i].eventHash)) {
      throw new Error(`duplicate eventHash ${claims[i].eventHash}`)
    }
  }
  const leaves = claims.map(claim => claimLeaf(claim, domain))
  const levels = treeLevels(leaves)
  const claimRoot = levels.at(-1)[0]
  const entries = claims.map((claim, index) => {
    const proof = proofAt(levels, index)
    if (!verifyClaimProof(leaves[index], proof, claimRoot)) throw new Error(`internal proof failure at ${claim.eventSeq}`)
    return {
      claim: wireClaim(claim),
      tokenId: claim.eventSeq.toString(),
      leaf: leaves[index],
      proof,
    }
  })
  return { schema: "systema.forge-claim-tree.v3", domain: wireDomain(domain), claimRoot, entries }
}

const wireClaim = claim => ({
  ...claim,
  eventSeq: claim.eventSeq.toString(),
  consumedBase: claim.consumedBase.toString(),
  yieldBase: claim.yieldBase.toString(),
  drossBase: claim.drossBase.toString(),
  to: claim.to.toLowerCase(),
})

const wireDomain = domain => ({
  ...domain,
  chainId: domain.chainId.toString(),
  ingotContract: domain.ingotContract.toLowerCase(),
})

export function checkpointTypedData(raw) {
  const chainId = uint(raw.chainId, "chainId", (1n << 256n) - 1n)
  const verifyingContract = address(raw.checkpointContract, "checkpointContract")
  const message = {
    recordGenesisHash: hex32(raw.recordGenesisHash, "recordGenesisHash"),
    configurationNonce: uintOrZero(raw.configurationNonce, "configurationNonce", UINT64_MAX),
    verifierSetHash: hex32(raw.verifierSetHash, "verifierSetHash"),
    previousSeq: uintOrZero(raw.previousSeq, "previousSeq", UINT64_MAX),
    previousRecordHeadHash: hex32(raw.previousRecordHeadHash, "previousRecordHeadHash"),
    previousClaimRoot: hex32(raw.previousClaimRoot, "previousClaimRoot"),
    seq: uint(raw.seq, "seq", UINT64_MAX),
    recordHeadHash: hex32(raw.recordHeadHash, "recordHeadHash"),
    claimRoot: hex32(raw.claimRoot, "claimRoot"),
    stateDigest: hex32(raw.stateDigest, "stateDigest"),
    rulesetHash: hex32(raw.rulesetHash, "rulesetHash"),
  }
  if (message.seq <= message.previousSeq) throw new Error("checkpoint seq must advance")
  const typedData = {
    domain: {
      name: "Systema Constructum Forge Checkpoint",
      version: "3",
      chainId,
      verifyingContract,
    },
    types: {
      SystemaCheckpointV3: [
        { name: "recordGenesisHash", type: "bytes32" },
        { name: "configurationNonce", type: "uint64" },
        { name: "verifierSetHash", type: "bytes32" },
        { name: "previousSeq", type: "uint64" },
        { name: "previousRecordHeadHash", type: "bytes32" },
        { name: "previousClaimRoot", type: "bytes32" },
        { name: "seq", type: "uint64" },
        { name: "recordHeadHash", type: "bytes32" },
        { name: "claimRoot", type: "bytes32" },
        { name: "stateDigest", type: "bytes32" },
        { name: "rulesetHash", type: "bytes32" },
      ],
    },
    primaryType: "SystemaCheckpointV3",
    message,
  }
  return { typedData: wireTypedData(typedData), digest: hashTypedData(typedData) }
}

function sortedAddresses(raw, field) {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 16) throw new Error(`${field} must contain 1–16 addresses`)
  const values = raw.map((value, index) => address(value, `${field}[${index}]`))
  for (let i = 1; i < values.length; i += 1) {
    if (values[i - 1].toLowerCase() >= values[i].toLowerCase()) {
      throw new Error(`${field} must be unique and sorted by ascending address`)
    }
  }
  return values
}

export function verifierSetHash(rawVerifiers, rawThreshold) {
  const verifiers = sortedAddresses(rawVerifiers, "verifiers")
  const threshold = uint(rawThreshold, "threshold", 16n)
  if (threshold > BigInt(verifiers.length)) throw new Error("threshold exceeds verifier count")
  const packed = encodePacked(["address[]"], [verifiers])
  return keccak256(encodeAbiParameters(
    parseAbiParameters("bytes32,bytes32,uint8"),
    [VERIFIER_SET_HASH_TYPEHASH, keccak256(packed), Number(threshold)],
  ))
}

export function verifierSetTypedData(raw) {
  const chainId = uint(raw.chainId, "chainId", (1n << 256n) - 1n)
  const verifyingContract = address(raw.checkpointContract, "checkpointContract")
  const message = {
    recordGenesisHash: hex32(raw.recordGenesisHash, "recordGenesisHash"),
    configurationNonce: uintOrZero(raw.configurationNonce, "configurationNonce", UINT64_MAX),
    currentVerifierSetHash: hex32(raw.currentVerifierSetHash, "currentVerifierSetHash"),
    latestSeq: uintOrZero(raw.latestSeq, "latestSeq", UINT64_MAX),
    currentRecordHeadHash: hex32(raw.currentRecordHeadHash, "currentRecordHeadHash"),
    currentClaimRoot: hex32(raw.currentClaimRoot, "currentClaimRoot"),
    newVerifierSetHash: verifierSetHash(raw.newVerifiers, raw.newThreshold),
  }
  const typedData = {
    domain: { name: "Systema Constructum Forge Checkpoint", version: "3", chainId, verifyingContract },
    types: {
      SystemaVerifierSetV3: [
        { name: "recordGenesisHash", type: "bytes32" },
        { name: "configurationNonce", type: "uint64" },
        { name: "currentVerifierSetHash", type: "bytes32" },
        { name: "latestSeq", type: "uint64" },
        { name: "currentRecordHeadHash", type: "bytes32" },
        { name: "currentClaimRoot", type: "bytes32" },
        { name: "newVerifierSetHash", type: "bytes32" },
      ],
    },
    primaryType: "SystemaVerifierSetV3",
    message,
  }
  return { typedData: wireTypedData(typedData), digest: hashTypedData(typedData) }
}

function uintOrZero(value, field, max) {
  const text = typeof value === "bigint" ? value.toString() : String(value)
  if (!DECIMAL.test(text)) throw new Error(`${field} must be a canonical unsigned decimal integer`)
  const parsed = BigInt(text)
  if (parsed > max) throw new Error(`${field} exceeds ${max}`)
  return parsed
}

function wireTypedData(data) {
  return {
    ...data,
    domain: { ...data.domain, chainId: data.domain.chainId.toString(), verifyingContract: data.domain.verifyingContract.toLowerCase() },
    message: {
      ...data.message,
      ...(data.message.configurationNonce !== undefined
        ? { configurationNonce: data.message.configurationNonce.toString() }
        : {}),
      ...(data.message.previousSeq !== undefined ? { previousSeq: data.message.previousSeq.toString() } : {}),
      ...(data.message.latestSeq !== undefined ? { latestSeq: data.message.latestSeq.toString() } : {}),
      ...(data.message.seq !== undefined ? { seq: data.message.seq.toString() } : {}),
    },
  }
}

/** Turn the durable, JSON-safe typed-data representation back into signer input. In particular,
 * EIP-712's domain chainId is a uint256: viem accepts bigint but hashes a JSON string as a
 * different domain. Artifact fields remain decimal strings so receipts are lossless and stable. */
export function signingTypedData(wire) {
  if (!wire || typeof wire !== "object" || !wire.domain || typeof wire.domain !== "object") {
    throw new Error("typed data has no EIP-712 domain")
  }
  return {
    ...wire,
    domain: {
      ...wire.domain,
      chainId: uint(wire.domain.chainId, "domain.chainId", (1n << 256n) - 1n),
    },
  }
}

export async function orderCheckpointSignatures(digest, signatures) {
  hex32(digest, "digest")
  if (!Array.isArray(signatures) || signatures.length === 0) throw new Error("signatures must be a non-empty array")
  const recovered = await Promise.all(signatures.map(async signature => ({
    signature,
    signer: (await recoverAddress({ hash: digest, signature })).toLowerCase(),
  })))
  recovered.sort((a, b) => a.signer.localeCompare(b.signer))
  for (let i = 1; i < recovered.length; i += 1) {
    if (recovered[i - 1].signer === recovered[i].signer) throw new Error(`duplicate signer ${recovered[i].signer}`)
  }
  return recovered
}

function option(args, name) {
  const index = args.indexOf(name)
  return index === -1 ? undefined : args[index + 1]
}

async function jsonFile(path, label) {
  if (!path) throw new Error(`${label} path is required`)
  return JSON.parse(await readFile(path, "utf8"))
}

async function main() {
  const [command, ...args] = process.argv.slice(2)
  if (command === "claim") {
    const event = await jsonFile(option(args, "--event"), "--event")
    const metadata = await jsonFile(option(args, "--metadata"), "--metadata")
    console.log(JSON.stringify(deriveClaimFromSmelt({
      event,
      metadata,
      expectedBedrock: option(args, "--expected-bedrock"),
    }), null, 2))
    return
  }
  if (command === "tree") {
    const claims = await jsonFile(option(args, "--claims"), "--claims")
    const domain = {
      recordGenesisHash: option(args, "--record-genesis"),
      bedrockManifestHash: option(args, "--bedrock"),
      chainId: option(args, "--chain-id"),
      ingotContract: option(args, "--ingot"),
    }
    console.log(JSON.stringify(buildClaimTree(claims, domain), null, 2))
    return
  }
  if (command === "checkpoint") {
    const fields = await jsonFile(option(args, "--fields"), "--fields")
    console.log(JSON.stringify(checkpointTypedData(fields), null, 2))
    return
  }
  if (command === "verifier-set") {
    const fields = await jsonFile(option(args, "--fields"), "--fields")
    console.log(JSON.stringify(verifierSetTypedData(fields), null, 2))
    return
  }
  if (command === "order-signatures") {
    const input = await jsonFile(option(args, "--input"), "--input")
    console.log(JSON.stringify(await orderCheckpointSignatures(input.digest, input.signatures), null, 2))
    return
  }
  throw new Error("usage: forge-v3-proof.mjs claim --event event.json --metadata metadata.json --expected-bedrock 0x... | tree --claims claims.json --record-genesis 0x... --bedrock 0x... --chain-id 480 --ingot 0x... | checkpoint --fields fields.json | verifier-set --fields fields.json | order-signatures --input signatures.json")
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch(error => {
    console.error(`BLOCKED: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  })
}
