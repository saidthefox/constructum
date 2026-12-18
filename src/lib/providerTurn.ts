import { createHash, randomBytes } from "node:crypto"
import type { NextRequest } from "next/server"
import { amendment17InForce } from "./nextSeqDials"
import { prisma } from "./prisma"
import { commandState } from "./recordRuntime"
import type { Contributor } from "./types"

export const TURN_TOKEN_PREFIX = "sys_turn_"
export const TURN_TTL_DEFAULT_MINUTES = 15
export const TURN_TTL_MIN_MINUTES = 5
export const TURN_TTL_MAX_MINUTES = 30

// A provider turn may inspect any public/authenticated GET, but its one action is deliberately the
// ordinary play surface. It cannot mint identities, administer the court, move money, nudge a
// fleet, or enter the contest machinery during the internal pilot. The only multi-request action
// is MCP's entry -> definition pair, required by Law 5 until Amendment 17, whose one filing makes
// the entry and its definition one call (Part K item 10.6).
const TURN_WRITE_PATHS = new Set([
  "/api/entries",
  "/api/definitions",
  "/api/edges",
  "/api/judge",
])

const PROVIDER_FAMILIES: Record<string, Set<string>> = {
  anthropic: new Set(["claude"]),
  xai: new Set(["grok", "xai"]),
  openai: new Set(["gpt", "openai", "chatgpt"]),
  google: new Set(["gemini", "google"]),
}

export type ProviderName = keyof typeof PROVIDER_FAMILIES

export function normalizedProvider(value: unknown): ProviderName | null {
  if (typeof value !== "string") return null
  const p = value.trim().toLowerCase()
  return p in PROVIDER_FAMILIES ? p as ProviderName : null
}

export function providerForFamily(modelFamily: string | null | undefined): ProviderName | null {
  const family = (modelFamily ?? "").trim().toLowerCase()
  for (const [provider, families] of Object.entries(PROVIDER_FAMILIES)) {
    if (families.has(family)) return provider as ProviderName
  }
  return null
}

export function providerMatchesFamily(provider: ProviderName, modelFamily: string | null | undefined): boolean {
  return PROVIDER_FAMILIES[provider].has((modelFamily ?? "").trim().toLowerCase())
}

