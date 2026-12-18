import { createHash, randomBytes } from "node:crypto"
import { prisma } from "./prisma"
import { ensureChainKey } from "./chain"
import { submitCommand } from "../command/door"
import { submitCeremonyCommand } from "../command/ceremony-command"
import { commandState } from "./recordRuntime"

/**
 * The house, corrected: a permanent chain entity that personhood proofs attest TO.
 *
 * A nullifier is a scoped pseudonym — it changes with proof family, action, protocol
 * version. So the house cannot BE a nullifier; instead the house holds its own ed25519
 * key (a chain entity like any agent), and each credential that vouches for it is an
 * on-chain `house-vouch:<nullifier>` ATTESTATION signed by the house's own key. The note
 * carries `anchor=h_<derived>` — the legacy nullifier-derived anchor — so every historical
 * entity-bind that named that anchor resolves to the house with no rewriting.
 *
 * Sybil rule: a nullifier may back at most ONE house (DB unique + chain one-block-per-act).
 */

const sha256 = (v: string) => createHash("sha256").update(v).digest("hex")

type HouseCredentialLockRuntime = typeof globalThis & {
  __systemaHouseCredentialChainsV1?: Map<string, Promise<unknown>>
}
const lockRuntime = globalThis as HouseCredentialLockRuntime
const credentialChains = lockRuntime.__systemaHouseCredentialChainsV1 ??= new Map<string, Promise<unknown>>()

/**
 * Serialize House mutations made through one authenticated credential in this application
 * runtime. Founding with an additional uniqueness proof and redeeming a recovery code otherwise
 * have a split-brain race: each can observe the continuity credential as unbound, then attach its
 * two credential subjects to different Houses. The canonical command writer serializes events,
 * but it cannot know those two unlinkable World subjects belong to the same ceremony.
 *
 * The map key is a digest so long-lived raw World subjects are not retained as diagnostic state.
 * Deployment remains deliberately single-writer/single-app-runtime; a future multi-replica app
 * must replace this with a distributed lock or a composite protocol command.
 */
export async function withHouseCredentialLock<T>(credential: string, work: () => Promise<T>): Promise<T> {
  const key = sha256(credential)
  const prior = credentialChains.get(key) ?? Promise.resolve()
  const running = prior.catch(() => undefined).then(work)
  credentialChains.set(key, running)
  try {
    return await running
  } finally {
    if (credentialChains.get(key) === running) credentialChains.delete(key)
  }
}

/** The kingdom refused a founding the door had already begun. Rare by construction. */
export class HouseRefused extends Error {}

export const legacyAnchor = (nullifier: string) => "h_" + nullifier.slice(2, 18)

export type HouseInfo = { id: string; label: string; fingerprint: string | null }

/**
 * Resolve one House by its stable resource id, but only when both the canonical fold and the
 * local signing projection identify the same recorded entity.
 *
 * This is deliberately stricter than an ordinary database lookup.  A DB-first founding
 * ceremony can die after HOUSE_FOUNDED reaches the record but before its continuity credential
 * is linked.  The retry already holds the encrypted ceremony plan and therefore knows the exact
 * deterministic House id it created; recognizing that recorded resource lets it finish the
 * alias without trying to spend the one-use World proof a second time.  A half-created local row
 * whose event never landed is not recovery evidence and must not pass this function.
 */
export async function resolveRecordedHouse(houseId: string): Promise<HouseInfo | null> {
  const folded = commandState()
  const recorded = folded?.houses[houseId]
  if (!recorded) return null
  const actor = folded?.actors[recorded.keyFp]
  if (!actor || actor.entityType !== "house" || actor.entityId !== houseId) return null

  const [house, key] = await Promise.all([
    prisma.house.findUnique({ where: { id: houseId } }),
    prisma.chainKey.findUnique({ where: { ownerType_ownerId: { ownerType: "house", ownerId: houseId } } }),
  ])
  if (!house || !key || house.label !== recorded.label || key.fingerprint !== recorded.keyFp) return null
  return { id: house.id, label: house.label, fingerprint: key.fingerprint }
}

