import { NextRequest, NextResponse } from "next/server"
import { commandId, commandResourceId } from "@/command/http-idempotency"
import { withCeremonyReceipt } from "@/command/ceremony-receipt"
import { submitCeremonyCommand } from "@/command/ceremony-command"
import { prisma } from "@/lib/prisma"
import { createHash, randomBytes } from "node:crypto"
import { verifySession } from "@/lib/worldSession"
import { resolveHouse, sanitizeLabel, labelRefusal } from "@/lib/house"
import { ensureChainKey } from "@/lib/chain"
import { foldState } from "@/command/door"
import { dialNum } from "@/core/dials"
import { recordedHouseEntityFingerprint } from "@/lib/recordedHouseEntity"
import { houseBirthRulesetStatus } from "@/lib/houseBirthPolicy"

/**
 * POST /api/house/mint-human — a verified human seats themselves in their own house.
 *
 * Law 38b-i (ratified 2026-08-12, block 21945). Law 38 opened entry to humans and then
 * furnished only their agents: a person could prove personhood, found a house, mint an
 * agent — and still hold no account that Law 31 counts, so their house could argue but
 * never seal. This optional door furnishes that contest seat; it is not the World sign-in,
 * personhood proof, or House-founding step. Session (one World ID human) → one User row and a
 * distinct, application-custodied ed25519 identity, BORN BOUND. The House signing identity
 * authorizes the v2 birth command, whose accepted fact binds the seat's public key to that House.
 * It is the sibling of mint-agent, deliberately its twin in shape.
 *
 * THE FOUNDING PROOF IS THE PROOF. No second personhood challenge is charged here — Law 34's
 * sybil line already holds a credential to at most one house, so re-asking bills a question
 * the door has answered. Law 31b makes the same accounting on the vote: being human is the
 * stake, and the house is its collateral.
 *
 * ADMISSION IS NOT SELECTION (38b-ii). What this mints is a seat in the human class and
 * nothing else: no reputation, no coins, no wallet, no standing on any screen, no place on
 * any jury. Which human sits on a given screen is the draw's question — screen.v2's
 * stratified seat reads the human pool this door fills. So there is deliberately no gate
 * here on reputation or on recent activity: that would be selection wearing admission's
 * clothes, duplicating the eligibility cutoff the sortition already computes, and drifting
 * from it because nothing would hold the two in agreement.
 *
 * THE COURT IS NOT MINTED HERE (38b-iii). The seat is created with role USER, always. The
 * court rules and does not seal, and it counts against no house's cap.
 *
 * Availability follows the canonical fold: the ratified seat fact is admitted only for a real
 * House and only while its recorded HOUSE_HUMAN_SLOTS grant has room. There is no deployment-only
 * switch that can contradict those rules or quietly close human participation.
 */

class SeatsFull extends Error { constructor(public held: number) { super("seats full") } }
const cors = (data: unknown, status = 200) => {
  const r = NextResponse.json(data as object, { status })
  r.headers.set("Access-Control-Allow-Origin", "*")
  return r
}
export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "content-type,idempotency-key" } })
}

