import { lstatSync, readFileSync } from "node:fs"
import { isPrivateCredentialFile } from "./credential-mode"
import { runShadowDiff } from "../src/record/run-diff"
import { assertRuntimeDialShape } from "../src/record/liveDials"
import { assertExactRuntimeCut } from "../src/record/runtime-binding"

function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is required`)
  return value
}

function databaseUrl(): string {
  const path = required("SYSTEMA_SHADOW_DIFF_DATABASE_URL_FILE")
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.isSymbolicLink() || !isPrivateCredentialFile(path, stat)) {
    throw new Error("shadow-diff database URL must be a private regular file")
  }
  const raw = readFileSync(path, "utf8")
  if (!raw.endsWith("\n") || raw.slice(0, -1).includes("\n") || raw.includes("\r")) {
    throw new Error("shadow-diff database URL credential must contain exactly one newline-terminated line")
  }
  const value = raw.slice(0, -1)
  const parsed = new URL(value)
  const expectedRole = required("SYSTEMA_SHADOW_DIFF_DB_ROLE")
  const expectedDatabase = required("SYSTEMA_SHADOW_DIFF_DB_NAME")
  const schemaValues = parsed.searchParams.getAll("schema")
  const connectionLimitValues = parsed.searchParams.getAll("connection_limit")
  if (parsed.protocol !== "postgresql:" || parsed.username !== expectedRole || !parsed.password ||
      !["127.0.0.1", "localhost"].includes(parsed.hostname) || !parsed.port ||
      decodeURIComponent(parsed.pathname.replace(/^\//, "")) !== expectedDatabase ||
      parsed.hash || [...parsed.searchParams.keys()].some(key => key !== "schema" && key !== "connection_limit") ||
      schemaValues.length !== 1 || schemaValues[0] !== "public" ||
      connectionLimitValues.length !== 1 || connectionLimitValues[0] !== "1") {
    throw new Error("shadow-diff database URL does not match the isolated loopback diagnostics contract")
  }
  return value
}

interface RuntimeHealth {
  ready: boolean
  record: { seq: number; hash: string; halted: null } | null
  projection: { seq: number; hash: string } | null
  databaseInstance: string
  applicationReleaseId: string | null
  lag: number | null
  runtimePolicy?: {
    environment: string | null
    authority: { shadowLog: boolean; flipWrites: boolean }
    dials: Record<string, unknown>
  }
}

async function runtimeHealth(): Promise<RuntimeHealth> {
  const url = new URL(required("SYSTEMA_SHADOW_DIFF_HEALTH_URL"))
  if (url.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(url.hostname) ||
      url.username || url.password || url.search || url.hash || url.pathname !== "/api/health") {
    throw new Error("shadow-diff health URL must be an explicit loopback /api/health endpoint")
  }
  const response = await fetch(url, {
    signal: AbortSignal.timeout(10_000),
    cache: "no-store",
    redirect: "error",
  })
  const health = await response.json() as RuntimeHealth
  const expectedEnvironment = required("SYSTEMA_SHADOW_DIFF_EXPECTED_ENVIRONMENT")
  const expectedRelease = required("SYSTEMA_RELEASE_ID")
  if (!response.ok || health.ready !== true || health.lag !== 0 || !health.record || !health.projection ||
      health.record.halted !== null || health.record.seq !== health.projection.seq ||
      health.record.hash !== health.projection.hash ||
      !/^[0-9a-f]{64}$/.test(health.databaseInstance) ||
      health.applicationReleaseId !== expectedRelease ||
      health.runtimePolicy?.environment !== expectedEnvironment ||
      health.runtimePolicy.authority.shadowLog !== true || health.runtimePolicy.authority.flipWrites !== true ||
      !health.runtimePolicy.dials) {
    throw new Error("observed app is not a ready, same-head, canonical log-authority runtime")
  }
  assertRuntimeDialShape(health.runtimePolicy.dials)
  return health
}

async function main() {
  const rawCap = process.argv[2]
  const maxPerCategory = rawCap === undefined ? 50 : Number(rawCap)
  if (!Number.isSafeInteger(maxPerCategory) || maxPerCategory < 1 || maxPerCategory > 10_000) {
    throw new Error("maxPerCategory must be an integer from 1 through 10000")
  }
  const health = await runtimeHealth()
  const result = await runShadowDiff(maxPerCategory, {
    databaseUrl: databaseUrl(),
    recordDir: required("SHADOW_LOG_DIR"),
    reportDir: required("SHADOW_DIFF_REPORT_DIR"),
    rulesetRoot: `${required("SYSTEMA_RELEASE_ROOT")}/rulesets`,
    releaseId: required("SYSTEMA_RELEASE_ID"),
    runtimeDials: health.runtimePolicy!.dials,
    expectedRuntime: { ...health.record!, databaseInstance: health.databaseInstance },
  })
  assertExactRuntimeCut(result, { ...health.record!, databaseInstance: health.databaseInstance })
  console.log(JSON.stringify({
    ...result,
    observedRuntimeHead: {
      ...health.record,
      databaseInstance: health.databaseInstance,
      applicationReleaseId: health.applicationReleaseId,
    },
  }))
  if (!result.clean) process.exitCode = 2
}

main()
  .catch(err => {
    console.error(err instanceof Error ? err.stack ?? err.message : String(err))
    process.exitCode = 1
  })
