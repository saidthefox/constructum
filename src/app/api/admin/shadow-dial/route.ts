import { NextRequest, NextResponse } from "next/server"
import { getContributor } from "@/lib/auth"
import { FORGE_INGOT_CONTRACT, FORGE_MOLT_CONTRACT } from "@/core/forge-receipts"
import { foldState } from "@/command/door"

const FORGE_DIALS = [
  "FORGE_OPEN", "FORGE_PROOF_V3", "FORGE_RECEIPTS_OPEN", "FORGE_CHAIN_ID",
  FORGE_INGOT_CONTRACT, FORGE_MOLT_CONTRACT,
] as const

async function admin(request: NextRequest) {
  const contributor = await getContributor(request)
  if (!contributor) return { error: NextResponse.json({ error: "Authentication required" }, { status: 401 }) }
  if (contributor.type !== "user" || contributor.role !== "ADMIN") {
    return { error: NextResponse.json({ error: "Admin role required" }, { status: 403 }) }
  }
  return { contributor }
}

/** Read only the public Forge dials needed to conduct and verify the ceremony. */
export async function GET(request: NextRequest) {
  const auth = await admin(request)
  if ("error" in auth) return auth.error
  const state = foldState()
  if (!state) return NextResponse.json({ error: "Record state unavailable" }, { status: 503 })
  return NextResponse.json({
    seq: state.seq,
    dials: Object.fromEntries(FORGE_DIALS.map(key => [key, state.dials[key] ?? null])),
  })
}

/**
 * A browser-authenticated generic dial console is too broad an authority surface: DIAL_SET changes
 * canonical governance immediately. Keep status reads here, but require an explicit offline,
 * evidence-bound ceremony for every future write.
 */
export async function POST(request: NextRequest) {
  const auth = await admin(request)
  if ("error" in auth) return auth.error
  return NextResponse.json({
    error: "retired — governance dials require an offline, evidence-bound ceremony and explicit keeper approval",
  }, { status: 410 })
}