export async function resolveHouse(nullifier: string): Promise<HouseInfo | null> {
  const credentialHash = sha256(nullifier)
  const folded = commandState()
  if (folded) {
    const houseId = folded.credentialToHouse[credentialHash]
    if (!houseId || folded.revokedCredentials[credentialHash]) return null
    const house = folded.houses[houseId]
    if (!house || !folded.actors[house.keyFp] || folded.actors[house.keyFp].entityType !== "house") return null
    return { id: house.id, label: house.label, fingerprint: house.keyFp }
  }
  // Once the record door is selected, loss of its fold is an authentication failure.  A stale
  // private alias must never become a fallback capability while the writer is halted.
  if (process.env.FLIP_WRITES === "1") return null

  // Historical/non-flipped compatibility only.  Production boots with the record door and never
  // reaches this database-era identity path. Raw aliases are retained after revocation so old
  // nudge/gallery identities remain joinable; presence is therefore not access authority. When
  // the public lifecycle projection exists, it must say ACTIVE and name the same House.
  const a = await prisma.houseAlias.findUnique({ where: { nullifier }, include: { house: true } })
  if (!a) return null
  const claim = await prisma.houseCredential.findUnique({ where: { credentialHash } })
  // Release-era access always has two independent representations: the retained private subject
  // used for lookup and the public, replayable lifecycle claim. A missing claim is not a legacy
  // permission; it is an incomplete migration/projection and therefore fails closed.
  if (!claim || claim.status !== "ACTIVE" || claim.houseId !== a.houseId) return null
  const key = await prisma.chainKey.findUnique({ where: { ownerType_ownerId: { ownerType: "house", ownerId: a.houseId } } })
  return { id: a.houseId, label: a.house.label, fingerprint: key?.fingerprint ?? null }
}

/**
 * House labels are user-supplied and are interpolated into the on-chain vouch note, which the
 * chain parses for `anchor=…`. Strip the note's structural characters (`|`, `=`) and anything
 * non-printable so a label can never inject a field; the chain's parser is anchored too, so
 * this is the second of two locks.
 */
export function sanitizeLabel(raw: string): string {
  return raw
    .normalize("NFKC")                        // fold compatibility/homoglyph forms first
    .replace(/[|=]/g, " ")                    // the vouch note's field separators
    .replace(/[\u0000-\u001f\u007f]/g, "")    // control characters
    .replace(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "") // zero-width + bidi overrides
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40)
}

/**
 * THE LABEL RULE (keeper's ruling 2026-08-19) — a label is a PSEUDONYM.
 *
 * Labels ride in the event log, and the log is append-only, hash-chained, and headed for
 * publication. There is no redaction path: a name that lands is public permanently. So the rule
 * is that a seat, house or agent is named by something chosen, not by who someone is.
 *
 * WHAT THIS FUNCTION ENFORCES IS NARROWER THAN THE RULE, AND SAYS SO. It refuses the shapes that
 * are mechanically detectable — an address, a phone number, a link, a chain identity. It CANNOT
 * detect a real human name: the three "Firstname Lastname" labels in the kingdoms today are
 * "Prometheus Corporealis", "Probe House" and "House Claggett", and no test distinguishes those
 * from a birth certificate. Claiming otherwise would be the Amendment 7 §7G failure again —
 * advertising a rule nothing enforces. The undetectable half is carried by the words at the
 * door and in the orientation, where a person can actually act on it.
 *
 * Returns a refusal reason, or null when the label is acceptable.
 */
export function labelRefusal(raw: string): string | null {
  const l = sanitizeLabel(raw)
  if (!l) return null // empty falls through to the generated default, which is already a pseudonym
  const shapes: [RegExp, string][] = [
    [/[\w.+-]+@[\w-]+\.[\w.]{2,}/, "an email address"],
    [/https?:\/\/|\bwww\./i, "a link"],
    [/(?:\+?\d[\s().-]?){9,}/, "something shaped like a phone number"],
    [/0x[0-9a-fA-F]{8,}/, "a chain address or nullifier"],
  ]
  for (const [re, what] of shapes) {
    if (re.test(l)) {
      return `a label may not contain ${what} — it is written into the public, permanent record and cannot be taken back. Choose a name you are happy to be known by forever.`
    }
  }
  return null
}

