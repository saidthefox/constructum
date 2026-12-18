import type { Prisma } from "@prisma/client"
import type { AnyEventEnvelope, CoreState } from "../core/types"
import { replayMixedRecord } from "../verifier/mixed-record"

export interface HouseCredentialProjection {
  credentialHash: string
  houseId: string
  source: string | null
  status: "ACTIVE" | "REVOKED"
  createdAt: Date
  revokedAt: Date | null
}

/** JSON-safe, exact public projection tuple used by parity instruments. `credentialHash` is the
 * one-way record commitment, never the raw credential accepted by an authentication door. */
export interface CanonicalHouseCredentialProjection {
  credentialHash: string
  houseId: string
  source: string | null
  status: "ACTIVE" | "REVOKED"
  createdAt: string
  revokedAt: string | null
}

export interface HouseCredentialReconciliationPlan {
  create: HouseCredentialProjection[]
  verified: string[]
  conflicts: { credentialHash: string; fields: string[] }[]
  unexpected: string[]
}

const text = (payload: Record<string, unknown>, key: string): string | null =>
  typeof payload[key] === "string" && (payload[key] as string).length > 0
    ? payload[key] as string
    : null

const sameTime = (a: Date | null, b: Date | null): boolean =>
  a === null ? b === null : b !== null && a.getTime() === b.getTime()

const sortedClaims = (claims: ReadonlyMap<string, HouseCredentialProjection>): HouseCredentialProjection[] =>
  [...claims.values()].sort((a, b) => a.credentialHash.localeCompare(b.credentialHash))

export function canonicalHouseCredentialProjection(
  claims: readonly HouseCredentialProjection[],
): CanonicalHouseCredentialProjection[] {
  return [...claims]
    .sort((a, b) => a.credentialHash.localeCompare(b.credentialHash))
    .map(claim => ({
      credentialHash: claim.credentialHash,
      houseId: claim.houseId,
      source: claim.source,
      status: claim.status,
      createdAt: claim.createdAt.toISOString(),
      revokedAt: claim.revokedAt?.toISOString() ?? null,
    }))
}

/** Refuse a companion lifecycle ledger which does not cover the permanent folded claim set
 * exactly. The richer source/timestamp fields are checked by row parity; this assertion prevents
 * a callback omission from making that comparison self-consistently incomplete. */
export function assertHouseCredentialProjectionMatchesFold(
  claims: readonly HouseCredentialProjection[],
  state: CoreState,
): void {
  const byHash = new Map<string, HouseCredentialProjection>()
  for (const claim of claims) {
    if (byHash.has(claim.credentialHash)) {
      throw new Error(`credential projection repeats ${claim.credentialHash.slice(0, 12)}`)
    }
    byHash.set(claim.credentialHash, claim)
  }
  for (const [credentialHash, houseId] of Object.entries(state.credentialToHouse)) {
    const claim = byHash.get(credentialHash)
    if (!claim || claim.houseId !== houseId) {
      throw new Error(`credential plan omits folded claim ${credentialHash.slice(0, 12)}`)
    }
    const revoked = state.revokedCredentials[credentialHash] !== undefined
    if ((claim.status === "REVOKED") !== revoked) {
      throw new Error(`credential plan lifecycle disagrees for ${credentialHash.slice(0, 12)}`)
    }
  }
  if (byHash.size !== Object.keys(state.credentialToHouse).length) {
    throw new Error("credential plan contains a claim absent from folded truth")
  }
}

/** The snapshot has the permanent claim map but not its original ceremony metadata. The genesis
 * event is therefore the explicit seam: snapshot claims use source=null and genesis.ts for both
 * claim and already-revoked lifecycle timestamps. No raw HouseAlias nullifier is consulted. */
export function genesisHouseCredentialClaims(snapshot: CoreState): Map<string, HouseCredentialProjection> {
  const createdAt = new Date(snapshot.ts)
  if (!Number.isFinite(createdAt.getTime()) || createdAt.toISOString() !== snapshot.ts) {
    throw new Error("snapshot timestamp is not canonical")
  }
  const claims = new Map<string, HouseCredentialProjection>()
  for (const [credentialHash, houseId] of Object.entries(snapshot.credentialToHouse).sort(([a], [b]) => a.localeCompare(b))) {
    const revoked = snapshot.revokedCredentials[credentialHash] !== undefined
    claims.set(credentialHash, {
      credentialHash,
      houseId,
      source: null,
      status: revoked ? "REVOKED" : "ACTIVE",
      createdAt,
      revokedAt: revoked ? createdAt : null,
    })
  }
  return claims
}

/** Apply only credential-directory facts. Admission and lifecycle legality remain exclusively in
 * the retained core replay that calls this companion; this function transcribes already-proved
 * facts so schema upgrades can rebuild the new authoritative table without touching other rows. */
