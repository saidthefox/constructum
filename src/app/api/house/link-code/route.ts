import { NextRequest, NextResponse } from "next/server"
import { verifySession } from "@/lib/worldSession"
import { resolveHouse, mintLinkCode } from "@/lib/house"

/** POST { token } from a TRUSTED signed-in device that has a house → a 10-minute code the
 *  human carries to a new browser/credential to link it into the same house. */
const cors = (d: unknown, s = 200) => { const r = NextResponse.json(d as object, { status: s }); r.headers.set("Access-Control-Allow-Origin", "*"); return r }
export async function OPTIONS() { return new NextResponse(null, { status: 204, headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST" } }) }

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}))
  const sub = verifySession(body.token)
  if (!sub) return cors({ error: "session invalid or expired — sign in again" }, 401)
  const house = await resolveHouse(sub)
  if (!house) return cors({ error: "this credential has no house yet — found one first" }, 409)
  return cors({ ok: true, code: mintLinkCode(house.id), expiresInSeconds: 600, house: house.label }, 201)
}