export async function foundHouse(
  nullifier: string, label?: string, credentialKind: "uniqueness" | "wallet" = "uniqueness", commandId?: string,
  plannedHouseId?: string | null,
): Promise<HouseInfo & { vouched: boolean }> {
  const name = sanitizeLabel(label || "") || "house-" + nullifier.slice(2, 8)
  let house = plannedHouseId ? await prisma.house.findUnique({ where: { id: plannedHouseId } }) : null
  if (house && house.label !== name) throw new Error("the planned house id is already bound to a different label")
  if (!house) {
    house = await prisma.house.create({ data: { ...(plannedHouseId ? { id: plannedHouseId } : {}), label: name } })
  }
  let key: Awaited<ReturnType<typeof ensureChainKey>>
  try {
    key = await ensureChainKey("house", house.id, name)
    const alias = await prisma.houseAlias.findUnique({ where: { nullifier } })
    if (alias && alias.houseId !== house.id) throw new Error("this credential already backs another house")
    if (!alias) await prisma.houseAlias.create({ data: { nullifier, houseId: house.id, source: "signin" } })
  } catch (err) {
    // A concurrent/retried ceremony may already have crossed the append boundary. Canonical
    // history wins over local compensation: leave its operational rows for repair/recovery.
    if (await resolveRecordedHouse(house.id)) throw err
    // No half-founded houses: a failed key or alias write must release the credential and slot.
    await prisma.houseAlias.deleteMany({ where: { houseId: house.id } }).catch(() => null)
    await prisma.chainKey.deleteMany({ where: { ownerType: "house", ownerId: house.id } }).catch(() => null)
    await prisma.house.delete({ where: { id: house.id } }).catch(() => null)
    throw err
  }

  // The house enters the LOG (2026-08-17). Before this, a house founded after the cut existed
  // in Postgres alone, so every agent and seat it tried to mint named a house the fold had
  // never heard of and was refused — the door said welcome and the kingdom said who are you.
  // The credential is HASHED here exactly as the genesis exporter hashes it (D2), so the
  // sybil line — one credential, one house — is the same line on both sides of the cut.
  const r = await submitCeremonyCommand("HOUSE_FOUNDED", key.fingerprint, {
    houseId: house.id, label: name, credentialHash: sha256(nullifier), credentialKind, publicKey: key.publicKey,
  }, commandId)
  if (!r.accepted) {
    const recorded = await resolveRecordedHouse(house.id)
    const foldedHouse = commandState()?.houses[house.id]
    if (recorded && foldedHouse?.credentialHashes.includes(sha256(nullifier))) {
      return { ...recorded, vouched: true }
    }
    await prisma.houseAlias.deleteMany({ where: { houseId: house.id } })
    await prisma.chainKey.deleteMany({ where: { ownerType: "house", ownerId: house.id } })
    await prisma.house.delete({ where: { id: house.id } }).catch(() => {})
    throw new HouseRefused(r.reason ?? "the kingdom refused this house")
  }
  return { id: house.id, label: name, fingerprint: key.fingerprint, vouched: true }
}

