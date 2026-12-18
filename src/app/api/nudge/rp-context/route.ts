import { NextResponse } from "next/server"
import { signRequest } from "@worldcoin/idkit-server"

/**
 * Law 33, World ID 4.0 leg — mint a signed relying-party context for the IDKit request flow.
 * The RP signing key never leaves this server; the context expires in 5 minutes and only
 * authorizes a verification request for Systema's signin action. Scarce human surfaces consume
 * the signed session produced at that one door; they must not create a parallel identity under an
 * action-scoped `nudge` nullifier. Public by design (every RP backend exposes this to its own
 * frontend); the window's gateway rate limit covers abuse.
 */

const cors = (data: unknown, status = 200) => {
  const r = NextResponse.json(data as object, { status })
  r.headers.set("Access-Control-Allow-Origin", "*")
  return r
}
export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST" } })
}

const ACTION = "signin"

export async function POST(request: Request) {
  const rpId = process.env.WORLD_RP_ID
  const signingKey = process.env.WORLD_RP_SIGNING_KEY
  if (!rpId || !signingKey) {
    return cors({ error: "World ID not fully configured (WORLD_RP_ID / WORLD_RP_SIGNING_KEY)" }, 503)
  }
  const body = await request.json().catch(() => ({}))
  // Ignore a caller-supplied alternate scope. World nullifiers are action-scoped; signing both
  // `signin` and `nudge` would furnish two unlinkable prospective identities to one person.
  const action = ACTION
  // Session proofs (4.0 login) sign an ACTION-LESS message — including the action here makes
  // World App reject the context with INVALID_RP_SIGNATURE. Uniqueness proofs still sign it.
  const forSession = body.session === true
  try {
    const sig = signRequest({
      signingKeyHex: signingKey.replace(/^0x/i, ""),
      ...(forSession ? {} : { action }),
      ttl: 300,
    })
    // RpSignature { sig, nonce, createdAt, expiresAt } → idkit-core rp_context field names.
    // `action` echoes which action this context is signed for — the client MUST use the same one.
    return cors({
      ...(forSession ? {} : { action }),
      rp_id: rpId,
      nonce: sig.nonce,
      created_at: sig.createdAt,
      expires_at: sig.expiresAt,
      signature: sig.sig,
    })
  } catch (err) {
    console.error("rp-context signing failed:", err)
    return cors({ error: "rp-context signing failed" }, 500)
  }
}
