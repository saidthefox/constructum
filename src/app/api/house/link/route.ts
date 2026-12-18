import { NextRequest, NextResponse } from "next/server"
import { verifySession } from "@/lib/worldSession"
import { prisma } from "@/lib/prisma"
import { linkNullifier, redeemLinkCode, restoreLinkCode, resolveHouse, withHouseCredentialLock } from "@/lib/house"
import { commandId } from "@/command/http-idempotency"
import { matchesCapability } from "@/lib/capability"

/** POST { token, code } — the link ceremony's second half: a NEW credential (different proof
 *  family, browser, or future identifier scope) redeems a code minted by a trusted device and
 *  becomes one more alias vouching for the same house — witnessed on-chain. */
const cors = (d: unknown, s = 200) => { const r = NextResponse.json(d as object, { status: s }); r.headers.set("Access-Control-Allow-Origin", "*"); return r }
export async function OPTIONS() { return new NextResponse(null, { status: 204, headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "content-type,idempotency-key,x-house-link-key" } }) }

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}))
  const sub = verifySession(body.token)
  if (!sub) return cors({ error: "session invalid or expired — sign in again" }, 401)
  // keeper door: the holder of the dedicated HOUSE_LINK_OVERRIDE_KEY may link a credential to the
  // keeper's own house by typing "keeper" — needed to bootstrap when no session of the house
  // exists yet (the pre-4.0 credential that founded it can never sign in again).
  // The code is CONSUMED here, before any await — one code, one credential. If the link then
  // fails for an honest reason (this credential already backs another house), it is handed back
  // with its original expiry so the redeemer keeps their one use.
  const claim = redeemLinkCode(body.code)
  let houseId = claim?.houseId ?? null
  const overrideKey = request.headers.get("x-house-link-key") ?? body.key
  if (!houseId && String(body.code).trim().toLowerCase() === "keeper" && matchesCapability(overrideKey, process.env.HOUSE_LINK_OVERRIDE_KEY)) {
    // The keeper's own house is the OLDEST one — findFirst with no orderBy let Postgres pick,
    // which is no choice at all once a second house exists.
    houseId = (await prisma.house.findFirst({ orderBy: { createdAt: "asc" } }))?.id ?? null
  }
  if (!houseId) return cors({ error: "link code invalid, already used, or expired — mint a fresh one on your trusted device" }, 404)
  const r = await withHouseCredentialLock(sub, async () => {
    // Re-read inside the same subject lock used by founding. If a proof ceremony landed first,
    // linkNullifier sees that canonical House and refuses this different recovery target; if this
    // link lands first, founding sees it before it can create a second House.
    return linkNullifier(sub, houseId!, commandId(request))
  })
  if (!r.ok) {
    if (claim) restoreLinkCode(body.code, claim)
    return cors({ error: r.error }, 409)
  }
  return cors({ ok: true, house: await resolveHouse(sub), vouched: r.vouched }, 201)
}
