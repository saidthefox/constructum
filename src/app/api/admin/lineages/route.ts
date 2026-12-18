import { NextRequest, NextResponse } from "next/server"
import { childCommandId, commandId, commandResourceId } from "@/command/http-idempotency"
import { withCeremonyReceipt } from "@/command/ceremony-receipt"
import { submitCeremonyCommand } from "@/command/ceremony-command"
import { Prisma } from "@prisma/client"
import { getContributor } from "@/lib/auth"
import { ensureChainKey } from "@/lib/chain"
import { prisma } from "@/lib/prisma"
import { normalizedProvider, providerForFamily, providerMatchesFamily, type ProviderName } from "@/lib/providerTurn"
import { LINEAGE_ASSURANCE, ensureLineagePilotOpen, lineageAgentSlotError, lineageDoorEnabled, lineageSlug } from "@/lib/lineage"
import { courtFp } from "@/lib/recordRuntime"
import { foldState, submitCommand } from "@/command/door"

const reply = (data: unknown, status = 200) => NextResponse.json(data as object, {
  status,
  headers: { "Cache-Control": "no-store, private" },
})

async function keeper(request: NextRequest) {
  const me = await getContributor(request)
  return me?.type === "user" && me.role === "ADMIN" ? me : null
}

function hidden() {
  return reply({ error: "not found" }, 404)
}

function text(value: unknown, max: number) {
  return typeof value === "string" ? value.trim().slice(0, max) : ""
}

const DEFAULT_FAMILY: Record<ProviderName, string> = {
  anthropic: "claude",
  xai: "grok",
  openai: "gpt",
  google: "gemini",
}

class LineageCeremonyError extends Error {
  constructor(message: string, public status = 409) { super(message) }
}

export async function GET(request: NextRequest) {
  if (!lineageDoorEnabled()) return hidden()
  if (!await keeper(request)) return reply({ error: "Admin role required" }, 403)
  const [lineages, housedAgents] = await Promise.all([
    prisma.lineage.findMany({
      orderBy: { createdAt: "asc" },
      include: {
        agents: {
          orderBy: { createdAt: "asc" },
          select: { id: true, label: true, modelFamily: true, modelVersion: true, admissionBasis: true, houseId: true, createdAt: true },
        },
      },
    }),
    prisma.agent.findMany({
      where: { houseId: { not: null }, lineageId: null },
      orderBy: { label: "asc" },
      select: { id: true, label: true, modelFamily: true, modelVersion: true, admissionBasis: true, houseId: true },
    }),
  ])
  const ownerIds = [...lineages.map(l => l.id), ...lineages.flatMap(l => l.agents.map(a => a.id)), ...housedAgents.map(a => a.id)]
  const keys = await prisma.chainKey.findMany({
    where: { ownerId: { in: ownerIds }, ownerType: { in: ["lineage", "agent"] } },
    select: { ownerType: true, ownerId: true, fingerprint: true },
  })
  const fp = new Map(keys.map(k => [`${k.ownerType}:${k.ownerId}`, k.fingerprint]))
  return reply({
    enabledInFold: foldOpen(),
    lineages: lineages.map(l => ({
      ...l,
      fingerprint: fp.get(`lineage:${l.id}`) ?? null,
      agents: l.agents.map(a => ({ ...a, fingerprint: fp.get(`agent:${a.id}`) ?? null })),
    })),
    affiliableAgents: housedAgents.flatMap(a => {
      const provider = providerForFamily(a.modelFamily)
      const fingerprint = fp.get(`agent:${a.id}`)
      return provider && fingerprint ? [{ ...a, provider, fingerprint }] : []
    }),
    distinction: "A Lineage anchors cognitive provenance. It grants agent play only; it is not a House and grants no human seat, concurrence, nudge, personhood, or sybil standing.",
  })
}

function foldOpen() {
  return foldState()?.dials.LINEAGES_OPEN === true
}

export async function POST(request: NextRequest) {
  if (!lineageDoorEnabled()) return hidden()
  const me = await keeper(request)
  if (!me) return reply({ error: "Admin role required" }, 403)
  const body = await request.json().catch(() => ({}))
  const action = body.action
  const requestId = commandId(request)
  try {
    if (action === "charter-lineage") return charterLineage(body, me.id, requestId)
    if (action === "charter-agent") return charterAgent(body, me.id, requestId)
    if (action === "admit-existing-agent") return admitExistingAgent(body, me.id, requestId)
    return reply({ error: "action must be charter-lineage, charter-agent, or admit-existing-agent" }, 400)
  } catch (error) {
    if (error instanceof LineageCeremonyError) return reply({ error: error.message }, error.status)
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return reply({ error: "that lineage slug already exists" }, 409)
    }
    console.error("lineage ceremony failed", error)
    return reply({ error: "lineage ceremony failed" }, 503)
  }
}

