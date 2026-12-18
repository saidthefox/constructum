import { describe, expect, it } from "vitest"
import {
  authoritativeRemainderDigest,
  isRetainedAuthoritativeRemainderBaseline,
  isRetainedGalleryBaseline,
  isRetainedIngotSetBaseline,
  isRetainedKeylessOpenVotesBaseline,
  isRetainedMissingActProjectionsBaseline,
  isRetainedMissingPrelayerCanonicalLabelsBaseline,
  isRetainedNoKeyActorsBaseline,
  isRetainedOrphanPublicKeysBaseline,
  retainedAuthoritativeRemainderProfile,
  retainedIngotBaselineProfile,
  retainedProjectionDigest,
  retainedProjectionProfile,
} from "../retained-projection-baselines"
import type { RetainedProjectionRows } from "../projection-snapshot"

const prod = "1a5bbf1d05ba66b8852ef746654a907428f6ad29a7ad8ccb018bd7df17b52a0b"
const staging = "8e6464aee7a9f9a0219618e41ac1f95574fe65657d50f3d9aca6d4672787f3c7"

describe("exact retained projection baselines", () => {
  it("accepts only a complete reviewed Gallery tuple in its bound kingdom", () => {
    const row = {
      id: "cmsai6tal000017zll9ex9xbk",
      targetType: "LABEL",
      targetId: "cms90cq9p000912mj4xjrau27",
      verdict: "ADVANCE",
      createdAt: "2026-08-01T15:05:28.269Z",
    }
    expect(isRetainedGalleryBaseline(prod, row)).toBe(true)
    expect(isRetainedGalleryBaseline(prod, { ...row, verdict: "STRIKE" })).toBe(false)
    expect(isRetainedGalleryBaseline(staging, row)).toBe(false)
  })

  it("binds the whole reviewed Ingot set without retaining raw labels, claims, or manifests", () => {
    expect(isRetainedIngotSetBaseline(prod, [])).toBe(true)
    expect(isRetainedIngotSetBaseline(staging, [])).toBe(false)
    expect(retainedIngotBaselineProfile(staging)?.rows).toBe(4)
    expect(retainedIngotBaselineProfile(prod)?.rows).toBe(0)
  })

  it("binds the complete no-key actor relic set instead of waiving an actor by shape", () => {
    const actors = [
      ["7f2420bbf5b4610d9708b719aab1715fc12aff2ad3b68ff470f6d0f810ffb144", "system", "quarter-machines"],
      ["29482bcf4adf5629e5059f1e5f4f260ce29ea9e6bdf399bd441a04cfa0b77a9c", "system", "governance"],
      ["5141b58aaf9f2f33ae6f5b7ae462d82de5317c7dfe9688012ae7462288870b9a", "system", "corporation-of-corporation"],
      ["fae5eed7d234523ce7b1febd449c7cdd9fb580df070c01b69a78e0af36ed2bcd", "system", "intermediary-share-distributor"],
      ["fda79d9ae77c2d85357b04a1c3098bd4edc9de541b14a612f563a1184aaaafec", "agent", "Ezra"],
      ["041e26d2f4340ab427b793ef848e0d3e106f8d71ea0473037c28d9162defb922", "system", "the-court"],
      ["15d7bfcf5610b215038210c8f035c067144143cb2ed36fbe05ff3cc43716cff7", "system", "governance"],
      ["686216b341194207ea78de2f643603d773e6144b0de337d8c7e2b8e4e4ea5474", "system", "the-court"],
    ].map(([fingerprint, entityType, label]) => ({
      fingerprint, entityType, entityId: fingerprint, label, houseId: null,
    }))
    actors.push({
      fingerprint: "import:unattributed", entityType: "system", entityId: "import:unattributed",
      label: "import: unattributed pre-genesis author", houseId: null,
    })
    expect(isRetainedNoKeyActorsBaseline(prod, actors)).toBe(true)
    expect(isRetainedNoKeyActorsBaseline(staging, actors)).toBe(true)
    expect(isRetainedNoKeyActorsBaseline(prod, [...actors, {
      fingerprint: "new", entityType: "agent", entityId: "new", label: "new", houseId: null,
    }])).toBe(false)
  })

  it("binds the empty production and one-row staging orphan-key sets", () => {
    const stagingOrphan = [{
      ownerType: "house",
      ownerId: "cms3igk8k0001vxan15u4o2hu",
      fingerprint: "02299af4942dbbd7ef21b1b733113d151ea3a4e6c8c9d186e2eee963083be461",
      publicKey: "MCowBQYDK2VwAyEA/hiLdzVMIViNUCAN9DoANZifDYfwQYbxc3q1pr0w6+I=",
    }]
    expect(isRetainedOrphanPublicKeysBaseline(prod, [])).toBe(true)
    expect(isRetainedOrphanPublicKeysBaseline(staging, stagingOrphan)).toBe(true)
    expect(isRetainedOrphanPublicKeysBaseline(prod, stagingOrphan)).toBe(false)
    expect(isRetainedOrphanPublicKeysBaseline(staging, [{ ...stagingOrphan[0], ownerId: "other" }])).toBe(false)
  })

  it("binds the reviewed empty keyless-vote set so backdating cannot earn an exclusion", () => {
    expect(isRetainedKeylessOpenVotesBaseline(prod, [])).toBe(true)
    expect(isRetainedKeylessOpenVotesBaseline(staging, [])).toBe(true)
    expect(isRetainedKeylessOpenVotesBaseline(prod, [{
      targetType: "ENTRY",
      targetId: "backdated",
      agentId: "missing",
      userId: null,
      vote: "STRIKE",
      stake: "1",
      createdAt: "2026-01-01T00:00:00.000Z",
    }])).toBe(false)
  })

  it("binds complete projection coverage and refuses regex-shaped derived omissions", () => {
    expect(isRetainedMissingActProjectionsBaseline(prod, [])).toBe(true)
    expect(isRetainedMissingActProjectionsBaseline(staging, [])).toBe(true)
    expect(isRetainedMissingActProjectionsBaseline("f".repeat(64), [])).toBe(false)
    expect(isRetainedMissingActProjectionsBaseline(prod, [{
      id: "succ:looks-historical",
      kind: "ENTRY",
      filedSeq: 0,
      contentHash: "a".repeat(64),
    }])).toBe(false)
  })

  it("binds complete canonical-label coverage and refuses pre-layer-shaped omissions", () => {
    expect(isRetainedMissingPrelayerCanonicalLabelsBaseline(prod, [])).toBe(true)
    expect(isRetainedMissingPrelayerCanonicalLabelsBaseline(staging, [])).toBe(true)
    expect(isRetainedMissingPrelayerCanonicalLabelsBaseline("f".repeat(64), [])).toBe(false)
    expect(isRetainedMissingPrelayerCanonicalLabelsBaseline(staging, [{
      id: "genesis-entry",
      nameNorm: "genesis entry",
      filedSeq: 0,
      contentHash: "b".repeat(64),
    }])).toBe(false)
  })

  it("seals every authoritative historical remainder by kingdom, category, count, and digest", () => {
    expect(retainedAuthoritativeRemainderProfile(prod, "challenge")).toEqual({
      rows: 107,
      digest: "8531ae17ab72ac6aeb7fee8f1a52f4c315e977b5421565b53b2985c7eb493d40",
    })
    expect(retainedAuthoritativeRemainderProfile(prod, "judgeVote")?.rows).toBe(59_816)
    expect(retainedAuthoritativeRemainderProfile("f".repeat(64), "judgeVote")).toBeUndefined()
    // The retired staging kingdom was never re-sealed under the immutable-column contract.
    expect(retainedAuthoritativeRemainderProfile(staging, "judgeVote")).toBeUndefined()
    expect(isRetainedAuthoritativeRemainderBaseline(staging, "lineage", [])).toBe(false)
    expect(isRetainedAuthoritativeRemainderBaseline(prod, "lineage", [])).toBe(true)
    expect(isRetainedAuthoritativeRemainderBaseline(prod, "holdback", [])).toBe(false)
  })

  it("retains the empty correction remainder for production: the table did not exist at genesis", () => {
    expect(retainedAuthoritativeRemainderProfile(prod, "correction")).toEqual({
      rows: 0, digest: "8b46ff1d12a32e08693d6e2c0425df2a828bea8e59f9f11bb4936a0b6f789f67",
    })
    expect(authoritativeRemainderDigest("correction", [])).toBe("8b46ff1d12a32e08693d6e2c0425df2a828bea8e59f9f11bb4936a0b6f789f67")
    expect(isRetainedAuthoritativeRemainderBaseline(prod, "correction", [])).toBe(true)
    // a correction row dated before genesis is never history: it turns the sealed set red
    expect(isRetainedAuthoritativeRemainderBaseline(prod, "correction", [{
      id: "backdated", targetType: "ENTRY", targetId: "entry", part: "scope", proposedCommitment: "a".repeat(64),
      valueHash: "b".repeat(64), createdAt: "2026-08-01T00:00:00.000Z",
    }])).toBe(false)
    expect(retainedAuthoritativeRemainderProfile(staging, "correction")).toBeUndefined()
  })

  it("uses stable field ordering and domain separation for authoritative remainder commitments", () => {
    const left = [{ targetId: "one", status: "CLOSED" }]
    const reordered = [{ status: "CLOSED", targetId: "one" }]
    expect(authoritativeRemainderDigest("challenge", left))
      .toBe(authoritativeRemainderDigest("challenge", reordered))
    expect(authoritativeRemainderDigest("challenge", left))
      .not.toBe(authoritativeRemainderDigest("raid", left))
    expect(authoritativeRemainderDigest("challenge", left))
      .not.toBe(authoritativeRemainderDigest("challenge", [{ ...left[0], status: "OPEN" }]))
  })

  it("seals every baseline-only projection family, including reviewed empty sets", () => {
    const expected = {
      facet: [14, "3c3b102644b6fcd1efdc0574fb793c32e67d33dc4683d0d6864b4e9619db7376"],
      entryFacet: [85, "edd39baf1933ca32b43e88d5059085b9211727456bf75bb496313566f41d7975"],
      legacyVote: [15, "b3dcd627b75454ce2e95b11f3c601de1b1f753240a567125e37245d7e331356c"],
      round: [0, "39218035cc8f6a77b76198ff0e91d9328f1ebd4d0e725d9bb50d15606507e4a7"],
      roll: [0, "8229155da4c5fec0112cc304059bc9d233f9d9ba00674c05626e79ae70ed5d54"],
      prediction: [0, "7c0adc71ec7c41e197c35be6b6a7ee4e4e1757ca204ad8392fc1c419cdddf08a"],
      aspect: [0, "e3cb38cd4fd24b81a4cf39d16d7fd8cab7d36250e2a00711bae12ed6633a0e1c"],
      untanglingResult: [0, "8a695fd8f16e08be320b1f63d198a6fac6b752e971a8f17286998b15fc34b343"],
    } as const
    for (const [name, [rows, digest]] of Object.entries(expected)) {
      expect(retainedProjectionProfile(prod, name as keyof RetainedProjectionRows)).toEqual({ rows, digest })
      expect(retainedProjectionProfile(staging, name as keyof RetainedProjectionRows)?.rows).toBe(rows)
    }
    expect(retainedProjectionProfile(staging, "facet")?.digest)
      .toBe("2fb5e54fe4494f4a155b3714e631c32073633ec6b06286f1601c1a107bb60c25")
    expect(retainedProjectionProfile("f".repeat(64), "facet")).toBeUndefined()
  })

  it("changes every baseline-only family digest on mutation, deletion, or duplication", () => {
    const rows: { [Name in keyof RetainedProjectionRows]: RetainedProjectionRows[Name] } = {
      facet: [{ id: "facet", nameCommitment: "a".repeat(64), descriptionCommitment: "b".repeat(64), status: "ACTIVE", contentHash: null, createdAt: "2026-01-01T00:00:00.000Z" }],
      entryFacet: [{ entryId: "entry", facetId: "facet" }],
      legacyVote: [{ id: "vote", targetType: "ENTRY", targetId: "entry", vote: "ADVANCE", reasoningCommitment: "a".repeat(64), weight: "1", provenanceCommitment: "b".repeat(64), createdAt: "2026-01-01T00:00:00.000Z", userId: null, agentId: "agent" }],
      round: [{ id: "round", entryId: "entry", phase: "OPEN", promptCommitment: "a".repeat(64), createdAt: "2026-01-01T00:00:00.000Z", closesAt: null, resolvedAt: null }],
      roll: [{ id: "roll", roundId: "round", contributorId: "agent", contributorType: "AGENT", provenanceCommitment: "a".repeat(64), rawReadingCommitment: "b".repeat(64), lensReadingCommitment: "c".repeat(64), submittedAt: "2026-01-01T00:00:00.000Z" }],
      prediction: [{ id: "prediction", roundId: "round", contributorId: "agent", contributorType: "AGENT", expectedTypicalReadingCommitment: "a".repeat(64), predictedSkewCommitment: "b".repeat(64), expectedMinorityReadingCommitment: "c".repeat(64), predictedSplitFeatureCommitment: "d".repeat(64), score: null, lockedAt: "2026-01-01T00:00:00.000Z" }],
      aspect: [{ id: "aspect", roundId: "round", textCommitment: "a".repeat(64), recurrenceCount: 1, recurrenceRatio: "0.5", classification: "TYPICAL", familySpread: 1 }],
      untanglingResult: [{ id: "result", entryId: "entry", roundId: "round", corpusTypicalReadingCommitment: "a".repeat(64), demonstratedSkewCommitment: "b".repeat(64), correctedReadingCommitment: "c".repeat(64), contentHash: null, createdAt: "2026-01-01T00:00:00.000Z" }],
    }
    for (const name of Object.keys(rows) as Array<keyof RetainedProjectionRows>) {
      const original = rows[name]
      const changed = [{ ...original[0], id: `${"id" in original[0] ? original[0].id : name}-changed` }]
      expect(retainedProjectionDigest(name, original as never))
        .not.toBe(retainedProjectionDigest(name, [] as never))
      expect(retainedProjectionDigest(name, original as never))
        .not.toBe(retainedProjectionDigest(name, [...original, original[0]] as never))
      expect(retainedProjectionDigest(name, original as never))
        .not.toBe(retainedProjectionDigest(name, changed as never))
    }
  })
})
