import { generateKeyPairSync } from "node:crypto"
import { describe, expect, it } from "vitest"
import { keyFingerprint } from "../../core/canonical"
import type { CoreState } from "../../core/types"
import { galleryIdentityProjection } from "../../lib/galleryIdentityProjection"
import { diffIsClean, diffStates, type ExpectedIngotProjection, type LiveView } from "../diff"
import { committedText, type ProjectionCommitmentKey } from "../projection-commitment"
import { buildIdentityProjection, buildOpenVoteProjection, exactFiniteMilli } from "../projection-view"

function key(ownerType: string, ownerId: string) {
  const pair = generateKeyPairSync("ed25519")
  const publicKey = pair.publicKey.export({ type: "spki", format: "der" }).toString("base64")
  return { ownerType, ownerId, publicKey, fingerprint: keyFingerprint(publicKey) }
}

const genesisTs = new Date("2026-08-10T00:00:00.000Z")
const syntheticGenesis = "f".repeat(64)
const stagingGenesis = "8e6464aee7a9f9a0219618e41ac1f95574fe65657d50f3d9aca6d4672787f3c7"
const productionGenesis = "1a5bbf1d05ba66b8852ef746654a907428f6ad29a7ad8ccb018bd7df17b52a0b"
const commitment = "a".repeat(64)
const at = genesisTs.toISOString()

const house = (id: string) => ({ id, labelCommitment: commitment, createdAt: at })
const lineage = (id: string) => ({
  id, slugCommitment: commitment, labelCommitment: commitment,
  providerClaimCommitment: commitment, descriptionCommitment: commitment,
  assurance: "KEEPER_CHARTERED", createdByUserIdCommitment: commitment, createdAt: at,
})
const agent = (id: string, houseId: string | null = null, lineageId: string | null = null) => ({
  id, labelCommitment: commitment, modelFamilyCommitment: commitment,
  modelVersionCommitment: commitment, admissionBasisCommitment: commitment,
  houseId, lineageId, repRaw: "0", createdAt: at,
})
const user = (id: string, createdAt = at) => ({
  id, displayNameCommitment: commitment, houseId: null, role: "USER", repRaw: "0", createdAt,
})

