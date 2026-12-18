import { posix } from "node:path"

type RuntimeEnvironment = Record<string, string | undefined>

const RELEASE_TIERS = new Set(["production", "staging"])
const CAPABILITIES = [
  "NUDGE_KEY",
  "GALLERY_KEY",
  "HOUSE_LINK_OVERRIDE_KEY",
] as const
const SECRET_VALUES = [
  "JWT_SECRET",
  "WORLD_SESSION_SECRET",
  "WORLD_RP_SIGNING_KEY",
  "CHAINKEY_MASTER_KEY",
  "EVE_AUTH_SHARED_SECRET",
  "NUDGE_KEY",
  "GALLERY_KEY",
  "HOUSE_LINK_OVERRIDE_KEY",
  "TEST_HUMAN_KEY",
] as const
const RETIRED_RELEASE_CONFIGURATION = [
  "ADMIN_SEED_PASSWORD",
  "CHAIN_WRITE_TOKEN",
  "FLEET_BIND_KEY",
  "MINT_HUMANS_OPEN",
  "WORLD_ACTION",
] as const

function requireValue(env: RuntimeEnvironment, name: string): string {
  const value = env[name]
  if (!value || !value.trim()) throw new Error(`${name} is required for a release runtime`)
  return value
}

function requireMinBytes(env: RuntimeEnvironment, name: string, minimum = 32): string {
  const value = requireValue(env, name)
  if (Buffer.byteLength(value, "utf8") < minimum) {
    throw new Error(`${name} must contain at least ${minimum} UTF-8 bytes`)
  }
  return value
}

function requireAbsolutePath(env: RuntimeEnvironment, name: string): string {
  const value = requireValue(env, name)
  if (!posix.isAbsolute(value) || value === "/" || value.includes("\0") ||
      value.includes("\\") || posix.normalize(value) !== value) {
    throw new Error(`${name} must be an explicit normalized absolute file or directory path`)
  }
  return value
}

function requirePostgresRuntimeUrl(env: RuntimeEnvironment): void {
  const value = requireValue(env, "DATABASE_URL")
  let url: URL
  try { url = new URL(value) } catch { throw new Error("DATABASE_URL must be an absolute PostgreSQL URL") }
  const parameters = [...url.searchParams.entries()]
  if (!["postgres:", "postgresql:"].includes(url.protocol) || url.username !== "systema" ||
      !url.password || !url.hostname || (url.port && url.port !== "5432") ||
      url.pathname !== "/systema" || url.hash || parameters.length !== 1 ||
      parameters[0][0] !== "schema" || parameters[0][1] !== "public") {
    throw new Error("DATABASE_URL must grant only the systema runtime role on the systema public schema")
  }
}

function optionalExactBoolean(env: RuntimeEnvironment, name: string): void {
  if (env[name] !== undefined && env[name] !== "0" && env[name] !== "1") {
    throw new Error(`${name} must be exactly 0 or 1 when configured`)
  }
}

function optionalPositiveInteger(env: RuntimeEnvironment, name: string, maximum: number): void {
  if (env[name] === undefined) return
  const value = env[name]!
  if (!/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) > maximum) {
    throw new Error(`${name} must be a positive integer no greater than ${maximum}`)
  }
}

function requireHttpsOrigin(env: RuntimeEnvironment, name: string): string {
  const value = requireValue(env, name)
  let url: URL
  try { url = new URL(value) } catch { throw new Error(`${name} must be an absolute HTTPS origin`) }
  if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" ||
      url.search || url.hash || value !== url.origin) {
    throw new Error(`${name} must be an exact credential-free HTTPS origin`)
  }
  return value
}

function requireHttpOrigin(env: RuntimeEnvironment, name: string): string {
  const value = requireValue(env, name)
  let url: URL
  try { url = new URL(value) } catch { throw new Error(`${name} must be an absolute HTTP(S) origin`) }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.pathname !== "/" ||
      url.search || url.hash || value !== url.origin) {
    throw new Error(`${name} must be an exact credential-free HTTP(S) origin`)
  }
  return value
}

