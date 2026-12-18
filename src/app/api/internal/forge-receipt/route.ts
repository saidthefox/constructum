import { readFileSync } from "node:fs"
import { timingSafeEqual } from "node:crypto"
import { NextRequest, NextResponse } from "next/server"
import { admitForgeReceipt, forgeReceiptErrorBody, forgeReceiptErrorStatus } from "@/lib/admitForgeReceipt"

export const dynamic = "force-dynamic"

function authorized(request: NextRequest): boolean {
  const environment = process.env.FORGE_LIFECYCLE_ENVIRONMENT
  const expectedIssuer = environment === "staging" ? "systema-test" : environment === "prod" ? "systema" : null
  if (!expectedIssuer || process.env.WORLD_SESSION_ISS !== expectedIssuer) return false
  const path = process.env.FORGE_LIFECYCLE_TOKEN_FILE
  if (!path) return false
  let expected: Buffer
  try {
    expected = Buffer.from(readFileSync(path, "utf8").trim(), "utf8")
  } catch {
    return false
  }
  const authorization = request.headers.get("authorization") ?? ""
  const supplied = Buffer.from(authorization.startsWith("Bearer ") ? authorization.slice(7) : "", "utf8")
  return expected.length >= 32 && supplied.length === expected.length && timingSafeEqual(supplied, expected)
}

/** Private, instance-bound bridge into the one process that owns the canonical writer lease.
 * The host submits only a transaction hash; the app independently fetches the finalized receipt,
 * decodes the fixed ABI, checks the record's chain/contract dials, and derives every fact. */
export async function POST(request: NextRequest) {
  if (!authorized(request)) return NextResponse.json({ error: "not found" }, { status: 404 })
  const body = await request.json().catch(() => ({}))
  try {
    const result = await admitForgeReceipt(body?.txHash)
    return NextResponse.json(result, { status: result.replayed ? 200 : 201 })
  } catch (error) {
    return NextResponse.json(forgeReceiptErrorBody(error), { status: forgeReceiptErrorStatus(error) })
  }
}
