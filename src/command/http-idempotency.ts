import { createHash } from "node:crypto"

export const IDEMPOTENCY_HEADER = "idempotency-key"

/**
 * Preserve the caller's retry identity at the HTTP boundary. Absence remains valid while the
 * recorded protocol is v1; the protocol door refuses it once v2 is active. Shape validation
 * belongs to the signed v2 envelope so every entry path enforces the same rule.
 */
export function commandId(request: Pick<Request, "headers">): string | undefined {
  const value = request.headers.get(IDEMPOTENCY_HEADER)?.trim()
  return value || undefined
}

/**
 * The command id when an OFFICE key seals for an authenticated human who holds no key of their own
 * (an unseated World-verified visitor's nudge or gallery verdict is signed by governance).
 *
 * Command ids are unique per signing actor. Passing the caller's key through here put every
 * unseated visitor in governance's own namespace: a refused nudge sent with the id of the keeper's
 * next ceremony (`governance-ceremony:<digest>`, computable from public facts) occupied that id for
 * good, and one visitor could burn another's ids (2026-12-14 security pass, A4). The id is derived
 * under the human's identity hash instead: still idempotent for that human's own retries, never a
 * string the caller chooses, and never one an office command uses.
 */
export function officeSealedCommandId(request: Pick<Request, "headers">, identityHash: string): string | undefined {
  const id = commandId(request)
  if (!id) return undefined
  return `human:${createHash("sha256").update(`${identityHash}\0${id}`).digest("hex")}`
}

/** Derive stable, non-colliding identities when one HTTP operation deliberately emits two commands. */
export function childCommandId(parent: string | undefined, purpose: string): string | undefined {
  if (!parent) return undefined
  return `child:${createHash("sha256").update(`${parent}\0${purpose}`).digest("hex")}`
}

/** Stable server-assigned identity for resources created by an idempotent actor command. */
export function commandResourceId(prefix: string, actor: string, id: string | undefined, fallback: () => string): string {
  if (!id) return fallback()
  const digest = createHash("sha256").update(`${actor}\0${id}`).digest("hex")
  return `${prefix}${digest.slice(0, 24)}`
}