async function charterLineage(body: Record<string, unknown>, byUserId: string, requestId?: string) {
  const label = text(body.label, 80)
  const description = text(body.description, 500) || null
  const provider = normalizedProvider(body.provider)
  if (!label) return reply({ error: "label is required" }, 400)
  if (!provider) return reply({ error: "provider must be anthropic, xai, openai, or google" }, 400)
  const slug = lineageSlug(label, provider)
  const ceremony = await withCeremonyReceipt({
    scope: "admin.charter-lineage.v1",
    actor: byUserId,
    requestId,
    request: { label, slug, provider, description },
    makePlan: () => ({ lineageId: requestId ? commandResourceId("lin_", byUserId, requestId, () => "") : null }),
    execute: async plan => {
      const opened = await ensureLineagePilotOpen(byUserId, childCommandId(requestId, "open-lineage-pilot"))
      if (!opened.accepted) return { body: { error: `the Lineage creation gate is not open: ${opened.reason}` }, status: 409 }
      let lineage = plan.lineageId ? await prisma.lineage.findUnique({ where: { id: plan.lineageId } }) : null
      if (lineage) {
        if (
          lineage.label !== label || lineage.slug !== slug || lineage.providerClaim !== provider ||
          lineage.description !== description || lineage.createdByUserId !== byUserId
        ) return { body: { error: "the planned lineage id is already bound to different ceremony data" }, status: 409 }
      } else {
        lineage = await prisma.lineage.create({
          data: {
            ...(plan.lineageId ? { id: plan.lineageId } : {}),
            label, slug, providerClaim: provider, description,
            assurance: LINEAGE_ASSURANCE, createdByUserId: byUserId,
          },
        })
      }
      let key: Awaited<ReturnType<typeof ensureChainKey>> | null = null
      try {
        key = await ensureChainKey("lineage", lineage.id, `Lineage: ${lineage.label}`)
        const r = await submitCeremonyCommand("LINEAGE_CHARTERED", courtFp(), {
          lineageId: lineage.id,
          slug: lineage.slug,
          lineageFp: key.fingerprint,
          label: lineage.label,
          providerClaim: lineage.providerClaim,
          assurance: LINEAGE_ASSURANCE,
          publicKey: key.publicKey,
          description: lineage.description,
          charteredBy: byUserId,
        }, childCommandId(requestId, "charter-lineage"))
        if (!r.accepted) throw new LineageCeremonyError(`the fold refused the charter: ${r.reason}`)
        return { body: { ok: true, lineage: { ...lineage, fingerprint: key.fingerprint }, seq: r.seq }, status: 201 }
      } catch (error) {
        await prisma.chainKey.deleteMany({ where: { ownerType: "lineage", ownerId: lineage.id } }).catch(() => null)
        await prisma.lineage.delete({ where: { id: lineage.id } }).catch(() => null)
        throw error
      }
    },
  })
  const response = reply(ceremony.body, ceremony.status)
  if (ceremony.replayed) response.headers.set("Idempotency-Replayed", "true")
  return response
}

async function charterAgent(body: Record<string, unknown>, byUserId: string, requestId?: string) {
  const lineageId = text(body.lineageId, 80)
  const label = text(body.label, 80)
  const modelVersion = text(body.modelVersion, 120) || null
  if (!lineageId || !label) return reply({ error: "lineageId and label are required" }, 400)
  const lineage = await prisma.lineage.findUnique({ where: { id: lineageId } })
  if (!lineage) return reply({ error: "no such lineage" }, 404)
  const provider = normalizedProvider(lineage.providerClaim)
  if (!provider) return reply({ error: "the lineage has an unsupported provider claim" }, 409)
  const modelFamily = text(body.modelFamily, 80) || DEFAULT_FAMILY[provider]
  if (!providerMatchesFamily(provider, modelFamily)) {
    return reply({ error: `${modelFamily} does not match the lineage provider ${provider}` }, 409)
  }
  const ceremony = await withCeremonyReceipt({
    scope: "admin.charter-lineage-agent.v1",
    actor: byUserId,
    requestId,
    request: { lineageId, label, modelFamily, modelVersion },
    makePlan: () => ({ agentId: requestId ? commandResourceId("a_", byUserId, requestId, () => "") : null }),
    execute: async plan => {
      const opened = await ensureLineagePilotOpen(byUserId, childCommandId(requestId, "open-lineage-pilot"))
      if (!opened.accepted) return { body: { error: `the Lineage creation gate is not open: ${opened.reason}` }, status: 409 }
      let agent = plan.agentId ? await prisma.agent.findUnique({ where: { id: plan.agentId } }) : null
      if (!agent) {
        let slotError: string | null
        try {
          slotError = lineageAgentSlotError(foldState(), lineage.id)
        } catch {
          slotError = "canonical fold state is unavailable"
        }
        if (slotError) return { body: { error: slotError }, status: 409 }
      }
      if (agent) {
        if (
          agent.label !== label || agent.modelFamily !== modelFamily || agent.modelVersion !== modelVersion ||
          agent.houseId !== null || agent.lineageId !== lineage.id || agent.admissionBasis !== "LINEAGE_AGENT"
        ) return { body: { error: "the planned agent id is already bound to different ceremony data" }, status: 409 }
      } else {
        agent = await prisma.agent.create({
          data: {
            ...(plan.agentId ? { id: plan.agentId } : {}),
            label, modelFamily, modelVersion, houseId: null,
            lineageId: lineage.id, admissionBasis: "LINEAGE_AGENT",
          },
        })
      }
      let key: Awaited<ReturnType<typeof ensureChainKey>> | null = null
      try {
        key = await ensureChainKey("agent", agent.id, agent.label)
        const r = await submitCeremonyCommand("LINEAGE_AGENT_CHARTERED", courtFp(), {
          lineageId: lineage.id,
          agentId: agent.id,
          agentFp: key.fingerprint,
          label: agent.label,
          modelFamily: agent.modelFamily,
          modelVersion: agent.modelVersion,
          providerClaim: lineage.providerClaim,
          publicKey: key.publicKey,
          admissionBasis: agent.admissionBasis,
          charteredBy: byUserId,
        }, childCommandId(requestId, "charter-agent"))
        if (!r.accepted) throw new LineageCeremonyError(`the fold refused the admission: ${r.reason}`)
        return {
          body: {
            ok: true,
            agent: { ...agent, fingerprint: key.fingerprint, lineage: { id: lineage.id, label: lineage.label, provider: lineage.providerClaim } },
            seq: r.seq,
            note: "No durable bearer key was created. This identity is entered only through keeper-issued one-turn capabilities.",
          },
          status: 201,
        }
      } catch (error) {
        await prisma.chainKey.deleteMany({ where: { ownerType: "agent", ownerId: agent.id } }).catch(() => null)
        await prisma.agent.delete({ where: { id: agent.id } }).catch(() => null)
        throw error
      }
    },
  })
  const response = reply(ceremony.body, ceremony.status)
  if (ceremony.replayed) response.headers.set("Idempotency-Replayed", "true")
  return response
}

