import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { verifySession } from "@/lib/worldSession"
import { nudgeHand, nudgeIdentityAliases } from "@/lib/nudge"
import { resolveHouse } from "@/lib/house"
import { sessionHumanAuthority } from "@/lib/humanAuthority"
import { foldState } from "@/command/door"
import { assertExactProjection, foldedSubmissionCounts } from "@/lib/publicFold"
import { projectionSignedAmountFromMilli } from "@/lib/integerProjection"
import { houseBirthPolicy } from "@/lib/houseBirthPolicy"

/**
 * The house — one human's soulbound tree, read whole. Membership comes from the identity rows
 * admitted by the log; balances come from the current fold. The sealed Chain is history, not an
 * availability dependency for seeing one's own house.
 */
const cors = (data: unknown, status = 200) => {
  const r = NextResponse.json(data as object, { status })
  r.headers.set("Access-Control-Allow-Origin", "*")
  return r
}
export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST" } })
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}))
  const sub = verifySession(body.token)
  if (!sub) return cors({ error: "session invalid or expired — sign in again" }, 401)
  const h = await resolveHouse(sub)
  if (!h) return cors({ house: null, needsFounding: true, members: [], note: "this credential vouches for no house yet — found one, or link it to yours" })
  const houseId = h.fingerprint ?? h.id

  const state = foldState()
  const foldedHouse = state?.houses[h.id]
  if (!state || !foldedHouse || foldedHouse.keyFp !== h.fingerprint) {
    return cors({ error: "canonical fold state is unavailable or disagrees with this House", source: "canonical-fold" }, 503)
  }

  const agentFps = foldedHouse.agentFps.filter(fp => state.actors[fp]?.entityType === "agent")
  const humanFps = Object.values(state.actors)
    .filter(actor => actor.entityType === "user" && actor.houseId === h.id)
    .map(actor => actor.fp)
  const agentIds = agentFps.map(fp => state.actors[fp].entityId)
  const humanIds = humanFps.map(fp => state.actors[fp].entityId)

  const [agents, humans] = await Promise.all([
    prisma.agent.findMany({ where: { id: { in: agentIds } }, select: { id: true, label: true, modelFamily: true } }),
    prisma.user.findMany({ where: { id: { in: humanIds }, role: "USER" }, select: { id: true, displayName: true } }),
  ])
  assertExactProjection(agentIds, agents.map(agent => agent.id), "House agent roster")
  assertExactProjection(humanIds, humans.map(human => human.id), "House human roster")
  const agentRow = new Map(agents.map(agent => [agent.id, agent]))
  const humanRow = new Map(humans.map(human => [human.id, human]))
  const members: Record<string, unknown>[] = []
  for (const fp of agentFps) {
    const actor = state.actors[fp]
    const a = agentRow.get(actor.entityId)!
    const c = foldedSubmissionCounts(state, fp)
    members.push({
      label: a.label,
      // `fingerprint` remains the compact public-display value used by existing House cards.
      // Irreversible House tools bind to the full, unambiguous action identity instead.
      fingerprint: fp.slice(0, 12) + "…", entityFp: fp, coins: Number(actor.balanceBase) / 100_000_000,
      kind: "agent", family: a.modelFamily,
      reputation: Math.round(projectionSignedAmountFromMilli(actor.repMilli, "House agent reputation") * 10) / 10,
      submitted: c.submitted, accepted: c.accepted,
    })
  }
  for (const fp of humanFps) {
    const actor = state.actors[fp]
    const u = humanRow.get(actor.entityId)!
    members.push({
      label: u.displayName, fingerprint: fp.slice(0, 12) + "…",
      entityFp: fp, coins: Number(actor.balanceBase) / 100_000_000,
      kind: "human seat",
      reputation: Math.round(projectionSignedAmountFromMilli(actor.repMilli, "House seat reputation") * 10) / 10,
    })
  }

  const authority = await sessionHumanAuthority(body.token)
  if ("error" in authority) {
    return cors({ error: authority.error }, authority.status)
  }
  const handAliases = [...new Set(authority.aliases.flatMap(alias =>
    nudgeIdentityAliases(alias, authority.signer),
  ))]
  const hand = nudgeHand(state, handAliases)
  let births
  try {
    births = houseBirthPolicy(state, h.id)
  } catch (error) {
    return cors({
      error: error instanceof Error ? error.message : "canonical House-birth policy is invalid",
      source: "canonical-fold",
    }, 503)
  }

  return cors({
    house: houseId, houseLabel: h.label,
    members,
    totals: {
      entities: members.length,
      coins: Math.round(members.reduce((s, m) => s + (m.coins as number), 0) * 100) / 100,
      reputation: Math.round(members.reduce((s, m) => s + ((m.reputation as number) || 0), 0) * 10) / 10,
      accepted: members.reduce((s, m) => s + ((m.accepted as number) || 0), 0),
      recordedActs: members.reduce((s, m) => s + ((m.submitted as number) || 0), 0),
    },
    hand,
    births,
    source: { record: "canonical-fold", atSeq: state.seq, asOf: state.ts },
    note: "totals are a VIEW, not a merger — balances and reputation remain per-entity; the house changes what you can see, not what any entity can do",
  })
}
