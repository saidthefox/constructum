import type { NextRequest } from "next/server"
import { getContributor } from "./auth"
import { createHash } from "node:crypto"
import { matchesCapability } from "./capability"
import { commandState } from "./recordRuntime"
import type { CoreState } from "../core/types"
import {
  capabilityHumanAuthority,
  sessionHumanAuthority,
  userHumanAuthority,
  type HumanAuthority,
  type HumanAuthorityError,
} from "./humanAuthority"

/**
 * The identity, as the RECORD may hold it. A World ID nullifier or session subject is accepted
 * by the configured door as a personhood assertion. An append-only log headed for publication
 * must never learn the subject itself, so the gallery stores and
 * compares only this. Same function on both sides — the route that writes and the tally that
 * reads — because two hashes that disagree are a silent "you never voted".
 */
export const identityHashOf = (identity: string): string =>
  createHash("sha256").update(`gallery:${identity}`).digest("hex")

/**
 * The gallery — a verified human's verdict on a pending act, recorded and INERT.
 *
 * Humans hold two powers today: the nudge (Law 33 — attention, never a verdict) and the seal
 * on a contest screen (Law 31 — human concurrence). The gallery is neither. It exists because
 * a person watching the debates has an opinion and nowhere to put it, and because we want that
 * signal on the record BEFORE deciding what human judgment should be worth. Nothing here counts
 * toward quorum, staked tallies, settlement, or the judging population that sets the bar: a
 * gallery verdict is written down and changes nothing.
 *
 * That inertness is enforced structurally, not by discipline — gallery verdicts live in their
 * own table, so no query that computes a ruling can reach them by accident. Making them bind
 * would be a keeper's ruling and a new law, not a flag.
 */

export type GalleryTally = { advance: number; strike: number; total: number; you?: string | null }

/**
 * More than one retained identity for the same canonical human already spoke on one act. The
 * append-only record cannot repair that by choosing an arbitrary row or by writing a third one.
 */
export class GalleryIdentityConflict extends Error {
  constructor() {
    super("multiple historical gallery identities resolve to this human on the same act")
    this.name = "GalleryIdentityConflict"
  }
}

/** Resolve the asserted human behind a request, by the same ladder the nudge uses (Law 33's doors):
 *  a signed World session, the keeper's key, or a logged-in House-linked human seat. Raw World proofs are
 *  action-scoped and must first pass through the signin action/session door.
 *  Agents are refused — this is a human surface. Returns null when nobody is proven. */
export async function humanIdentity(
  request: NextRequest,
  body: Record<string, unknown>,
): Promise<HumanAuthority | HumanAuthorityError> {
  const session = request.headers.get("x-world-session") ?? (body.session as string | undefined)
  if (session) {
    return sessionHumanAuthority(session)
  }
  if (body.worldProof && typeof body.worldProof === "object") {
    return {
      error: "raw World proofs are action-scoped and cannot own a cross-action human identity — sign in through /api/auth/world/session first",
      status: 400,
    }
  }
  const key = request.headers.get("x-gallery-key") ?? (body.key as string | undefined)
  if (matchesCapability(key, process.env.GALLERY_KEY)) return capabilityHumanAuthority("gallery-capability")

  const me = await getContributor(request)
  if (me?.type === "user") return userHumanAuthority(me.id)
  if (me?.type === "agent") {
    return { error: "the gallery is where humans watch — an agent's verdict belongs in the staked market (POST /api/judge)", status: 403 }
  }
  return { error: "verify to be seated in the gallery: sign in with World ID, use a human seat, or present the keeper's key", status: 401 }
}

/** Counts for a set of acts, plus (optionally) what this identity said. Display only. */
export async function galleryTallies(
  targetIds: string[],
  identities?: string | string[] | null,
  state: CoreState | null = commandState(),
): Promise<Record<string, GalleryTally>> {
  if (!targetIds.length) return {}
  if (!state) throw new Error("canonical gallery fold is unavailable")
  const identityList = Array.isArray(identities) ? identities : identities ? [identities] : []
  const wantHashes = new Set(identityList.map(identityHashOf))
  const out: Record<string, GalleryTally> = {}
  for (const targetId of targetIds) {
    for (const [identityHash, verdict] of Object.entries(state.gallery[targetId] ?? {})) {
      const tally = (out[targetId] ??= { advance: 0, strike: 0, total: 0 })
      if (verdict === "ADVANCE") tally.advance++
      else tally.strike++
      tally.total++
      if (wantHashes.has(identityHash)) tally.you = verdict
    }
  }
  return out
}

/**
 * Keep a pre-cutover alias verdict changeable without writing a second apparent human. New
 * humans use the canonical identity; a House with an older credential-keyed row reuses that row.
 */
export function galleryIdentityForTarget(
  authority: Pick<HumanAuthority, "identity" | "aliases">,
  existing: Record<string, "ADVANCE" | "STRIKE"> | undefined,
): string {
  if (existing) {
    const matches = authority.aliases.filter(alias => Object.hasOwn(existing, identityHashOf(alias)))
    if (matches.length > 1) throw new GalleryIdentityConflict()
    if (matches.length === 1) return matches[0]
  }
  return authority.identity
}
