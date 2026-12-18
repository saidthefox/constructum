import { NextRequest, NextResponse } from "next/server"
import { commandId, officeSealedCommandId } from "@/command/http-idempotency"
import { getContributor } from "@/lib/auth"
import { submitCommand } from "../../../command/door"
import { commandState } from "@/lib/recordRuntime"
import {
  activeNudges,
  impliedMoves,
  nudgeHand,
  nudgeIdentityAliases,
  nudgeIdentityHashOf,
  nudgeRules,
} from "@/lib/nudge"
import { humanRecordSigner } from "@/lib/humanRecordSigner"
import { matchesCapability } from "@/lib/capability"
import { isOfficeKey } from "@/lib/officeKeys"
import {
  capabilityHumanAuthority,
  sessionHumanAuthority,
  userHumanAuthority,
  type HumanAuthority,
} from "@/lib/humanAuthority"

/**
 * Law 33 — the pointed finger. POST marks a construct with a directionless attention flag;
 * GET lists the active ones (public, CORS-open — the window and orient both read it).
 *
 * Nudging is a HUMAN power. Three authenticated doors may nudge:
 *  - a signed World session carrying v4 PoH authority, or an active credential linked to a House
 *  - an authenticated House-linked human seat (EVE-SSO / application session)
 *  - the dedicated keeper nudge capability (NUDGE_KEY; identity remains pseudonymous)
 * Agents are refused: the fleet follows attention, it does not manufacture it.
 */

const cors = (data: unknown, status = 200) => {
  const r = NextResponse.json(data as object, { status })
  r.headers.set("Access-Control-Allow-Origin", "*")
  return r
}
export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET,POST", "Access-Control-Allow-Headers": "content-type,x-nudge-key,authorization,idempotency-key" } })
}

export async function GET() {
  const state = commandState()
  if (!state) return cors({ error: "canonical fold state is unavailable; nudge cannot describe the hand", source: "canonical-fold" }, 503)
  const rules = nudgeRules(state)
  return cors({
    law: "Law 33 — a nudge confers attention, never a verdict: it has no direction and no weight in any market",
    handSize: rules.handSize, ttlHours: rules.ttlHours,
    source: { record: "canonical-fold", atSeq: state.seq, asOf: state.ts },
    // the IDKit 4.0 path is live only when the app id AND the RP signing material are configured
    worldId: !!(process.env.WORLD_APP_ID && process.env.WORLD_RP_ID && process.env.WORLD_RP_SIGNING_KEY),
    // Scarce human powers resolve from the one signin namespace. An action-scoped `nudge` proof
    // cannot be correlated with that person's House and is deliberately no longer advertised.
    ...(process.env.WORLD_APP_ID ? { appId: process.env.WORLD_APP_ID, action: "signin", rpContextUrl: "/api/nudge/rp-context" } : {}),
    nudges: await activeNudges(state),
  })
}


export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}))
  const { targetType, targetId, worldProof } = body

  // ── who is pointing? ──────────────────────────────────────────────────────────────────
  let authority: HumanAuthority | null = null
  // signed-in human: a session minted by one signin-action proof (the preferred path)
  const session = request.headers.get("x-world-session") ?? body.session
  if (session) {
    const resolved = await sessionHumanAuthority(session)
    if ("error" in resolved) return cors({ error: resolved.error }, resolved.status)
    authority = resolved
  }
  if (!authority && worldProof) {
    return cors({
      error: "raw World proofs are action-scoped and cannot own a cross-action Law 33 hand — sign in through /api/auth/world/session first",
    }, 400)
  }
  if (!authority) {
    const key = request.headers.get("x-nudge-key") ?? body.key
    if (matchesCapability(key, process.env.NUDGE_KEY)) authority = capabilityHumanAuthority("nudge-capability")
  }
  if (!authority) {
    const me = await getContributor(request)
    if (me?.type === "user") {
      const resolved = await userHumanAuthority(me.id)
      if ("error" in resolved) return cors({ error: resolved.error }, resolved.status)
      authority = resolved
    }
    else if (me?.type === "agent") return cors({ error: "nudging is a human power (Law 33) — the fleet follows attention, it does not manufacture it" }, 403)
  }
  if (!authority) return cors({ error: "verify to nudge: sign in with World ID, use a human seat, or present the keeper's key" }, 401)

  // ── what are they pointing at? ────────────────────────────────────────────────────────
  if (!["ENTRY", "EDGE", "DEFINITION"].includes(targetType)) return cors({ error: "targetType must be ENTRY, EDGE, or DEFINITION" }, 400)
  if (!targetId || typeof targetId !== "string") return cors({ error: "targetId required" }, 400)
  const before = commandState()
  if (!before) return cors({ error: "canonical fold state is unavailable; nudge cannot resolve the human hand", source: "canonical-fold" }, 503)

  // A person may have placed a governance-attested nudge before linking the credential that now
  // resolves to their House. Core correctly binds all new House-signed nudges to the House actor,
  // but those retained anonymous hashes cannot be retroactively rewritten. Count every known
  // active alias at this transition boundary so founding/linking cannot temporarily refill a hand.
  const handAliases = [...new Set(authority.aliases.flatMap(alias =>
    nudgeIdentityAliases(alias, authority.signer),
  ))]
  const activeMine = Object.values(before.nudges).filter(nudge =>
    nudge.status === "ACTIVE" && handAliases.includes(nudge.identityFp),
  )
  if (activeMine.some(nudge => nudge.targetId === targetId)) {
    return cors({ error: "you are already pointing at this (one nudge per target, D6)" }, 409)
  }
  if (activeMine.length >= nudgeRules(before).handSize) {
    return cors({ error: `your hand is empty — ${activeMine.length} nudges out; one returns when its target moves or goes stale (Law 33)` }, 409)
  }
  // The fold owns target liveness, duplicate detection, expiry, and hand scarcity. Protocol v2
  // verifies the signer under the recorded key roster. A seated house/user key owns its hand;
  // governance uses the domain-separated hash only when sealing for an unseated visitor. This
  // prevents a registered signer from minting extra hands by varying an unprovable payload hash.
  const actor = authority.signer ?? await humanRecordSigner(authority.identity)
  if (!actor) return cors({ error: "the kingdom cannot seal this nudge — no registered signer" }, 503)
  const identityHash = nudgeIdentityHashOf(authority.identity)
  // When an office seals for an unseated human, the caller's idempotency key is never the command
  // id: it would sit in the office's own id namespace (see officeSealedCommandId).
  const r = await submitCommand("NUDGE_PLACED", actor, {
    targetType, targetId, identityHash,
  }, isOfficeKey(before, actor) ? officeSealedCommandId(request, identityHash) : commandId(request))
  if (!r.accepted) return cors({ error: r.reason }, 409)
  // The command succeeded before this display enrichment.  Do not turn a transient read failure
  // into an error that invites the human to spend a second card.
  const state = commandState()
  const implied = state ? await impliedMoves(targetType, targetId, state) : null
  const hand = state ? nudgeHand(state, handAliases) : null
  return cors({
    ok: true,
    pointed: { targetType, targetId, ...(implied ?? {}) },
    ...(hand ? { handRemaining: hand.remaining, hand } : {}),
    notes: r.notes,
  }, 201)
}