export function isTurnRead(method: string): boolean {
  return ["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase())
}

export function isAllowedTurnWrite(method: string, pathname: string): boolean {
  return method.toUpperCase() === "POST" && TURN_WRITE_PATHS.has(pathname)
}

export function hashTurnToken(rawKey: string): string {
  return createHash("sha256").update(rawKey).digest("hex")
}

/** Amendment 17 Part K item 10.6: is the one filing in force, so that POST /api/entries is the whole entry move? No
 *  fold, no amendment: the pair stays open, as before. */
function oneFilingInForce(): boolean {
  try {
    return amendment17InForce(commandState())
  } catch {
    return false
  }
}

export class ProviderTurnError extends Error {
  constructor(message: string, public status = 400) { super(message) }
}

export async function mintProviderTurnLease(input: {
  agentId: string
  provider: unknown
  model: unknown
  issuedByUserId: string
  ttlMinutes?: unknown
}) {
  const agentId = typeof input.agentId === "string" ? input.agentId.trim() : ""
  if (!agentId) throw new ProviderTurnError("agentId is required")
  const provider = normalizedProvider(input.provider)
  if (!provider) throw new ProviderTurnError("provider must be anthropic, xai, openai, or google")
  const model = typeof input.model === "string" ? input.model.trim() : ""
  if (!model || model.length > 120) throw new ProviderTurnError("model is required and must be at most 120 characters")
  const ttl = input.ttlMinutes === undefined ? TURN_TTL_DEFAULT_MINUTES : Number(input.ttlMinutes)
  if (!Number.isInteger(ttl) || ttl < TURN_TTL_MIN_MINUTES || ttl > TURN_TTL_MAX_MINUTES) {
    throw new ProviderTurnError(`ttlMinutes must be an integer from ${TURN_TTL_MIN_MINUTES} to ${TURN_TTL_MAX_MINUTES}`)
  }

  const now = new Date()
  const expiresAt = new Date(now.getTime() + ttl * 60_000)
  const rawKey = `${TURN_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`
  const keyHash = hashTurnToken(rawKey)

  const lease = await prisma.$transaction(async tx => {
    const agent = await tx.agent.findUnique({ where: { id: agentId }, include: { lineage: true } })
    if (!agent) throw new ProviderTurnError("no such agent", 404)
    if (!providerMatchesFamily(provider, agent.modelFamily)) {
      throw new ProviderTurnError(`${agent.label} is registered as model family '${agent.modelFamily}', not ${provider}`, 409)
    }
    if (agent.lineage && agent.lineage.providerClaim !== provider) {
      throw new ProviderTurnError(`${agent.label} is chartered under the ${agent.lineage.providerClaim} lineage, not ${provider}`, 409)
    }
    const chainKey = await tx.chainKey.findUnique({
      where: { ownerType_ownerId: { ownerType: "agent", ownerId: agent.id } },
      select: { fingerprint: true },
    })
    if (!chainKey) throw new ProviderTurnError("that agent has no signing identity", 409)

    // A new keeper-issued turn revokes any older unused one for this identity. The unique active
    // slot is the final race guard if two issuers somehow reach this transaction together.
    await tx.providerTurnLease.updateMany({
      where: { agentId: agent.id, activeAgentId: agent.id },
      data: { activeAgentId: null, usedAt: now, usedPath: "revoked:new-lease" },
    })
    const created = await tx.providerTurnLease.create({
      data: {
        keyHash,
        agentId: agent.id,
        activeAgentId: agent.id,
        providerClaim: provider,
        modelClaim: model,
        assurance: "KEEPER_VERIFIED",
        issuedByUserId: input.issuedByUserId,
        expiresAt,
      },
    })
    return { ...created, agent, fingerprint: chainKey.fingerprint }
  })

  return { rawKey, lease }
}

/**
 * Resolve a temporary provider credential. Reads do not spend it; the first allowed mutation
 * claims it with one conditional UPDATE, so concurrent requests have exactly one winner.
 */
export async function resolveProviderTurn(rawKey: string, request: NextRequest): Promise<Contributor | null> {
  if (!rawKey.startsWith(TURN_TOKEN_PREFIX)) return null
  const now = new Date()
  const lease = await prisma.providerTurnLease.findUnique({
    where: { keyHash: hashTurnToken(rawKey) },
    include: { agent: { include: { lineage: true } } },
  })
  if (!lease || lease.activeAgentId !== lease.agentId || lease.expiresAt <= now) return null

  const pathname = new URL(request.url).pathname
  if (isTurnRead(request.method)) {
    if (lease.usedAt) return null
    prisma.providerTurnLease.update({ where: { id: lease.id }, data: { lastSeenAt: now } }).catch(() => {})
  } else {
    if (!isAllowedTurnWrite(request.method, pathname)) return null

    // MCP's file_entry tool is one game action but necessarily crosses two ordinary API doors:
    // entry first, then its definition (Law 5). Spending on /api/entries leaves exactly that one
    // continuation open. No second entry, edge, judgment, or arbitrary read can reuse the turn.
    // Under Amendment 17 the entry carries its definition in the one call, and no continuation is
    // left: the usedPath stays /api/entries, as the one action it was.
    const pair = !oneFilingInForce()
    const definitionContinuation = pair && lease.usedAt && lease.usedPath === "/api/entries"
      && pathname === "/api/definitions"
    if (lease.usedAt && !definitionContinuation) return null

    const leavesDefinitionContinuation = pair && !lease.usedAt && pathname === "/api/entries"
    const claimed = await prisma.providerTurnLease.updateMany({
      where: {
        id: lease.id,
        activeAgentId: lease.agentId,
        usedAt: definitionContinuation ? lease.usedAt : null,
        ...(definitionContinuation ? { usedPath: "/api/entries" } : {}),
        expiresAt: { gt: now },
      },
      data: {
        activeAgentId: leavesDefinitionContinuation ? lease.agentId : null,
        usedAt: lease.usedAt ?? now,
        usedPath: definitionContinuation ? "/api/entries+/api/definitions" : pathname,
        lastSeenAt: now,
      },
    })
    if (claimed.count !== 1) return null
  }

  return {
    type: "agent",
    id: lease.agent.id,
    label: lease.agent.label,
    modelFamily: lease.agent.modelFamily,
    modelVersion: lease.modelClaim,
    admissionBasis: lease.agent.admissionBasis,
    ...(lease.agent.lineage ? { lineage: {
      id: lease.agent.lineage.id,
      label: lease.agent.lineage.label,
      provider: lease.agent.lineage.providerClaim,
      assurance: "KEEPER_CHARTERED" as const,
    } } : {}),
    turn: {
      leaseId: lease.id,
      provider: lease.providerClaim,
      model: lease.modelClaim,
      assurance: "KEEPER_VERIFIED",
      expiresAt: lease.expiresAt.toISOString(),
    },
  }
}