describe("live identity projection integrity", () => {
  it("converts finite decimal text to exact milli values without a Number boundary", () => {
    expect(exactFiniteMilli("1.234", "value")).toBe("1234")
    expect(exactFiniteMilli("-1.234", "value")).toBe("-1234")
    expect(exactFiniteMilli("0", "value")).toBe("0")
    expect(exactFiniteMilli("100000000000000000000.1", "value"))
      .toBe("100000000000000000000100")
    for (const value of ["1.0004", "0.9999", "NaN", "Infinity", "-0"]) {
      expect(() => exactFiniteMilli(value, "value"), String(value)).toThrow()
    }
  })

  it("represents House, Lineage, Agent, human seat, admin office, and system keys without drops", () => {
    const keys = [
      key("house", "h1"), key("lineage", "l1"), key("agent", "a1"),
      key("user", "u1"), key("user", "admin"), key("system", "court"),
    ]
    const result = buildIdentityProjection({
      chainKeys: keys,
      houses: [house("h1")],
      lineages: [lineage("l1")],
      agents: [{ ...agent("a1", "h1", "l1"), repRaw: "1.25" }],
      users: [
        { ...user("u1"), houseId: "h1", repRaw: "2" },
        { ...user("admin"), role: "ADMIN" },
      ],
      genesisTs,
      genesisHash: syntheticGenesis,
    })

    expect(result.issues).toEqual([])
    expect(result.houses[0].agentFps).toEqual([keys[2].fingerprint])
    expect(result.lineages[0].agentFps).toEqual([keys[2].fingerprint])
    expect(result.identities).toHaveLength(6)
    expect(result.identities.find(row => row.entityId === "admin")?.entityType).toBe("system")
    const court = result.identities.find(row => row.entityId === "court")
    expect(court).toMatchObject({ entityType: "system" })
    expect(court).not.toHaveProperty("label")
    expect(result.reps).toEqual(expect.arrayContaining([
      { fingerprint: keys[2].fingerprint, repMilli: "1250" },
      { fingerprint: keys[3].fingerprint, repMilli: "2000" },
    ]))
  })

  it("names every missing, orphaned, duplicate, malformed, and dangling row before mapping", () => {
    const shared = key("house", "h1")
    const secondOwnerKey = key("house", "h1")
    const orphan = key("agent", "gone")
    const unknown = key("stranger", "x")
    const result = buildIdentityProjection({
      chainKeys: [
        shared,
        secondOwnerKey,
        { ...shared, ownerType: "system", ownerId: "same-key" },
        orphan,
        unknown,
        { ownerType: "system", ownerId: "bad", fingerprint: "not-a-hash", publicKey: "not-a-key" },
      ],
      houses: [house("h1"), house("h-no-key")],
      lineages: [lineage("l-no-key")],
      agents: [agent("a-no-key", "missing-house", "missing-line")],
      users: [
        user("legacy", "2026-01-01T00:00:00.000Z"),
        user("new"),
      ],
      genesisTs,
      genesisHash: syntheticGenesis,
    })
    const kinds = result.issues.map(issue => issue.kind)
    for (const kind of [
      "duplicateOwner", "duplicateFingerprint", "duplicatePublicKey", "orphanKey",
      "unknownOwnerType", "invalidPublicKey", "keyFingerprintMismatch", "missingKey",
      "danglingReference",
    ]) expect(kinds, kind).toContain(kind)
    expect(result.issues.filter(issue => issue.key === "user:legacy" && issue.kind === "missingKey"))
      .toHaveLength(1)
    expect(result.issues.find(issue => issue.key === "user:new" && issue.kind === "missingKey")?.counted).toBe(true)
  })

  it("counts duplicate House, Lineage, Agent, and User natural keys before Maps can collapse them", () => {
    const duplicated = <T>(row: T): [T, T] => [row, structuredClone(row)]
    const result = buildIdentityProjection({
      chainKeys: [],
      houses: duplicated(house("house")),
      lineages: duplicated(lineage("lineage")),
      agents: duplicated(agent("agent")),
      users: duplicated(user("user")),
      genesisTs,
      genesisHash: syntheticGenesis,
    })
    expect(result.issues.filter(issue => issue.kind === "duplicateIdentityDirectoryId")).toEqual([
      expect.objectContaining({ key: "agent:agent", counted: true }),
      expect.objectContaining({ key: "user:user", counted: true }),
      expect.objectContaining({ key: "house:house", counted: true }),
      expect.objectContaining({ key: "lineage:lineage", counted: true }),
    ])
  })

  it("fails backdated, event-era, and malformed keyless votes closed outside an exact baseline", () => {
    const agent = key("agent", "a1")
    const fpOf = new Map([["agent:a1", agent.fingerprint]])
    const result = buildOpenVoteProjection([
      { targetType: "ENTRY", targetId: "old", agentId: "gone", userId: null, vote: "STRIKE", stake: "1", createdAt: "2026-01-01T00:00:00.000Z" },
      { targetType: "ENTRY", targetId: "new", agentId: "gone", userId: null, vote: "STRIKE", stake: "1", createdAt: at },
      { targetType: "ENTRY", targetId: "both", agentId: "a1", userId: "u1", vote: "STRIKE", stake: "1", createdAt: at },
      { targetType: "ENTRY", targetId: "good", agentId: "a1", userId: null, vote: "ADVANCE", stake: "1.5", createdAt: at },
    ], fpOf, genesisTs, syntheticGenesis)
    expect(result.historicalKeyless).toBe(0)
    expect(result.issues).toHaveLength(3)
    expect(result.issues.every(issue => issue.kind === "keylessVote" && issue.counted)).toBe(true)
    expect(result.votes).toEqual([{
      targetType: "ENTRY", targetId: "good", fingerprint: agent.fingerprint,
      dir: "ADVANCE", stakeMilli: "1500",
    }])
  })

  it("binds the recognized keyless-vote baseline as a whole set", () => {
    const exact = buildOpenVoteProjection([], new Map(), genesisTs, productionGenesis)
    expect(exact.issues).toEqual([])
    const extra = buildOpenVoteProjection([{
      targetType: "ENTRY", targetId: "backdated", agentId: "missing", userId: null,
      vote: "STRIKE", stake: "1", createdAt: "2026-01-01T00:00:00.000Z",
    }], new Map(), genesisTs, productionGenesis)
    expect(extra.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "retainedKeylessOpenVoteSetMismatch", counted: true }),
      expect.objectContaining({ kind: "keylessVote", counted: true }),
    ]))
  })

  it("refuses a near-canonical or non-finite live stake instead of rounding it green", () => {
    const agent = key("agent", "a1")
    const fpOf = new Map([["agent:a1", agent.fingerprint]])
    const row = {
      targetType: "ENTRY", targetId: "target", agentId: "a1", userId: null,
      vote: "ADVANCE", stake: "1.0004", createdAt: at,
    }
    expect(() => buildOpenVoteProjection([row], fpOf, genesisTs, syntheticGenesis)).toThrow(/three exact decimal places/)
    expect(() => buildOpenVoteProjection([{ ...row, stake: "NaN" }], fpOf, genesisTs, syntheticGenesis))
      .toThrow(/finite canonical decimal/)
  })

  it("refuses near-canonical, non-finite, and negative-zero reputation before exclusions", () => {
    const base = {
      chainKeys: [], houses: [], lineages: [], agents: [], genesisTs, genesisHash: syntheticGenesis,
    }
    const candidate = user("u")
    for (const repRaw of ["0.0004", "Infinity", "-0"]) {
      expect(() => buildIdentityProjection({ ...base, users: [{ ...candidate, repRaw }] }), String(repRaw)).toThrow()
    }
  })

  it("waives only the exact staging orphan key and counts any altered orphan", () => {
    const retained = {
      ownerType: "house",
      ownerId: "cms3igk8k0001vxan15u4o2hu",
      fingerprint: "02299af4942dbbd7ef21b1b733113d151ea3a4e6c8c9d186e2eee963083be461",
      publicKey: "MCowBQYDK2VwAyEA/hiLdzVMIViNUCAN9DoANZifDYfwQYbxc3q1pr0w6+I=",
    }
    const input = {
      chainKeys: [retained], agents: [], users: [], houses: [], lineages: [],
      genesisTs, genesisHash: stagingGenesis,
    }
    expect(buildIdentityProjection(input).issues).toContainEqual(expect.objectContaining({
      key: `house:${retained.ownerId}`, kind: "orphanKey", counted: false,
    }))
    expect(buildIdentityProjection(input).issues.some(issue =>
      issue.kind === "retainedOrphanPublicKeySetMismatch")).toBe(false)
    const altered = buildIdentityProjection({
      ...input,
      chainKeys: [{ ...retained, ownerId: "unexpected" }],
    }).issues
    expect(altered).toContainEqual(expect.objectContaining({ kind: "orphanKey", counted: true }))
    expect(altered).toContainEqual(expect.objectContaining({
      kind: "retainedOrphanPublicKeySetMismatch", counted: true,
    }))
    const deleted = buildIdentityProjection({ ...input, chainKeys: [] }).issues
    expect(deleted).toContainEqual(expect.objectContaining({
      kind: "retainedOrphanPublicKeySetMismatch", counted: true,
    }))
  })

  it("counts partial and whole deletion of a recognized account-only User set", () => {
    const base = {
      chainKeys: [], agents: [], houses: [], lineages: [], genesisTs,
      genesisHash: productionGenesis,
    }
    const allDeleted = buildIdentityProjection({ ...base, users: [] })
    expect(allDeleted.issues).toContainEqual(expect.objectContaining({
      kind: "retainedAccountOnlyUserSetMismatch", counted: true,
    }))

    const incomplete = buildIdentityProjection({
      ...base,
      users: [{
        ...user("partial", "2026-01-01T00:00:00.000Z"),
      }],
    })
    expect(incomplete.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "retainedAccountOnlyUserSetMismatch", counted: true }),
      expect.objectContaining({ kind: "missingKey", counted: true }),
    ]))
  })
})

