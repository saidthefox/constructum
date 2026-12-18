import { createHash } from "node:crypto"
import type { AuthoritativeProjectionName } from "./authoritative-projection"
import { canonicalProjectionJsonWire } from "./projection-commitment"
import type { RetainedProjectionName, RetainedProjectionRows } from "./projection-snapshot"

/**
 * Exact, reviewed rows which predate a record-backed projection surface. These are tied to one
 * genesis event and every public field; timestamps alone are never accepted as provenance.
 * No human identity, credential, private key, or reasoning text is carried here. Account-only
 * history is bound by a one-way digest of the exact safe diagnostics tuple instead.
 */

const STAGING_GENESIS = "8e6464aee7a9f9a0219618e41ac1f95574fe65657d50f3d9aca6d4672787f3c7"
const PRODUCTION_GENESIS = "1a5bbf1d05ba66b8852ef746654a907428f6ad29a7ad8ccb018bd7df17b52a0b"

type GalleryBaseline = {
  id: string
  targetType: string
  targetId: string
  verdict: string
  createdAt: string
}
export type IngotBaseline = {
  id: string
  houseId: string
  entityFp: string
  entityLabelCommitment: string
  coins: string
  amountBase: string
  manifestCommitment: string
  manifestHash: string
  claimToCommitment: string
  status: string
  createdAt: string
}
export type AccountOnlyUserBaseline = {
  id: string
  displayNameCommitment: string
  role: string
  createdAt: string
}
export type KeylessOpenVoteBaseline = {
  targetType: string
  targetId: string
  agentId: string | null
  userId: string | null
  vote: string
  stake: string
  createdAt: string
}
export type NoKeyActorBaseline = {
  fingerprint: string
  entityType: string
  entityId: string
  label: string
  houseId: string | null
}
export type OrphanPublicKeyBaseline = {
  ownerType: string
  ownerId: string
  fingerprint: string
  publicKey: string
}
export type MissingActProjectionBaseline = {
  id: string
  kind: string
  filedSeq: number
  contentHash: string
}
export type MissingPrelayerCanonicalLabelBaseline = {
  id: string
  nameNorm: string
  filedSeq: number
  contentHash: string
}
export type AuthoritativeRemainderName = AuthoritativeProjectionName