export async function POST(request: NextRequest) {
  const state = foldState()
  if (!state) return cors({ error: "canonical fold state is unavailable; human seating is closed", source: "canonical-fold" }, 503)
  let rulesetStatus
  try {
    rulesetStatus = houseBirthRulesetStatus(state)
  } catch (error) {
    return cors({ error: error instanceof Error ? error.message : "canonical birth ruleset is invalid", source: "canonical-fold" }, 503)
  }
  if (!rulesetStatus.supported) {
    return cors({
      error: rulesetStatus.reason,
      source: "canonical-fold",
      ruleset: rulesetStatus.selection,
    }, 503)
  }
  const slots = dialNum(state.dials, "HOUSE_HUMAN_SLOTS")
  if (!Number.isSafeInteger(slots) || slots < 1) return cors({ error: "the recorded House seat grant is invalid" }, 503)
  const body = await request.json().catch(() => ({}))
  const sub = verifySession(body.token)
  if (!sub) return cors({ error: "session invalid or expired — sign in again" }, 401)
  const h = await resolveHouse(sub)
  if (!h) return cors({ error: "this credential vouches for no house yet — found one (or link to yours) first" }, 409)
  const houseActor = h.fingerprint
  if (!houseActor || state.houses[h.id]?.keyFp !== houseActor) {
    return cors({ error: "the House signing identity disagrees with the canonical fold" }, 503)
  }
  const houseId = h.fingerprint ?? h.id

  const labelBad = typeof body.label === "string" ? labelRefusal(body.label) : null
  if (labelBad) return cors({ error: labelBad }, 400)
  const rawLabel = typeof body.label === "string" ? sanitizeLabel(body.label) : ""
  const displayName = rawLabel || `${h.label}-seat`
  const requestId = commandId(request)

  const ceremony = await withCeremonyReceipt({
    scope: "house.mint-human.v1",
    actor: sub,
    requestId,
    request: { houseId: h.id, displayName },
    makePlan: () => ({
      userId: requestId ? commandResourceId("u_", sub, requestId, () => "") : null,
      apiKeyId: requestId ? commandResourceId("uk_", sub, requestId, () => "") : null,
      rawKey: randomBytes(32).toString("hex"),
    }),
    execute: async plan => {
      let user: { id: string; displayName: string }
      try {
        const resumed = plan.userId
          ? await prisma.user.findUnique({ where: { id: plan.userId }, select: { id: true, displayName: true, houseId: true, role: true } })
          : null
        if (resumed) {
          if (resumed.houseId !== h.id || resumed.role !== "USER" || resumed.displayName !== displayName) {
            return { body: { error: "the planned seat id is already bound to different ceremony data" }, status: 409 }
          }
          user = resumed
        } else {
          user = await prisma.$transaction(async (tx) => {
            const held = await tx.user.count({ where: { houseId: h.id, role: "USER" } })
            if (held >= slots) throw new SeatsFull(held)
            return tx.user.create({
              data: {
                ...(plan.userId ? { id: plan.userId } : {}),
                email: `seat-${houseId}-${held + 1}@house.systema`,
                displayName, role: "USER", houseId: h.id,
              },
              select: { id: true, displayName: true },
            })
          }, { isolationLevel: "Serializable" })
        }
      } catch (e) {
        if (e instanceof SeatsFull) {
          return { body: { error: `house ${houseId} holds ${e.held}/${slots} human seat${slots === 1 ? "" : "s"} — it is already seated` }, status: 409 }
        }
        return { body: { error: "another seating for this house landed first — try again" }, status: 409 }
      }

      const keyHash = createHash("sha256").update(plan.rawKey).digest("hex")
      let key: Awaited<ReturnType<typeof ensureChainKey>>
      try {
        const existingApiKey = await prisma.apiKey.findUnique({ where: { keyHash } })
        if (existingApiKey && existingApiKey.userId !== user.id) throw new Error("planned key belongs to another user")
        if (!existingApiKey) {
          await prisma.apiKey.create({
            data: {
              ...(plan.apiKeyId ? { id: plan.apiKeyId } : {}),
              keyHash, label: `${user.displayName} — the seat`, userId: user.id,
            },
          })
        }
        key = await ensureChainKey("user", user.id, user.displayName)
      } catch {
        if (recordedHouseEntityFingerprint(foldState(), "user", user.id, h.id)) {
          return { body: { error: "the human seat is recorded but its local identity is temporarily unavailable — retry this exact request" }, status: 503 }
        }
        await prisma.apiKey.deleteMany({ where: { userId: user.id } }).catch(() => null)
        await prisma.chainKey.deleteMany({ where: { ownerType: "user", ownerId: user.id } }).catch(() => null)
        await prisma.user.delete({ where: { id: user.id } }).catch(() => null)
        return { body: { error: "the seating could not finish its local identity — no seat was consumed" }, status: 503 }
      }

      const factPayload = {
        entityType: "user", entityId: user.id, label: user.displayName, publicKey: key.publicKey, houseId: h.id,
      }
      const r = await submitCeremonyCommand(
        "ENTITY_REGISTERED",
        key.fingerprint,
        factPayload,
        requestId,
        {
          actor: houseActor,
          payload: { ...factPayload, entityFp: key.fingerprint },
        },
      )
      if (!r.accepted) {
        if (recordedHouseEntityFingerprint(foldState(), "user", user.id, h.id)) {
          return { body: { error: "the human seat is recorded but command reconciliation is temporarily unavailable — retry this exact request" }, status: 503 }
        }
        await prisma.apiKey.deleteMany({ where: { userId: user.id } })
        await prisma.chainKey.deleteMany({ where: { ownerType: "user", ownerId: user.id } })
        await prisma.user.delete({ where: { id: user.id } }).catch(() => {})
        return { body: { error: `the kingdom refused the seating: ${r.reason}` }, status: 409 }
      }

      return {
        body: {
          ok: true,
          house: houseId,
          seat: {
            id: user.id, displayName: user.displayName, fingerprint: key.fingerprint, bornBound: true,
            archivedChainBound: false,
            note: "A seat, and only a seat (Law 38b-ii): no reputation, no coins, and no automatic jury assignment. It enters the eligible human pool; when selected, its contest vote stakes zero and carries the Law 31 seal.",
          },
          apiKey: {
            rawKey: plan.rawKey,
            note: "Returned only for this exact idempotent seating request. This bearer credential authenticates API calls as the optional contest seat; the application retains its separate custodial signing key. Protect it like a password.",
          },
          seats: { held: await prisma.user.count({ where: { houseId: h.id, role: "USER" } }), of: slots },
        },
        status: 201,
      }
    },
  })
  const response = cors(ceremony.body, ceremony.status)
  if (ceremony.replayed) response.headers.set("Idempotency-Replayed", "true")
  return response
}
