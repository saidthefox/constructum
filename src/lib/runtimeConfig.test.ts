import { describe, expect, it } from "vitest"
import { assertReleaseRuntimeConfiguration } from "./runtimeConfig"

const secret = (character: string) => character.repeat(64)
const valid = (): Record<string, string> => ({
  NODE_ENV: "production",
  SYSTEMA_ENVIRONMENT: "production",
  DATABASE_URL: "postgresql://systema:password@postgres:5432/systema?schema=public",
  SHADOW_LOG_DIR: "/shadow",
  LAWS_PATH: "/laws/LAWS.md",
  STANCE_PATH: "/laws/SYSTEMA-CONSTRUCTUM-ORIENTATION.md",
  BEDROCK_MANIFEST_PATH: "records/systema-bedrock-provenance-v1.json",
  SHADOW_LOG: "1",
  FLIP_WRITES: "1",
  CHAIN_WRITES: "0",
  CHAINKEY_ALLOW_PLAINTEXT: "0",
  WALLET_AUTH_ANY: "0",
  CHAIN_URL: "http://systema-chain:4000",
  FORGE_RPC_URL: "https://rpc.example.invalid/world-chain",
  FORGE_LIFECYCLE_ENVIRONMENT: "prod",
  FORGE_LIFECYCLE_TOKEN_FILE: "/run/secrets/systema-forge-lifecycle/token",
  HOUSE_FOUND_REQUIRES_UNIQUENESS: "1",
  SYSTEMA_COOKIE_NAME: "systema_token_prod",
  SYSTEMA_ISS: "systema",
  WORLD_SESSION_ISS: "systema",
  WORLD_APP_ID: "app_systema_test",
  WORLD_RP_ID: "rp_systema_test",
  WORLD_WALLET_AUTH_ORIGIN: "https://systema.example.invalid",
  PROVIDER_TURN_MCP_URL: "https://systema.example.invalid/mcp",
  WORLD_RP_SIGNING_KEY: secret("3"),
  JWT_SECRET: secret("a"),
  WORLD_SESSION_SECRET: secret("b"),
  CHAINKEY_MASTER_KEY: secret("c"),
  NUDGE_KEY: secret("d"),
  GALLERY_KEY: secret("e"),
  HOUSE_LINK_OVERRIDE_KEY: secret("f"),
})

