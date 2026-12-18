import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import {
  createPublicClient,
  getAddress,
  http,
  parseAbi,
  zeroAddress,
  zeroHash,
} from "viem"

const STAGING_CHAIN_ID = 4801
const BYTES32 = /^0x[0-9a-fA-F]{64}$/

const ingotAbi = parseAbi([
  "error AlreadyForged()",
  "error AmountsDoNotConserve()",
  "error EmptyEventHash()",
  "error EmptyManifestHash()",
  "error EmptyRulesetHash()",
  "error InvalidClaimProof()",
  "error NotTokenOwner()",
  "error PinDoesNotCoverEvent()",
  "error PinNotFound()",
  "error ZeroAddress()",
  "error ZeroAmount()",
  "error ZeroEventSequence()",
  "function checkpointContract() view returns (address)",
  "function molt() view returns (address)",
  "function ownerOf(uint256) view returns (address)",
  "function provenanceOf(uint256) view returns ((uint64 eventSeq,uint64 pinSeq,uint128 consumedBase,uint128 yieldBase,uint128 drossBase,bytes32 eventHash,bytes32 manifestHash,bytes32 rulesetHash,bytes32 claimRoot,bytes32 sourceId))",
  "function sourceEventUsed(bytes32) view returns (bool)",
  "function tokenURI(uint256) view returns (string)",
  "function forge((uint64 eventSeq,bytes32 eventHash,address to,bytes32 manifestHash,bytes32 rulesetHash,uint128 consumedBase,uint128 yieldBase,uint128 drossBase) claim,uint64 pinSeq,bytes32[] proof)",
  "function melt(uint256 tokenId)",
])

const checkpointAbi = parseAbi([
  "error DuplicateVerifier()",
  "error EmptyClaimRoot()",
  "error EmptyRecordHeadHash()",
  "error EmptyRulesetHash()",
  "error EmptyStateDigest()",
  "error InsufficientSignatures()",
  "error InvalidThreshold()",
  "error InvalidVerifier()",
  "error SequenceMustAdvance()",
  "error TooManyVerifiers()",
  "error VerifiersNotSorted()",
  "function latestSeq() view returns (uint64)",
  "function threshold() view returns (uint8)",
  "function verifiers() view returns (address[])",
  "function claimRootAt(uint64) view returns (bytes32)",
  "function checkpoint(uint64 seq,bytes32 recordHeadHash,bytes32 claimRoot,bytes32 stateDigest,bytes32 rulesetHash,bytes[] signatures)",
  "function replaceVerifierSet(address[] newVerifiers,uint8 newThreshold,bytes[] signatures)",
])

const moltAbi = parseAbi([
  "function totalSupply() view returns (uint256)",
  "function balanceOf(address) view returns (uint256)",
  "function poured(uint256) view returns (bool)",
])

interface ClaimWire {
  eventSeq: unknown
  eventHash: unknown
  to: unknown
  manifestHash: unknown
  rulesetHash: unknown
  consumedBase: unknown
  yieldBase: unknown
  drossBase: unknown
}

interface CandidateWire {
  phase?: unknown
  recordHeadSeq?: unknown
  recordHeadHash?: unknown
  claimRoot?: unknown
  stateDigest?: unknown
  rulesetHash?: unknown
  deployment?: { chainId?: unknown; checkpointContract?: unknown; ingotContract?: unknown }
  tree?: { entries?: Array<{ claim?: ClaimWire; tokenId?: unknown; proof?: unknown }> }
}

function option(args: string[], name: string): string | undefined {
  const index = args.indexOf(name)
  return index < 0 ? undefined : args[index + 1]
}

function uint(value: unknown, label: string): bigint {
  const text = String(value)
  if (!/^[1-9][0-9]*$/.test(text)) throw new Error(`${label} must be a positive canonical integer`)
  return BigInt(text)
}

function hash(value: unknown, label: string): `0x${string}` {
  const text = String(value)
  if (!BYTES32.test(text)) throw new Error(`${label} is not bytes32`)
  return text.toLowerCase() as `0x${string}`
}

function errorText(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error)
}

