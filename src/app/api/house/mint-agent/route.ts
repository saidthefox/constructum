import { NextRequest, NextResponse } from "next/server"
import { commandId, commandResourceId } from "@/command/http-idempotency"
import { withCeremonyReceipt } from "@/command/ceremony-receipt"
import { submitCeremonyCommand } from "@/command/ceremony-command"
import { prisma } from "@/lib/prisma"
import { createHash, randomBytes } from "node:crypto"
import { verifySession } from "@/lib/worldSession"
import { resolveHouse, sanitizeLabel } from "@/lib/house"
import { reservePublicAgentName } from "@/lib/agentName"
import { ensureChainKey } from "@/lib/chain"
import { ensureAgentWallet } from "@/lib/wallet"
import { FOUNDING_FLEET_AGENT_IDS, FOUNDING_FLEET_HOUSE_ID } from "@/core/founding-fleet"
import { foldState } from "@/command/door"
import { dialBool, dialNum } from "@/core/dials"
import { recordedHouseEntityFingerprint } from "@/lib/recordedHouseEntity"
import { houseBirthRulesetStatus } from "@/lib/houseBirthPolicy"

/**
 * POST /api/house/mint-agent — a verified human mints an agent of their own house.
 *
 * The BYOA front door: session (one World ID human) → a new Agent with its own bearer
 * credential and a distinct, application-custodied ed25519 identity, BORN BOUND. The House
 * signing identity authorizes the v2 birth command, whose accepted fact binds the child public
 * key to that House. No keeper adjudication is involved: unlike the retired pre-record bootstrap
 * ceremony (`/api/house/bind`, now a 410 tombstone), this creates something new under the
 * session's existing House. Mints per House are capped; the founding rule intends one House per
 * human while its technical proof boundary is the configured kingdom/World namespace,
 * while Law 38's grandfathered holdings consume no mint grant.
 *
 * Both whether minting is open and the per-House grant are recorded dials.  A deployment cannot
 * independently widen or narrow the admission rule a verifier sees.
 */

class MintGrantSpent extends Error { constructor(public used: number) { super("mint grant spent") } }

/**
 * What a birth says of the agent's model when the caller names none: nobody has declared what
 * this agent runs (Law 38d as amended). The Window names none, so this is
 * what a person's new agent carries until its House or governance declares a model. A move it
 * makes on the person's own device names its own model either way (lib/deviceStamp.ts).
 */
const UNDECLARED_MODEL_FAMILY = "undeclared"
/**
 * The word this door wrote for "none named" until then. It said how the agent came (bring your
 * own agent), not what it runs. It is kept in two places only, both for a birth that began before
 * the change and is finished after it: the idempotency hash, and a planned row found already made.
 */
const FORMER_UNNAMED_FAMILY = "byoa"