export function applyHouseCredentialFact(
  claims: Map<string, HouseCredentialProjection>,
  event: AnyEventEnvelope,
): void {
  const payload = event.payload
  if (event.kind === "HOUSE_FOUNDED") {
    const credentialHash = text(payload, "credentialHash")
    const houseId = text(payload, "houseId")
    const kind = text(payload, "credentialKind")
    if (!credentialHash || !houseId || !kind) throw new Error(`HOUSE_FOUNDED at seq ${event.seq} has incomplete credential evidence`)
    if (claims.has(credentialHash)) throw new Error(`HOUSE_FOUNDED at seq ${event.seq} repeats credential ${credentialHash.slice(0, 12)}`)
    claims.set(credentialHash, {
      credentialHash, houseId, source: `found:${kind}`, status: "ACTIVE",
      createdAt: new Date(event.ts), revokedAt: null,
    })
  } else if (event.kind === "HOUSE_ALIAS_ADDED") {
    const credentialHash = text(payload, "credentialHash")
    const houseId = text(payload, "houseId")
    const source = text(payload, "source")
    if (!credentialHash || !houseId) throw new Error(`HOUSE_ALIAS_ADDED at seq ${event.seq} has incomplete credential evidence`)
    const prior = claims.get(credentialHash)
    if (!prior) {
      claims.set(credentialHash, {
        credentialHash, houseId, source, status: "ACTIVE",
        createdAt: new Date(event.ts), revokedAt: null,
      })
    } else {
      if (prior.houseId !== houseId) throw new Error(`credential ${credentialHash.slice(0, 12)} names two houses`)
      if (prior.status === "ACTIVE") {
        if (source && prior.source !== source) {
          throw new Error(`active credential ${credentialHash.slice(0, 12)} changes its recorded source`)
        }
      } else {
        claims.set(credentialHash, {
          ...prior,
          source: source ?? prior.source,
          status: "ACTIVE",
          revokedAt: null,
        })
      }
    }
  } else if (event.kind === "ALIAS_REVOKED") {
    const credentialHash = text(payload, "credentialHash")
    if (!credentialHash) throw new Error(`ALIAS_REVOKED at seq ${event.seq} has no credentialHash`)
    const prior = claims.get(credentialHash)
    if (!prior) throw new Error(`ALIAS_REVOKED at seq ${event.seq} has no prior public claim`)
    if (prior.status === "REVOKED") throw new Error(`ALIAS_REVOKED at seq ${event.seq} repeats a closed credential`)
    claims.set(credentialHash, {
      ...prior,
      status: "REVOKED",
      revokedAt: new Date(event.ts),
    })
  }
}

export async function deriveVerifiedHouseCredentialClaims(
  events: readonly AnyEventEnvelope[],
  snapshot: CoreState,
  options: { maxSeq?: number; rulesetRoot?: string } = {},
): Promise<{ claims: HouseCredentialProjection[]; rulesets: string[]; events: number }> {
  let claims = new Map<string, HouseCredentialProjection>()
  const replay = await replayMixedRecord(events, {
    snapshot,
    maxSeq: options.maxSeq,
    ...(options.rulesetRoot ? { rulesetRoot: options.rulesetRoot } : {}),
    onGenesis: state => { claims = genesisHouseCredentialClaims(state) },
    onFact: ({ event }) => { applyHouseCredentialFact(claims, event) },
  })
  const result = sortedClaims(claims)
  assertHouseCredentialProjectionMatchesFold(result, replay.state)
  return { claims: result, rulesets: replay.verdict.rulesets, events: replay.events.length }
}

export function planHouseCredentialReconciliation(
  expected: readonly HouseCredentialProjection[],
  stored: readonly HouseCredentialProjection[],
): HouseCredentialReconciliationPlan {
  const byHash = new Map(stored.map(row => [row.credentialHash, row]))
  const plan: HouseCredentialReconciliationPlan = { create: [], verified: [], conflicts: [], unexpected: [] }
  for (const claim of [...expected].sort((a, b) => a.credentialHash.localeCompare(b.credentialHash))) {
    const row = byHash.get(claim.credentialHash)
    if (!row) {
      plan.create.push(claim)
      continue
    }
    byHash.delete(claim.credentialHash)
    const fields: string[] = []
    if (row.houseId !== claim.houseId) fields.push("houseId")
    if (row.source !== claim.source) fields.push("source")
    if (row.status !== claim.status) fields.push("status")
    if (!sameTime(row.createdAt, claim.createdAt)) fields.push("createdAt")
    if (!sameTime(row.revokedAt, claim.revokedAt)) fields.push("revokedAt")
    if (fields.length) plan.conflicts.push({ credentialHash: claim.credentialHash, fields })
    else plan.verified.push(claim.credentialHash)
  }
  plan.unexpected = [...byHash.keys()].sort()
  return plan
}

/** Add only absent, fully derived rows. Conflicts and unexpected rows are evidence and always
 * fail closed; this function never repaints or deletes them. The caller should supply a Prisma
 * transaction so validation and creation are atomic. */
export async function reconcileHouseCredentialProjection(
  prisma: Prisma.TransactionClient,
  expected: readonly HouseCredentialProjection[],
): Promise<HouseCredentialReconciliationPlan> {
  const stored = await prisma.houseCredential.findMany({ orderBy: { credentialHash: "asc" } })
  const plan = planHouseCredentialReconciliation(expected, stored as HouseCredentialProjection[])
  if (plan.conflicts.length || plan.unexpected.length) {
    throw new Error(`house credential projection disagrees with the record: ${JSON.stringify({
      conflicts: plan.conflicts,
      unexpected: plan.unexpected,
    })}`)
  }
  for (const claim of plan.create) await prisma.houseCredential.create({ data: claim })
  return plan
}