async function main() {
  const args = process.argv.slice(2)
  const environment = option(args, "--environment") ?? "staging"
  if (environment !== "staging") throw new Error("the live rejection probe is staging-only")
  const rpcUrl = option(args, "--rpc")
  if (!rpcUrl) throw new Error("--rpc is required")
  const eventSeq = uint(option(args, "--event-seq"), "--event-seq")
  const pinSeq = uint(option(args, "--pin-seq") ?? eventSeq, "--pin-seq")
  const outputDir = resolve(option(args, "--output-dir") ?? "/var/lib/systema/witness/staging")
  const candidate = JSON.parse(readFileSync(join(outputDir, `${pinSeq}.json`), "utf8")) as CandidateWire
  if (candidate.phase !== "candidate" || !candidate.deployment || !Array.isArray(candidate.tree?.entries)) {
    throw new Error("candidate is incomplete")
  }
  if (Number(candidate.deployment.chainId) !== STAGING_CHAIN_ID) throw new Error("candidate is not World Chain Sepolia")
  const ingot = getAddress(String(candidate.deployment.ingotContract))
  const checkpoint = getAddress(String(candidate.deployment.checkpointContract))
  const matches = candidate.tree.entries.filter(entry => String(entry.claim?.eventSeq) === eventSeq.toString())
  if (matches.length !== 1 || !matches[0].claim || !Array.isArray(matches[0].proof)) {
    throw new Error(`event ${eventSeq} does not have exactly one claim and proof in candidate ${pinSeq}`)
  }
  const wire = matches[0].claim
  const claim = {
    eventSeq: uint(wire.eventSeq, "claim.eventSeq"),
    eventHash: hash(wire.eventHash, "claim.eventHash"),
    to: getAddress(String(wire.to)),
    manifestHash: hash(wire.manifestHash, "claim.manifestHash"),
    rulesetHash: hash(wire.rulesetHash, "claim.rulesetHash"),
    consumedBase: uint(wire.consumedBase, "claim.consumedBase"),
    yieldBase: uint(wire.yieldBase, "claim.yieldBase"),
    drossBase: uint(wire.drossBase, "claim.drossBase"),
  }
  const proof = matches[0].proof.map((value, index) => hash(value, `proof[${index}]`))
  const checkpointFields = {
    recordHeadHash: hash(candidate.recordHeadHash, "candidate.recordHeadHash"),
    claimRoot: hash(candidate.claimRoot, "candidate.claimRoot"),
    stateDigest: hash(candidate.stateDigest, "candidate.stateDigest"),
    rulesetHash: hash(candidate.rulesetHash, "candidate.rulesetHash"),
  }
  const client = createPublicClient({ transport: http(rpcUrl) })
  if (await client.getChainId() !== STAGING_CHAIN_ID) throw new Error("RPC is not World Chain Sepolia")

  const [boundCheckpoint, molt, latestCheckpoint, verifierThreshold, verifiers, owner, provenance, used, tokenURI, pinnedRoot] = await Promise.all([
    client.readContract({ address: ingot, abi: ingotAbi, functionName: "checkpointContract" }),
    client.readContract({ address: ingot, abi: ingotAbi, functionName: "molt" }),
    client.readContract({ address: checkpoint, abi: checkpointAbi, functionName: "latestSeq" }),
    client.readContract({ address: checkpoint, abi: checkpointAbi, functionName: "threshold" }),
    client.readContract({ address: checkpoint, abi: checkpointAbi, functionName: "verifiers" }),
    client.readContract({ address: ingot, abi: ingotAbi, functionName: "ownerOf", args: [eventSeq] }),
    client.readContract({ address: ingot, abi: ingotAbi, functionName: "provenanceOf", args: [eventSeq] }),
    client.readContract({ address: ingot, abi: ingotAbi, functionName: "sourceEventUsed", args: [claim.eventHash] }),
    client.readContract({ address: ingot, abi: ingotAbi, functionName: "tokenURI", args: [eventSeq] }),
    client.readContract({ address: checkpoint, abi: checkpointAbi, functionName: "claimRootAt", args: [pinSeq] }),
  ])
  if (boundCheckpoint.toLowerCase() !== checkpoint.toLowerCase()) throw new Error("Ingot points at another checkpoint")
  if (owner.toLowerCase() !== claim.to.toLowerCase()) throw new Error("forged token owner disagrees with claim recipient")
  if (!used) throw new Error("forged source event is not nullified")
  if (pinnedRoot.toLowerCase() !== checkpointFields.claimRoot) {
    throw new Error("candidate claim root disagrees with its on-chain checkpoint")
  }
  const forgedAtRoot = await client.readContract({
    address: checkpoint,
    abi: checkpointAbi,
    functionName: "claimRootAt",
    args: [provenance.pinSeq],
  })
  if (provenance.eventSeq !== eventSeq || provenance.eventHash !== claim.eventHash ||
      provenance.manifestHash !== claim.manifestHash || provenance.rulesetHash !== claim.rulesetHash ||
      provenance.consumedBase !== claim.consumedBase || provenance.yieldBase !== claim.yieldBase ||
      provenance.drossBase !== claim.drossBase || provenance.claimRoot.toLowerCase() !== forgedAtRoot.toLowerCase()) {
    throw new Error("on-chain provenance disagrees with the witness claim")
  }
  const metadataResponse = await fetch(tokenURI)
  if (!metadataResponse.ok) throw new Error(`token metadata returned ${metadataResponse.status}`)
  const metadata = await metadataResponse.json() as { manifestSha256?: unknown; attributes?: Array<{ trait_type?: unknown; value?: unknown }> }
  if (`0x${String(metadata.manifestSha256)}`.toLowerCase() !== claim.manifestHash) {
    throw new Error("public token metadata manifest hash disagrees with the on-chain claim")
  }
  const status = metadata.attributes?.find(attribute => attribute.trait_type === "status")?.value
  if (status !== "FORGED") throw new Error(`public token metadata status is ${String(status)}, not FORGED`)

  const [supply, recipientMolt, poured] = await Promise.all([
    client.readContract({ address: molt, abi: moltAbi, functionName: "totalSupply" }),
    client.readContract({ address: molt, abi: moltAbi, functionName: "balanceOf", args: [claim.to] }),
    client.readContract({ address: molt, abi: moltAbi, functionName: "poured", args: [eventSeq] }),
  ])

  const relayer = getAddress("0x55013436ff41041A1753F5be26b8034fc64fbCF7")
  const checks: Array<{ name: string; result: string }> = []
  const expectRevert = async (name: string, expected: string, action: () => Promise<unknown>) => {
    try {
      await action()
    } catch (error) {
      const text = errorText(error)
      if (!text.includes(expected)) throw new Error(`${name} reverted, but not with ${expected}: ${text}`)
      checks.push({ name, result: expected })
      return
    }
    throw new Error(`${name} unexpectedly succeeded`)
  }
  const simulateForge = (candidateClaim: typeof claim, candidatePin: bigint, candidateProof = proof) =>
    client.simulateContract({ address: ingot, abi: ingotAbi, functionName: "forge", args: [candidateClaim, candidatePin, candidateProof], account: relayer })
  const simulateCheckpoint = (
    seq: bigint,
    overrides: Partial<typeof checkpointFields> = {},
    signatures: readonly `0x${string}`[] = [],
  ) => client.simulateContract({
    address: checkpoint,
    abi: checkpointAbi,
    functionName: "checkpoint",
    args: [
      seq,
      overrides.recordHeadHash ?? checkpointFields.recordHeadHash,
      overrides.claimRoot ?? checkpointFields.claimRoot,
      overrides.stateDigest ?? checkpointFields.stateDigest,
      overrides.rulesetHash ?? checkpointFields.rulesetHash,
      signatures,
    ],
    account: relayer,
  })

  await expectRevert("duplicate valid forge", "AlreadyForged", () => simulateForge(claim, pinSeq))
  await expectRevert("zero event sequence", "ZeroEventSequence", () => simulateForge({ ...claim, eventSeq: 0n }, pinSeq))
  await expectRevert("empty event hash", "EmptyEventHash", () => simulateForge({ ...claim, eventHash: zeroHash }, pinSeq))
  await expectRevert("zero recipient", "ZeroAddress", () => simulateForge({ ...claim, to: zeroAddress }, pinSeq))
  await expectRevert("empty manifest hash", "EmptyManifestHash", () => simulateForge({ ...claim, manifestHash: zeroHash }, pinSeq))
  await expectRevert("empty ruleset hash", "EmptyRulesetHash", () => simulateForge({ ...claim, rulesetHash: zeroHash }, pinSeq))
  await expectRevert("zero amount", "ZeroAmount", () => simulateForge({ ...claim, consumedBase: 0n }, pinSeq))
  await expectRevert("non-conserving amounts", "AmountsDoNotConserve", () => simulateForge({ ...claim, yieldBase: claim.yieldBase + 1n }, pinSeq))
  await expectRevert("pin predates event", "PinDoesNotCoverEvent", () => simulateForge(claim, eventSeq - 1n))
  await expectRevert("absent future pin", "PinNotFound", () => simulateForge(claim, latestCheckpoint + 1n))
  const alteredHash = (`0x${claim.manifestHash.slice(2).replace(/^./, claim.manifestHash[2] === "f" ? "e" : "f")}`) as `0x${string}`
  await expectRevert("altered proven claim", "InvalidClaimProof", () => simulateForge({ ...claim, manifestHash: alteredHash }, pinSeq))
  await expectRevert("non-owner melt", "NotTokenOwner", () =>
    client.simulateContract({ address: ingot, abi: ingotAbi, functionName: "melt", args: [eventSeq], account: relayer }))
  await client.simulateContract({ address: ingot, abi: ingotAbi, functionName: "melt", args: [eventSeq], account: claim.to })
  checks.push({ name: "owner melt simulation", result: "success (eth_call only; no state changed)" })
  await expectRevert("checkpoint sequence replay", "SequenceMustAdvance", () => simulateCheckpoint(latestCheckpoint))
  await expectRevert("empty checkpoint record head", "EmptyRecordHeadHash", () =>
    simulateCheckpoint(latestCheckpoint + 1n, { recordHeadHash: zeroHash }))
  await expectRevert("empty checkpoint claim root", "EmptyClaimRoot", () =>
    simulateCheckpoint(latestCheckpoint + 1n, { claimRoot: zeroHash }))
  await expectRevert("empty checkpoint state digest", "EmptyStateDigest", () =>
    simulateCheckpoint(latestCheckpoint + 1n, { stateDigest: zeroHash }))
  await expectRevert("empty checkpoint ruleset", "EmptyRulesetHash", () =>
    simulateCheckpoint(latestCheckpoint + 1n, { rulesetHash: zeroHash }))
  await expectRevert("unsigned checkpoint", "InsufficientSignatures", () => simulateCheckpoint(latestCheckpoint + 1n))
  const firstVerifier = verifiers[0]
  const lowVerifier = getAddress("0x0000000000000000000000000000000000000011")
  const highVerifier = getAddress("0x0000000000000000000000000000000000000022")
  const simulateRotation = (next: readonly `0x${string}`[], nextThreshold: number) => client.simulateContract({
    address: checkpoint, abi: checkpointAbi, functionName: "replaceVerifierSet",
    args: [next, nextThreshold, []], account: relayer,
  })
  await expectRevert("empty verifier set", "TooManyVerifiers", () => simulateRotation([], 1))
  await expectRevert("zero verifier threshold", "InvalidThreshold", () => simulateRotation([firstVerifier], 0))
  await expectRevert("zero verifier", "InvalidVerifier", () => simulateRotation([zeroAddress], 1))
  await expectRevert("duplicate verifier", "DuplicateVerifier", () => simulateRotation([firstVerifier, firstVerifier], 1))
  await expectRevert("unsorted verifiers", "VerifiersNotSorted", () => simulateRotation([highVerifier, lowVerifier], 1))
  await expectRevert("unsigned verifier rotation", "InsufficientSignatures", () => simulateRotation([firstVerifier], 1))

  process.stdout.write(`${JSON.stringify({
    schema: "systema.forge-v3-live-probe.v1",
    environment,
    chainId: String(STAGING_CHAIN_ID),
    eventSeq: eventSeq.toString(),
    candidatePinSeq: pinSeq.toString(),
    latestCheckpoint: latestCheckpoint.toString(),
    verifierPolicy: { threshold: Number(verifierThreshold), verifiers: verifiers.map(value => value.toLowerCase()) },
    contracts: { checkpoint: checkpoint.toLowerCase(), ingot: ingot.toLowerCase(), molt: molt.toLowerCase() },
    forged: {
      owner: owner.toLowerCase(),
      forgedAtPinSeq: provenance.pinSeq.toString(),
      sourceUsed: used,
      tokenURI,
      metadataStatus: status,
      provenanceMatches: true,
    },
    molten: { totalSupply: supply.toString(), recipientBalance: recipientMolt.toString(), sourcePoured: poured },
    checks,
  }, null, 2)}\n`)
}

main().catch(error => {
  process.stderr.write(`Forge V3 live probe refused: ${errorText(error)}\n`)
  process.exitCode = 1
})
