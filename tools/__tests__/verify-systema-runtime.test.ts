import { spawn } from "node:child_process"
import { createServer, type Server } from "node:http"
import { type AddressInfo } from "node:net"
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

const SOURCE_ROOT = join(__dirname, "..", "..")
const RELEASE_ID = "a".repeat(64)
const PROD_HASH = "b".repeat(64)
const STAGING_HASH = "c".repeat(64)
const PROD_DATABASE = "d".repeat(64)
const STAGING_DATABASE = "e".repeat(64)

interface HealthBody {
  ready: boolean
  record: { seq: number; hash: string; halted: null }
  projection: { seq: number; hash: string }
  databaseInstance: string
  applicationReleaseId: string
  lag: number
  runtimePolicy: {
    environment: "production" | "staging"
    authority: { shadowLog: boolean; flipWrites: boolean }
    dials: Record<string, unknown>
  }
}

interface WindowBody {
  status: "ready" | "degraded"
  institution: {
    status: "ready"
    record: HealthBody["record"]
    projection: HealthBody["projection"]
    lag: number
  }
  dependencies: Record<string, { status: string }>
}

function health(environment: "production" | "staging", hash: string, databaseInstance: string): HealthBody {
  return {
    ready: true,
    record: { seq: 0, hash, halted: null },
    projection: { seq: 0, hash },
    databaseInstance,
    applicationReleaseId: RELEASE_ID,
    lag: 0,
    runtimePolicy: {
      environment,
      authority: { shadowLog: true, flipWrites: true },
      dials: { JUDGE_BAR: 4 },
    },
  }
}

function windowStatus(value: HealthBody): WindowBody {
  return {
    status: "ready",
    institution: {
      status: "ready",
      record: { ...value.record },
      projection: { ...value.projection },
      lag: value.lag,
    },
    dependencies: {
      application: { status: "available" },
      archive: { status: "available" },
      mcp: { status: "available" },
      localInference: { status: "not_configured" },
    },
  }
}

async function serve(path: string, body: () => unknown): Promise<{ origin: string; server: Server }> {
  const server = createServer((request, response) => {
    if (request.url !== path) {
      response.writeHead(404).end()
      return
    }
    response.writeHead(200, { "content-type": "application/json" })
    response.end(JSON.stringify(body()))
  })
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", resolve)
  })
  const address = server.address() as AddressInfo
  return { origin: `http://127.0.0.1:${address.port}`, server }
}

function executable(path: string, source: string): void {
  writeFileSync(path, source)
  chmodSync(path, 0o755)
}

async function run(path: string, args: string[], env: NodeJS.ProcessEnv): Promise<{
  code: number | null
  stdout: string
  stderr: string
}> {
  return await new Promise((resolve, reject) => {
    const child = spawn("bash", [path, ...args], { env })
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", chunk => { stdout += String(chunk) })
    child.stderr.on("data", chunk => { stderr += String(chunk) })
    child.once("error", reject)
    child.once("close", code => resolve({ code, stdout, stderr }))
  })
}

