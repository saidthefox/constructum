import { NextRequest, NextResponse } from "next/server"
import { randomBytes } from "node:crypto"
import { mintSession } from "@/lib/worldSession"
import { nudgeHand, nudgeIdentityAliases } from "@/lib/nudge"
import { resolveHouse } from "@/lib/house"
import { verifySiweMessage } from "@worldcoin/minikit-js/siwe"
import { getIsUserVerified } from "@worldcoin/minikit-js/address-book"
import { foldState } from "@/command/door"
import { sessionHumanAuthority } from "@/lib/humanAuthority"

/**
 * Mini-app login: inside World App the page speaks MiniKit, and sign-in is walletAuth —
 * a SIWE signature from the user's World App wallet. GET → { nonce } (10-minute,
 * one-shot). POST { payload, nonce } → verified SIWE → session whose subject is
 * `wallet:<address>` — one more credential scope that aliases onto a house exactly like
 * a nullifier does. The house outlives them all.
 *
 * The SIWE message is authority, not decoration.  A valid signature over another site's domain
 * must never mint a Systema session: without that binding, any origin could fetch our CORS-open
 * nonce, ask a verified World wallet to sign under its own name, and redeem the result here.  The
 * release runtime therefore supplies one exact public HTTPS origin, and this route checks the
 * signed domain, URI origin, statement, SIWE version, and World Chain id before accepting it.
 *
 * PERSONHOOD (2026-07-27). SIWE alone proves only "someone holds this private key" — it
 * is plain ecrecover, so any freshly generated keypair minted a full session and could
 * found a house. That made the sybil bound "one attacker, unbounded houses" rather than
 * one House per accepted identity anchor in the configured kingdom/World namespace. Every wallet
 * sign-in now also checks the World address book. This is a
 * sign-in eligibility signal for that address, not a unique-human nullifier and not a proof that
 * two wallets are different people; wallet sessions therefore cannot found or own a separate
 * Law 33 hand. WALLET_AUTH_ANY=1 relaxes the address-book check for local testing only.
 */

const cors = (d: unknown, s = 200) => {
  const r = NextResponse.json(d as object, { status: s })
  r.headers.set("Access-Control-Allow-Origin", "*")
  r.headers.set("Cache-Control", "no-store, private")
  return r
}
export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET,POST",
    "Access-Control-Allow-Headers": "content-type",
    "Cache-Control": "no-store, private",
  } })
}

const nonces = new Map<string, number>() // nonce → expiry
const MAX_PENDING_NONCES = 4096
const WALLET_STATEMENT = "Enter Systema Constructum as yourself."

function walletAuthBinding(): { origin: string; domain: string } | null {
  const configured = process.env.WORLD_WALLET_AUTH_ORIGIN?.trim()
  if (!configured) return null
  try {
    const url = new URL(configured)
    if (url.protocol !== "https:" || url.username || url.password ||
        url.pathname !== "/" || url.search || url.hash || configured !== url.origin) return null
    return { origin: url.origin, domain: url.host }
  } catch {
    return null
  }
}

/** Which binding a refused signature actually carried.
 *
 * A mini app runs in a webview with no address bar, so an operator cannot see which host World App
 * signed for, and the refusal alone cannot say whether the app is misconfigured or the signature
 * genuinely belongs to another site (production sign-in refusal, 2026-09-19). The SIWE domain,
 * URI and chain are public message fields; the address, signature and nonce stay out of this line. */
function logRefusedBinding(
  reason: string,
  data: Record<string, unknown>,
  expected: { origin: string; domain: string },
): void {
  const seen = (value: unknown) =>
    typeof value === "string" ? value.slice(0, 120)
      : typeof value === "number" || typeof value === "bigint" ? String(value)
        : typeof value
  console.warn(
    `world wallet auth refused: ${reason}; signed domain=${seen(data.domain)} uri=${seen(data.uri)} ` +
    `chain=${seen(data.chain_id)}; expected domain=${expected.domain} origin=${expected.origin}`,
  )
}

function siweBindingError(
  data: Record<string, unknown>,
  expected: { origin: string; domain: string },
): string | null {
  // World App signs this field as the bare authority ("example.com", as SIWE specifies) in some
  // versions and as the full origin ("https://example.com") in others — production sign-in was
  // refused for exactly that on 2026-09-19. Accept this site written either way and nothing else:
  // any other host, scheme, port or path still fails, and the URI origin below is checked too.
  if (data.domain !== expected.domain && data.domain !== expected.origin) {
    return "wallet signature names a different domain"
  }
  if (data.statement !== WALLET_STATEMENT) return "wallet signature names a different purpose"
  if (data.version !== "1") return "wallet signature uses an unsupported SIWE version"
  if (String(data.chain_id) !== "480") return "wallet signature is not for World Chain"
  if (typeof data.uri !== "string") return "wallet signature carries no valid URI"
  try {
    if (new URL(data.uri).origin !== expected.origin) return "wallet signature names a different URI origin"
  } catch {
    return "wallet signature carries no valid URI"
  }
  return null
}