function requireHttpsUrl(env: RuntimeEnvironment, name: string): URL {
  const value = requireValue(env, name)
  let url: URL
  try { url = new URL(value) } catch { throw new Error(`${name} must be an absolute HTTPS URL`) }
  if (url.protocol !== "https:" || url.username || url.password || url.hash) {
    throw new Error(`${name} must be a credential-free HTTPS URL without a fragment`)
  }
  return url
}

/**
 * Refuse an ambiguous production-build runtime before it acquires the record-writer lease.
 * Development and unit tests remain configurable; a release container (`NODE_ENV=production`)
 * has no implicit tier, mutable-chain mode, shared session namespace, or simulation escape hatch.
 */
export function assertReleaseRuntimeConfiguration(env: RuntimeEnvironment = process.env): void {
  if (env.NODE_ENV !== "production") return

  const tier = requireValue(env, "SYSTEMA_ENVIRONMENT")
  if (!RELEASE_TIERS.has(tier)) {
    throw new Error("SYSTEMA_ENVIRONMENT must be exactly production or staging")
  }

  requirePostgresRuntimeUrl(env)
  if (requireAbsolutePath(env, "SHADOW_LOG_DIR") !== "/shadow") {
    throw new Error("SHADOW_LOG_DIR must be /shadow in a release runtime")
  }
  const expectedLaw = tier === "production" ? "/laws/LAWS.md" : "/laws/LAWS-staging.md"
  if (requireAbsolutePath(env, "LAWS_PATH") !== expectedLaw) {
    throw new Error(`LAWS_PATH must be ${expectedLaw} in ${tier}`)
  }
  if (requireAbsolutePath(env, "STANCE_PATH") !== "/laws/SYSTEMA-CONSTRUCTUM-ORIENTATION.md") {
    throw new Error("STANCE_PATH must name the release orientation")
  }
  const expectedBedrock = tier === "production"
    ? "records/systema-bedrock-provenance-v1.json"
    : "records/systema-staging-bedrock-provenance-v1.json"
  if (requireValue(env, "BEDROCK_MANIFEST_PATH") !== expectedBedrock) {
    throw new Error(`BEDROCK_MANIFEST_PATH must be ${expectedBedrock} in ${tier}`)
  }

  for (const name of RETIRED_RELEASE_CONFIGURATION) {
    if (env[name] !== undefined) throw new Error(`${name} is retired and forbidden in a release runtime`)
  }

  if (env.SHADOW_LOG !== "1" || env.FLIP_WRITES !== "1") {
    throw new Error("release runtimes require SHADOW_LOG=1 and FLIP_WRITES=1")
  }
  if (env.CHAIN_WRITES !== "0") throw new Error("release runtimes require the archived Chain write path closed with CHAIN_WRITES=0")
  if (env.CHAINKEY_ALLOW_PLAINTEXT !== "0") throw new Error("release runtimes require CHAINKEY_ALLOW_PLAINTEXT=0")
  if (env.WALLET_AUTH_ANY !== "0") throw new Error("release runtimes require WALLET_AUTH_ANY=0")
  if (env.HOUSE_FOUND_REQUIRES_UNIQUENESS !== "1") {
    throw new Error("release runtimes require HOUSE_FOUND_REQUIRES_UNIQUENESS=1")
  }
  for (const name of ["LINEAGES_DOOR", "LINEAGES_STAGING", "API_CORS_OPEN", "TEST_HUMAN_MODE"] as const) {
    optionalExactBoolean(env, name)
  }
  // Lineages stay open and bounded (proposed Law 38c). LINEAGES_STAGING is the deprecated alias.
  if (env.LINEAGES_DOOR !== undefined && env.LINEAGES_STAGING !== undefined && env.LINEAGES_DOOR !== env.LINEAGES_STAGING) {
    throw new Error("LINEAGES_DOOR and its deprecated alias LINEAGES_STAGING disagree; configure only LINEAGES_DOOR")
  }
  if (env.API_CORS_OPEN === "1") throw new Error("API_CORS_OPEN is forbidden in a release runtime")
  optionalPositiveInteger(env, "CHAIN_TIMEOUT_MS", 120_000)

  requireHttpOrigin(env, "CHAIN_URL")
  requireHttpsUrl(env, "FORGE_RPC_URL")
  const forgeEnvironment = requireValue(env, "FORGE_LIFECYCLE_ENVIRONMENT")
  const expectedForgeEnvironment = tier === "production" ? "prod" : "staging"
  if (forgeEnvironment !== expectedForgeEnvironment) {
    throw new Error(`FORGE_LIFECYCLE_ENVIRONMENT must be ${expectedForgeEnvironment} in ${tier}`)
  }
  if (requireAbsolutePath(env, "FORGE_LIFECYCLE_TOKEN_FILE") !== "/run/secrets/systema-forge-lifecycle/token") {
    throw new Error("FORGE_LIFECYCLE_TOKEN_FILE must use the isolated release secret mount")
  }
  // The governance ceremony door exists only while its own token is mounted for a maintenance window.
  if (env.GOVERNANCE_CEREMONY_TOKEN_FILE !== undefined &&
      env.GOVERNANCE_CEREMONY_TOKEN_FILE !== "/run/secrets/systema-governance-ceremony/token") {
    throw new Error("GOVERNANCE_CEREMONY_TOKEN_FILE must use the isolated ceremony secret mount")
  }

  const cookie = requireValue(env, "SYSTEMA_COOKIE_NAME")
  if (!/^[A-Za-z0-9_.-]+$/.test(cookie)) throw new Error("SYSTEMA_COOKIE_NAME contains unsafe characters")
  const expectedIssuer = tier === "production" ? "systema" : "systema-test"
  if (requireValue(env, "SYSTEMA_ISS") !== expectedIssuer || requireValue(env, "WORLD_SESSION_ISS") !== expectedIssuer) {
    throw new Error(`SYSTEMA_ISS and WORLD_SESSION_ISS must both be ${expectedIssuer} in ${tier}`)
  }
  const expectedCookie = tier === "production" ? "systema_token_prod" : "systema_token_staging"
  if (cookie !== expectedCookie) throw new Error(`SYSTEMA_COOKIE_NAME must be ${expectedCookie} in ${tier}`)
  requireValue(env, "WORLD_APP_ID")
  requireValue(env, "WORLD_RP_ID")
  const publicOrigin = requireHttpsOrigin(env, "WORLD_WALLET_AUTH_ORIGIN")
  const providerMcp = requireHttpsUrl(env, "PROVIDER_TURN_MCP_URL")
  if (providerMcp.origin !== publicOrigin || providerMcp.pathname !== "/mcp" || providerMcp.search) {
    throw new Error("PROVIDER_TURN_MCP_URL must be the configured public origin's exact /mcp endpoint")
  }
  requireMinBytes(env, "JWT_SECRET")
  requireMinBytes(env, "WORLD_SESSION_SECRET")
  const worldSigningKey = requireValue(env, "WORLD_RP_SIGNING_KEY")
  if (!/^(?:0x)?[0-9a-f]{64}$/i.test(worldSigningKey)) {
    throw new Error("WORLD_RP_SIGNING_KEY must be exactly 32 bytes encoded as hexadecimal")
  }

  const master = requireValue(env, "CHAINKEY_MASTER_KEY")
  if (!/^[0-9a-f]{64}$/i.test(master)) throw new Error("CHAINKEY_MASTER_KEY must be exactly 32 bytes encoded as hexadecimal")

  for (const name of CAPABILITIES) {
    if (env[name] !== undefined && env[name] !== "") requireMinBytes(env, name)
  }

  if (env.TEST_HUMAN_MODE === "1") {
    if (tier !== "staging") throw new Error("TEST_HUMAN_MODE is allowed only in the staging tier")
    requireMinBytes(env, "TEST_HUMAN_KEY")
  } else if (env.TEST_HUMAN_KEY) {
    throw new Error("TEST_HUMAN_KEY is configured while TEST_HUMAN_MODE is disabled")
  }

  const seen = new Map<string, string>()
  for (const name of SECRET_VALUES) {
    const value = env[name]
    if (!value) continue
    const prior = seen.get(value)
    if (prior) throw new Error(`${name} must not reuse the ${prior} secret or capability`)
    seen.set(value, name)
  }
}
