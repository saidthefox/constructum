import { NextRequest, NextResponse } from "next/server"
import { isHouseFoundingProof, verifyWorldProof, WorldVerificationUnavailable } from "@/lib/worldVerify"
import { mintSession, verifySession } from "@/lib/worldSession"
import { nudgeHand, nudgeIdentityAliases } from "@/lib/nudge"
import { resolveHouse, legacyAnchor } from "@/lib/house"
import { sessionHumanAuthority } from "@/lib/humanAuthority"
import { foldState } from "@/command/door"
import type { CoreState } from "@/core/types"

/**
 * Human login, natively in the World ecosystem: one verified World result mints a 30-day token
 * bound either to its v4 continuity session id or to a legacy/uniqueness nullifier. No OIDC.
 * A continuity token signs in but needs the separate one-use founding proof before it can create
 * a House. POST { worldProof } → { token, human }; POST { token } → current standing.
 */

const cors = (data: unknown, status = 200) => {
  const r = NextResponse.json(data as object, { status })
  r.headers.set("Access-Control-Allow-Origin", "*")
  return r
}
export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "content-type,x-systema-test-human" } })
}

async function standing(nullifier: string, token: string, state: CoreState) {
  // the house is a chain entity this credential VOUCHES for — not the nullifier itself.
  // No alias yet → the SPA offers found-or-link.
  const h = await resolveHouse(nullifier)
  const authority = await sessionHumanAuthority(token)
  const canExerciseHumanPowers = !("error" in authority)
  const handAliases = !("error" in authority)
    ? [...new Set(authority.aliases.flatMap(alias => nudgeIdentityAliases(alias, authority.signer)))]
    : []
  return {
    human: nullifier.slice(0, 10) + "…",
    house: h ? (h.fingerprint ?? h.id) : null,
    houseLabel: h?.label ?? null,
    needsFounding: !h,
    legacyAnchor: legacyAnchor(nullifier),
    canExerciseHumanPowers,
    hand: canExerciseHumanPowers ? nudgeHand(state, handAliases) : null,
    ...("error" in authority ? { humanPowerNote: authority.error } : {}),
    source: { record: "canonical-fold", atSeq: state.seq, asOf: state.ts },
  }
}

export async function POST(request: NextRequest) {
  if (!process.env.WORLD_SESSION_SECRET) return cors({ error: "sessions not configured" }, 503)
  const state = foldState()
  if (!state) return cors({ error: "canonical fold state is unavailable; human standing cannot be resolved", source: "canonical-fold" }, 503)
  const body = await request.json().catch(() => ({}))

  // "who am I" — validate an existing session
  if (body.token && !body.worldProof) {
    const sub = verifySession(body.token)
    if (!sub) return cors({ error: "session invalid or expired — sign in again" }, 401)
    return cors({ ok: true, ...(await standing(sub, body.token, state)) })
  }

  // login — one signin-action proof mints the session
  if (!body.worldProof) return cors({ error: "worldProof (or token) required" }, 400)
  let proof
  try {
    proof = await verifyWorldProof(body.worldProof, "signin", request.headers.get("x-systema-test-human"))
  } catch (error) {
    if (error instanceof WorldVerificationUnavailable) return cors({ error: error.message, retryable: true }, 503)
    throw error
  }
  if (!proof) return cors({ error: "World ID proof failed verification" }, 403)
  // A session proof signs in and carries continuity; only a current proof-of-human grant can
  // found a House. The reducer spends that accepted credential anchor once inside this kingdom's
  // configured World namespace; the normative one-human/one-House rule is broader than the
  // correlation the provider exposes across relying parties and protocol generations.
  // The signed token carries the result of the full verified protocol/credential check. A legacy
  // uniqueness proof still signs in, but cannot regain founding power merely because older tokens
  // used the same broad `uniqueness` kind for both World protocol generations.
  const token = mintSession(proof.id, proof.kind, isHouseFoundingProof(proof))
  if (!token) return cors({ error: "session minting unavailable" }, 503)
  return cors({ ok: true, token, credential: proof.kind, ...(await standing(proof.id, token, state)) }, 201)
}
