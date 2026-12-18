import { createHash, timingSafeEqual } from "node:crypto"
import { keccak256, toBytes } from "viem"

/**
 * World ID cloud verification: the client's completed IDKit result (protocol_version, nonce,
 * action, responses) is forwarded unaltered to the v4 verify endpoint, except that its
 * `environment` is pinned to production (see WORLD_ENVIRONMENT). A uniqueness proof yields
 * an action-scoped nullifier; a session proof yields a continuity id. Shared by nudging and login.
 */
export type ProofKind = "uniqueness" | "session"
export type ProofProtocol = "3.0" | "4.0" | "simulation" | "unknown"
export type VerifiedProof = {
  id: string
  kind: ProofKind
  /** Metadata from the exact IDKit result the Developer Portal accepted.  Authority-bearing
   * callers use this to distinguish a v4 proof-of-human from a legacy proof whose nullifier
   * lives in a different namespace. */
  protocol: ProofProtocol
  credential: string | null
}

/** A permanent one-person grant must live in exactly one World nullifier namespace. Test-human
 * proofs are an explicitly capability-gated staging substitute; every real grant is v4
 * proof-of-human. Legacy proofs and other v4 credentials remain useful to their ordinary callers
 * but cannot mint a House. */
export function isHouseFoundingProof(proof: VerifiedProof): boolean {
  return proof.kind === "uniqueness" && (
    proof.protocol === "simulation" ||
    (proof.protocol === "4.0" && proof.credential === "proof_of_human")
  )
}

/** The only World ID environment either kingdom accepts. The IDKit result names its own
 * `environment`, and the verify endpoint honours it: "staging" and "sandbox" accept simulator and
 * test proofs. The result is caller-supplied JSON, so forwarding it verbatim let anyone choose a
 * test environment and present a simulated person as a real one. Staging Systema also signs in
 * with the real World App (its own Portal app, app_5554…) and mints its fake humans through the
 * separate TEST_HUMAN_MODE capability, so no deployment needs anything but production here. World
 * documents this exact pin for untrusted results (agents/human-in-the-loop/integrate). */
export const WORLD_ENVIRONMENT = "production"

/** World ID 4.0 Proof of Human is issuer schema 1. The schema id is what the proof is verified
 * against; the `identifier` beside it is a label the client writes. */
const PROOF_OF_HUMAN_SCHEMA = 1

export class WorldVerificationUnavailable extends Error {
  constructor(message = "World ID verification is temporarily unavailable — try again") {
    super(message)
    this.name = "WorldVerificationUnavailable"
  }
}

/** IDKit binds a caller-supplied signal by hashing its UTF-8 bytes with keccak256 and clearing
 * the low byte to fit the proof field. Export the exact encoding so intent-bearing doors can
 * compare what the browser requested with what World actually proved. */
export function worldSignalHash(signal: string): string {
  const field = BigInt(keccak256(toBytes(signal))) >> 8n
  return `0x${field.toString(16).padStart(64, "0")}`
}

function carriesSignal(result: Record<string, unknown>, signal: string): boolean {
  if (!Array.isArray(result.responses) || result.responses.length !== 1) return false
  const response = result.responses[0]
  if (!response || typeof response !== "object") return false
  const actual = (response as Record<string, unknown>).signal_hash
  if (typeof actual !== "string" || !/^0x[0-9a-fA-F]+$/.test(actual)) return false
  try {
    return BigInt(actual) === BigInt(worldSignalHash(signal))
  } catch {
    return false
  }
}

function canonicalNullifier(value: unknown): string | null {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]{1,64}$/.test(value)) return null
  try {
    return `0x${BigInt(value).toString(16).padStart(64, "0")}`
  } catch {
    return null
  }
}

function canonicalSessionId(value: unknown): string | null {
  return typeof value === "string" && /^session_[0-9a-fA-F]{128}$/.test(value)
    ? value.toLowerCase()
    : null
}

/** Protocol and credential of a proof World accepted. The protocol is the one World verified the
 * request under. The credential is the request's single response label, held to what the proof
 * itself binds: World's per-response `results` must report exactly that one response verified
 * under the same label, and a v4 "proof_of_human" label must sit on issuer schema 1. Anything
 * less leaves the credential null, which an ordinary sign-in tolerates and House founding
 * refuses. */
function verifiedRequestMetadata(result: Record<string, unknown>, verified: Record<string, unknown>): {
  protocol: Exclude<ProofProtocol, "simulation">
  credential: string | null
} {
  const protocol = result.protocol_version === "3.0" || result.protocol_version === "4.0"
    ? result.protocol_version
    : "unknown"
  const response = Array.isArray(result.responses) && result.responses.length === 1 &&
    result.responses[0] && typeof result.responses[0] === "object"
    ? result.responses[0] as Record<string, unknown>
    : null
  let credential = response && typeof response.identifier === "string" ? response.identifier : null
  if (credential !== null && Array.isArray(verified.results)) {
    const results = verified.results as unknown[]
    const only = results.length === 1 && results[0] && typeof results[0] === "object"
      ? results[0] as Record<string, unknown>
      : null
    if (!only || only.success !== true ||
      (only.identifier !== undefined && only.identifier !== credential)) credential = null
  }
  if (credential === "proof_of_human" && protocol === "4.0" &&
    response?.issuer_schema_id !== PROOF_OF_HUMAN_SCHEMA) credential = null
  return { protocol, credential }
}