describe("verify-systema live runtime binding", () => {
  let root: string
  let script: string
  let runLog: string
  let prodRecord: string
  let stagingRecord: string
  let prodHealth: HealthBody
  let stagingHealth: HealthBody
  let prodWindow: WindowBody
  let stagingWindow: WindowBody
  let servers: Server[]
  let env: NodeJS.ProcessEnv

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "systema-verify-runtime."))
    const tools = join(root, "tools")
    const bin = join(root, "bin")
    prodRecord = join(root, "record-production")
    stagingRecord = join(root, "record-staging")
    for (const directory of [tools, bin, prodRecord, stagingRecord]) mkdirSync(directory, { recursive: true })

    script = join(tools, "verify-systema.sh")
    copyFileSync(join(SOURCE_ROOT, "tools", "verify-systema.sh"), script)
    chmodSync(script, 0o755)
    runLog = join(root, "verifier-runs.log")
    executable(join(bin, "git"), "#!/usr/bin/env bash\nexit 0\n")
    executable(join(bin, "npm"), "#!/usr/bin/env bash\nexit 0\n")
    executable(join(tools, "verifier-run.sh"), `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >>"\${SYSTEMA_VERIFY_RUN_LOG:?}"
if [ -n "\${SYSTEMA_TEST_MUTATE_RECORD:-}" ]; then
  printf '%s\\n' "$SYSTEMA_TEST_MUTATE_RECORD" >>"\${SYSTEMA_TEST_MUTATE_RECORD_ROOT:?}/events.jsonl"
fi
`)
    writeFileSync(join(prodRecord, "events.jsonl"), `${JSON.stringify({ seq: 0, hash: PROD_HASH })}\n`)
    writeFileSync(join(stagingRecord, "events.jsonl"), `${JSON.stringify({ seq: 0, hash: STAGING_HASH })}\n`)

    prodHealth = health("production", PROD_HASH, PROD_DATABASE)
    stagingHealth = health("staging", STAGING_HASH, STAGING_DATABASE)
    prodWindow = windowStatus(prodHealth)
    stagingWindow = windowStatus(stagingHealth)

    const endpoints = await Promise.all([
      serve("/api/health", () => prodHealth),
      serve("/api/window-status", () => prodWindow),
      serve("/api/health", () => stagingHealth),
      serve("/api/window-status", () => stagingWindow),
    ])
    servers = endpoints.map(endpoint => endpoint.server)
    env = {
      ...process.env,
      NODE_ENV: "test",
      SYSTEMA_RELEASE_TEST_MODE: "1",
      PATH: `${bin}:${process.env.PATH}`,
      SYSTEMA_RELEASE_ID: RELEASE_ID,
      SYSTEMA_PROD_APP_URL: endpoints[0].origin,
      SYSTEMA_PROD_WINDOW_URL: endpoints[1].origin,
      SYSTEMA_STAGING_APP_URL: endpoints[2].origin,
      SYSTEMA_STAGING_WINDOW_URL: endpoints[3].origin,
      SYSTEMA_PROD_RECORD_ROOT: prodRecord,
      SYSTEMA_STAGING_RECORD_ROOT: stagingRecord,
      SYSTEMA_VERIFY_RUN_LOG: runLog,
    }
  })

  afterEach(async () => {
    await Promise.all(servers.map(server => new Promise<void>(resolve => server.close(() => resolve()))))
    rmSync(root, { recursive: true, force: true })
  })

  it("accepts distinct exact tiers and binds both verifier runs to their observed filesystem heads", async () => {
    const result = await run(script, ["--runtime", "--records", "--tier", "both"], env)

    expect(result, result.stderr).toMatchObject({ code: 0 })
    expect(result.stdout).toContain("SYSTEMA VERIFY: PASS")
    expect(readFileSync(runLog, "utf8").trim().split("\n")).toEqual([
      `npx tsx tools/systema-verify.ts ${prodRecord}`,
      `npx tsx tools/systema-verify.ts ${stagingRecord}`,
    ])
  })

  it("rejects production and staging application URLs swapped by configuration", async () => {
    const result = await run(script, ["--runtime"], {
      ...env,
      SYSTEMA_PROD_APP_URL: env.SYSTEMA_STAGING_APP_URL,
      SYSTEMA_STAGING_APP_URL: env.SYSTEMA_PROD_APP_URL,
    })

    expect(result.code).not.toBe(0)
    expect(result.stderr).toContain("runtime environment is staging, expected production")
  })

  it("rejects an application that does not name the expected immutable release", async () => {
    prodHealth.applicationReleaseId = "f".repeat(64)
    const result = await run(script, ["--runtime", "--tier", "production"], env)

    expect(result.code).not.toBe(0)
    expect(result.stderr).toContain(`expected ${RELEASE_ID}`)
  })

  it("rejects a malformed database identity", async () => {
    prodHealth.databaseInstance = "not-a-database-instance"
    const result = await run(script, ["--runtime", "--tier", "production"], env)

    expect(result.code).not.toBe(0)
    expect(result.stderr).toContain("database instance identity is absent or malformed")
  })

  it("rejects two tiers backed by the same database instance", async () => {
    stagingHealth.databaseInstance = PROD_DATABASE
    const result = await run(script, ["--runtime", "--tier", "both"], env)

    expect(result.code).not.toBe(0)
    expect(result.stderr).toContain("production and staging applications report the same database instance")
  })

  it("rejects a Window that reports a different application head", async () => {
    prodWindow.institution.record.hash = "f".repeat(64)
    prodWindow.institution.projection.hash = "f".repeat(64)
    const result = await run(script, ["--runtime", "--tier", "production"], env)

    expect(result.code).not.toBe(0)
    expect(result.stderr).toContain("does not match application head")
  })

  it("rejects a degraded Window when its archive dependency is unavailable", async () => {
    prodWindow.status = "degraded"
    prodWindow.dependencies.archive = { status: "unavailable" }
    const result = await run(script, ["--runtime", "--tier", "production"], env)

    expect(result.code).not.toBe(0)
    expect(result.stderr).toContain("status is degraded, expected ready")
  })

  it("rejects an unavailable MCP even if the Window facade claims ready", async () => {
    prodWindow.dependencies.mcp = { status: "unavailable" }
    const result = await run(script, ["--runtime", "--tier", "production"], env)

    expect(result.code).not.toBe(0)
    expect(result.stderr).toContain("mcp dependency is not available")
  })

  it("allows inference to be unconfigured but not unavailable", async () => {
    prodWindow.dependencies.localInference = { status: "unavailable" }
    const result = await run(script, ["--runtime", "--tier", "production"], env)

    expect(result.code).not.toBe(0)
    expect(result.stderr).toContain("must be available or explicitly not_configured")
  })

  it("refuses a fold before invocation when the configured filesystem head differs", async () => {
    writeFileSync(join(prodRecord, "events.jsonl"), `${JSON.stringify({ seq: 0, hash: "f".repeat(64) })}\n`)
    const result = await run(script, ["--runtime", "--records", "--tier", "production"], env)

    expect(result.code).not.toBe(0)
    expect(result.stderr).toContain("does not match observed application head")
    expect(result.stderr).toContain("before fold")
    expect(existsSync(runLog)).toBe(false)
  })

  it("refuses a fold result when the filesystem cut moves during verification", async () => {
    const result = await run(script, ["--runtime", "--records", "--tier", "production"], {
      ...env,
      SYSTEMA_TEST_MUTATE_RECORD: JSON.stringify({ seq: 1, hash: "f".repeat(64) }),
      SYSTEMA_TEST_MUTATE_RECORD_ROOT: prodRecord,
    })

    expect(result.code).not.toBe(0)
    expect(result.stderr).toContain("does not match observed application head")
    expect(result.stderr).toContain("after fold")
    expect(readFileSync(runLog, "utf8").trim()).toBe(`npx tsx tools/systema-verify.ts ${prodRecord}`)
  })

  it("does not permit an unbound offline --records mode", async () => {
    const result = await run(script, ["--records", "--tier", "production"], env)

    expect(result.code).toBe(64)
    expect(result.stderr).toContain("--records requires --runtime")
    expect(existsSync(runLog)).toBe(false)
  })

  it("does not permit release evidence without every full production gate", async () => {
    const result = await run(script, ["--release-evidence"], env)

    expect(result.code).toBe(64)
    expect(result.stderr).toContain("requires --runtime --stack --full --records and --tier production or both")
  })

  it("rejects a staging-only invocation as a production release gate", async () => {
    const result = await run(script, [
      "--runtime", "--stack", "--full", "--records", "--release-evidence", "--tier", "staging",
    ], env)

    expect(result.code).toBe(64)
    expect(result.stderr).toContain("--tier production or both")
  })

  it("runs the complete production-only release front door without requiring current staging", async () => {
    const bin = join(root, "bin")
    const opsDir = join(root, "tools", "ops")
    const validatorDir = join(root, "ops", "systema")
    const tsx = join(root, "node_modules", ".bin", "tsx")
    mkdirSync(opsDir, { recursive: true })
    mkdirSync(validatorDir, { recursive: true })
    mkdirSync(join(root, "node_modules", ".bin"), { recursive: true })
    executable(join(bin, "npx"), "#!/usr/bin/env bash\nexit 0\n")
    executable(join(opsDir, "release-build.sh"), "#!/usr/bin/env bash\nexit 0\n")
    executable(join(validatorDir, "validate-stack-release-manifest.sh"), `#!/usr/bin/env bash
[ "$#" -eq 13 ] || exit 81
[ "$1" = --tier ] && [ "$2" = production ] || exit 82
exit 0
`)
    executable(tsx, `#!/usr/bin/env bash
[ -n "\${SYSTEMA_OBSERVED_PROD_SEQ:-}" ] || exit 91
[ -z "\${SYSTEMA_OBSERVED_STAGING_SEQ:-}" ] || exit 92
if [ -n "\${SYSTEMA_TEST_RELEASE_MUTATION:-}" ]; then
  printf '%s\n' "$SYSTEMA_TEST_RELEASE_MUTATION" >>"\${SYSTEMA_PROD_RECORD_ROOT:?}/events.jsonl"
fi
if [ "\${SYSTEMA_TEST_MUTATE_RELEASE_TOOL:-}" = 1 ]; then
  printf '// changed during validation\n' >>"$1"
fi
printf 'release evidence: OK %s staging=not-supplied\n' "\${SYSTEMA_RELEASE_EVIDENCE_SHA256:-missing}"
`)
    writeFileSync(join(root, "tools", "release-evidence.ts"), "// fixture\n")
    writeFileSync(join(root, ".release-id"), `${RELEASE_ID}\n`)
    const stackManifest = join(root, "stack-release.json")
    const evidenceManifest = join(root, "release-evidence.json")
    writeFileSync(stackManifest, "{}\n")
    writeFileSync(evidenceManifest, "{}\n")
    const productionOnlyEnv: NodeJS.ProcessEnv = {
      ...env,
      SYSTEMA_STAGING_APP_URL: undefined,
      SYSTEMA_STAGING_WINDOW_URL: undefined,
      SYSTEMA_STAGING_RECORD_ROOT: undefined,
      SYSTEMA_RELEASE_EVIDENCE_MANIFEST: evidenceManifest,
      SYSTEMA_RELEASE_EVIDENCE_SHA256: "f".repeat(64),
      SYSTEMA_STACK_RELEASE_MANIFEST: stackManifest,
      SYSTEMA_STACK_ENV_FILE: join(root, "stack.env"),
      SYSTEMA_CONSTRUCTUM_RELEASE_ROOT: root,
      SYSTEMA_WINDOW_ROOT: root,
      SYSTEMA_MCP_ROOT: root,
      SYSTEMA_CHAIN_ROOT: root,
      SYSTEMA_LAWBOOK_DIR: root,
      SYSTEMA_VERIFY_PKG_DIR: root,
      SYSTEMA_PROD_RULESET_EVIDENCE: root,
      SYSTEMA_STAGING_RULESET_EVIDENCE: undefined,
      SYSTEMA_OPS_ROOT: join(root, "ops"),
    }
    const result = await run(script, [
      "--runtime", "--stack", "--full", "--records", "--release-evidence", "--tier", "production",
    ], productionOnlyEnv)

    expect(result, result.stderr).toMatchObject({ code: 0 })
    expect(result.stdout).toContain("staging=not-supplied")
    expect(result.stdout).toContain("SYSTEMA VERIFY: PASS")

    const moved = await run(script, [
      "--runtime", "--stack", "--full", "--records", "--release-evidence", "--tier", "production",
    ], {
      ...productionOnlyEnv,
      SYSTEMA_TEST_RELEASE_MUTATION: JSON.stringify({ seq: 1, hash: "9".repeat(64) }),
    })
    expect(moved.code).not.toBe(0)
    expect(moved.stderr).toContain("after-final-evidence fold")

    writeFileSync(join(prodRecord, "events.jsonl"), `${JSON.stringify({ seq: 0, hash: PROD_HASH })}\n`)
    const mutableEvidenceTool = await run(script, [
      "--runtime", "--stack", "--full", "--records", "--release-evidence", "--tier", "production",
    ], { ...productionOnlyEnv, SYSTEMA_TEST_MUTATE_RELEASE_TOOL: "1" })
    expect(mutableEvidenceTool.code).not.toBe(0)
    expect(mutableEvidenceTool.stderr).toContain("sealed release evidence tool changed")
    writeFileSync(join(root, "tools", "release-evidence.ts"), "// fixture\n")

    writeFileSync(join(root, ".release-id"), `${"9".repeat(64)}\n`)
    const wrongSealedRelease = await run(script, [
      "--runtime", "--stack", "--full", "--records", "--release-evidence", "--tier", "production",
    ], productionOnlyEnv)
    expect(wrongSealedRelease.code).not.toBe(0)
    expect(wrongSealedRelease.stderr).toContain("sealed Constructum release id differs")
  })
})