export async function linkNullifier(nullifier: string, houseId: string, commandId?: string): Promise<{ ok: boolean; error?: string; vouched?: boolean }> {
  const credentialHash = sha256(nullifier)
  const folded = commandState()
  const foldedBacking = folded?.credentialToHouse[credentialHash]
  if (foldedBacking && foldedBacking !== houseId) {
    return { ok: false, error: "this credential already backs another house — one house per credential" }
  }
  const existing = await prisma.houseAlias.findUnique({ where: { nullifier } })
  if (existing) {
    if (existing.houseId !== houseId) return { ok: false, error: "this credential already backs another house — one house per credential" }
    // The append-only claim and the revocable login capability are separate facts.  A raw alias
    // surviving locally must not short-circuit the recorded re-link needed to reopen a revoked (or
    // never recorded) credential.
    if (foldedBacking === houseId && !folded?.revokedCredentials[credentialHash]) return { ok: true, vouched: true }
  }
  const house = await prisma.house.findUnique({ where: { id: houseId } })
  if (!house) return { ok: false, error: "no such house" }
  const createdAlias = !existing
  if (createdAlias) await prisma.houseAlias.create({ data: { nullifier, houseId, source: "link" } })
  // The alias joins the log too — the credential map is what the fold's sybil rule reads.
  const keyRow = await prisma.chainKey.findFirst({ where: { ownerType: "house", ownerId: houseId } })
  if (!keyRow) {
    if (createdAlias) await prisma.houseAlias.deleteMany({ where: { nullifier } })
    return { ok: false, error: "house has no signing identity — alias was not added" }
  }
  if (folded && folded.houses[houseId]?.keyFp !== keyRow.fingerprint) {
    if (createdAlias) await prisma.houseAlias.deleteMany({ where: { nullifier } })
    return { ok: false, error: "house signing identity disagrees with the canonical fold" }
  }
  const r = await submitCommand("HOUSE_ALIAS_ADDED", keyRow.fingerprint, {
    houseId, credentialHash, source: "link",
  }, commandId)
  if (!r.accepted) {
    // If the append succeeded but its HTTP acknowledgement was lost/incoherent, never erase the
    // private join needed by the canonical claim. An active fold is a complete success; a closed
    // or otherwise inconsistent same-House claim remains retryable operational debt.
    const recorded = await resolveHouse(nullifier)
    if (recorded?.id === houseId) return { ok: true, vouched: true }
    if (commandState()?.credentialToHouse[credentialHash] === houseId) {
      return { ok: false, error: "the credential claim is recorded but not active — retry after canonical lifecycle repair" }
    }
    if (createdAlias) await prisma.houseAlias.deleteMany({ where: { nullifier } })
    return { ok: false, error: r.reason }
  }
  return { ok: true, vouched: true }
}

/**
 * Short-lived link codes: a trusted signed-in device mints one; ONE new credential redeems it.
 *
 * ONE-SHOT (2026-08-06). redeemLinkCode used to read the map and return without deleting, so a
 * code stayed live for its whole ten minutes and admitted UNLIMITED credentials — and an alias
 * is not a guest: it reads the house, spends its agent slots, and mints further codes. A code
 * that outlives its use is a house key left in the door. It is now taken out of the map the
 * instant it is read (synchronously, before any await, so two simultaneous redemptions cannot
 * both hold it) and put back only if the link itself fails. Sixteen bytes, not four: this is a
 * bearer credential for a house, and it belongs in the same entropy class as the wallet nonce.
 */
// The code is minted by /api/house/link-code and redeemed by /api/house/link, and Next compiles
// those routes into separate module graphs: a module-local Map gave each route its own, so every
// real code was "unknown" at redemption. One map per process, like the credential lock above.
type LinkCodeRuntime = typeof globalThis & {
  __systemaHouseLinkCodesV1?: Map<string, { houseId: string; exp: number }>
}
const linkCodes = (globalThis as LinkCodeRuntime).__systemaHouseLinkCodesV1 ??=
  new Map<string, { houseId: string; exp: number }>()
const normCode = (code: unknown) => String(code ?? "").trim().toLowerCase()

export function mintLinkCode(houseId: string): string {
  for (const [c, v] of linkCodes) if (v.exp < Date.now()) linkCodes.delete(c)
  const code = randomBytes(16).toString("hex")
  linkCodes.set(code, { houseId, exp: Date.now() + 600_000 })
  return code
}

/** Claim a code: returns its house (and original expiry) and CONSUMES it. Call restoreLinkCode
 *  if the link it authorized then fails. */
export function redeemLinkCode(code: string): { houseId: string; exp: number } | null {
  const key = normCode(code)
  const v = linkCodes.get(key)
  if (!v) return null
  linkCodes.delete(key)                     // consumed on read — a losing racer finds nothing
  if (v.exp < Date.now()) return null        // expired: consumed and discarded either way
  return v
}

/** Hand a consumed code back when the link it authorized did not happen — an honest redeemer
 *  who hit "that credential already backs another house" should not lose their one use. The
 *  ORIGINAL expiry rides along: a failed attempt must not extend the code's life. */
export function restoreLinkCode(code: string, claim: { houseId: string; exp: number }): void {
  const key = normCode(code)
  if (!key || linkCodes.has(key) || claim.exp < Date.now()) return
  linkCodes.set(key, claim)
}
