import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto"

const SCOPE = "house.found.v1"
const TTL_SECONDS = 10 * 60
const COMMAND_ID = /^[A-Za-z0-9._:-]{1,128}$/

interface FoundingIntentPayload {
  v: 1
  scope: typeof SCOPE
  actorHash: string
  labelHash: string
  requestId: string
  nonce: string
  exp: number
}

export interface FoundingIntent {
  challenge: string
  signal: string
  expiresAt: string
}

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex")

function signingKey(): Buffer {
  const secret = process.env.WORLD_SESSION_SECRET
  if (!secret) throw new Error("World founding intent signing is unavailable")
  // A holder of the session-signing key can already mint the credential this challenge binds.
  // Derive a domain-specific subkey so tokens from the two protocols are never interchangeable.
  return createHmac("sha256", secret).update("systema.world-intent-signing.v1").digest()
}

function signature(encoded: string): Buffer {
  return createHmac("sha256", signingKey()).update(encoded).digest()
}

function signalFor(challenge: string): string {
  return `systema.house.found.v1:${sha256(challenge)}`
}

export function issueFoundingIntent(
  subject: string,
  normalizedLabel: string | undefined,
  requestId: string | undefined,
  now = Date.now(),
): FoundingIntent {
  if (!COMMAND_ID.test(requestId ?? "")) {
    throw new Error("House founding requires a 1-128 character safe idempotency key")
  }
  const payload: FoundingIntentPayload = {
    v: 1,
    scope: SCOPE,
    actorHash: sha256(subject),
    labelHash: sha256(normalizedLabel ?? ""),
    requestId: requestId!,
    nonce: randomBytes(16).toString("hex"),
    exp: Math.floor(now / 1000) + TTL_SECONDS,
  }
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url")
  const challenge = `${encoded}.${signature(encoded).toString("base64url")}`
  return {
    challenge,
    signal: signalFor(challenge),
    expiresAt: new Date(payload.exp * 1000).toISOString(),
  }
}

export function verifyFoundingIntent(
  challenge: unknown,
  subject: string,
  normalizedLabel: string | undefined,
  requestId: string | undefined,
  now = Date.now(),
): FoundingIntent | null {
  if (typeof challenge !== "string" || challenge.length > 2048 ||
      !COMMAND_ID.test(requestId ?? "")) return null
  const parts = challenge.split(".")
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null
  let offered: Buffer
  try {
    offered = Buffer.from(parts[1], "base64url")
  } catch {
    return null
  }
  // Buffer's decoder deliberately accepts non-canonical trailing bits. An intent has one exact
  // wire representation because that representation is also the World proof signal.
  if (offered.toString("base64url") !== parts[1]) return null
  const expected = signature(parts[0])
  if (offered.length !== expected.length || !timingSafeEqual(offered, expected)) return null

  let payload: unknown
  try {
    const decoded = Buffer.from(parts[0], "base64url")
    if (decoded.toString("base64url") !== parts[0]) return null
    payload = JSON.parse(decoded.toString("utf8"))
  } catch {
    return null
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null
  const value = payload as Partial<FoundingIntentPayload>
  const keys = Object.keys(value).sort()
  if (keys.join("\0") !== ["actorHash", "exp", "labelHash", "nonce", "requestId", "scope", "v"].sort().join("\0") ||
      value.v !== 1 || value.scope !== SCOPE || value.requestId !== requestId ||
      value.actorHash !== sha256(subject) || value.labelHash !== sha256(normalizedLabel ?? "") ||
      typeof value.nonce !== "string" || !/^[0-9a-f]{32}$/.test(value.nonce) ||
      !Number.isInteger(value.exp) || value.exp! <= Math.floor(now / 1000) ||
      value.exp! > Math.floor(now / 1000) + TTL_SECONDS) return null

  return {
    challenge,
    signal: signalFor(challenge),
    expiresAt: new Date(value.exp! * 1000).toISOString(),
  }
}