function rowsDigest<T>(domain: string, rows: readonly T[]): string {
  const canonicalRows = rows.map(row => canonicalProjectionJsonWire(row)).sort((left, right) =>
    Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8")))
  return createHash("sha256")
    .update(`${domain}\0${canonicalRows.map(row => `${Buffer.byteLength(row, "utf8")}:${row}`).join("")}`)
    .digest("hex")
}

const accountOnlyUsersDigestByGenesis: Record<string, string> = {
  [PRODUCTION_GENESIS]: "0253ac3c07ca7dc57abdebe82ae685b61973d63d5991c1a731eb35d356d7e3a9",
  [STAGING_GENESIS]: "a39e03dd48e6dbc8349daf7c85c60abb9c9ce977343f7d0221ec7a699b71b6d4",
}

// Both reviewed kingdoms currently have zero open votes whose voter has no canonical key. Binding
// the empty set matters: a newly inserted row cannot earn an exclusion merely by backdating it.
const keylessOpenVotesDigestByGenesis: Record<string, string> = {
  [PRODUCTION_GENESIS]: "75c80a4831c144038de7ccb13f7cd821aad9caed8c9e8fe4c66c88ee373b6fa4",
  [STAGING_GENESIS]: "75c80a4831c144038de7ccb13f7cd821aad9caed8c9e8fe4c66c88ee373b6fa4",
}

// Snapshot import intentionally retained eight actors which existed only in the archived coin
// chain plus the unattributed-import sentinel, without inventing signing keys for them. The set is
// identical in the two reviewed kingdoms. Binding every public identity field prevents the former
// `!publicKey` shape check from becoming a permanent exemption for a newly introduced actor.
const noKeyActorsDigestByGenesis: Record<string, string> = {
  [PRODUCTION_GENESIS]: "dfd4526d6c3718572f5b4648099ddc0eaaee2ae2d382c89526ebb73b12f96874",
  [STAGING_GENESIS]: "dfd4526d6c3718572f5b4648099ddc0eaaee2ae2d382c89526ebb73b12f96874",
}

// Production has no retained orphan public key. Staging has exactly one House key whose empty
// backing House row had already been removed at genesis. The empty production set is material:
// it ensures a later orphan cannot earn an exclusion simply by resembling the staging relic.
const orphanPublicKeysDigestByGenesis: Record<string, string> = {
  [PRODUCTION_GENESIS]: "f2f78a99f5583ee017e567b717dc81def3eeec68eaf6980766c6736007a49f2a",
  [STAGING_GENESIS]: "ad762e698b2e01b83b557777b1338eca7ff6c97f8705c7effe3af23b06f754e7",
}

// Both reviewed live cuts have complete SQL coverage for derived acts and genesis-layer
// canonical labels. Sealing the empty sets retires the old regex/shape waivers: a future absent
// row cannot inherit an exemption merely by looking historical.
const missingActProjectionsDigestByGenesis: Record<string, string> = {
  [PRODUCTION_GENESIS]: "948393b2cbac9bd851111518c501b5f6da7ccf83ee541dc0f25188c13042b2a9",
  [STAGING_GENESIS]: "948393b2cbac9bd851111518c501b5f6da7ccf83ee541dc0f25188c13042b2a9",
}
const missingPrelayerCanonicalLabelsDigestByGenesis: Record<string, string> = {
  [PRODUCTION_GENESIS]: "0003250e2baf819447ccc7b49466f3b9eccf220cb00ac098878ffa4b362fde06",
  [STAGING_GENESIS]: "0003250e2baf819447ccc7b49466f3b9eccf220cb00ac098878ffa4b362fde06",
}

// Whole-set evidence (digest domain v3) of every row that already existed at production genesis:
// its natural key plus the columns it keeps for life (AUTHORITATIVE_GENESIS_IMMUTABLE). Lifecycle
// columns are compared against the fold instead, so membership and bytes do not depend on the cut.
// Provenance, re-sealed 2026-09-14 on isolated rehearsal databases only:
// - systema_2026-08-17.sql.gz (SHA-256 e618daebd552ede4c8081ba03265685342aa42ecfa65fafec76af90e62b9a0e2),
//   the earliest retained dump after genesis, migrated to this schema and evaluated at its own
//   record cut (seq 214, the last fact before the dump) and at seq 0, yields these exact values for
//   every family except galleryVote; the two cuts agree with each other.
// - galleryVote: the five legacy rows carried a raw wallet address and the keeper key until the
//   2026-08-19/20 privacy pass hashed them (see 4cd99d2). Every other column is identical across
//   the daily dumps from 2026-08-19 through 2026-09-14, so the hashed identity is sealed.
// - The production projection at record head 11587 reproduces all eighteen values exactly.
// - correction, the nineteenth value (added 2026-10-16, Amendment 17 Part O item 2.5): the table
//   did not exist at genesis and a correction is filed only under Amendment 17, so its sealed set
//   is the digest of no rows, and it needs no rehearsal database.
// The retired staging kingdom has no v3 seal and therefore fails closed.
const authoritativeRemainderDigestByGenesis: Record<string, Readonly<Partial<Record<AuthoritativeRemainderName, string>>>> = {
  [PRODUCTION_GENESIS]: {
    entry: "636082ceabdb3a6a1eadcc90020498cecc6aa7287eb56e1c4218c043c3cbee50",
    definition: "ce59e9770ce79388cd80ef71ac6cbcf27c7a52351263dbb5b1d6e1430fc497fd",
    edge: "4c03095b24f6c837d77ca3aa3cfc72b709e566f00185c441a0af3812e3c3fd2f",
    label: "5b94b0cf057ef91ebc11061cb294219d6df1e21ade187437f28c0691d53cc45d",
    challenge: "8531ae17ab72ac6aeb7fee8f1a52f4c315e977b5421565b53b2985c7eb493d40",
    raid: "567b56db449a9dfb9afe57054c8df1eb07a92a59a10e47a6883bcedc8fc3c2c2",
    holdback: "c84b701af120d671f1162ad205229f0599ff70a386340f7f3976d85f505720c7",
    nudge: "6d41e1a998abd8d777fc56feed36274c6e9c90f2e67f16a095ee2df0902728f8",
    coherenceFlag: "9fe80fc72936c7d659768f993a896fb84acfec9e67d92f7c167d86657a849f6c",
    contribution: "beb1d0d4e3d2bd51d60af10ddcb4b4645842fbdb292dea183333fda546ea0f59",
    judgeVoteRevision: "c600779a3020b793b9bebae329c11a3d32a456a53992f05922929f2ae8159457",
    judgeVote: "94f0860437265fb46eba9dc73251b2042000e35a6ed54883f0d25f03cdbe47fb",
    stake: "10f3285b6bc0fa86a38f346e71a84c2cc78ee3d4dccd8bd2a84dba2905f43544",
    galleryVote: "513e5e61d5ff15a2ba2e574b00d4231728645daad4f7d70f5f48bf37997eeac0",
    house: "133dd1e8aa565961d5dff8fb2e52d9619bb5a5eb0411f86ecc021b0cbbb16ecc",
    lineage: "18ab34e6ab4e1cc3a6eb2ac13932bce57fa387f118c2a7d79e59483c5dad13b6",
    agent: "4aaa55a669d67efe320b1f5211121c4782e31f3149e880c457c09edb54ec8bea",
    user: "8521641d88f2f6b565938988cded4cbd14668baab1463fbef9114a467d3572c1",
    correction: "8b46ff1d12a32e08693d6e2c0425df2a828bea8e59f9f11bb4936a0b6f789f67",
  },
}
const authoritativeRemainderRowsByGenesis: Record<string, Readonly<Partial<Record<AuthoritativeRemainderName, number>>>> = {
  [PRODUCTION_GENESIS]: {
    entry: 3_052, definition: 3_150, edge: 10_029, label: 3_059, challenge: 107, raid: 9,
    holdback: 12_513, nudge: 3, coherenceFlag: 34, contribution: 19_443, judgeVoteRevision: 1_423,
    judgeVote: 59_816, stake: 1_714, galleryVote: 5, house: 1, lineage: 0, agent: 7, user: 5,
    correction: 0,
  },
}

const galleryByGenesis: Record<string, readonly GalleryBaseline[]> = {
  [PRODUCTION_GENESIS]: [
    { id: "cmsai6tal000017zll9ex9xbk", targetType: "LABEL", targetId: "cms90cq9p000912mj4xjrau27", verdict: "ADVANCE", createdAt: "2026-08-01T15:05:28.269Z" },
    { id: "cmsq5o05107qljlsstl1qgn00", targetType: "CHALLENGE", targetId: "cmsfqpenz007xqszgnbc55mgy", verdict: "STRIKE", createdAt: "2026-08-12T13:59:14.101Z" },
    { id: "cmsq5o3g107qojlssqvdusjb1", targetType: "CHALLENGE", targetId: "cmsg6x6kz01czqszglj3wgoaw", verdict: "ADVANCE", createdAt: "2026-08-12T13:59:18.386Z" },
    { id: "cmsq72plj000hqqqlzql9hcyy", targetType: "CHALLENGE", targetId: "cmsfqpenz007xqszgnbc55mgy", verdict: "STRIKE", createdAt: "2026-08-12T14:38:39.895Z" },
    { id: "cmsq72uvb000iqqqlh0x3d841", targetType: "CHALLENGE", targetId: "cmsg6x6kz01czqszglj3wgoaw", verdict: "ADVANCE", createdAt: "2026-08-12T14:38:46.727Z" },
  ],
}

const ingotDigestsByGenesis: Record<string, Readonly<Record<string, string>>> = {
  // Binding the empty production set is material: deleting every staging relic must not look like
  // the legitimate production shape, and a newly inserted production row must not be backdated
  // into an exemption.
  [PRODUCTION_GENESIS]: {},
  [STAGING_GENESIS]: [
    ["cmrwguog50000z7h2x7k8ko7m", "b0800d32cb0f5506d0335bc4e8f8883dc9d359761556e82ae8d41ea3aa686bbf"],
    ["cmrwh2vb50001z7h2gleqy5r0", "6d682e20fb6c2642e2653fe7dbd1420a91935e66f6cd9901abc61587f3430f14"],
    ["cmrwo5dnt0000sryokev945ut", "2bd5b3e528aa7ae787cb820a4f08fa2d54719e98ef7e43bbc2bf684c2e4d1e7b"],
    ["cmrwqc2n20000a850hyl2fvm7", "76b940130331aeecca5260f3b871dbe3d51331854b772718c3e555bec2650862"],
  ].reduce<Record<string, string>>((out, [id, digest]) => ({ ...out, [id]: digest }), {}),
}

const ingotRowDigest = (row: IngotBaseline): string => createHash("sha256")
  .update(`systema.retained-ingot-row.v1\0${canonicalProjectionJsonWire(row)}`)
  .digest("hex")

const ingotDigestSetDigest = (rows: readonly (readonly [string, string])[]): string =>
  createHash("sha256")
    .update(`systema.retained-ingot-set.v1\0${canonicalProjectionJsonWire([...rows].sort(([left], [right]) =>
      Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"))))}`)
    .digest("hex")

/** Safe evidence for the whole retained Ingot remainder. Hashing per-row commitments means this
 * never republishes a manifest while still binding exact count, identifiers, and every row byte. */
export function retainedIngotSetDigest(rows: readonly IngotBaseline[]): string {
  return ingotDigestSetDigest(rows.map(row => [row.id, ingotRowDigest(row)] as const))
}

export function retainedIngotBaselineProfile(
  genesisHash: string,
): { rows: number; digest: string } | undefined {
  const expected = ingotDigestsByGenesis[genesisHash]
  if (expected === undefined) return undefined
  const entries = Object.entries(expected)
  return { rows: entries.length, digest: ingotDigestSetDigest(entries) }
}

export function isRetainedGalleryBaseline(genesisHash: string, row: GalleryBaseline): boolean {
  return (galleryByGenesis[genesisHash] ?? []).some(expected =>
    expected.id === row.id && expected.targetType === row.targetType &&
    expected.targetId === row.targetId && expected.verdict === row.verdict &&
    expected.createdAt === row.createdAt)
}

export function isRetainedIngotBaseline(genesisHash: string, row: IngotBaseline): boolean {
  const expected = ingotDigestsByGenesis[genesisHash]?.[row.id]
  return expected !== undefined && ingotRowDigest(row) === expected
}

/** A retained set is accepted only in its entirety. Per-row predicates cannot detect deletion of
 * one relic—or deletion of all relics—because an absent row never reaches them. */
export function isRetainedIngotSetBaseline(
  genesisHash: string,
  rows: readonly IngotBaseline[],
): boolean {
  const expected = ingotDigestsByGenesis[genesisHash]
  if (expected === undefined || rows.length !== Object.keys(expected).length) return false
  const seen = new Set<string>()
  for (const row of rows) {
    if (seen.has(row.id) || expected[row.id] === undefined || ingotRowDigest(row) !== expected[row.id]) {
      return false
    }
    seen.add(row.id)
  }
  return true
}

export function isRetainedAccountOnlyUsersBaseline(
  genesisHash: string,
  rows: readonly AccountOnlyUserBaseline[],
): boolean {
  const expected = accountOnlyUsersDigestByGenesis[genesisHash]
  return expected !== undefined &&
    rowsDigest("systema.retained-account-only-users.v1", rows) === expected
}

export function hasRetainedAccountOnlyUsersBaselineProfile(genesisHash: string): boolean {
  return Object.prototype.hasOwnProperty.call(accountOnlyUsersDigestByGenesis, genesisHash)
}

export function isRetainedKeylessOpenVotesBaseline(
  genesisHash: string,
  rows: readonly KeylessOpenVoteBaseline[],
): boolean {
  const expected = keylessOpenVotesDigestByGenesis[genesisHash]
  return expected !== undefined &&
    rowsDigest("systema.retained-keyless-open-votes.v1", rows) === expected
}

export function hasRetainedKeylessOpenVotesBaselineProfile(genesisHash: string): boolean {
  return Object.prototype.hasOwnProperty.call(keylessOpenVotesDigestByGenesis, genesisHash)
}

export function isRetainedNoKeyActorsBaseline(
  genesisHash: string,
  rows: readonly NoKeyActorBaseline[],
): boolean {
  const expected = noKeyActorsDigestByGenesis[genesisHash]
  return expected !== undefined &&
    rowsDigest("systema.retained-no-key-actors.v1", rows) === expected
}

export function isRetainedOrphanPublicKeysBaseline(
  genesisHash: string,
  rows: readonly OrphanPublicKeyBaseline[],
): boolean {
  const expected = orphanPublicKeysDigestByGenesis[genesisHash]
  return expected !== undefined &&
    rowsDigest("systema.retained-orphan-public-keys.v1", rows) === expected
}

export function hasRetainedOrphanPublicKeysBaselineProfile(genesisHash: string): boolean {
  return Object.prototype.hasOwnProperty.call(orphanPublicKeysDigestByGenesis, genesisHash)
}

export function isRetainedMissingActProjectionsBaseline(
  genesisHash: string,
  rows: readonly MissingActProjectionBaseline[],
): boolean {
  const expected = missingActProjectionsDigestByGenesis[genesisHash]
  return expected !== undefined &&
    rowsDigest("systema.retained-missing-act-projections.v1", rows) === expected
}

export function isRetainedMissingPrelayerCanonicalLabelsBaseline(
  genesisHash: string,
  rows: readonly MissingPrelayerCanonicalLabelBaseline[],
): boolean {
  const expected = missingPrelayerCanonicalLabelsDigestByGenesis[genesisHash]
  return expected !== undefined &&
    rowsDigest("systema.retained-missing-prelayer-canonical-labels.v1", rows) === expected
}

export function authoritativeRemainderDigest(
  name: AuthoritativeRemainderName,
  rows: readonly Record<string, unknown>[],
): string {
  return rowsDigest(`systema.retained-authoritative-${name}.v3`, rows)
}

const retainedProjectionDigestByGenesis: Record<
  string,
  Readonly<Partial<Record<RetainedProjectionName, { rows: number; digest: string }>>>
> = {
  [PRODUCTION_GENESIS]: {
    facet: { rows: 14, digest: "3c3b102644b6fcd1efdc0574fb793c32e67d33dc4683d0d6864b4e9619db7376" },
    entryFacet: { rows: 85, digest: "edd39baf1933ca32b43e88d5059085b9211727456bf75bb496313566f41d7975" },
    legacyVote: { rows: 15, digest: "b3dcd627b75454ce2e95b11f3c601de1b1f753240a567125e37245d7e331356c" },
    round: { rows: 0, digest: "39218035cc8f6a77b76198ff0e91d9328f1ebd4d0e725d9bb50d15606507e4a7" },
    roll: { rows: 0, digest: "8229155da4c5fec0112cc304059bc9d233f9d9ba00674c05626e79ae70ed5d54" },
    prediction: { rows: 0, digest: "7c0adc71ec7c41e197c35be6b6a7ee4e4e1757ca204ad8392fc1c419cdddf08a" },
    aspect: { rows: 0, digest: "e3cb38cd4fd24b81a4cf39d16d7fd8cab7d36250e2a00711bae12ed6633a0e1c" },
    untanglingResult: { rows: 0, digest: "8a695fd8f16e08be320b1f63d198a6fac6b752e971a8f17286998b15fc34b343" },
  },
  [STAGING_GENESIS]: {
    facet: { rows: 14, digest: "2fb5e54fe4494f4a155b3714e631c32073633ec6b06286f1601c1a107bb60c25" },
    entryFacet: { rows: 85, digest: "edd39baf1933ca32b43e88d5059085b9211727456bf75bb496313566f41d7975" },
    legacyVote: { rows: 15, digest: "b3dcd627b75454ce2e95b11f3c601de1b1f753240a567125e37245d7e331356c" },
    round: { rows: 0, digest: "39218035cc8f6a77b76198ff0e91d9328f1ebd4d0e725d9bb50d15606507e4a7" },
    roll: { rows: 0, digest: "8229155da4c5fec0112cc304059bc9d233f9d9ba00674c05626e79ae70ed5d54" },
    prediction: { rows: 0, digest: "7c0adc71ec7c41e197c35be6b6a7ee4e4e1757ca204ad8392fc1c419cdddf08a" },
    aspect: { rows: 0, digest: "e3cb38cd4fd24b81a4cf39d16d7fd8cab7d36250e2a00711bae12ed6633a0e1c" },
    untanglingResult: { rows: 0, digest: "8a695fd8f16e08be320b1f63d198a6fac6b752e971a8f17286998b15fc34b343" },
  },
}

export function retainedProjectionDigest<Name extends RetainedProjectionName>(
  name: Name,
  rows: readonly RetainedProjectionRows[Name][number][],
): string {
  return rowsDigest(`systema.retained-baseline-${name}.v1`, rows)
}

export function retainedProjectionProfile(
  genesisHash: string,
  name: RetainedProjectionName,
): { rows: number; digest: string } | undefined {
  return retainedProjectionDigestByGenesis[genesisHash]?.[name]
}

export function isRetainedProjectionBaseline<Name extends RetainedProjectionName>(
  genesisHash: string,
  name: Name,
  rows: readonly RetainedProjectionRows[Name][number][],
): boolean {
  const profile = retainedProjectionProfile(genesisHash, name)
  return profile !== undefined && profile.rows === rows.length &&
    profile.digest === retainedProjectionDigest(name, rows)
}

export function isRetainedAuthoritativeRemainderBaseline(
  genesisHash: string,
  name: AuthoritativeRemainderName,
  rows: readonly Record<string, unknown>[],
): boolean {
  const expected = authoritativeRemainderDigestByGenesis[genesisHash]?.[name]
  const expectedRows = authoritativeRemainderRowsByGenesis[genesisHash]?.[name]
  return expected !== undefined && expectedRows === rows.length &&
    authoritativeRemainderDigest(name, rows) === expected
}

export function retainedAuthoritativeRemainderProfile(
  genesisHash: string,
  name: AuthoritativeRemainderName,
): { rows: number; digest: string } | undefined {
  const digest = authoritativeRemainderDigestByGenesis[genesisHash]?.[name]
  const rows = authoritativeRemainderRowsByGenesis[genesisHash]?.[name]
  return digest === undefined || rows === undefined ? undefined : { rows, digest }
}
