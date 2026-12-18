import { NextRequest, NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { ensureChainKey } from "@/lib/chain"
import { createHash, randomBytes } from "crypto"
import { resolveHouse } from "@/lib/house"

export const dynamic = "force-dynamic"

/**
 * POST /api/auth/eve — internal endpoint called ONLY by the quartermachines auth broker
 * AFTER it has verified an EVE SSO login. Gated by a shared secret so nobody else can open a
 * human session. Since Law 38b Q-c it is a LINK and no longer a MINT. It:
 *   - reads the house this EVE character already vouches for (Law 34; it never writes that vouch),
 *   - finds that house's one seat (Law 38b-i) — never an office (38b-iii),
 *   - issues a fresh API key the broker proxies that human's moves with, clearing only its own
 *     past sessions and leaving the seat's other hands alone.
 * It creates no User, House, seat, identity, or House-vouch credential. It does issue and rotate
 * one bearer API session key for the existing seat. Body: { characterId, characterName }
 *
 * ── HOW THIS DOOR WAS NARROWED, AND WHY ─────────────────────────────────────────────────
 * The shared secret proves "the broker sent this"; it says nothing about WHO. Three times that
 * gap has cost something, and each fix is still standing:
 *
 *   1. UNBOUNDED IDENTITIES (2026-08-06). Any EVE character that walked through quartermachines'
 *      login link became a `User` row — the scarcest thing in the system, minted by a side door.
 *      EVE_ALLOWED_CHARACTER_IDS now names exactly who may come through, and an unset list admits
 *      NOBODY: failing shut costs one person one login; failing open costs the court its meaning.
 *
 *   2. PRIVILEGE BY DRIFT (2026-08-06). The route created users as USER, but its upsert never
 *      revisited the role — so once the character's account was promoted to ADMIN out of band,
 *      this door became an admin-key vending machine for anyone holding the secret. Play and court
 *      are separate identities; the account that plays cannot also be the one that rules.
 *
 *   3. THE MINT ITSELF (2026-08-12, Law 38b Q-c). Both fixes above narrowed WHO could be minted
 *      while leaving the minting. Law 38b put one seat per house on the front door, which a door
 *      that creates its own Users simply walks around — the same side door Law 38 closed for
 *      agents, left standing open for humans. So the mint is gone: this door now reads a vouch it
 *      cannot write, and seats the human the house already seated. Lock 2 survives inside it, as
 *      the seat's own definition rather than a separate check — an office is not a seat.
 */
const ALLOWED_CHARACTER_IDS = new Set(
  (process.env.EVE_ALLOWED_CHARACTER_IDS || "").split(",").map(s => s.trim()).filter(Boolean),
)

export async function POST(req: NextRequest) {
  const secret = process.env.EVE_AUTH_SHARED_SECRET
  if (!secret || req.headers.get("x-auth-secret") !== secret) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 })
  }

  const { characterId, characterName } = await req.json()
  if (!characterId || typeof characterName !== "string" || !characterName.trim()) {
    return NextResponse.json({ error: "characterId and characterName required" }, { status: 400 })
  }

  // Lock 1 — only named characters. Fails shut when the list is unset or empty.
  if (!ALLOWED_CHARACTER_IDS.has(String(characterId))) {
    console.error(`eve auth: character ${characterId} is not in EVE_ALLOWED_CHARACTER_IDS — refused`)
    return NextResponse.json({
      error: "this EVE character is not admitted to Systema. The record's human seats are not self-service (Law 31); ask the keeper.",
    }, { status: 403 })
  }

  const name = characterName.trim()

  // THE DOOR IS A LINK, NOT A MINT (Law 38b Q-c, ratified 2026-08-12, block 21945).
  //
  // It used to upsert a `User` on a synthetic email — a second mint, outside the one-seat-per-house
  // cap that 38b-i put on the front door, and the same side door Law 38 closed for agents left
  // standing open for humans. A User row is what Law 31 counts as the human whose concurrence
  // seals a contest; a shared secret must not be able to manufacture one.
  //
  // So the EVE character is what Law 34 says a credential is: a witness, never a name. It vouches
  // for a house or it vouches for nothing. This door reads that vouch — it never writes one,
  // because self-service linking would let the shared secret attach a character to a household.
  // Linking is the keeper's ceremony from a signed-in session (a link code), or the bootstrap.
  const credential = `eve:${characterId}`
  // Raw HouseAlias rows are retained after revocation as historical deduplication material. Only
  // resolveHouse's canonical lifecycle check may decide whether this credential still opens a
  // House; row presence by itself is deliberately powerless.
  const house = await resolveHouse(credential)
  if (!house) {
    console.error(`eve auth: ${credential} vouches for no house — refusing to mint one`)
    return NextResponse.json({
      error: "this EVE character vouches for no house. It is a credential, not an entry: link it to your house from a signed-in session (Law 34's link ceremony), and the door will seat you there.",
    }, { status: 409 })
  }

  // The seat that already exists — one per house (Law 38b-i), and never an office (38b-iii),
  // which is also what the old Lock 2 was reaching for: a shared secret must never produce a
  // court key. The role filter here IS that lock, expressed as the seat's own definition.
  const seat = await prisma.user.findFirst({
    where: { houseId: house.id, role: "USER" },
    select: { id: true, displayName: true },
    orderBy: { createdAt: "asc" },
  })
  if (!seat) {
    return NextResponse.json({
      error: "this house has not seated its human yet (Law 38b-i) — mint the seat from a signed-in session, then sign in here.",
    }, { status: 409 })
  }

  // Fingerprint on the chain — the seat has one already; this is idempotent.
  const key = await ensureChainKey("user", seat.id, seat.displayName ?? name)

  // Mint the session key FIRST, then sweep — the old order could leave the human with no working
  // key and no way back in (2026-08-07). What changed today is the REACH of the sweep: it used to
  // drop every other key this user held, which meant a login here silently revoked the seat's own
  // key (Law 38b-i's, minted at the front door). A seat may legitimately hold more than one hand;
  // this door owns only the one it issues, so it clears only its own past sessions.
  const rawKey = randomBytes(32).toString("hex")
  const fresh = await prisma.apiKey.create({
    data: { keyHash: createHash("sha256").update(rawKey).digest("hex"), label: `${name} — EVE session`, userId: seat.id },
  })
  await prisma.apiKey.deleteMany({
    where: { userId: seat.id, id: { not: fresh.id }, label: { endsWith: "— EVE session" } },
  })

  return NextResponse.json({ userId: seat.id, displayName: seat.displayName ?? name, fingerprint: key.fingerprint, apiKey: rawKey })
}
