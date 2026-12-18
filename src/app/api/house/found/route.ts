import { NextRequest, NextResponse } from "next/server"
import { verifySession, sessionKind, canFoundHouse } from "@/lib/worldSession"
import { isHouseFoundingProof, verifyWorldProof, WorldVerificationUnavailable } from "@/lib/worldVerify"
import { resolveHouse, resolveRecordedHouse, foundHouse, linkNullifier, labelRefusal, sanitizeLabel, withHouseCredentialLock } from "@/lib/house"
import { issueFoundingIntent, verifyFoundingIntent } from "@/lib/worldIntent"
import { childCommandId, commandId, commandResourceId } from "@/command/http-idempotency"
import { withCeremonyReceipt } from "@/command/ceremony-receipt"

/** POST { token, label?, worldProof? } — a signed-in credential with no house founds one: a new
 *  chain entity is minted and the founding credential becomes its first vouching alias.
 *
 *  Founding is the one-per-human act, so creating a House requires a verified World ID 4.0
 *  `proof_of_human` uniqueness result under the registered one-use action. A token minted directly
 *  from that exact result carries the signed founding grant. Continuity sessions, legacy proofs,
 *  and World App wallet sessions can all sign in and join an existing House, but they must
 *  present the v4 founding proof before this route creates a new one.
 *
 *  ── THE ANCHOR MUST BE JOINABLE (2026-08-06) ────────────────────────────────────────────
 *  "One per human" is necessary but not sufficient. A v4 PoH action nullifier is unique-human;
 *  a wallet address is not, and the two are DIFFERENT SUBJECTS for the same person:
 *  one human can found under their nullifier, sign in again through World App's wallet auth,
 *  be told they hold no house, and found a second — two houses, two agent slots, one person.
 *  That is exactly the sybil bound Law 38 holds at one.
 *
 *  There is no cryptographic join available: the address book reports World's verification signal
 *  for an address, but it does not establish uniqueness across wallets or name the human's PoH
 *  nullifier — that unlinkability is the whole point of the protocol. So this route closes what it
 *  can and names what it cannot:
 *
 *   1. ALWAYS — if a wallet session offers a `signin` uniqueness proof, the nullifier is looked
 *      up FIRST. If it already backs a house, the wallet is linked to that house and nothing is
 *      founded. A house founded this way is anchored on the NULLIFIER with the wallet as a
 *      second alias, so a later World ID sign-in resolves home instead of founding again.
 *   2. ALWAYS — a wallet session has no standalone founding authority. The v4 proof is mandatory
 *      in source, not merely through a production environment switch, so running this code under
 *      a development or misclassified environment cannot reopen the cross-credential gap.
 *
 *  The Window now performs that verify leg through IDKit's native World App bridge (and QR flow
 *  elsewhere). The proof is bound to a short-lived server challenge naming the credential,
 *  normalized label, and exact idempotency key; a proof copied from another intent cannot found.
 */
