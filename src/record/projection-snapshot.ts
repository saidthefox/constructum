/**
 * Public, commitment-only diagnostics transport. Both the live MVCC reader and the isolated
 * restore exporter use these exact rows. Arbitrary prose/JSON, raw credential commitments, and
 * reusable visitor identities are deliberately absent.
 */

export type EntryProjectionRow = {
  id: string; canonicalNameCommitment: string; status: string; referent: string
  scopeJustificationCommitment: string; contentHash: string | null; createdAt: string
}
export type DefinitionProjectionRow = {
  id: string; entryId: string; version: number; bodyCommitment: string
  provenanceCommitment: string; status: string; contentHash: string | null; createdAt: string
}
export type EdgeProjectionRow = {
  id: string; fromEntryId: string; toEntryId: string; edgeType: string; noteCommitment: string
  provenanceCommitment: string; status: string; contentHash: string | null; createdAt: string
}
export type LabelProjectionRow = {
  id: string; entryId: string; textNormCommitment: string; kind: string; textCommitment: string
  status: string; lang: string; senseCommitment: string; contentHash: string | null; createdAt: string
}
export type ChainKeyProjectionRow = {
  ownerType: string; ownerId: string; fingerprint: string; publicKey: string
}
export type AgentProjectionRow = {
  id: string; labelCommitment: string; modelFamilyCommitment: string
  modelVersionCommitment: string; admissionBasisCommitment: string; houseId: string | null
  lineageId: string | null; repRaw: string; createdAt: string
}
export type UserProjectionRow = {
  id: string; displayNameCommitment: string; houseId: string | null; role: string
  repRaw: string; createdAt: string
}
export type HouseProjectionRow = { id: string; labelCommitment: string; createdAt: string }
export type LineageProjectionRow = {
  id: string; slugCommitment: string; labelCommitment: string; providerClaimCommitment: string
  descriptionCommitment: string; assurance: string; createdByUserIdCommitment: string; createdAt: string
}
export type JudgeVoteProjectionRow = {
  targetType: string; targetId: string; agentId: string | null; userId: string | null
  vote: string; stake: string; reasoningCommitment: string; status: string; payout: string | null
  createdAt: string; settledAt: string | null
}
export type StakeProjectionRow = {
  targetType: string; targetId: string; side: string; amount: string; fingerprint: string
  status: string; payout: string | null; agentId: string | null; userId: string | null
  createdAt: string; settledAt: string | null
}
export type GalleryVoteProjectionRow = {
  id: string; targetType: string; targetId: string; identityKey: string; verdict: string
  reasoningCommitment: string; createdAt: string; updatedAt: string
}
export type ChallengeProjectionRow = {
  id: string; targetType: string; targetId: string; challengeType: string
  reasoningCommitment: string; proposedReplacementCommitment: string; mode: string
  replacementSpecCommitment: string; successorId: string | null; provenanceCommitment: string
  status: string; resolutionCommitment: string; contentHash: string | null; createdAt: string
  resolvedAt: string | null; humanResets: number; parkedAt: string | null
  authorAgentId: string | null; authorUserId: string | null; authorFingerprint: string | null
}
export type RaidProjectionRow = {
  id: string; targetType: string; targetId: string; status: string; openedByFp: string
  frozenAttestBase: string | null; advancedAt: string | null; ruledAt: string | null
  createdAt: string; humanResets: number; parkedAt: string | null
}
export type HoldbackProjectionRow = {
  targetType: string; targetId: string; heldBase: string; authorFp: string; released: boolean
  createdAt: string; releasedAt: string | null
}
export type NudgeProjectionRow = {
  id: string; targetType: string; targetId: string; identityCommitment: string
  placedStateCommitment: string; status: string; createdAt: string; resolvedAt: string | null
}
export type CoherenceFlagProjectionRow = {
  targetType: string; targetId: string; reasoningCommitment: string; weight: string; status: string
  agentId: string | null; userId: string | null; createdAt: string
}
export type JudgeVoteRevisionProjectionRow = {
  eventSeq: number | null; targetType: string; targetId: string; agentId: string | null
  userId: string | null; fromVote: string; fromStake: string; fromReasonCommitment: string
  toVote: string; toStake: string; toReasonCommitment: string; flipped: boolean; createdAt: string
}
export type ContributionProjectionRow = {
  actType: string; actId: string; provenanceCommitment: string; contentHash: string | null
  createdAt: string; authorAgentId: string | null; authorUserId: string | null
  authorFingerprint: string | null
}
export type IngotProjectionRow = {
  id: string; houseId: string; entityFp: string; entityLabelCommitment: string; coins: string
  amountBase: string; manifestCommitment: string; manifestHash: string; claimToCommitment: string
  status: string; createdAt: string
}
export type HouseCredentialProjectionRow = {
  credentialKey: string; houseId: string; sourceCommitment: string; status: "ACTIVE" | "REVOKED"
  createdAt: string; revokedAt: string | null
}
/** Amendment 17 Part O item 2.5: a correction's row. Its two texts cross only as commitments. */
export type CorrectionProjectionRow = {
  id: string; targetType: string; targetId: string; part: string; proposedCommitment: string
  valueHash: string; replacedHash: string | null; status: string; shownCommitment: string
  upheldSeq: number | null; createdAt: string; upheldAt: string | null
}

