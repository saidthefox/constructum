import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { test } from "node:test"
import { privateKeyToAccount } from "viem/accounts"
import { hashTypedData, recoverAddress } from "viem"
import {
  buildClaimTree,
  canonicalJson,
  checkpointTypedData,
  claimLeaf,
  deriveClaimFromSmelt,
  normalizeClaim,
  orderCheckpointSignatures,
  signingTypedData,
  verifierSetHash,
  verifierSetTypedData,
  verifyClaimProof,
} from "./forge-v3-proof.mjs"

const H = digit => `0x${digit.repeat(64)}`
const domain = {
  recordGenesisHash: "0xa93e15cb9d4b63169c86b3a1cd58b7acc5e987306e3cb2921b9aea2b75938da7",
  bedrockManifestHash: "0x49e05ab6869ee2da61a10b4070be59254ce85f2cb87d2df124244b6dc72c1a18",
  chainId: "480",
  ingotContract: "0x1111111111111111111111111111111111111111",
}
const claim = {
  eventSeq: "42",
  eventHash: "0x4e48c9b9c8ce2164c1a578b1121a8e432538662b2490a4fd06da518ee32baa92",
  to: "0x2222222222222222222222222222222222222222",
  manifestHash: "0x8b8a0d89e18c1b48d073f3e718fa60c5d28ef1dd0ff94cd9473a67f4ee875e53",
  rulesetHash: "0x98689b63f529abe650bfbb91be631526e327f00133e0595a1141a0b1dc6daee5",
  consumedBase: "1000000000",
  yieldBase: "900000000",
  drossBase: "100000000",
}

test("leaf hashing matches the Solidity cross-language vector", () => {
  assert.equal(claimLeaf(claim, domain), "0xa73345f22396db0666a3b861e10d23178e6a988a1606821a1997da44de4ed126")
})

test("deterministic trees produce a valid proof for every claim, including an odd final node", () => {
  const claims = [
    { ...claim, eventSeq: "44", eventHash: H("7") },
    claim,
    { ...claim, eventSeq: "43", eventHash: H("5"), to: "0x6666666666666666666666666666666666666666" },
  ]
  const tree = buildClaimTree(claims, domain)
  assert.deepEqual(tree.entries.map(entry => entry.tokenId), ["42", "43", "44"])
  for (const entry of tree.entries) {
    assert.equal(verifyClaimProof(entry.leaf, entry.proof, tree.claimRoot), true)
  }
  assert.equal(verifyClaimProof(tree.entries[0].leaf, tree.entries[1].proof, tree.claimRoot), false)
})

test("claim validation fails closed on unsafe or ambiguous fields", () => {
  assert.throws(() => normalizeClaim({ ...claim, eventSeq: "042" }), /canonical unsigned decimal/)
  assert.throws(() => normalizeClaim({ ...claim, to: "0x0000000000000000000000000000000000000000" }), /must not be zero/)
  assert.throws(() => normalizeClaim({ ...claim, yieldBase: "800000000" }), /do not conserve/)
  assert.throws(() => normalizeClaim({ ...claim, eventHash: H("A") }), /lowercase/)
  assert.throws(() => buildClaimTree([claim, { ...claim }], domain), /duplicate eventSeq/)
})

test("a claim is derived from the canonical SMELT rather than redirectable metadata", () => {
  const manifest = {
    schema: "systema.ingot-manifest.v2",
    coins: 9,
    smelted: 10,
    dross: { coins: 1 },
    logAtSmelt: { seq: 42, eventHash: claim.eventHash.slice(2), rulesetHash: claim.rulesetHash.slice(2) },
    lotAccounting: {
      bedrockManifestHash: domain.bedrockManifestHash.slice(2),
      consumedBase: "1000000000",
    },
  }
  const metadata = {
    manifest,
    manifestSha256: createHash("sha256").update(canonicalJson(manifest)).digest("hex"),
    to: "0x7777777777777777777777777777777777777777",
  }
  const event = {
    protocol: 2,
    seq: 42,
    kind: "SMELT",
    hash: claim.eventHash.slice(2),
    payload: { coinsWhole: "10", claimTo: claim.to },
    cause: { rulesetHash: claim.rulesetHash.slice(2) },
  }
  const derived = deriveClaimFromSmelt({ event, metadata, expectedBedrock: domain.bedrockManifestHash })
  assert.deepEqual(derived, { ...claim, manifestHash: `0x${metadata.manifestSha256}` })
  assert.throws(() => deriveClaimFromSmelt({ event, metadata }), /expectedBedrock/)
  assert.throws(() => deriveClaimFromSmelt({
    event: { ...event, payload: { ...event.payload, coinsWhole: "11" } },
    metadata,
    expectedBedrock: domain.bedrockManifestHash,
  }), /consumed amount/)
})

