import { NextRequest, NextResponse } from "next/server"
import { getContributor } from "@/lib/auth"
import { admitForgeReceipt, forgeReceiptErrorBody, forgeReceiptErrorStatus } from "@/lib/admitForgeReceipt"

/**
 * Admit every Forge fact in one finalized V2/V3 transaction as court-attested facts. The public request supplies
 * only a transaction hash: the server fetches and strictly decodes the fixed contract ABI, so
 * token metadata, calldata prose, and explorer text never become instructions or log payload.
 */
export async function POST(request: NextRequest) {
  const contributor = await getContributor(request)
  if (!contributor) return NextResponse.json({ error: "Authentication required" }, { status: 401 })
  if (contributor.type !== "user" || contributor.role !== "ADMIN") {
    return NextResponse.json({ error: "Admin role required" }, { status: 403 })
  }

  const body = await request.json().catch(() => ({}))
  try {
    const result = await admitForgeReceipt(body?.txHash)
    return NextResponse.json(result, { status: result.replayed ? 200 : 201 })
  } catch (err) {
    return NextResponse.json(forgeReceiptErrorBody(err), { status: forgeReceiptErrorStatus(err) })
  }
}
