import { NextRequest, NextResponse } from "next/server"
import { commandId } from "@/command/http-idempotency"
import { createHash } from "node:crypto"
import { getContributor } from "@/lib/auth"
import { flipped, submitCommand } from "../../../../command/door"
import { commandState } from "@/lib/recordRuntime"

/**
 * POST /api/admin/revoke-credential { nullifier }  — close one credential's access to its house.
 *
 * Revocation used to be a DELETE against house_alias, which closed the door and told the record
 * nothing: the fold kept believing the credential was live, and no instrument compared the two.
 * It goes through the log now, so the act is on the record like every other act.
 *
 * The fold KEEPS the claim. `credentialToHouse` is Law 38's sybil binding — if a claim could be
 * forgotten, the same human could unlink and found a second house. Only the ability to sign in
 * ends here, and the reducer refuses to revoke a house's LAST credential, because a house nobody
 * can enter can never be re-entered: the sybil map would refuse the re-claim.
 *
 * Keeper-only for now. Who may revoke their OWN household's credentials, and with what
 * confirmation, is a product decision that belongs with onboarding rather than with this plumbing.
 */
export async function POST(request: NextRequest) {
  const contributor = await getContributor(request)
  if (!contributor) return NextResponse.json({ error: "Authentication required" }, { status: 401 })
  if (contributor.type !== "user" || contributor.role !== "ADMIN") {
    return NextResponse.json({ error: "Admin role required" }, { status: 403 })
  }
  if (!flipped()) return NextResponse.json({ error: "the command door is closed on this instance" }, { status: 503 })

  const body = await request.json().catch(() => ({}))
  const nullifier = typeof body.nullifier === "string" ? body.nullifier : ""
  const credentialHash = typeof body.credentialHash === "string" ? body.credentialHash
    : nullifier ? createHash("sha256").update(nullifier).digest("hex") : ""
  if (!credentialHash) return NextResponse.json({ error: "pass the nullifier (preferred) or its credentialHash" }, { status: 400 })

  const state = commandState()
  const houseId = state?.credentialToHouse[credentialHash]
  if (!houseId) return NextResponse.json({ error: "the record knows no such credential" }, { status: 404 })
  const houseFp = state?.houses[houseId]?.keyFp
  if (!houseFp) return NextResponse.json({ error: "that house has no key to sign the revocation" }, { status: 409 })

  const r = await submitCommand("ALIAS_REVOKED", houseFp, { credentialHash, houseId }, commandId(request))
  if (!r.accepted) return NextResponse.json({ error: `the kingdom refused the revocation: ${r.reason}` }, { status: 409 })
  return NextResponse.json({
    ok: true, seq: r.seq, houseId,
    note: "access closed. The Law 38 claim stands — this credential can never found another house.",
  })
}