/**
 * Returns the identity AND which kind of proof carried it — the distinction is load-bearing.
 *
 * World ID 4.0 has two proof types: `nullifier` for a one-time uniqueness action and `session_id`
 * for returning-user continuity. Legacy uniqueness nullifiers are persistent within their
 * app/action scope; v4 uniqueness additionally relies on the registered action's one-use rule.
 * A session id is not a one-person founding grant: a person can enroll more than one session.
 * This function used to return `session_id || nullifier`, preferring exactly the wrong class;
 * callers that mint durable one-person authority now require `uniqueness`.
 */
export async function verifyWorldProof(
  result: Record<string, unknown>,
  expectedAction: string,
  simulationCapability?: string | null,
  expectedSignal?: string,
): Promise<VerifiedProof | null> {
  // STAGING ONLY: `{ simulated: "<name>" }` stands in for a completed IDKit result and yields a
  // deterministic per-name, per-action nullifier. The mode flag alone used to expose unlimited
  // fake people through the public staging Window. Simulation now needs a separate high-entropy
  // capability as well; Window intentionally does not forward its header, keeping this a direct
  // test/staging operator surface rather than a public alternate personhood ceremony. Mirrors the
  // real protocol's
  // property that the same human gets DIFFERENT nullifiers under different actions, so house
  // anchors must come from the signin action here exactly as in production. Real proofs still
  // verify normally even with the flag on; production compose never sets it.
  if (process.env.TEST_HUMAN_MODE === "1" && typeof result?.simulated === "string") {
    const expected = process.env.TEST_HUMAN_KEY || ""
    const offered = simulationCapability || ""
    const a = Buffer.from(offered)
    const b = Buffer.from(expected)
    if (b.length < 32 || a.length !== b.length || !timingSafeEqual(a, b)) return null
    if (expectedSignal !== undefined && result.signal !== expectedSignal) return null
    return {
      id: "0x" + createHash("sha256").update(`test-human:${result.simulated}:${expectedAction}`).digest("hex"),
      kind: "uniqueness",
      protocol: "simulation",
      credential: "simulated-proof-of-human",
    }
  }
  const rp = process.env.WORLD_RP_ID || process.env.WORLD_APP_ID
  if (!result || typeof result !== "object") return null
  if (!rp) throw new WorldVerificationUnavailable("World ID verification is not configured")
  // Verification proves the response bytes, not what this route meant to authorize. Intent-bound
  // callers must therefore reject an absent, extra, malformed, or different signal before those
  // bytes are sent to the verifier. A generic sign-in/nudge caller may deliberately omit this.
  if (expectedSignal !== undefined && !carriesSignal(result, expectedSignal)) return null
  let unavailable = false
  for (const host of ["https://developer.world.org", "https://developer.worldcoin.org"]) {
    try {
      const r = await fetch(`${host}/api/v4/verify/${rp}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...result, environment: WORLD_ENVIRONMENT }),
        signal: AbortSignal.timeout(10_000),
      })
      const j = await r.json().catch(() => ({} as Record<string, unknown>))
      if (r.ok && j.success === true) {
        // The Portal verified the exact IDKit result forwarded above. Preserve its protocol and
        // credential shape in the returned authority instead of collapsing v3 and v4 nullifiers
        // into an indistinguishable `uniqueness` value. They are not the same person identifier
        // during World's migration, which is load-bearing at the one-House founding door.
        // World's own integration guide: assert the verify response's environment. The request
        // above pins it; a response that names another environment is not a production proof.
        if (j.environment !== undefined && j.environment !== WORLD_ENVIRONMENT) {
          console.error(`world verify: environment ${String(j.environment)} != ${WORLD_ENVIRONMENT}`)
          return null
        }
        const metadata = verifiedRequestMetadata(result, j)
        // A uniqueness proof carries a nullifier AND names the action it proved — hold it to
        // the action we asked for. (The old check was `if (j.action && …)`, which no-ops on
        // session proofs, since the session request shape carries no action at all.)
        if (j.nullifier !== undefined && j.nullifier !== null) {
          if (j.action !== expectedAction) { console.error(`world verify: action mismatch ${j.action} != ${expectedAction}`); return null }
          const nullifier = canonicalNullifier(j.nullifier)
          if (!nullifier) throw new WorldVerificationUnavailable("World ID returned a malformed verified nullifier")
          return { id: nullifier, kind: "uniqueness", ...metadata }
        }
        // A session proof proves continuity of an enrolled session, not personhood-for-action.
        if (j.session_id !== undefined && j.session_id !== null) {
          const sessionId = canonicalSessionId(j.session_id)
          if (!sessionId) throw new WorldVerificationUnavailable("World ID returned a malformed verified session id")
          return { id: sessionId, kind: "session", ...metadata }
        }
        console.error("world verify: success with neither nullifier nor session_id")
        throw new WorldVerificationUnavailable("World ID returned an incomplete verified response")
      }
      console.error(`world v4 verify failed (${host}): ${r.status} ${JSON.stringify(j).slice(0, 300)}`)
      if (r.status === 404 || r.status === 429 || r.status >= 500) {
        unavailable = true
        continue
      }
      return null // a complete 4xx response is a proof/configuration rejection
    } catch (err) {
      if (err instanceof WorldVerificationUnavailable) throw err
      unavailable = true
      console.error(`world v4 verify unreachable (${host}):`, err)
    }
  }
  if (unavailable) throw new WorldVerificationUnavailable()
  return null
}