export async function GET() {
  if (!walletAuthBinding()) return cors({ error: "wallet authentication origin is not configured" }, 503)
  for (const [n, exp] of nonces) if (exp < Date.now()) nonces.delete(n)
  // The public gateway rate-limits this door, but the app boundary still owns its memory safety.
  // A botnet or accidentally exposed upstream must not grow a ten-minute nonce map without bound.
  if (nonces.size >= MAX_PENDING_NONCES) {
    return cors({ error: "wallet authentication is busy — try again shortly" }, 429)
  }
  const nonce = randomBytes(12).toString("hex")
  nonces.set(nonce, Date.now() + 600_000)
  return cors({ nonce })
}

export async function POST(request: NextRequest) {
  if (!process.env.WORLD_SESSION_SECRET) return cors({ error: "sessions not configured" }, 503)
  const binding = walletAuthBinding()
  if (!binding) return cors({ error: "wallet authentication origin is not configured" }, 503)
  const state = foldState()
  if (!state) return cors({ error: "canonical fold state is unavailable; human standing cannot be resolved", source: "canonical-fold" }, 503)
  const body = await request.json().catch(() => ({}))
  const { payload, nonce } = body
  if (!payload || !nonce) return cors({ error: "payload and nonce required" }, 400)
  const exp = nonces.get(nonce)
  if (!exp || exp < Date.now()) {
    if (typeof nonce === "string") nonces.delete(nonce)
    return cors({ error: "nonce unknown or expired — fetch a fresh one" }, 401)
  }
  nonces.delete(nonce) // one-shot
  try {
    const v = await verifySiweMessage(payload, nonce, WALLET_STATEMENT)
    if (!v.isValid) return cors({ error: "wallet signature failed verification" }, 403)
    const bindingError = siweBindingError(v.siweMessageData as Record<string, unknown>, binding)
    if (bindingError) {
      logRefusedBinding(bindingError, v.siweMessageData as Record<string, unknown>, binding)
      return cors({ error: `${bindingError} — sign-in refused (nothing minted)` }, 403)
    }
  } catch (err) {
    return cors({ error: "wallet signature failed verification: " + String(err).slice(0, 120) }, 403)
  }
  if (!/^0x[0-9a-fA-F]{40}$/.test(String(payload.address || ""))) {
    return cors({ error: "wallet payload carried no valid address — sign-in refused (nothing minted)" }, 400)
  }
  const address = String(payload.address)
  // The signature proved key possession; this checks World's verification signal for the address.
  // It does not prove uniqueness across wallets. Fail CLOSED: if the
  // address book is unreachable we refuse the sign-in rather than mint an unvouched
  // house — World ID sign-in (/api/auth/world/session) remains available meanwhile.
  if (process.env.WALLET_AUTH_ANY !== "1") {
    let verified = false
    try {
      verified = await getIsUserVerified(address)
    } catch (err) {
      return cors({ error: "could not check World ID verification for this wallet — try World ID sign-in: " + String(err).slice(0, 100) }, 503)
    }
    if (!verified) {
      return cors({ error: "this wallet is not a verified World ID holder — verify at an Orb, or sign in with World ID" }, 403)
    }
  }
  const sub = "wallet:" + address.toLowerCase()
  // Verified wallet possession signs the human in, but cannot identify whether their unlinkable
  // World nullifier already backs a House. Founding always performs the converging v4 proof.
  const token = mintSession(sub, "wallet", false)
  if (!token) return cors({ error: "session minting unavailable" }, 503)
  const h = await resolveHouse(sub)
  const authority = await sessionHumanAuthority(token)
  const canExerciseHumanPowers = !("error" in authority)
  const handAliases = !("error" in authority)
    ? [...new Set(authority.aliases.flatMap(alias => nudgeIdentityAliases(alias, authority.signer)))]
    : []
  return cors({
    ok: true, token,
    human: sub,
    house: h ? (h.fingerprint ?? h.id) : null,
    houseLabel: h?.label ?? null,
    needsFounding: !h,
    canExerciseHumanPowers,
    hand: canExerciseHumanPowers ? nudgeHand(state, handAliases) : null,
    ...("error" in authority ? { humanPowerNote: authority.error } : {}),
    source: { record: "canonical-fold", atSeq: state.seq, asOf: state.ts },
  }, 201)
}