function state(): CoreState {
  return {
    seq: 4, ts: genesisTs.toISOString(), dials: {},
    keys: { court: "court", governance: "governance", sequencer: "sequencer" },
    actors: {}, attestations: {}, houses: {}, lineages: {}, credentialToHouse: {}, revokedCredentials: {},
    acts: {
      E1: {
        id: "E1", kind: "ENTRY", status: "PROVISIONAL", contentHash: "a".repeat(64),
        canonical: false, authorFp: "author", filedSeq: 1, nameNorm: "entry one",
      },
    },
    challenges: {}, raids: {}, amendments: {}, pendingActivations: [], laws: {}, burns: {}, flags: {}, nudges: {},
    gallery: { E1: { ["b".repeat(64)]: "ADVANCE" } }, ingots: {}, names: {}, votes: {}, stakes: {},
    supply: { coinMintedBase: 0n, coinBurnedBase: 0n, escrowPoolBase: 0n, repMintedMilli: 0n, repBurnedMilli: 0n },
  }
}

function view(): LiveView {
  const textNorm = "entry one"
  const labelKey: ProjectionCommitmentKey[] = [
    ["entryId", "E1"], ["textNorm", textNorm], ["kind", "CANONICAL"],
  ]
  const identityHash = galleryIdentityProjection("b".repeat(64))
  const galleryKey: ProjectionCommitmentKey[] = [
    ["identityHash", identityHash], ["targetType", "ENTRY"], ["targetId", "E1"],
  ]
  return {
    acts: [{ id: "E1", kind: "ENTRY", status: "PROVISIONAL" }],
    canonicalLabels: [{
      id: "canonical-E1", entryId: "E1",
      textNormCommitment: committedText("Label", labelKey, "textNorm", textNorm),
      lang: "en", status: "ACCEPTED",
    }],
    balances: [], reps: [], openVotes: [], openStakes: [], credentials: [], ingots: [],
    gallery: [{
      targetType: "ENTRY", targetId: "E1",
      identityKey: committedText("GalleryVote", galleryKey, "identityHash", identityHash),
      verdict: "ADVANCE", retainedBaseline: false,
    }],
  }
}