const cors = (d: unknown, s = 200) => { const r = NextResponse.json(d as object, { status: s }); r.headers.set("Access-Control-Allow-Origin", "*"); return r }
export async function OPTIONS() { return new NextResponse(null, { status: 204, headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST", "Access-Control-Allow-Headers": "content-type,idempotency-key,x-systema-test-human" } }) }

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}))
  const requestId = commandId(request)
  // THE LABEL RULE (2026-08-19): a house name is written into the public, permanent record.
  // Checked here rather than inside foundHouse because two call sites below reach it.
  const labelBad = typeof body.label === "string" ? labelRefusal(body.label) : null
  if (labelBad) return NextResponse.json({ error: labelBad }, { status: 400 })
  const sub = verifySession(body.token)
  if (!sub) return cors({ error: "session invalid or expired — sign in again" }, 401)
  const kind = sessionKind(body.token)
  const normalizedLabel = typeof body.label === "string" ? (sanitizeLabel(body.label) || undefined) : undefined
  const existingBeforeChallenge = await resolveHouse(sub)
  const plannedHouseId = requestId
    ? commandResourceId("h_", sub, requestId, () => "")
    : null
  const proofRequired = !existingBeforeChallenge && (
    !canFoundHouse(body.token) || kind === "wallet"
  )
  const offeredProof = body.worldProof !== undefined && body.worldProof !== null
  let proofIntent: ReturnType<typeof verifyFoundingIntent> = null
  if (proofRequired && !offeredProof) {
    try {
      const intent = issueFoundingIntent(sub, normalizedLabel, requestId)
      return cors({
        error: kind === "wallet"
          ? "this verified wallet still needs one World ID 4.0 proof-of-human so it can converge on the same House anchor inside this kingdom's configured World namespace."
          : kind === "uniqueness"
            ? "this older or pre-cutover World proof can still sign you in, but it does not identify which World nullifier generation it used. Complete a World ID 4.0 proof-of-human to found one House, or redeem a link code from a House you already hold."
            : "this session proves sign-in continuity but not one-person uniqueness. Complete a World ID 4.0 proof-of-human to found one House, or redeem a link code from a House you already hold.",
        needs: "worldProof",
        ...intent,
      }, 403)
    } catch (error) {
      return cors({ error: error instanceof Error ? error.message : "House founding challenge unavailable" }, 400)
    }
  }
  if (proofRequired && offeredProof) {
    proofIntent = verifyFoundingIntent(
      body.worldChallenge, sub, normalizedLabel, requestId,
    )
    if (!proofIntent) {
      // Once this exact deterministic House exists in the canonical record, that event is
      // stronger recovery evidence than an expired ten-minute HTTP challenge. The receipt body
      // still has to match below, and execution re-reads the record under the credential lock.
      // A merely local/half-created row does not pass resolveRecordedHouse.
      const recoverable = plannedHouseId
        ? await resolveRecordedHouse(plannedHouseId)
        : null
      if (!recoverable) {
        return cors({
          error: "House founding challenge is missing, expired, or belongs to another credential, label, or request — start the founding step again",
          needs: "worldProof",
        }, 403)
      }
    }
  }
  const ceremony = await withCeremonyReceipt({
    scope: "house.found.v1",
    actor: sub,
    requestId,
    request: {
      label: normalizedLabel,
      kind,
      worldProof: body.worldProof ?? null,
      worldChallenge: body.worldChallenge ?? null,
    },
    makePlan: () => ({
      houseId: plannedHouseId,
    }),
    execute: async plan => withHouseCredentialLock(sub, async () => {
      const existing = await resolveHouse(sub)
      if (existing) {
        if (plan.houseId && existing.id === plan.houseId) {
          const house = { ...existing, vouched: true }
          return kind === "wallet" && body.worldProof
            ? { body: { ok: true, house, anchoredOn: "uniqueness", walletLinked: true }, status: 201 }
            : { body: { ok: true, house }, status: 201 }
        }
        return { body: { error: `this credential already backs house ${existing.label}`, house: existing }, status: 409 }
      }
      // If the process died after HOUSE_FOUNDED landed but before this continuity credential's
      // HOUSE_ALIAS_ADDED, the canonical event already proves the once-only founding grant was
      // used. Recovery must not depend on the external verifier still being reachable or on the
      // short HTTP challenge still being live. A keyed ceremony's encrypted plan names the exact
      // deterministic resource it was allowed to create. Recognize it only when the canonical fold
      // and local signing projection agree, then finish the missing alias without re-verification.
      const recordedPlan = plan.houseId ? await resolveRecordedHouse(plan.houseId) : null
      if (recordedPlan) {
        if (normalizedLabel && recordedPlan.label !== normalizedLabel) {
          return { body: { error: "the recorded planned House disagrees with this founding label" }, status: 409 }
        }
        const linked = await linkNullifier(
          sub, recordedPlan.id, childCommandId(requestId, "link-founding-credential"),
        )
        if (!linked.ok) return { body: { error: linked.error }, status: 409 }
        return {
          body: {
            ok: true,
            joined: true,
            recovered: true,
            house: recordedPlan,
            anchoredOn: "uniqueness",
            credentialLinked: true,
            ...(kind === "wallet" ? { walletLinked: true } : {}),
          },
          status: 200,
        }
      }
      // The only reason an invalid/expired intent reached execution is that a canonical planned
      // House was visible during the preflight above. If that recovery evidence no longer agrees
      // at the serialized re-read, fail closed instead of sending an unbound proof to World.
      if (proofRequired && offeredProof && !proofIntent) {
        return {
          body: {
            error: "House founding challenge is missing, expired, or belongs to another credential, label, or request — start the founding step again",
            needs: "worldProof",
          },
          status: 403,
        }
      }
      // A desktop/QR sign-in deliberately mints a continuity-only session. It cannot found a
      // House by itself, but it must be allowed to present a fresh one-person uniqueness proof
      // here. The Window already performs this two-step ceremony when we answer `needs` below.
      // Keep wallet credentials on the same proof branch so both credential families converge on
      // one nullifier-backed House whenever a uniqueness proof is available.
      if (proofRequired) {
        let proof = null
        try {
          proof = offeredProof
            ? await verifyWorldProof(
              body.worldProof,
              "signin",
              request.headers.get("x-systema-test-human"),
              proofIntent?.signal,
            )
            : null
        } catch (error) {
          if (error instanceof WorldVerificationUnavailable) {
            return { body: { error: error.message, retryable: true }, status: 503 }
          }
          throw error
        }
        if (offeredProof && !proof) {
          return {
            body: { error: "World ID uniqueness proof failed verification", needs: "worldProof" },
            status: 403,
          }
        }
        if (proof?.kind === "uniqueness") {
          const byNullifier = await resolveHouse(proof.id)
          if (byNullifier) {
            const linked = await linkNullifier(sub, byNullifier.id, childCommandId(requestId, "link-existing-house"))
            if (!linked.ok) return { body: { error: linked.error }, status: 409 }
            return { body: { ok: true, joined: true, house: byNullifier, note: "this wallet now vouches for the House already bound to this accepted identity anchor in the selected kingdom and World namespace (Law 38)" }, status: 200 }
          }
          // v3 and v4 nullifiers occupy different namespaces during World's migration. Accepting
          // both at a permanent one-person grant lets one human found once in each namespace.
          // Legacy proof remains valid for sign-in and for joining a House already anchored by
          // that nullifier; only creation of a new House requires the v4 proof-of-human shape.
          if (!isHouseFoundingProof(proof)) {
            return {
              body: {
                error: "founding a new House requires a World ID 4.0 proof-of-human. A legacy proof may still sign in or join its existing House; upgrade World App and your World ID, or redeem a link code from a House you already hold.",
                needs: "worldProof",
                requiresProtocol: "4.0",
                requiresCredential: "proof_of_human",
              },
              status: 403,
            }
          }
          const house = await foundHouse(
            proof.id, normalizedLabel, "uniqueness", childCommandId(requestId, "found-house"), plan.houseId,
          )
          const linked = await linkNullifier(sub, house.id, childCommandId(requestId, "link-founding-credential"))
          if (!linked.ok) return { body: { error: linked.error }, status: 409 }
          return {
            body: {
              ok: true,
              house,
              anchoredOn: "uniqueness",
              credentialLinked: true,
              ...(kind === "wallet" ? { walletLinked: true } : {}),
            },
            status: 201,
          }
        }
        if (!canFoundHouse(body.token)) {
          // This is reachable only if the authenticated credential acquired a House between the
          // read-only preflight and serialized execution, or a caller bypassed the challenge.
          return {
            body: {
              error: kind === "wallet"
                ? "a World App wallet authenticates this address and carries World's verification signal, but it is not a unique-human nullifier and cannot be matched against a House you may already hold. Complete the World ID 4.0 proof-of-human, or redeem a link code from the device where your House already lives."
                : "this sign-in can authenticate you but carries no unambiguous v4 founding grant. Complete the World ID 4.0 proof-of-human to found one House, or redeem a link code from a House you already hold.",
              needs: "worldProof",
            },
            status: 403,
          }
        }
      }

      if (!canFoundHouse(body.token)) {
        return { body: { error: "this credential can join a house but cannot found one — complete a World ID uniqueness proof, or redeem a link code from a house you already hold" }, status: 403 }
      }

      const house = await foundHouse(
        sub, normalizedLabel, kind === "wallet" ? "wallet" : "uniqueness",
        childCommandId(requestId, "found-house"), plan.houseId,
      )
      return { body: { ok: true, house }, status: 201 }
    }),
  })
  const response = cors(ceremony.body, ceremony.status)
  if (ceremony.replayed) response.headers.set("Idempotency-Replayed", "true")
  return response
}
