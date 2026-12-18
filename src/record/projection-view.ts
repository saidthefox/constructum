import { createPublicKey } from "node:crypto"
import { keyFingerprint } from "../core/canonical"
import type { ProjectionIntegrityIssue } from "./diff"
import { canonicalDecimalString } from "./projection-commitment"
import type {
  AgentProjectionRow,
  ChainKeyProjectionRow,
  HouseProjectionRow,
  LineageProjectionRow,
  UserProjectionRow,
} from "./projection-snapshot"
export type {
  AgentProjectionRow,
  ChainKeyProjectionRow,
  HouseProjectionRow,
  LineageProjectionRow,
  UserProjectionRow,
} from "./projection-snapshot"
import {
  hasRetainedAccountOnlyUsersBaselineProfile,
  hasRetainedKeylessOpenVotesBaselineProfile,
  hasRetainedOrphanPublicKeysBaselineProfile,
  isRetainedAccountOnlyUsersBaseline,
  isRetainedKeylessOpenVotesBaseline,
  isRetainedOrphanPublicKeysBaseline,
} from "./retained-projection-baselines"

export interface IdentityProjection {
  fpOf: Map<string, string>
  houses: { id: string; labelCommitment: string; keyFp: string; agentFps: string[] }[]
  lineages: {
    id: string
    slugCommitment: string
    labelCommitment: string
    providerClaimCommitment: string
    descriptionCommitment: string
    assurance: string
    createdByUserIdCommitment: string
    keyFp: string
    agentFps: string[]
  }[]
  identities: {
    fingerprint: string
    entityType: string
    entityId: string
    labelCommitment?: string
    publicKey: string
    houseId?: string
  }[]
  reps: { fingerprint: string; repMilli: string }[]
  issues: ProjectionIntegrityIssue[]
}

export type OpenVoteProjectionRow = {
  targetType: string
  targetId: string
  agentId: string | null
  userId: string | null
  vote: string
  stake: string
  createdAt: string
}

const rowInstant = (value: string, label: string): Date => {
  const parsed = new Date(value)
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== value) {
    throw new Error(`${label} must be a canonical UTC millisecond instant`)
  }
  return parsed
}

/** Convert PostgreSQL's textual Float projection directly into integer milli units. No Number is
 * involved, so values beyond 2^53 cannot round onto a nearby canonical balance. */
export function exactFiniteMilli(value: string, label: string): string {
  const canonical = canonicalDecimalString(value, label)
  const match = /^(-?)(0|[1-9][0-9]*)(?:\.([0-9]{1,3}))?$/.exec(canonical)
  if (!match) throw new Error(`${label} must have at most three exact decimal places`)
  const magnitude = BigInt(match[2]) * 1000n + BigInt((match[3] ?? "").padEnd(3, "0") || "0")
  const milli = match[1] ? -magnitude : magnitude
  return milli.toString()
}

export function buildOpenVoteProjection(
  rows: OpenVoteProjectionRow[],
  fpOf: Map<string, string>,
  genesisTs: Date,
  genesisHash: string,
): {
  votes: { targetType: string; targetId: string; fingerprint: string; dir: string; stakeMilli: string }[]
  historicalKeyless: number
  issues: ProjectionIntegrityIssue[]
} {
  let historicalKeyless = 0
  const issues: ProjectionIntegrityIssue[] = []
  const stakeMilli = rows.map((row, index) =>
    exactFiniteMilli(row.stake, `open judgment ${index} stake`))
  const candidateRows = rows.filter(row => {
    const owner = row.agentId && !row.userId
      ? `agent:${row.agentId}`
      : row.userId && !row.agentId
        ? `user:${row.userId}`
        : null
    return !fpOf.get(owner ?? "") && rowInstant(row.createdAt, "open judgment createdAt") < genesisTs
  })
  const retainedCandidates = isRetainedKeylessOpenVotesBaseline(genesisHash, candidateRows.map(row => ({
    targetType: row.targetType,
    targetId: row.targetId,
    agentId: row.agentId,
    userId: row.userId,
    vote: row.vote,
      stake: canonicalDecimalString(row.stake, "retained keyless vote stake"),
    createdAt: row.createdAt,
  })))
  if (hasRetainedKeylessOpenVotesBaselineProfile(genesisHash) && !retainedCandidates) {
    issues.push({
      key: "retained-keyless-open-vote-set",
      kind: "retainedKeylessOpenVoteSetMismatch",
      detail: `recognized genesis requires an exact retained keyless-vote set; observed ${candidateRows.length} candidate rows`,
      counted: true,
    })
  }
  const votes = rows.flatMap((row, index) => {
    const owner = row.agentId && !row.userId
      ? `agent:${row.agentId}`
      : row.userId && !row.agentId
        ? `user:${row.userId}`
        : null
    const fingerprint = owner ? fpOf.get(owner) : undefined
    if (fingerprint) {
      return [{
        targetType: row.targetType,
        targetId: row.targetId,
        fingerprint,
        dir: row.vote,
        stakeMilli: stakeMilli[index],
      }]
    }
    if (rowInstant(row.createdAt, "open judgment createdAt") < genesisTs && retainedCandidates) {
      historicalKeyless++
    } else {
      issues.push({
        key: `${row.targetType}:${row.targetId}:${owner ?? "invalid-voter"}`,
        kind: "keylessVote",
        detail: owner
          ? "event-era open judgment names a voter without a public chain key"
          : "open judgment must name exactly one Agent or User voter",
        counted: true,
      })
    }
    return []
  })
  return { votes, historicalKeyless, issues }
}