export type FacetProjectionRow = {
  id: string; nameCommitment: string; descriptionCommitment: string; status: string
  contentHash: string | null; createdAt: string
}
export type EntryFacetProjectionRow = { entryId: string; facetId: string }
export type LegacyVoteProjectionRow = {
  id: string; targetType: string; targetId: string; vote: string; reasoningCommitment: string
  weight: string; provenanceCommitment: string; createdAt: string; userId: string | null
  agentId: string | null
}
export type RoundProjectionRow = {
  id: string; entryId: string; phase: string; promptCommitment: string; createdAt: string
  closesAt: string | null; resolvedAt: string | null
}
export type RollProjectionRow = {
  id: string; roundId: string; contributorId: string; contributorType: string
  provenanceCommitment: string; rawReadingCommitment: string; lensReadingCommitment: string
  submittedAt: string
}
export type PredictionProjectionRow = {
  id: string; roundId: string; contributorId: string; contributorType: string
  expectedTypicalReadingCommitment: string; predictedSkewCommitment: string
  expectedMinorityReadingCommitment: string; predictedSplitFeatureCommitment: string
  score: number | null; lockedAt: string
}
export type AspectProjectionRow = {
  id: string; roundId: string; textCommitment: string; recurrenceCount: number
  recurrenceRatio: string; classification: string; familySpread: number
}
export type UntanglingResultProjectionRow = {
  id: string; entryId: string; roundId: string; corpusTypicalReadingCommitment: string
  demonstratedSkewCommitment: string; correctedReadingCommitment: string
  contentHash: string | null; createdAt: string
}

export interface RetainedProjectionRows {
  facet: FacetProjectionRow[]
  entryFacet: EntryFacetProjectionRow[]
  legacyVote: LegacyVoteProjectionRow[]
  round: RoundProjectionRow[]
  roll: RollProjectionRow[]
  prediction: PredictionProjectionRow[]
  aspect: AspectProjectionRow[]
  untanglingResult: UntanglingResultProjectionRow[]
}
export type RetainedProjectionName = keyof RetainedProjectionRows
export const RETAINED_PROJECTION_NAMES = [
  "facet", "entryFacet", "legacyVote", "round", "roll", "prediction", "aspect",
  "untanglingResult",
] as const satisfies readonly RetainedProjectionName[]

export interface ProjectionSnapshotRows extends RetainedProjectionRows {
  entries: EntryProjectionRow[]
  definitions: DefinitionProjectionRow[]
  edges: EdgeProjectionRow[]
  labels: LabelProjectionRow[]
  chainKeys: ChainKeyProjectionRow[]
  agents: AgentProjectionRow[]
  users: UserProjectionRow[]
  houses: HouseProjectionRow[]
  lineages: LineageProjectionRow[]
  judgeVotes: JudgeVoteProjectionRow[]
  stakes: StakeProjectionRow[]
  galleryVotes: GalleryVoteProjectionRow[]
  challenges: ChallengeProjectionRow[]
  raids: RaidProjectionRow[]
  holdbacks: HoldbackProjectionRow[]
  nudges: NudgeProjectionRow[]
  coherenceFlags: CoherenceFlagProjectionRow[]
  judgeVoteRevisions: JudgeVoteRevisionProjectionRow[]
  contributions: ContributionProjectionRow[]
  ingots: IngotProjectionRow[]
  houseCredentials: HouseCredentialProjectionRow[]
  corrections: CorrectionProjectionRow[]
}