test("manifest hashing is canonical rather than dependent on object insertion order", () => {
  const first = {
    schema: "systema.ingot-manifest.v2",
    coins: 9,
    dross: { law: "burned", coins: 1 },
    lotAccounting: { consumedBase: "1000000000", fragments: [{ lotId: "a", amountBase: "1" }] },
  }
  const reordered = {
    lotAccounting: { fragments: [{ amountBase: "1", lotId: "a" }], consumedBase: "1000000000" },
    dross: { coins: 1, law: "burned" },
    coins: 9,
    schema: "systema.ingot-manifest.v2",
  }
  assert.equal(canonicalJson(first), canonicalJson(reordered))
  assert.equal(
    createHash("sha256").update(canonicalJson(first)).digest("hex"),
    createHash("sha256").update(canonicalJson(reordered)).digest("hex"),
  )
})

test("checkpoint typed data matches the Solidity EIP-712 digest vector", () => {
  const result = checkpointTypedData({
    chainId: "480",
    checkpointContract: "0x3333333333333333333333333333333333333333",
    recordGenesisHash: domain.recordGenesisHash,
    configurationNonce: "0",
    verifierSetHash: H("0"),
    previousSeq: "0",
    previousRecordHeadHash: H("0"),
    previousClaimRoot: H("0"),
    seq: "50",
    recordHeadHash: H("5"),
    claimRoot: claimLeaf(claim, domain),
    stateDigest: H("4"),
    rulesetHash: claim.rulesetHash,
  })
  assert.equal(result.digest, "0x985f97d55e3b0554f61eba13854f04a8c40a558a095bf4f6b6b3599ea8e68c58")
  assert.equal(hashTypedData(signingTypedData(result.typedData)), result.digest)
  assert.equal(result.typedData.message.seq, "50")
})

test("the JSON-safe checkpoint payload signs the same digest the contract verifies", async () => {
  const account = privateKeyToAccount(`0x${"3".padStart(64, "0")}`)
  const result = checkpointTypedData({
    chainId: "4801",
    checkpointContract: "0x3333333333333333333333333333333333333333",
    recordGenesisHash: domain.recordGenesisHash,
    configurationNonce: "0",
    verifierSetHash: H("8"),
    previousSeq: "0",
    previousRecordHeadHash: H("0"),
    previousClaimRoot: H("0"),
    seq: "133187",
    recordHeadHash: H("5"),
    claimRoot: H("7"),
    stateDigest: H("4"),
    rulesetHash: claim.rulesetHash,
  })
  const signature = await account.signTypedData(signingTypedData(result.typedData))
  assert.equal(await recoverAddress({ hash: result.digest, signature }), account.address)
})

test("verifier policy hashing is sorted, bounded, and EIP-712 signable", () => {
  const verifiers = [
    "0x1111111111111111111111111111111111111111",
    "0x2222222222222222222222222222222222222222",
    "0x3333333333333333333333333333333333333333",
  ]
  const setHash = verifierSetHash(verifiers, "2")
  assert.match(setHash, /^0x[0-9a-f]{64}$/)
  assert.throws(() => verifierSetHash([...verifiers].reverse(), "2"), /sorted/)
  assert.throws(() => verifierSetHash(verifiers, "4"), /exceeds verifier count/)
  const result = verifierSetTypedData({
    chainId: "480",
    checkpointContract: "0x3333333333333333333333333333333333333333",
    recordGenesisHash: domain.recordGenesisHash,
    configurationNonce: "0",
    currentVerifierSetHash: H("8"),
    latestSeq: "50",
    currentRecordHeadHash: H("5"),
    currentClaimRoot: H("7"),
    newVerifiers: verifiers,
    newThreshold: "2",
  })
  assert.equal(result.typedData.message.newVerifierSetHash, setHash)
  assert.match(result.digest, /^0x[0-9a-f]{64}$/)
})

test("checkpoint signatures are recovered, sorted, and deduplicated", async () => {
  const digest = H("9")
  const first = privateKeyToAccount(`0x${"1".padStart(64, "0")}`)
  const second = privateKeyToAccount(`0x${"2".padStart(64, "0")}`)
  const signatures = await Promise.all([second.sign({ hash: digest }), first.sign({ hash: digest })])
  const ordered = await orderCheckpointSignatures(digest, signatures)
  assert.deepEqual(ordered.map(item => item.signer), [first.address, second.address].map(a => a.toLowerCase()).sort())
  await assert.rejects(orderCheckpointSignatures(digest, [signatures[0], signatures[0]]), /duplicate signer/)
})