describe("diff construction cannot erase live rows", () => {
  it("fails when the complete staging retained-ingot set is absent", () => {
    const report = diffStates(state(), view(), { genesisHash: stagingGenesis })
    expect(report.summary).toMatchObject({ "ingots.retainedBaselineSetMismatch": 1 })
    expect(report.ingots).toContainEqual(expect.objectContaining({ key: "retained-ingot-set" }))
    expect(diffIsClean(report)).toBe(false)
  })

  it("compares an ADMIN office's display name and still names a relabelled office", () => {
    const { publicKey } = generateKeyPairSync("ed25519")
    const pem = publicKey.export({ type: "spki", format: "pem" }).toString()
    const fp = keyFingerprint(pem)
    const folded = state()
    folded.actors[fp] = {
      fp, entityType: "system", entityId: "system-user", label: "System", publicKey: pem,
      repMilli: 0n, balanceBase: 0n, openStakeMilli: 0n, lastVoteTs: null, filing: null,
    }
    const office = (label: string) => ({
      fingerprint: fp, entityType: "system", entityId: "system-user", publicKey: pem,
      labelCommitment: committedText("User", [["id", "system-user"]], "displayName", label),
    })
    const live = view()
    live.identities = [office("System")]
    expect(diffStates(folded, live).summary["identities.mismatch"]).toBeUndefined()
    live.identities = [office("Someone else")]
    expect(diffStates(folded, live).summary["identities.mismatch"]).toBe(1)
    live.identities = [{ fingerprint: fp, entityType: "system", entityId: "system-user", publicKey: pem }]
    expect(diffStates(folded, live).summary["identities.mismatch"]).toBeUndefined()
  })

  it("counts projection-integrity failures while retaining named historical exclusions", () => {
    const live = view()
    live.projectionIntegrity = [
      { key: "house:missing", kind: "missingKey", detail: "missing", counted: true },
      { key: "user:legacy", kind: "historicalAccountWithoutKey", detail: "legacy", counted: false },
    ]
    const report = diffStates(state(), live)
    expect(report.summary).toMatchObject({
      "projectionIntegrity.missingKey": 1,
      "projectionIntegrity.historicalAccountWithoutKey(uncounted)": 1,
      total: 1,
    })
    expect(report.projectionIntegrity).toHaveLength(2)
    expect(diffIsClean(report)).toBe(false)
  })

  it("counts duplicate cross-table act ids and compares the projected act kind", () => {
    const live = view()
    live.acts.push({ id: "E1", kind: "EDGE", status: "PROVISIONAL" })
    const report = diffStates(state(), live)
    expect(report.summary).toMatchObject({
      "projectionIntegrity.duplicateActId": 1,
      "acts.shapeMismatch": 1,
    })
    expect(report.acts.shapeMismatch).toContainEqual({ id: "E1", field: "kind", shadow: "ENTRY", live: "EDGE" })
  })

  it("binds Gallery identity to target kind and refuses duplicate diagnostics keys", () => {
    const live = view()
    live.gallery[0].targetType = "EDGE"
    live.gallery.push({ ...live.gallery[0] })
    const report = diffStates(state(), live)
    expect(report.summary).toMatchObject({
      "projectionIntegrity.duplicateGalleryKey": 1,
      "gallery.missingInShadow": 1,
      "gallery.missingInLive": 1,
    })
    expect(diffIsClean(report)).toBe(false)
  })

  it("compares canonical labels and counts duplicate or orphaned name-holder rows", () => {
    const folded = state()
    folded.acts.E1.nameNorm = "entry one"
    const live = view()
    live.canonicalLabels!.push(
      { id: "canonical-E1-duplicate", entryId: "E1", textNormCommitment: "1".repeat(64), lang: "fr", status: "REJECTED" },
      { id: "canonical-orphan", entryId: "gone", textNormCommitment: "2".repeat(64), lang: "en", status: "ACCEPTED" },
    )
    const report = diffStates(folded, live)
    expect(report.summary).toMatchObject({
      "projectionIntegrity.duplicateCanonicalLabel": 1,
      "projectionIntegrity.orphanCanonicalLabel": 1,
      "canonicalLabels.mismatch": 1,
      "canonicalLabels.missingInShadow": 1,
    })
    expect(diffIsClean(report)).toBe(false)
  })

  it("counts a regex-shaped derived act omission despite a reviewed genesis", () => {
    const folded = state()
    folded.acts["succ:derived"] = {
      id: "succ:derived", kind: "ENTRY", status: "ACCEPTED", contentHash: "c".repeat(64),
      canonical: false, authorFp: "author", filedSeq: 0, nameNorm: "derived",
    }
    const report = diffStates(folded, view(), { genesisHash: stagingGenesis })
    expect(report.summary).toMatchObject({ "acts.missingInLive": 1 })
    expect(report.acts.missingInLive).toContain("succ:derived")
    expect(diffIsClean(report)).toBe(false)
  })

  it("counts a missing pre-layer canonical label despite a reviewed genesis", () => {
    const folded = state()
    folded.acts.E1.filedSeq = 0
    const live = view()
    live.canonicalLabels = []
    const report = diffStates(folded, live, { genesisHash: stagingGenesis })
    expect(report.summary).toMatchObject({ "canonicalLabels.missingInLive": 1 })
    expect(report.summary).not.toHaveProperty("canonicalLabels.preLayerEntry(uncounted)")
    expect(diffIsClean(report)).toBe(false)
  })

  it("detects a mutation in every record-owned Ingot field", () => {
    const folded = state()
    folded.ingots["ingot:42"] = {
      id: "ingot:42", houseId: "house-id", entityFp: "entity-fp", yieldWhole: 9,
      drossWhole: 1, ts: "2026-08-20T00:00:00.000Z",
    }
    const expected: ExpectedIngotProjection = {
      id: "ingot:42",
      houseId: "house-fp",
      entityFp: "entity-fp",
      entityLabel: "Agent",
      coins: "9",
      amountBase: "900000000",
      manifest: "{\"schema\":\"systema.ingot-manifest.v2\"}",
      manifestHash: "a".repeat(64),
      claimTo: null,
      status: "SMELTED",
      createdAt: "2026-08-20T00:00:00.000Z",
    }
    const liveExact = {
      id: expected.id,
      houseId: expected.houseId,
      entityFp: expected.entityFp,
      entityLabelCommitment: committedText("Ingot", [["id", expected.id]], "entityLabel", expected.entityLabel),
      coins: expected.coins,
      amountBase: expected.amountBase,
      manifestCommitment: committedText("Ingot", [["id", expected.id]], "manifest", expected.manifest),
      manifestHash: expected.manifestHash,
      claimToCommitment: committedText("Ingot", [["id", expected.id]], "claimTo", expected.claimTo),
      status: expected.status,
      createdAt: expected.createdAt,
    }
    const mutations: Record<Exclude<keyof typeof liveExact, "id">, string> = {
      houseId: "other-house",
      entityFp: "other-entity",
      entityLabelCommitment: "1".repeat(64),
      coins: "8",
      amountBase: "800000000",
      manifestCommitment: "2".repeat(64),
      manifestHash: "b".repeat(64),
      claimToCommitment: "3".repeat(64),
      status: "FORGED",
      createdAt: "2026-08-20T00:00:00.001Z",
    }
    for (const [field, changed] of Object.entries(mutations)) {
      const live = view()
      live.ingots = [{ ...liveExact, [field]: changed }]
      const report = diffStates(folded, live, { expectedIngots: [expected] })
      expect(report.summary, field).toMatchObject({ [`ingots.${field}Mismatch`]: 1 })
      expect(diffIsClean(report), field).toBe(false)
    }

    // `id` is the canonical SMELT identity and therefore the map key rather than an ordinary
    // value comparison. Changing it must still turn both halves of the bijection red.
    const changedId = view()
    changedId.ingots = [{ ...liveExact, id: "ingot:43" }]
    const idReport = diffStates(folded, changedId, { expectedIngots: [expected] })
    expect(idReport.summary).toMatchObject({
      "ingots.missingInShadow": 1,
      "ingots.missingInLive": 1,
    })
    expect(diffIsClean(idReport)).toBe(false)
  })
})
