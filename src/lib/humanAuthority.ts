import { createHash } from "node:crypto"
import { prisma } from "./prisma"
import { resolveHouse, resolveRecordedHouse, type HouseInfo } from "./house"
import { commandState } from "./recordRuntime"
import { canFoundHouse, verifySession } from "./worldSession"

/**
 * The human authority used by scarce/inert human surfaces.
 *
 * `identity` is the one canonical pseudonym a new record fact should hash. `aliases` contains
 * older credential-, seat-, and signer-scoped pseudonyms that may already own a gallery fact or
 * nudge hand, and `signer` is present when a recorded House can seal directly. Raw World subjects
 * remain server-side.
 */
export type HumanAuthority = {
  identity: string
  aliases: string[]
  signer: string | null
  basis: "house" | "proof-of-human" | "user" | "capability"
}

export type HumanAuthorityError = { error: string; status: number }
export type HumanAuthorityResult = HumanAuthority | HumanAuthorityError

const credentialHash = (subject: string) => createHash("sha256").update(subject).digest("hex")
const unique = (values: string[]) => [...new Set(values.filter(Boolean))]

/** A House, rather than any one credential scoped to it, is the stable human identity. */
async function houseAuthority(
  house: HouseInfo,
  presentedIdentity: string,
): Promise<HumanAuthorityResult> {
  if (!house.fingerprint) {
    return { error: "the linked House has no canonical signing identity", status: 503 }
  }

  const state = commandState()
  // Under the record door, a missing fold makes it impossible to distinguish active aliases from
  // revoked/local-only rows. Do not turn that uncertainty into another human hand.
  if (!state && process.env.FLIP_WRITES === "1") {
    return { error: "canonical fold state is unavailable; human authority cannot be resolved", status: 503 }
  }

  let rows: { nullifier: string }[]
  try {
    rows = await prisma.houseAlias.findMany({
      where: { houseId: house.id },
      select: { nullifier: true },
      orderBy: { createdAt: "asc" },
    })
  } catch {
    // Alias enumeration is load-bearing for gallery deduplication. Continuing with only the
    // presented alias would let the same House create a second apparent human after a DB outage.
    return { error: "House credential aliases are unavailable; human authority cannot be resolved", status: 503 }
  }

  const recordedAliases = rows.map(row => row.nullifier)
  if (state) {
    const expectedHashes = new Set(Object.entries(state.credentialToHouse)
      .filter(([, houseId]) => houseId === house.id)
      .map(([hash]) => hash))
    const actualHashes = new Set(recordedAliases.map(credentialHash))
    // Query success is not completeness. A deleted historical raw alias cannot be inverted from
    // its canonical hash, so proceeding would forget any old nudge/Gallery identity derived from
    // that subject and could furnish another hand or voter through a surviving credential. Require
    // the private join material to match the House's complete append-only claim set exactly. This
    // intentionally blocks one known staging House whose old revoked alias needs witnessed recovery.
    const complete = actualHashes.size === recordedAliases.length &&
      actualHashes.size === expectedHashes.size &&
      [...actualHashes].every(hash => expectedHashes.has(hash))
    if (!complete) {
      return { error: "House credential history is incomplete; human authority cannot be resolved", status: 503 }
    }
    // Revocation closes a credential as a login capability; it does not erase the permanent fact
    // that the identity belonged to this House. The complete alias roster remains necessary for
    // scarcity and Gallery deduplication.
  }

  // Before House canonicalization, an application User wrote Gallery identity `user:<id>` and a
  // registered-user nudge was actor-owned by that seat's chain fingerprint. Both paths belong to
  // the same human once the seat is recorded in this House. Include the fold-derived forms for
  // every caller (World or User); adding them only when the User credential itself is presented
  // would let switching back to World refill the hand/create another apparent gallery person.
  const recordedSeats = state
    ? Object.values(state.actors).filter(actor =>
      actor.entityType === "user" && actor.houseId === house.id,
    )
    : []
  const seatAliases = recordedSeats.flatMap(actor => [`user:${actor.entityId}`, actor.fp])

  return {
    identity: `house:${house.id}`,
    // Canonical first makes new writes deterministic. Under the record door the exact alias check
    // above proves the private join is caught up before any human-scoped write can proceed.
    aliases: unique([`house:${house.id}`, presentedIdentity, ...recordedAliases, ...seatAliases]),
    signer: house.fingerprint,
    basis: "house",
  }
}

async function linkedWorldAuthority(subject: string): Promise<HumanAuthorityResult | null> {
  const state = commandState()
  const hash = credentialHash(subject)
  if (state?.revokedCredentials[hash]) {
    return { error: "this House credential has been revoked — sign in with an active linked credential", status: 403 }
  }
  const house = await resolveHouse(subject)
  if (house) return houseAuthority(house, subject)
  // A permanent credential claim with no resolvable House is projection incoherence, not an
  // invitation to reuse the same v4 grant as an unseated human.
  if (state?.credentialToHouse[hash]) {
    return { error: "this credential's House disagrees with the canonical record", status: 503 }
  }
  if (!state && process.env.FLIP_WRITES === "1") {
    return { error: "canonical fold state is unavailable; human authority cannot be resolved", status: 503 }
  }
  return null
}

/**
 * A signed World session is an authentication credential, not automatically a unique-human
 * credential. Linked wallet/continuity/legacy subjects inherit their House's one hand. An
 * unlinked subject must carry the signed `fnd` bit minted only from an accepted v4 PoH result.
 */
export async function sessionHumanAuthority(token: string): Promise<HumanAuthorityResult> {
  const subject = verifySession(token)
  if (!subject) return { error: "session invalid or expired — sign in again", status: 401 }

  const linked = await linkedWorldAuthority(subject)
  if (linked) return linked
  if (!canFoundHouse(token)) {
    return {
      error: "this sign-in proves continuity or wallet control, not one unique human — link an existing House or complete a World ID 4.0 proof-of-human",
      status: 403,
    }
  }
  return { identity: subject, aliases: [subject], signer: null, basis: "proof-of-human" }
}

/**
 * A current application human seat is born bound to a House (Law 38b). Historical unhoused User
 * rows remain record facts, but password/API-key possession is not proof of unique humanity and
 * cannot mint a prospective Law 33/gallery identity. Once a seat names a House, both
 * authentication paths collapse to it; silently falling back to `user:<id>` on an absent/broken
 * House projection would create a second hand.
 */
export async function userHumanAuthority(userId: string): Promise<HumanAuthorityResult> {
  let user: { houseId: string | null } | null
  try {
    user = await prisma.user.findUnique({ where: { id: userId }, select: { houseId: true } })
  } catch {
    return { error: "human seat state is unavailable", status: 503 }
  }
  if (!user) return { error: "human session no longer names a seat", status: 401 }

  const legacyIdentity = `user:${userId}`
  if (!user.houseId) {
    return {
      error: "this historical account is not a House-linked human seat — sign in with World ID and link its House before using human powers",
      status: 403,
    }
  }

  const house = await resolveRecordedHouse(user.houseId)
  if (!house) {
    return { error: "the human seat's House disagrees with the canonical record", status: 503 }
  }
  const authority = await houseAuthority(house, legacyIdentity)
  if ("error" in authority) return authority
  return { ...authority, aliases: unique([...authority.aliases, legacyIdentity]) }
}

export function capabilityHumanAuthority(identity: string): HumanAuthority {
  return { identity, aliases: [identity], signer: null, basis: "capability" }
}