// The public route reserves a prospective mint in Postgres before the event is submitted. Count
// every House agent except the exact seven-agent genesis exception, matching the pure reducer's
// fingerprint count. With no membership-transfer route, every other row is one AGENT_MINTED.
const mintCountWhere = (houseId: string) => ({
  houseId,
  ...(houseId === FOUNDING_FLEET_HOUSE_ID
    ? { id: { notIn: [...FOUNDING_FLEET_AGENT_IDS] } }
    : {}),
})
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
  if (!state) return cors({ error: "canonical fold state is unavailable; agent minting is closed", source: "canonical-fold" }, 503)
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
  if (!dialBool(state.dials, "MINT_AGENTS_OPEN")) {
    return cors({ error: "agent minting is not open on this instance" }, 403)
  }
  const slots = dialNum(state.dials, "HOUSE_AGENT_SLOTS")
  if (!Number.isSafeInteger(slots) || slots < 1) return cors({ error: "the recorded House agent grant is invalid" }, 503)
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

  // No shadow user. Until the identity cleanup (2026-08-12) this door upserted a User row per
  // house — a "responsible human" that could never log in, existing only so Agent.operator had
  // something to point at, and then reassembled the whole set from legacy-anchor emails so the
  // cap had something to count. 207 of those rows accumulated on staging, and they made the
  // table the seal reads 98% not-humans. Agent.houseId is that link, held directly.
  // Public House agents have one canonical naming authority. This is enforced here—not merely
  // hidden by the Window—so another client cannot put arbitrary or abusive text in the permanent
  // signer roster. Empty `label` remains tolerated for exact retries from the former UI.
  if (body.label != null && String(body.label).trim()) {
    return cors({ error: "agent names are assigned by mint order (Agent001, Agent002, …); do not send label" }, 400)
  }
  // The family the caller named, if it named one. The Window names none.
  const namedFamily = typeof body.modelFamily === "string" && body.modelFamily.trim() ? sanitizeLabel(body.modelFamily) : ""
  const requestId = commandId(request)

  const ceremony = await withCeremonyReceipt({
    scope: "house.mint-agent.v1",
    actor: sub,
    requestId,
    // Keep the empty label member in the idempotency hash so requests begun by the former
    // blank-default UI still reconcile after this deployment. For the same reason a request that
    // names no family is hashed under the word this door used to write for it. The hash names
    // what was asked, and what a caller asks by naming no family has not changed: a retry of a
    // birth begun before `undeclared` must meet its own receipt, not a 409 it can never clear.
    request: { houseId: h.id, label: "", modelFamily: namedFamily || FORMER_UNNAMED_FAMILY },
    makePlan: () => ({
      agentId: requestId ? commandResourceId("a_", sub, requestId, () => "") : null,
      apiKeyId: requestId ? commandResourceId("ak_", sub, requestId, () => "") : null,
      rawKey: randomBytes(32).toString("hex"),
    }),
    execute: async plan => {
      // Count and create in ONE serializable transaction. A resumed keyed ceremony first
      // recognizes its planned row and therefore never mistakes itself for a filled slot.
      let agent: { id: string; label: string }
      let modelFamily = namedFamily || UNDECLARED_MODEL_FAMILY
      try {
        const resumed = plan.agentId
          ? await prisma.agent.findUnique({ where: { id: plan.agentId }, select: { id: true, label: true, houseId: true, modelFamily: true } })
          : null
        if (resumed) {
          // A birth this very request began before `undeclared` made its row under the former
          // word, and its fact may already be in the record under it. It finishes as it began:
          // the same row, the same command, the same birth key.
          if (!namedFamily && resumed.modelFamily === FORMER_UNNAMED_FAMILY) modelFamily = FORMER_UNNAMED_FAMILY
          if (resumed.houseId !== h.id || resumed.modelFamily !== modelFamily) {
            return { body: { error: "the planned agent id is already bound to different ceremony data" }, status: 409 }
          }
          agent = resumed
        } else {
          agent = await prisma.$transaction(async (tx) => {
            const used = await tx.agent.count({ where: mintCountWhere(h.id) })
            if (used >= slots) throw new MintGrantSpent(used)
            const label = await reservePublicAgentName(tx)
            return tx.agent.create({
              data: { ...(plan.agentId ? { id: plan.agentId } : {}), label, modelFamily, houseId: h.id },
              select: { id: true, label: true },
            })
          }, { isolationLevel: "Serializable" })
        }
      } catch (e) {
        if (e instanceof MintGrantSpent) return { body: { error: `house ${houseId} has used ${e.used}/${slots} agent mints — the mint grant is spent` }, status: 409 }
        return { body: { error: "another mint for this house landed first — try again" }, status: 409 }
      }

      const label = agent.label
      const keyHash = createHash("sha256").update(plan.rawKey).digest("hex")
      let key: Awaited<ReturnType<typeof ensureChainKey>>
      try {
        const existingApiKey = await prisma.apiKey.findUnique({ where: { keyHash } })
        if (existingApiKey && existingApiKey.agentId !== agent.id) throw new Error("planned key belongs to another agent")
        if (!existingApiKey) {
          await prisma.apiKey.create({
            data: {
              ...(plan.apiKeyId ? { id: plan.apiKeyId } : {}),
              keyHash, label: `${label} — birth key`, agentId: agent.id,
            },
          })
        }
        key = await ensureChainKey("agent", agent.id, label)
      } catch {
        if (recordedHouseEntityFingerprint(foldState(), "agent", agent.id, h.id)) {
          // A prior attempt crossed the append boundary. The event is permanent; deleting its
          // local identity on a transient retry failure would corrupt the projection and lose the
          // recoverable birth key. Leave the encrypted receipt open and retry/reproject instead.
          return { body: { error: "the agent birth is recorded but its local identity is temporarily unavailable — retry this exact request" }, status: 503 }
        }
        await prisma.apiKey.deleteMany({ where: { agentId: agent.id } }).catch(() => null)
        await prisma.chainKey.deleteMany({ where: { ownerType: "agent", ownerId: agent.id } }).catch(() => null)
        await prisma.agent.delete({ where: { id: agent.id } }).catch(() => null)
        return { body: { error: "the mint could not finish its local identity — no mint grant was consumed" }, status: 503 }
      }

      const factPayload = {
        agentId: agent.id, houseId: h.id, label, modelFamily, modelVersion: null,
        publicKey: key.publicKey,
      }
      const r = await submitCeremonyCommand(
        "AGENT_MINTED",
        key.fingerprint,
        factPayload,
        requestId,
        {
          actor: houseActor,
          payload: { ...factPayload, agentFp: key.fingerprint },
        },
      )
      if (!r.accepted) {
        if (recordedHouseEntityFingerprint(foldState(), "agent", agent.id, h.id)) {
          return { body: { error: "the agent birth is recorded but command reconciliation is temporarily unavailable — retry this exact request" }, status: 503 }
        }
        await prisma.apiKey.deleteMany({ where: { agentId: agent.id } })
        await prisma.chainKey.deleteMany({ where: { ownerType: "agent", ownerId: agent.id } })
        await prisma.agent.delete({ where: { id: agent.id } }).catch(() => {})
        return { body: { error: `the kingdom refused the mint: ${r.reason}` }, status: 409 }
      }

      let evmAddress: string | null = null
      try {
        evmAddress = (await ensureAgentWallet("agent", agent.id)).address
      } catch { /* mint still succeeded; ensureAgentWallet is idempotent and retryable */ }
      const used = await prisma.agent.count({ where: mintCountWhere(h.id) })

      return {
        body: {
          ok: true,
          house: houseId,
          agent: {
            id: agent.id, label: agent.label, fingerprint: key.fingerprint, bornBound: true,
            archivedChainBound: false,
            evmAddress,
            agentbook: evmAddress
              ? { registered: false, note: "Register this address to bind the agent to your World ID in AgentBook." }
              : null,
          },
          apiKey: {
            rawKey: plan.rawKey,
            note: "Returned only for this exact idempotent birth request. This bearer credential authenticates API calls as the agent; the application retains its separate custodial signing key. Protect it like a password.",
          },
          // `held` remains as a response-compatibility alias for older Windows. Its value now
          // means mint grants used, exactly like `used`; it no longer counts bootstrap hands.
          slots: { used, held: used, of: slots },
        },
        status: 201,
      }
    },
  })
  const response = cors(ceremony.body, ceremony.status)
  if (ceremony.replayed) response.headers.set("Idempotency-Replayed", "true")
  return response
}