async function admitExistingAgent(body: Record<string, unknown>, byUserId: string, requestId?: string) {
  const lineageId = text(body.lineageId, 80)
  const agentId = text(body.agentId, 80)
  if (!lineageId || !agentId) return reply({ error: "lineageId and agentId are required" }, 400)
  const [lineage, agent, key] = await Promise.all([
    prisma.lineage.findUnique({ where: { id: lineageId } }),
    prisma.agent.findUnique({ where: { id: agentId } }),
    prisma.chainKey.findUnique({ where: { ownerType_ownerId: { ownerType: "agent", ownerId: agentId } } }),
  ])
  if (!lineage) return reply({ error: "no such lineage" }, 404)
  if (!agent) return reply({ error: "no such agent" }, 404)
  if (!agent.houseId) return reply({ error: `${agent.label} is not currently a House hand` }, 409)
  if (agent.lineageId && agent.lineageId !== lineage.id) return reply({ error: `${agent.label} already belongs to another Lineage` }, 409)
  if (agent.admissionBasis !== "HOUSE_HAND") return reply({ error: `${agent.label} does not have a HOUSE_HAND admission to preserve` }, 409)
  if (!key) return reply({ error: `${agent.label} has no registered signing identity` }, 409)
  const provider = normalizedProvider(lineage.providerClaim)
  if (!provider || !providerMatchesFamily(provider, agent.modelFamily)) {
    return reply({ error: `${agent.label}'s ${agent.modelFamily} family does not match the ${lineage.providerClaim} Lineage` }, 409)
  }
  const opened = await ensureLineagePilotOpen(byUserId, childCommandId(requestId, "open-lineage-pilot"))
  if (!opened.accepted) return reply({ error: `the Lineage creation gate is not open: ${opened.reason}` }, 409)
  const folded = foldState()
  const foldedAgent = folded?.actors[key.fingerprint]
  const foldedHouse = folded?.houses[agent.houseId]
  if (!foldedAgent || foldedAgent.entityType !== "agent" || foldedAgent.entityId !== agent.id || !foldedHouse?.agentFps.includes(key.fingerprint)) {
    return reply({ error: "the database and fold do not agree on this House hand; admission was not attempted" }, 409)
  }
  const r = await submitCommand("LINEAGE_AGENT_ADMITTED", courtFp(), {
    lineageId: lineage.id,
    agentId: agent.id,
    agentFp: key.fingerprint,
    houseId: agent.houseId,
    label: agent.label,
    modelFamily: agent.modelFamily,
    modelVersion: agent.modelVersion,
    providerClaim: lineage.providerClaim,
    publicKey: key.publicKey,
    admissionBasis: agent.admissionBasis,
    admittedBy: byUserId,
  }, childCommandId(requestId, "admit-existing-agent"))
  if (!r.accepted) return reply({ error: `the fold refused the admission: ${r.reason}` }, 409)
  return reply({
    ok: true,
    agent: {
      ...agent,
      lineageId: lineage.id,
      fingerprint: key.fingerprint,
      lineage: { id: lineage.id, label: lineage.label, provider: lineage.providerClaim },
    },
    seq: r.seq,
    note: "Existing identity, House membership, durable key, standing, and history preserved; Lineage provenance added.",
  }, 201)
}