const supportedOwners = new Set(["house", "lineage", "agent", "user", "system"])

function validEd25519Spki(publicKey: string): boolean {
  try {
    const key = createPublicKey({ key: Buffer.from(publicKey, "base64"), format: "der", type: "spki" })
    return key.asymmetricKeyType === "ed25519"
  } catch {
    return false
  }
}

/**
 * Convert the public identity projection into the shape compared with a fold. Every row which
 * cannot be represented becomes an issue before any Map can overwrite or any flatMap can drop it.
 */
export function buildIdentityProjection(input: {
  chainKeys: ChainKeyProjectionRow[]
  agents: AgentProjectionRow[]
  users: UserProjectionRow[]
  houses: HouseProjectionRow[]
  lineages: LineageProjectionRow[]
  genesisTs: Date
  genesisHash: string
}): IdentityProjection {
  const issues: ProjectionIntegrityIssue[] = []
  const add = (issue: Omit<ProjectionIntegrityIssue, "counted">, counted = true) => {
    issues.push({ ...issue, counted })
  }
  const indexDirectory = <T extends { id: string }>(rows: readonly T[], type: string): Map<string, T> => {
    const indexed = new Map<string, T>()
    for (const row of rows) {
      if (indexed.has(row.id)) {
        add({
          key: `${type}:${row.id}`,
          kind: "duplicateIdentityDirectoryId",
          detail: `more than one ${type} projection row has this natural key`,
        })
      } else {
        indexed.set(row.id, row)
      }
    }
    return indexed
  }
  const agents = indexDirectory(input.agents, "agent")
  const users = indexDirectory(input.users, "user")
  const houses = indexDirectory(input.houses, "house")
  const lineages = indexDirectory(input.lineages, "lineage")
  const repMilli = new Map<string, string>([
    ...input.agents.map(row => [`agent:${row.id}`, exactFiniteMilli(row.repRaw, `agent ${row.id} reputation`)] as const),
    ...input.users.map(row => [`user:${row.id}`, exactFiniteMilli(row.repRaw, `user ${row.id} reputation`)] as const),
  ])

  // Sort first so even a corrupt table produces deterministic evidence.
  const keys = [...input.chainKeys].sort((a, b) =>
    `${a.ownerType}\0${a.ownerId}\0${a.fingerprint}\0${a.publicKey}`
      .localeCompare(`${b.ownerType}\0${b.ownerId}\0${b.fingerprint}\0${b.publicKey}`))
  const fpOf = new Map<string, string>()
  const ambiguousOwners = new Set<string>()
  const ownerSeen = new Set<string>()
  const fingerprintSeen = new Map<string, string>()
  const publicKeySeen = new Map<string, string>()
  const identities: IdentityProjection["identities"] = []

  const hasBackingRow = (key: ChainKeyProjectionRow): boolean =>
    key.ownerType === "house" ? houses.has(key.ownerId)
      : key.ownerType === "lineage" ? lineages.has(key.ownerId)
        : key.ownerType === "agent" ? agents.has(key.ownerId)
          : key.ownerType === "user" ? users.has(key.ownerId)
            : key.ownerType === "system"
  const orphanCandidates = keys.filter(key =>
    supportedOwners.has(key.ownerType) && !hasBackingRow(key))
  const retainedOrphans = isRetainedOrphanPublicKeysBaseline(
    input.genesisHash,
    orphanCandidates.map(key => ({
      ownerType: key.ownerType,
      ownerId: key.ownerId,
      fingerprint: key.fingerprint,
      publicKey: key.publicKey,
    })),
  )
  if (hasRetainedOrphanPublicKeysBaselineProfile(input.genesisHash) && !retainedOrphans) {
    add({
      key: "retained-orphan-public-key-set",
      kind: "retainedOrphanPublicKeySetMismatch",
      detail: `recognized genesis requires an exact retained orphan-key set; observed ${orphanCandidates.length} candidate rows`,
    })
  }

  for (const key of keys) {
    const owner = `${key.ownerType}:${key.ownerId}`
    if (ownerSeen.has(owner)) {
      ambiguousOwners.add(owner)
      fpOf.delete(owner)
      add({ key: owner, kind: "duplicateOwner", detail: "more than one chain key row names this owner" })
    } else {
      ownerSeen.add(owner)
      fpOf.set(owner, key.fingerprint)
    }
    const priorFingerprint = fingerprintSeen.get(key.fingerprint)
    if (priorFingerprint !== undefined) {
      add({ key: key.fingerprint, kind: "duplicateFingerprint", detail: `shared by ${priorFingerprint} and ${owner}` })
    } else {
      fingerprintSeen.set(key.fingerprint, owner)
    }
    const priorPublicKey = publicKeySeen.get(key.publicKey)
    if (priorPublicKey !== undefined) {
      add({ key: owner, kind: "duplicatePublicKey", detail: `public key is also owned by ${priorPublicKey}` })
    } else {
      publicKeySeen.set(key.publicKey, owner)
    }
    if (!/^[0-9a-f]{64}$/.test(key.fingerprint)) {
      add({ key: owner, kind: "keyFingerprintMismatch", detail: "fingerprint is not a lowercase sha256 digest" })
    }
    if (!validEd25519Spki(key.publicKey)) {
      add({ key: owner, kind: "invalidPublicKey", detail: "public key is not a valid Ed25519 SPKI key" })
    }
    if (keyFingerprint(key.publicKey) !== key.fingerprint) {
      add({ key: owner, kind: "keyFingerprintMismatch", detail: "fingerprint does not bind the projected public key" })
    }
    if (!supportedOwners.has(key.ownerType)) {
      add({ key: owner, kind: "unknownOwnerType", detail: `unsupported chain-key owner type ${JSON.stringify(key.ownerType)}` })
      continue
    }

    let entityType = key.ownerType
    let labelCommitment: string | undefined
    let houseId: string | undefined
    let orphan = false
    if (key.ownerType === "house") {
      const row = houses.get(key.ownerId)
      orphan = !row
      labelCommitment = row?.labelCommitment
    } else if (key.ownerType === "lineage") {
      const row = lineages.get(key.ownerId)
      orphan = !row
      labelCommitment = row?.labelCommitment
    } else if (key.ownerType === "agent") {
      const row = agents.get(key.ownerId)
      orphan = !row
      labelCommitment = row?.labelCommitment
    } else if (key.ownerType === "user") {
      const row = users.get(key.ownerId)
      orphan = !row
      entityType = row?.role === "ADMIN" ? "system" : "user"
      labelCommitment = row?.displayNameCommitment
      houseId = row?.houseId ?? undefined
    }
    // System owners deliberately have no backing entity table. Every other type does.
    if (orphan) add({
      key: owner,
      kind: "orphanKey",
      detail: retainedOrphans
        ? "exact genesis-bound orphan public key has no retained backing row"
        : "chain key has no backing projection row",
    }, !retainedOrphans)
    identities.push({
      fingerprint: key.fingerprint,
      entityType,
      entityId: key.ownerId,
      ...(labelCommitment !== undefined ? { labelCommitment } : {}),
      publicKey: key.publicKey,
      ...(houseId ? { houseId } : {}),
    })
  }

  const accountOnlyCandidates = input.users.filter(row =>
    !fpOf.has(`user:${row.id}`) && !ambiguousOwners.has(`user:${row.id}`) &&
    rowInstant(row.createdAt, `user ${row.id} createdAt`) < input.genesisTs &&
    row.houseId === null && repMilli.get(`user:${row.id}`) === "0")
  const retainedAccountOnly = isRetainedAccountOnlyUsersBaseline(
    input.genesisHash,
    accountOnlyCandidates.map(row => ({
      id: row.id,
      displayNameCommitment: row.displayNameCommitment,
      role: row.role,
      createdAt: row.createdAt,
    })),
  )
  if (hasRetainedAccountOnlyUsersBaselineProfile(input.genesisHash) && !retainedAccountOnly) {
    add({
      key: "retained-account-only-user-set",
      kind: "retainedAccountOnlyUserSetMismatch",
      detail: `recognized genesis requires an exact retained account-only User set; observed ${accountOnlyCandidates.length} candidate rows`,
    })
  }

  const requireKey = (type: string, id: string) => {
    const owner = `${type}:${id}`
    if (!fpOf.has(owner) && !ambiguousOwners.has(owner)) {
      add({ key: owner, kind: "missingKey", detail: `${type} projection row has no public chain key` })
    }
  }
  for (const row of input.houses) requireKey("house", row.id)
  for (const row of input.lineages) requireKey("lineage", row.id)
  for (const row of input.agents) requireKey("agent", row.id)
  for (const row of input.users) {
    const owner = `user:${row.id}`
    if (fpOf.has(owner) || ambiguousOwners.has(owner)) continue
    const historicalAccountOnly = retainedAccountOnly &&
      rowInstant(row.createdAt, `user ${row.id} createdAt`) < input.genesisTs &&
      row.houseId === null && repMilli.get(owner) === "0"
    add({
      key: owner,
      kind: historicalAccountOnly ? "historicalAccountWithoutKey" : "missingKey",
      detail: historicalAccountOnly
        ? "pre-genesis account-only User has no constitutional signing identity"
        : "event-era or effectful User projection row has no public chain key",
    }, !historicalAccountOnly)
  }
  for (const row of input.agents) {
    if (row.houseId !== null && !houses.has(row.houseId)) {
      add({ key: `agent:${row.id}`, kind: "danglingReference", detail: `missing house ${row.houseId}` })
    }
    if (row.lineageId !== null && !lineages.has(row.lineageId)) {
      add({ key: `agent:${row.id}`, kind: "danglingReference", detail: `missing lineage ${row.lineageId}` })
    }
  }
  for (const row of input.users) if (row.houseId !== null && !houses.has(row.houseId)) {
    add({ key: `user:${row.id}`, kind: "danglingReference", detail: `missing house ${row.houseId}` })
  }

  const projectedHouses = input.houses.flatMap(row => {
    const keyFp = fpOf.get(`house:${row.id}`)
    return keyFp ? [{
      id: row.id,
      labelCommitment: row.labelCommitment,
      keyFp,
      agentFps: input.agents.filter(agent => agent.houseId === row.id)
        .flatMap(agent => fpOf.get(`agent:${agent.id}`) ?? []),
    }] : []
  })
  const projectedLineages = input.lineages.flatMap(row => {
    const keyFp = fpOf.get(`lineage:${row.id}`)
    return keyFp ? [{
      id: row.id,
      slugCommitment: row.slugCommitment,
      labelCommitment: row.labelCommitment,
      providerClaimCommitment: row.providerClaimCommitment,
      descriptionCommitment: row.descriptionCommitment,
      assurance: row.assurance,
      createdByUserIdCommitment: row.createdByUserIdCommitment,
      keyFp,
      agentFps: input.agents.filter(agent => agent.lineageId === row.id)
        .flatMap(agent => fpOf.get(`agent:${agent.id}`) ?? []),
    }] : []
  })
  const reps = [
    ...input.agents.map(row => ({ type: "agent", id: row.id })),
    ...input.users.map(row => ({ type: "user", id: row.id })),
  ].flatMap(row => {
    const fingerprint = fpOf.get(`${row.type}:${row.id}`)
    return fingerprint ? [{ fingerprint, repMilli: repMilli.get(`${row.type}:${row.id}`)! }] : []
  })

  return { fpOf, houses: projectedHouses, lineages: projectedLineages, identities, reps, issues }
}