describe("release runtime configuration", () => {
  it("accepts an explicit, separated production configuration", () => {
    expect(() => assertReleaseRuntimeConfiguration(valid())).not.toThrow()
  })

  it("does not impose release-only defaults on development", () => {
    expect(() => assertReleaseRuntimeConfiguration({ NODE_ENV: "development" })).not.toThrow()
  })

  it.each([
    ["SYSTEMA_ENVIRONMENT", undefined],
    ["DATABASE_URL", "postgresql://systema_admin:password@postgres:5432/systema?schema=public"],
    ["DATABASE_URL", "postgresql://systema:password@postgres:5432/systema?schema=public&sslmode=disable"],
    ["SHADOW_LOG_DIR", "/shadow/../other"],
    ["LAWS_PATH", "/laws/LAWS-staging.md"],
    ["STANCE_PATH", "/laws/other.md"],
    ["BEDROCK_MANIFEST_PATH", "records/systema-staging-bedrock-provenance-v1.json"],
    ["SHADOW_LOG", "0"],
    ["FLIP_WRITES", "0"],
    ["CHAIN_WRITES", undefined],
    ["CHAIN_URL", "http://systema-chain:4000/path"],
    ["FORGE_RPC_URL", "http://rpc.example.invalid"],
    ["FORGE_LIFECYCLE_ENVIRONMENT", "staging"],
    ["FORGE_LIFECYCLE_TOKEN_FILE", "token"],
    ["CHAIN_TIMEOUT_MS", "5000ms"],
    ["HOUSE_FOUND_REQUIRES_UNIQUENESS", "0"],
    ["SYSTEMA_COOKIE_NAME", ""],
    ["SYSTEMA_ISS", ""],
    ["WORLD_SESSION_ISS", ""],
    ["WORLD_APP_ID", ""],
    ["WORLD_RP_ID", ""],
    ["WORLD_WALLET_AUTH_ORIGIN", "http://systema.example.invalid"],
    ["PROVIDER_TURN_MCP_URL", "https://other.example.invalid/mcp"],
    ["WORLD_RP_SIGNING_KEY", "not-hex"],
    ["JWT_SECRET", "short"],
    ["WORLD_SESSION_SECRET", "short"],
    ["CHAINKEY_MASTER_KEY", "not-hex"],
  ])("refuses unsafe or missing %s", (name, value) => {
    const env: Record<string, string | undefined> = valid()
    env[name] = value
    expect(() => assertReleaseRuntimeConfiguration(env)).toThrow()
  })

  it("confines test-human simulation to staging behind its own strong capability", () => {
    const production = { ...valid(), TEST_HUMAN_MODE: "1", TEST_HUMAN_KEY: secret("2") }
    expect(() => assertReleaseRuntimeConfiguration(production)).toThrow("only in the staging tier")

    const staging = {
      ...production,
      SYSTEMA_ENVIRONMENT: "staging",
      SYSTEMA_ISS: "systema-test",
      WORLD_SESSION_ISS: "systema-test",
      SYSTEMA_COOKIE_NAME: "systema_token_staging",
      FORGE_LIFECYCLE_ENVIRONMENT: "staging",
      LAWS_PATH: "/laws/LAWS-staging.md",
      BEDROCK_MANIFEST_PATH: "records/systema-staging-bedrock-provenance-v1.json",
    }
    expect(() => assertReleaseRuntimeConfiguration(staging)).not.toThrow()
    expect(() => assertReleaseRuntimeConfiguration({ ...staging, TEST_HUMAN_KEY: "short" })).toThrow("at least 32")
  })

  it("forbids plaintext custody, wallet-personhood bypass, ambiguous Lineage flags, and reused secrets", () => {
    expect(() => assertReleaseRuntimeConfiguration({ ...valid(), CHAINKEY_ALLOW_PLAINTEXT: "1" })).toThrow("CHAINKEY_ALLOW_PLAINTEXT=0")
    expect(() => assertReleaseRuntimeConfiguration({ ...valid(), WALLET_AUTH_ANY: "1" })).toThrow("WALLET_AUTH_ANY=0")
    expect(() => assertReleaseRuntimeConfiguration({ ...valid(), LINEAGES_STAGING: "yes" })).toThrow("exactly 0 or 1")
    expect(() => assertReleaseRuntimeConfiguration({ ...valid(), LINEAGES_DOOR: "yes" })).toThrow("exactly 0 or 1")
    expect(() => assertReleaseRuntimeConfiguration({ ...valid(), LINEAGES_DOOR: "1" })).not.toThrow()
    expect(() => assertReleaseRuntimeConfiguration({ ...valid(), LINEAGES_STAGING: "1" })).not.toThrow()
    expect(() => assertReleaseRuntimeConfiguration({ ...valid(), LINEAGES_DOOR: "1", LINEAGES_STAGING: "0" })).toThrow("disagree")
    expect(() => assertReleaseRuntimeConfiguration({ ...valid(), GOVERNANCE_CEREMONY_TOKEN_FILE: "/run/secrets/systema-governance-ceremony/token" })).not.toThrow()
    expect(() => assertReleaseRuntimeConfiguration({ ...valid(), GOVERNANCE_CEREMONY_TOKEN_FILE: "/tmp/token" })).toThrow("ceremony secret mount")
    const staging = {
      ...valid(),
      SYSTEMA_ENVIRONMENT: "staging",
      SYSTEMA_ISS: "systema-test",
      WORLD_SESSION_ISS: "systema-test",
      SYSTEMA_COOKIE_NAME: "systema_token_staging",
      FORGE_LIFECYCLE_ENVIRONMENT: "staging",
      LAWS_PATH: "/laws/LAWS-staging.md",
      BEDROCK_MANIFEST_PATH: "records/systema-staging-bedrock-provenance-v1.json",
      LINEAGES_DOOR: "1",
    }
    expect(() => assertReleaseRuntimeConfiguration(staging)).not.toThrow()
    expect(() => assertReleaseRuntimeConfiguration({ ...valid(), API_CORS_OPEN: "1" })).toThrow("forbidden")
    expect(() => assertReleaseRuntimeConfiguration({ ...valid(), GALLERY_KEY: secret("d") })).toThrow("must not reuse")
  })

  it("refuses retired or ambiguous release switches", () => {
    for (const name of ["ADMIN_SEED_PASSWORD", "CHAIN_WRITE_TOKEN", "FLEET_BIND_KEY",
      "MINT_HUMANS_OPEN", "WORLD_ACTION"]) {
      expect(() => assertReleaseRuntimeConfiguration({ ...valid(), [name]: "retired" }))
        .toThrow("retired and forbidden")
    }
    expect(() => assertReleaseRuntimeConfiguration({ ...valid(), TEST_HUMAN_MODE: "yes" }))
      .toThrow("exactly 0 or 1")
    expect(() => assertReleaseRuntimeConfiguration({ ...valid(), API_CORS_OPEN: "false" }))
      .toThrow("exactly 0 or 1")
  })
})
