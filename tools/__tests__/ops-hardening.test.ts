import { afterEach, describe, expect, it } from "vitest"
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { tmpdir } from "node:os"
import { spawn, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { AUTHORITATIVE_PARITY_SPECS } from "../../src/record/authoritative-projection"
import { REPLAY_COMPARISON_SPECS } from "../../src/projector/compare"

const root = join(__dirname, "..", "..")
const ops = join(root, "tools", "ops")
const scratch: string[] = []
afterEach(() => { for (const path of scratch.splice(0)) rmSync(path, { recursive: true, force: true }) })

const sha = (body: string | Buffer) => createHash("sha256").update(body).digest("hex")

async function spawnAsync(command: string, args: string[], env: NodeJS.ProcessEnv) {
  return await new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(command, args, { env })
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", chunk => { stdout += String(chunk) })
    child.stderr.on("data", chunk => { stderr += String(chunk) })
    child.once("error", reject)
    child.once("close", status => resolve({ status, stdout, stderr }))
  })
}

function releaseFixture() {
  const dir = mkdtempSync(join(tmpdir(), "systema-release-test-"))
  scratch.push(dir)
  const lock = "{}\n"
  const metadata = JSON.stringify({
    schema: "systema.release.v2",
    gitCommit: "1".repeat(40),
    gitTree: "2".repeat(40),
    packageLockSha256: sha(lock),
    sourceDateEpoch: 0,
  }) + "\n"
  writeFileSync(join(dir, "package-lock.json"), lock)
  writeFileSync(join(dir, "RELEASE.json"), metadata)
  writeFileSync(join(dir, "payload"), "trusted\n")
  const runtime = `${sha("trusted\n")}  payload\n${sha(metadata)}  RELEASE.json\n${sha(lock)}  package-lock.json\n`
  writeFileSync(join(dir, "RELEASE.runtime.sha256"), runtime)
  const imageSource = `${sha(lock)}  package-lock.json\n`
  writeFileSync(join(dir, "RELEASE.image-source.sha256"), imageSource)
  const full = `${sha("trusted\n")}  payload\n${sha(metadata)}  RELEASE.json\n${sha(runtime)}  RELEASE.runtime.sha256\n${sha(imageSource)}  RELEASE.image-source.sha256\n${sha(lock)}  package-lock.json\n`
  writeFileSync(join(dir, "RELEASE.sha256"), full)
  const id = sha(full)
  writeFileSync(join(dir, ".release-id"), `${id}\n`)
  return { dir, id }
}

function operationalFixture(scriptName: string, extraFiles: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "systema-ops-release-test-"))
  scratch.push(dir)
  const paths = [
    `tools/ops/${scriptName}`,
    "tools/ops/lib/release-gate.sh",
    "tools/ops/lib/status.sh",
  ]
  for (const path of paths) {
    const destination = join(dir, path)
    mkdirSync(dirname(destination), { recursive: true })
    copyFileSync(join(root, path), destination)
    chmodSync(destination, 0o755)
  }
  for (const [path, contents] of Object.entries(extraFiles)) {
    const destination = join(dir, path)
    mkdirSync(dirname(destination), { recursive: true })
    writeFileSync(destination, contents)
    chmodSync(destination, 0o755)
    paths.push(path)
  }
  const lock = "{}\n"
  const metadata = JSON.stringify({
    schema: "systema.release.v2",
    gitCommit: "1".repeat(40), gitTree: "2".repeat(40), packageLockSha256: sha(lock),
    sourceDateEpoch: 0,
  }) + "\n"
  writeFileSync(join(dir, "package-lock.json"), lock)
  writeFileSync(join(dir, "RELEASE.json"), metadata)
  const runtimePaths = [...paths, "RELEASE.json", "package-lock.json"]
  const runtime = runtimePaths.map((path) => `${sha(readFileSync(join(dir, path)))}  ${path}`).join("\n") + "\n"
  writeFileSync(join(dir, "RELEASE.runtime.sha256"), runtime)
  const imageSource = `${sha(lock)}  package-lock.json\n`
  writeFileSync(join(dir, "RELEASE.image-source.sha256"), imageSource)
  const fullPaths = [...runtimePaths, "RELEASE.runtime.sha256", "RELEASE.image-source.sha256"]
  const full = fullPaths.map((path) => `${sha(readFileSync(join(dir, path)))}  ${path}`).join("\n") + "\n"
  writeFileSync(join(dir, "RELEASE.sha256"), full)
  const id = sha(full)
  writeFileSync(join(dir, ".release-id"), `${id}\n`)
  return { dir, id }
}

function gate(dir: string, id: string, configuredRoot = dir) {
  return spawnSync("bash", ["-c", `. '${join(ops, "lib", "release-gate.sh")}'; systema_require_immutable_release \"$1\"`, "gate", dir], {
    encoding: "utf8",
    env: { ...process.env, NODE_ENV: "test", SYSTEMA_RELEASE_TEST_MODE: "1", SYSTEMA_RELEASE_ROOT: configuredRoot, SYSTEMA_RELEASE_ID: id },
  })
}

function fullGate(dir: string, id: string) {
  return spawnSync(join(ops, "verify-release.sh"), [dir, "--full"], {
    encoding: "utf8",
    env: { ...process.env, NODE_ENV: "test", SYSTEMA_RELEASE_TEST_MODE: "1", SYSTEMA_RELEASE_ROOT: dir, SYSTEMA_RELEASE_ID: id },
  })
}

describe("immutable operational release boundary", () => {
  it("takes the runnable image identity from one exact platform-manifest descriptor", () => {
    const fixture = mkdtempSync(join(tmpdir(), "systema-build-metadata-test-"))
    scratch.push(fixture)
    const metadata = join(fixture, "metadata.json")
    const digest = `sha256:${"a".repeat(64)}`
    const value = {
      "containerimage.digest": digest,
      "containerimage.descriptor": {
        mediaType: "application/vnd.docker.distribution.manifest.v2+json",
        digest,
        platform: { architecture: "amd64", os: "linux" },
      },
    }
    const read = () => spawnSync("bash", ["-c",
      `. '${join(ops, "lib", "release-gate.sh")}'; systema_image_id_from_metadata "$1"`,
      "metadata", metadata], { encoding: "utf8" })

    writeFileSync(metadata, JSON.stringify(value))
    expect(read()).toMatchObject({ status: 0, stdout: digest })
    writeFileSync(metadata, JSON.stringify({ ...value, "containerimage.digest": `sha256:${"b".repeat(64)}` }))
    expect(read().status).not.toBe(0)
    writeFileSync(metadata, JSON.stringify({
      ...value,
      "containerimage.descriptor": { ...value["containerimage.descriptor"], platform: { architecture: "arm64", os: "linux" } },
    }))
    expect(read().status).not.toBe(0)
  })

  it("accepts an exact fixture and refuses payload, identity, and root drift", () => {
    const fixture = releaseFixture()
    expect(gate(fixture.dir, fixture.id).status).toBe(0)
    expect(fullGate(fixture.dir, fixture.id).status).toBe(0)
    writeFileSync(join(fixture.dir, "payload"), "tampered\n")
    expect(gate(fixture.dir, fixture.id).status).not.toBe(0)

    const other = releaseFixture()
    expect(gate(other.dir, fixture.id, fixture.dir).status).not.toBe(0)
    expect(gate(other.dir, "f".repeat(64)).status).not.toBe(0)
  })

  it("rejects files omitted from the exhaustive release inventory", () => {
    const fixture = releaseFixture()
    writeFileSync(join(fixture.dir, "unlisted-executable"), "#!/bin/sh\nexit 0\n")
    expect(fullGate(fixture.dir, fixture.id).status).not.toBe(0)
  })

  it("binds relocatable file and directory symlinks by their literal targets", () => {
    const fixture = releaseFixture()
    mkdirSync(join(fixture.dir, "linked-one"))
    mkdirSync(join(fixture.dir, "linked-two"))
    writeFileSync(join(fixture.dir, "linked-one", "payload"), "same\n")
    writeFileSync(join(fixture.dir, "linked-two", "payload"), "same\n")
    symlinkSync("linked-one", join(fixture.dir, "alias"))
    symlinkSync("linked-one/payload", join(fixture.dir, "file-alias"))

    const fullPath = join(fixture.dir, "RELEASE.sha256")
    const linkDigest = sha(Buffer.concat([
      Buffer.from("systema.release.symlink.v1"), Buffer.from([0]), Buffer.from("linked-one"),
    ]))
    const fileLinkDigest = sha(Buffer.concat([
      Buffer.from("systema.release.symlink.v1"), Buffer.from([0]), Buffer.from("linked-one/payload"),
    ]))
    const additions = [
      `${linkDigest} *alias`,
      `${fileLinkDigest} *file-alias`,
      `${sha("same\n")}  linked-one/payload`,
      `${sha("same\n")}  linked-two/payload`,
    ].join("\n") + "\n"
    const full = readFileSync(fullPath, "utf8") + additions
    writeFileSync(fullPath, full)
    const id = sha(full)
    writeFileSync(join(fixture.dir, ".release-id"), `${id}\n`)

    expect(fullGate(fixture.dir, id).status).toBe(0)
    rmSync(join(fixture.dir, "alias"))
    symlinkSync("linked-two", join(fixture.dir, "alias"))
    expect(fullGate(fixture.dir, id).status).not.toBe(0)

    rmSync(join(fixture.dir, "alias"))
    symlinkSync("linked-one", join(fixture.dir, "alias"))
    rmSync(join(fixture.dir, "file-alias"))
    writeFileSync(join(fixture.dir, "file-alias"), Buffer.concat([
      Buffer.from("systema.release.symlink.v1"), Buffer.from([0]), Buffer.from("linked-one/payload"),
    ]))
    expect(fullGate(fixture.dir, id).status).not.toBe(0)
  })

  it("does not let a replacement runtime manifest bless replacement runtime bytes", () => {
    const fixture = releaseFixture()
    writeFileSync(join(fixture.dir, "payload"), "replacement\n")
    const metadata = readFileSync(join(fixture.dir, "RELEASE.json"))
    const lock = readFileSync(join(fixture.dir, "package-lock.json"))
    writeFileSync(join(fixture.dir, "RELEASE.runtime.sha256"),
      `${sha("replacement\n")}  payload\n${sha(metadata)}  RELEASE.json\n${sha(lock)}  package-lock.json\n`)
    expect(gate(fixture.dir, fixture.id).status).not.toBe(0)
  })

  it("keeps every authority and verification entry point behind the release gate", () => {
    const names = [
      "forge-v3-witness-run.sh", "forge-v3-lifecycle-prod.sh", "forge-v3-attest-prod.sh",
      "forge-v3-relay-prod.sh", "forge-v3-lifecycle-staging.sh", "forge-v3-attest-staging.sh",
      "forge-v3-relay-staging.sh", "forge-v3-melt-staging.sh", "systema-checkpoint.sh",
      "publish-log.sh", "replicate-log.sh", "replay-test-nightly.sh", "shadow-diff.sh",
      "export-archive.sh", "offsite-push.sh",
      "privacy-gate.sh", "verify-pins.sh", "backup-systema.sh", "restore-drill-systema.sh",
      "systema-ops-watchdog.sh",
    ]
    for (const name of names) {
      expect(readFileSync(join(ops, name), "utf8"), name).toContain("systema_require_immutable_release")
    }
  })

  it("requires explicit canonical record and witness roots for tiered authority jobs", () => {
    const witness = readFileSync(join(ops, "forge-v3-witness-run.sh"), "utf8")
    const stagingAttestor = readFileSync(join(ops, "forge-v3-attest-staging.sh"), "utf8")
    const checkpoint = readFileSync(join(ops, "systema-checkpoint.sh"), "utf8")
    const config = readFileSync(join(ops, "systema-ops.conf.example"), "utf8")

    expect(witness).toContain("SYSTEMA_PROD_RECORD_ROOT:?SYSTEMA_PROD_RECORD_ROOT is required")
    expect(witness).toContain("SYSTEMA_STAGING_RECORD_ROOT:?SYSTEMA_STAGING_RECORD_ROOT is required")
    expect(witness).toContain("PROD_WITNESS_DIR:?PROD_WITNESS_DIR is required")
    expect(witness).toContain("STAGING_WITNESS_DIR:?STAGING_WITNESS_DIR is required")
    expect(witness).not.toContain("/srv/")
    expect(stagingAttestor).toContain(
      '--bedrock-manifest "$ROOT/records/systema-staging-bedrock-provenance-v1.json"',
    )
    expect(stagingAttestor).not.toContain(
      '--bedrock-manifest "$ROOT/records/systema-bedrock-provenance-v1.json"',
    )
    expect(checkpoint).toContain("SYSTEMA_PROD_RECORD_ROOT:?SYSTEMA_PROD_RECORD_ROOT is required")
    expect(config).not.toContain("SYSTEMA_SHADOW_ROOT=")
  })
})

describe("fail-closed operational jobs", () => {
  it("uses strict shell syntax for every remediated script", () => {
    const names = [
      "prepare-release.sh", "seal-release.sh", "build-release-image.sh",
      "release-build.sh", "verify-prisma-engine.sh",
      "install-release.sh", "systema-release-exec.sh", "install-ops-units.sh",
      "backup-systema.sh", "restore-drill-systema.sh", "replicate-log.sh", "publish-log.sh",
      "privacy-gate.sh", "verify-pins.sh", "systema-ops-watchdog.sh", "systema-ops-alert.sh",
      "systema-checkpoint.sh", "forge-v3-witness-run.sh", "forge-v3-lifecycle-prod.sh",
      "forge-v3-attest-prod.sh", "forge-v3-relay-prod.sh", "forge-v3-lifecycle-staging.sh",
      "forge-v3-attest-staging.sh", "forge-v3-relay-staging.sh", "forge-v3-melt-staging.sh",
      "forge-v3-enable-staging-automation.sh", "forge-v3-enable-staging-melt.sh",
      "replay-test-nightly.sh", "shadow-diff.sh", "export-archive.sh", "offsite-push.sh",
      "lib/service-identity.sh", "lib/stack-release.sh",
    ]
    for (const name of names) {
      const result = spawnSync("bash", ["-n", join(ops, name)], { encoding: "utf8" })
      expect(result.status, `${name}: ${result.stderr}`).toBe(0)
    }
  })

  it("does not turn verifier, publication, replication, backup, or restore failures green", () => {
    const publish = readFileSync(join(ops, "publish-log.sh"), "utf8")
    const replication = readFileSync(join(ops, "replicate-log.sh"), "utf8")
    const backup = readFileSync(join(ops, "backup-systema.sh"), "utf8")
    const restore = readFileSync(join(ops, "restore-drill-systema.sh"), "utf8")
    const offsite = readFileSync(join(ops, "offsite-push.sh"), "utf8")
    expect(publish).toContain("published verifier package is stale; nothing published")
    expect(publish).toContain('if [ "$failed" -ne 0 ] || [ "$published" -ne')
    expect(publish).toContain("publish tier must be production, staging, or both")
    expect(publish).toContain('verify_generation "$final" "$generation"')
    expect(publish).toContain('[ "$actual" = "$listed" ]')
    expect(publish).toContain("tools/export-research-snapshot.ts")
    expect(publish).not.toContain("--defer-verification")
    expect(publish).not.toMatch(/\nexit 0\s*$/)
    expect(replication).toContain("systema.replica-generation.v1")
    expect(replication).toContain("replica host must be an explicit user@host")
    expect(replication).toContain('systema_verify_manifest "$(realpath -e -- "$directory")" SHA256SUMS')
    expect(offsite).toContain("invalid offsite remote name or option-like value")
    expect(backup).toContain("requiredComponents:$required")
    expect(backup).toContain("systema.recovery-set.v3")
    expect(backup).toContain("gzip -t")
    expect(backup).toContain("pg_export_snapshot()")
    expect(backup).toContain('--snapshot="$snapshot_id"')
    expect(backup).toContain('"postgres-$KINGDOM.tar.gz"')
    expect(backup).toContain('REALM_RECOVERY_ROOT="$RECOVERY_ROOT/$ENVIRONMENT"')
    expect(readFileSync(join(ops, "install-ops-units.sh"), "utf8"))
      .toContain("production and staging backup credential material must differ")
    expect(backup).toContain("record_contains_cursor")
    expect(restore).toContain("--data-only")
    expect(restore).toContain("verify-restored-key-material.ts")
    expect(restore).toContain("restored cursor equals its captured snapshot")
    expect(restore).toContain("verify-restored-projection-parity.ts")
    expect(restore).toContain("restored-projection-snapshot.sql")
    expect(restore).toContain("POSTGRES PARITY($KINGDOM): FAIL")
    expect(restore).toContain("required=6")
    expect(restore).toContain("required=7")
    expect(restore).toContain("required=8")
    expect(restore).not.toContain("KEYS: SKIPPED")
    const checkpoint = readFileSync(join(ops, "systema-checkpoint.sh"), "utf8")
    expect(checkpoint).toContain("expected chain id 480")
    expect(checkpoint).toContain("local confirmed receipt is absent or invalid")
    expect(checkpoint).toContain("--confirmations 2 --json")
  })

  it("keeps cross-realm endpoint and credential collision checks at install time", () => {
    const installer = readFileSync(join(ops, "install-ops-units.sh"), "utf8")
    expect(installer).toContain('prod_backup_listener="$(config_value SYSTEMA_BACKUP_PROD_DB_HOST):$(config_value SYSTEMA_BACKUP_PROD_DB_PORT)"')
    expect(installer).toContain('[ "$prod_backup_listener" != "$staging_backup_listener" ]')
    expect(installer).toContain("production and staging backup credential material must differ")
    expect(installer).toContain("production and staging database-envelope keys must differ")
    expect(installer).toContain("INSTALL_TIER=production")
    expect(installer).toContain('if [ "$INSTALL_TIER" = both ]; then')
  })

  it("makes unattended publication, privacy, replication, and watchdog production-scoped", () => {
    for (const [script, unit] of [
      ["publish-log.sh", "systema-publish.service"],
      ["privacy-gate.sh", "systema-privacy.service"],
      ["replicate-log.sh", "systema-replication.service"],
      ["systema-ops-watchdog.sh", "systema-ops-watchdog.service"],
    ] as const) {
      const body = readFileSync(join(ops, script), "utf8")
      const service = readFileSync(join(ops, "systemd", unit), "utf8")
      expect(body, script).toContain("TIER=production")
      expect(body, script).toContain("--tier production|staging|both")
      expect(service, unit).toContain(`${script} --tier production`)
      expect(service, unit).not.toContain("/var/lib/systema/records/staging")
    }
    const launcher = readFileSync(join(ops, "systema-release-exec.sh"), "utf8")
    expect(launcher).toContain('production:"--tier production"')
    expect(launcher).toContain('both:"--tier staging"|both:"--tier both"')
    expect(launcher).toContain('production:"--environment production"')
    expect(launcher).not.toContain('production:"--environment staging"')
    const installer = readFileSync(join(ops, "install-ops-units.sh"), "utf8")
    expect(installer).toContain("staging_units=(")
    expect(installer).toContain('[ "$INSTALL_TIER" != both ] || units+=("${staging_units[@]}")')
  })

  it("promotes either realm with all peer configuration absent and isolates a peer failure", () => {
    const psql = `#!/usr/bin/env bash
while IFS= read -r line; do
  if [[ "$line" == *SYSTEMA_SNAPSHOT* ]]; then
    printf 'SYSTEMA_SNAPSHOT\t00000003-0000001b-1\t0\t%s\tsystema\t123.000000\n' '${"a".repeat(64)}'
  fi
done
`
    const pgDump = "#!/usr/bin/env bash\nhead -c 2048 /dev/zero | tr '\\0' x\n"
    const python = `#!/usr/bin/env bash
if [ -n "\${SYSTEMA_CHAIN_SOURCE:-}" ]; then
  cp -- "$SYSTEMA_CHAIN_SOURCE" "$SYSTEMA_CHAIN_TARGET"
  printf '{"integrity":"ok","tables":1,"height":10,"bytes":64,"genesis":{"idx":0,"hash":"%s"},"head":{"idx":10,"hash":"%s"}}\n' \
    "$SYSTEMA_CHAIN_EXPECTED_GENESIS" '${"f".repeat(64)}'
fi
`
    const release = operationalFixture("backup-systema.sh", {
      "node_modules/.bin/tsx": "#!/usr/bin/env bash\nexit 0\n",
    })
    const bin = join(release.dir, "bin")
    const record = join(release.dir, "record-prod")
    const credentialRoot = join(release.dir, "credentials")
    const recovery = join(release.dir, "recovery")
    const chain = join(release.dir, "chain-prod")
    const status = join(release.dir, "status")
    for (const path of [bin, record, credentialRoot, recovery, chain, status]) {
      mkdirSync(path, { recursive: true })
    }
    for (const [name, body] of [["psql", psql], ["pg_dump", pgDump], ["python3", python]] as const) {
      writeFileSync(join(bin, name), body, { mode: 0o700 })
    }
    writeFileSync(join(record, "events.jsonl"), `${JSON.stringify({ seq: 0, hash: "a".repeat(64) })}\n`)
    writeFileSync(join(record, "genesis-state.json"), "{}\n")
    writeFileSync(join(chain, "chain.db"), "x".repeat(64))
    const prodPassword = join(credentialRoot, "prod-password")
    const officeBundle = join(credentialRoot, "office.enc")
    writeFileSync(prodPassword, "prod-secret\n", { mode: 0o600 })
    writeFileSync(officeBundle, `Salted__${"x".repeat(64)}`, { mode: 0o600 })
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: "test", SYSTEMA_RELEASE_TEST_MODE: "1",
      SYSTEMA_RELEASE_ROOT: release.dir, SYSTEMA_RELEASE_ID: release.id,
      SYSTEMA_OPS_STATUS_DIR: status,
      SYSTEMA_PROD_RECORD_ROOT: record,
      SYSTEMA_RECOVERY_SET_ROOT: recovery,
      SYSTEMA_BACKUP_LEDGER: join(status, "backup.log"),
      SYSTEMA_OFFICE_KEY_BUNDLE: officeBundle,
      SYSTEMA_BACKUP_PROD_DB_PASSWORD_FILE: prodPassword,
      SYSTEMA_BACKUP_PROD_DB_HOST: "127.0.0.1",
      SYSTEMA_BACKUP_PROD_DB_PORT: "15432",
      SYSTEMA_BACKUP_PROD_DB_ROLE: "systema_backup",
      SYSTEMA_BACKUP_PROD_DB_NAME: "systema",
      SYSTEMA_STAGING_RECORD_ROOT: undefined,
      SYSTEMA_BACKUP_STAGING_DB_PASSWORD_FILE: undefined,
      SYSTEMA_BACKUP_STAGING_DB_HOST: undefined,
      SYSTEMA_BACKUP_STAGING_DB_PORT: undefined,
      SYSTEMA_BACKUP_STAGING_DB_ROLE: undefined,
      SYSTEMA_BACKUP_STAGING_DB_NAME: undefined,
      SYSTEMA_POSTGRES_CLIENT_BIN_DIR: bin,
      SYSTEMA_PG_DUMP_SHA256: sha(pgDump),
      SYSTEMA_PSQL_SHA256: sha(psql),
      SYSTEMA_PYTHON3_BIN: join(bin, "python3"),
      SYSTEMA_PYTHON3_SHA256: sha(python),
      SYSTEMA_PROD_CHAIN_ARCHIVE_DIR: chain,
      SYSTEMA_PROD_CHAIN_GENESIS_HASH: "7".repeat(64),
      SYSTEMA_STAGING_CHAIN_ARCHIVE_DIR: undefined,
      SYSTEMA_STAGING_CHAIN_GENESIS_HASH: undefined,
    }
    const script = join(release.dir, "tools", "ops", "backup-systema.sh")

    const aliasedRoot = spawnSync(script, ["--environment", "production"], {
      encoding: "utf8", env: { ...env, SYSTEMA_RECOVERY_SET_ROOT: `${recovery}/../recovery` },
    })
    expect(aliasedRoot.status).not.toBe(0)
    expect(aliasedRoot.stderr).toContain("canonical absolute path without aliases")
    const recoveryLink = join(release.dir, "recovery-link")
    symlinkSync(recovery, recoveryLink)
    const linkedRoot = spawnSync(script, ["--environment", "production"], {
      encoding: "utf8", env: { ...env, SYSTEMA_RECOVERY_SET_ROOT: recoveryLink },
    })
    expect(linkedRoot.status).not.toBe(0)
    expect(linkedRoot.stderr).toMatch(/symbolic-link component|canonical absolute path without aliases/)

    const checkpoints = join(record, "checkpoints")
    mkdirSync(checkpoints)
    const fifo = join(checkpoints, "projection.pipe")
    expect(spawnSync("mkfifo", [fifo]).status).toBe(0)
    const specialRecord = spawnSync(script, ["--environment", "production"], { encoding: "utf8", env })
    expect(specialRecord.status).not.toBe(0)
    expect(specialRecord.stdout).toContain("special file")
    rmSync(fifo)
    writeFileSync(join(checkpoints, "unsafe checkpoint"), "unsafe\n")
    const unsafeName = spawnSync(script, ["--environment", "production"], { encoding: "utf8", env })
    expect(unsafeName.status).not.toBe(0)
    expect(unsafeName.stdout).toContain("unsafe filename")
    rmSync(checkpoints, { recursive: true })

    const production = spawnSync(script, ["--environment", "production"], { encoding: "utf8", env })
    expect(production.status, production.stderr).toBe(0)
    // The real generation is intentionally read/execute-only. Make this disposable fixture's
    // selected directory writable again so Vitest can remove its temporary tree after the test.
    chmodSync(join(recovery, "production", "current"), 0o700)
    const productionManifest = join(recovery, "production", "current", "RECOVERY.json")
    const selectedBefore = readFileSync(productionManifest, "utf8")
    expect(JSON.parse(selectedBefore)).toMatchObject({
      schema: "systema.recovery-set.v3",
      environment: "production",
      kingdom: "prod",
      components: ["record-prod.tar.gz", "postgres-prod.tar.gz", "chain-prod.tar.gz", "office-keys-prod.enc"],
    })

    writeFileSync(prodPassword, "prod-secret\nsmuggled-second-line\n", { mode: 0o600 })
    const malformedCredential = spawnSync(script, ["--environment", "production"], { encoding: "utf8", env })
    expect(malformedCredential.status).not.toBe(0)
    expect(malformedCredential.stderr).toContain("must be exactly one non-empty line")
    expect(readFileSync(productionManifest, "utf8")).toBe(selectedBefore)

    const staging = spawnSync(script, ["--environment", "staging"], { encoding: "utf8", env })
    expect(staging.status).not.toBe(0)
    expect(readFileSync(productionManifest, "utf8")).toBe(selectedBefore)
    expect(existsSync(join(recovery, "staging", "current"))).toBe(false)

    const stagingRecord = join(release.dir, "record-staging")
    const stagingChain = join(release.dir, "chain-staging")
    const stagingPassword = join(credentialRoot, "staging-password")
    mkdirSync(stagingRecord)
    mkdirSync(stagingChain)
    writeFileSync(join(stagingRecord, "events.jsonl"), `${JSON.stringify({ seq: 0, hash: "a".repeat(64) })}\n`)
    writeFileSync(join(stagingRecord, "genesis-state.json"), "{}\n")
    writeFileSync(join(stagingChain, "chain.db"), "s".repeat(64))
    writeFileSync(stagingPassword, "staging-secret\n", { mode: 0o600 })
    const stagingOnlyEnv: NodeJS.ProcessEnv = {
      ...env,
      SYSTEMA_PROD_RECORD_ROOT: undefined,
      SYSTEMA_OFFICE_KEY_BUNDLE: undefined,
      SYSTEMA_BACKUP_PROD_DB_PASSWORD_FILE: undefined,
      SYSTEMA_BACKUP_PROD_DB_HOST: undefined,
      SYSTEMA_BACKUP_PROD_DB_PORT: undefined,
      SYSTEMA_BACKUP_PROD_DB_ROLE: undefined,
      SYSTEMA_BACKUP_PROD_DB_NAME: undefined,
      SYSTEMA_STAGING_RECORD_ROOT: stagingRecord,
      SYSTEMA_BACKUP_STAGING_DB_PASSWORD_FILE: stagingPassword,
      SYSTEMA_BACKUP_STAGING_DB_HOST: "127.0.0.1",
      SYSTEMA_BACKUP_STAGING_DB_PORT: "15433",
      SYSTEMA_BACKUP_STAGING_DB_ROLE: "systema_backup",
      SYSTEMA_BACKUP_STAGING_DB_NAME: "systema",
      SYSTEMA_STAGING_CHAIN_ARCHIVE_DIR: stagingChain,
      SYSTEMA_STAGING_CHAIN_GENESIS_HASH: "8".repeat(64),
    }
    const successfulStaging = spawnSync(script, ["--environment", "staging"], {
      encoding: "utf8", env: stagingOnlyEnv,
    })
    expect(successfulStaging.status, successfulStaging.stderr).toBe(0)
    chmodSync(join(recovery, "staging", "current"), 0o700)
    expect(JSON.parse(readFileSync(join(recovery, "staging", "current", "RECOVERY.json"), "utf8")))
      .toMatchObject({
        schema: "systema.recovery-set.v3",
        environment: "staging",
        kingdom: "staging",
        components: ["record-staging.tar.gz", "postgres-staging.tar.gz", "chain-staging.tar.gz"],
        officeKeyScope: null,
      })
  }, 15_000)

  it("rejects a caught Prisma failure even when Next's build command exits zero", () => {
    const fixture = mkdtempSync(join(tmpdir(), "systema-release-build-test-"))
    scratch.push(fixture)
    const script = join(fixture, "tools", "ops", "release-build.sh")
    const fakeNpm = join(fixture, "bin", "npm")
    mkdirSync(dirname(script), { recursive: true })
    mkdirSync(dirname(fakeNpm), { recursive: true })
    copyFileSync(join(ops, "release-build.sh"), script)
    chmodSync(script, 0o755)
    writeFileSync(fakeNpm, `#!/usr/bin/env bash
set -eu
mkdir -p .next
printf 'development\\n' >.next/BUILD_ID
printf 'PrismaClientInitializationError: libssl.so.1.1 missing\\n'
exit 0
`)
    chmodSync(fakeNpm, 0o755)
    const result = spawnSync(script, [], {
      encoding: "utf8", env: { ...process.env, PATH: `${dirname(fakeNpm)}:${process.env.PATH}` },
    })
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain("emitted a Prisma/OpenSSL failure despite exiting zero")
  })

  it("canonicalizes unused Next build secrets and removes diagnostic drift", () => {
    const fixture = mkdtempSync(join(tmpdir(), "systema-release-build-repro-test-"))
    scratch.push(fixture)
    const script = join(fixture, "tools", "ops", "release-build.sh")
    const fakeNpm = join(fixture, "bin", "npm")
    mkdirSync(dirname(script), { recursive: true })
    mkdirSync(dirname(fakeNpm), { recursive: true })
    mkdirSync(join(fixture, "src"))
    copyFileSync(join(ops, "release-build.sh"), script)
    chmodSync(script, 0o755)
    writeFileSync(fakeNpm, `#!/usr/bin/env bash
set -eu
mkdir -p .next/server .next/cache
printf 'development\\n' >.next/BUILD_ID
printf '{"preview":{"previewModeId":"random","previewModeSigningKey":"random","previewModeEncryptionKey":"random"},"routes":{},"dynamicRoutes":{},"notFoundRoutes":[]}' >.next/prerender-manifest.json
printf '{"node":{},"edge":{},"encryptionKey":"random"}' >.next/server/server-reference-manifest.json
printf 'drift' >.next/trace
exit 0
`)
    chmodSync(fakeNpm, 0o755)
    const run = () => spawnSync(script, [], {
      encoding: "utf8", env: { ...process.env, PATH: `${dirname(fakeNpm)}:${process.env.PATH}` },
    })

    expect(run().status).toBe(0)
    const first = readFileSync(join(fixture, ".next", "prerender-manifest.json"), "utf8")
    expect(first).toContain(sha("systema.next.preview-signing-key.v1\0development"))
    expect(existsSync(join(fixture, ".next", "cache"))).toBe(false)
    expect(existsSync(join(fixture, ".next", "trace"))).toBe(false)
    expect(run().status).toBe(0)
    expect(readFileSync(join(fixture, ".next", "prerender-manifest.json"), "utf8")).toBe(first)
  })

  it("keeps legacy gallery identities outside the diagnostics capability", () => {
    const schemaMigration = readFileSync(join(root, "prisma", "migrations", "20260913065000_gallery_identity_hash", "migration.sql"), "utf8")
    const grants = readFileSync(join(root, "prisma", "migrations", "20260913070000_diagnostics_read_role", "migration.sql"), "utf8")
    const projector = readFileSync(join(root, "src", "projector", "projector.ts"), "utf8")
    const diff = readFileSync(join(root, "src", "record", "run-diff.ts"), "utf8")
    const repair = readFileSync(join(root, "tools", "reproject-gallery.ts"), "utf8")

    expect(schemaMigration).toContain('ADD COLUMN "identity_hash" TEXT')
    expect(schemaMigration).not.toMatch(/UPDATE\s+"gallery_vote"/i)
    expect(grants).toContain('"identity_hash"')
    expect(grants).not.toMatch(/GRANT SELECT \([^;]*"identity"[^;]*\) ON TABLE "gallery_vote"/)
    expect(projector).toContain("identityHash: safeIdentity")
    expect(diff).not.toContain("where: { identityHash: { not: null } }")
    expect(diff).toContain('FROM public."systema_diagnostics_gallery_vote"')
    expect(diff).not.toContain("identity: g.identityHash")
    expect(diff).not.toContain("select: { targetId: true, identity: true")
    expect(repair).toContain("--apply requires --acknowledge-stopped-writes")
    expect(repair).toContain('LOCK TABLE public."projection_cursor"')
    expect(repair).toContain('LOCK TABLE public."gallery_vote"')
    expect(repair).toContain("planGalleryReprojection")
    expect(repair).toContain("fields: update.changedFields")
    expect(repair).not.toMatch(/console\.log\([^)]*(?:identity|reasoning)/)
  })

  it("keeps migration evidence on the explicit isolated loopback tier endpoint", () => {
    const fixture = mkdtempSync(join(tmpdir(), "systema-migration-evidence-test-"))
    scratch.push(fixture)
    const credential = join(fixture, "database-url")
    writeFileSync(
      credential,
      "postgresql://systema_migrator:secret@example.test:15432/systema?schema=public&connection_limit=1\n",
      { mode: 0o600 },
    )
    const command = join(root, "node_modules", ".bin", "tsx")
    const tool = join(root, "tools", "capture-migration-evidence.ts")
    const baseArgs = [
      tool, "--environment", "production", "--database-url-file", credential,
      "--database-port", "15432",
    ]
    const env = { ...process.env, SYSTEMA_RELEASE_ID: "a".repeat(64) }
    const remote = spawnSync(command, baseArgs, { encoding: "utf8", env })
    expect(remote.status).not.toBe(0)
    expect(remote.stderr).toContain("exact loopback, tier-port")

    const trailing = spawnSync(command, [...baseArgs, "--unknown", "value"], { encoding: "utf8", env })
    expect(trailing.status).not.toBe(0)
    expect(trailing.stderr).toContain("invalid or incomplete arguments")
  })

  it("binds both runtime command shims used by reconstruction", () => {
    const seal = readFileSync(join(ops, "seal-release.sh"), "utf8")
    expect(seal).toContain("node_modules/.bin/tsx node_modules/.bin/prisma")
    expect(seal).toContain("RELEASE.json node_modules/.bin/tsx node_modules/.bin/prisma")
    expect(seal).toContain("prepared release contains source not present in claimed commit")
    expect(seal).toContain('declare -A committed_source=()')
    expect(seal).toContain('prepared application build id is not the exact source commit')
    expect(seal).toContain('"$ROOT/tools/ops/verify-prisma-engine.sh"')
  })

  it("reconstructs from reviewed genesis evidence instead of cloning final projection state", () => {
    const wrapper = readFileSync(join(root, "tools", "replay-test.sh"), "utf8")
    const nightly = readFileSync(join(ops, "replay-test-nightly.sh"), "utf8")
    const unit = readFileSync(join(ops, "systemd", "systema-replay@.service"), "utf8")

    expect(wrapper).toContain('"$ROOT/tools/clean-reconstruction-test.sh"')
    expect(wrapper).toContain("--baseline-manifest")
    expect(wrapper).toContain("--reference-manifest")
    expect(wrapper).toContain("--review-threshold")
    expect(wrapper).toContain("--trusted-reviewer-key")
    expect(wrapper).toContain('systema.reconstruction-reference.v2')
    expect(wrapper).toContain('.record.cut.seq')
    expect(wrapper).not.toContain('systema.reconstruction-reference.v1')
    expect(wrapper).not.toContain('.recordCut.seq')
    expect(wrapper).toContain("systema_reconstruction_prod_target")
    expect(wrapper).toContain("systema_reconstruction_prod_reference")
    expect(wrapper).not.toContain("TEMPLATE $REFERENCE")
    expect(wrapper).not.toMatch(/\bpg_dump\b/)
    expect(wrapper).not.toMatch(/(?:^|[;&|]\s*)(?:docker|podman)\s+(?:exec|run|cp)\b/im)
    expect(nightly).toContain('jq -s -e --arg release "$SYSTEMA_RELEASE_ID"')
    expect(nightly).toContain("length == 1")
    expect(nightly).toContain(".evidence.releaseId == $release")
    expect(nightly).toContain(".evidence.referenceStatementSha256")
    expect(nightly).toContain(".evidence.scratchDatabaseIdentity")
    expect(unit).not.toContain("SupplementaryGroups=docker")
  })

  it("holds both readers of a replay verdict to the tables the comparator reports", () => {
    // compareDbs reports every table of REPLAY_COMPARISON_SPECS and will not finish without one: a reader whose roster
    // misses one classes every clean proof as invalid.
    const reported = Object.keys(REPLAY_COMPARISON_SPECS).sort()
    for (const script of ["replay-test-nightly.sh", "systema-ops-watchdog.sh"]) {
      const rosters = [...readFileSync(join(ops, script), "utf8").matchAll(/\(\.tables \| keys\) == (\[[^\]]*\])/g)]
        .map(match => JSON.parse(match[1]))
      expect(rosters, script).toEqual([reported])
    }
  })

  it("refuses a strict dual-realm privacy verdict when either selected record is absent", () => {
    const release = operationalFixture("privacy-gate.sh")
    const status = join(release.dir, "status")
    const prod = join(release.dir, "missing-prod")
    const staging = join(release.dir, "missing-staging")
    mkdirSync(status)
    const privacyEnv: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: "test",
      SYSTEMA_RELEASE_TEST_MODE: "1",
      SYSTEMA_RELEASE_ROOT: release.dir,
      SYSTEMA_RELEASE_ID: release.id,
      SYSTEMA_OPS_STATUS_DIR: status,
      SYSTEMA_PROD_RECORD_ROOT: prod,
      SYSTEMA_STAGING_RECORD_ROOT: staging,
    }
    const result = spawnSync(join(release.dir, "tools", "ops", "privacy-gate.sh"), ["--tier", "both"], {
      encoding: "utf8",
      env: privacyEnv,
    })
    expect(result.status).not.toBe(0)
    expect(result.stderr).toMatch(/required record is absent or empty|record root is not one exact canonical directory/)
    expect(JSON.parse(readFileSync(join(status, "privacy-both.json"), "utf8"))).toMatchObject({ outcome: "failed" })
  })

  it("requires a clean target-bound privacy machine receipt instead of parsing prose", () => {
    const scanner = `#!/usr/bin/env bash
prod=\${3}
staging=\${4}
printf '{"schema":"systema.privacy-scan.v1","clean":true,"findings":0,"targets":[{"root":"%s","shape":"raw","events":1,"sidecar":true,"artifacts":["events.jsonl","genesis-state.json"]},{"root":"%s","shape":"raw","events":1,"sidecar":true,"artifacts":["events.jsonl","genesis-state.json"]}]}\\n' "$(realpath -e -- "$prod")" "$(realpath -e -- "$staging")"
`
    const release = operationalFixture("privacy-gate.sh", { "node_modules/.bin/tsx": scanner })
    const executionCwd = mkdtempSync(join(tmpdir(), "systema-privacy-cwd-test-"))
    scratch.push(executionCwd)
    const status = join(release.dir, "status")
    const prod = join(release.dir, "prod")
    const staging = join(release.dir, "staging")
    for (const dir of [status, prod, staging]) mkdirSync(dir)
    for (const dir of [prod, staging]) {
      writeFileSync(join(dir, "events.jsonl"), "event\n")
      writeFileSync(join(dir, "genesis-state.json"), "sidecar\n")
    }
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: "test",
      SYSTEMA_RELEASE_TEST_MODE: "1",
      SYSTEMA_RELEASE_ROOT: release.dir,
      SYSTEMA_RELEASE_ID: release.id,
      SYSTEMA_OPS_STATUS_DIR: status,
      SYSTEMA_PRIVACY_LEDGER: join(status, "privacy.log"),
      SYSTEMA_PROD_RECORD_ROOT: prod,
      SYSTEMA_STAGING_RECORD_ROOT: staging,
    }
    const result = spawnSync(join(release.dir, "tools", "ops", "privacy-gate.sh"), ["--tier", "both"], {
      encoding: "utf8", env, cwd: executionCwd,
    })
    expect(result.status, result.stderr).toBe(0)
    expect(JSON.parse(readFileSync(join(status, "privacy-both.json"), "utf8"))).toMatchObject({
      outcome: "ok",
      facts: { findings: 0, scannerOutputPersisted: false, receiptSha256: expect.stringMatching(/^[0-9a-f]{64}$/) },
    })
    expect(readdirSync(executionCwd)).toEqual([])

    const invalid = operationalFixture("privacy-gate.sh", {
      "node_modules/.bin/tsx": "#!/usr/bin/env bash\nprintf '{}\\n'\n",
    })
    const invalidStatus = join(invalid.dir, "status")
    const invalidProd = join(invalid.dir, "prod")
    const invalidStaging = join(invalid.dir, "staging")
    for (const dir of [invalidStatus, invalidProd, invalidStaging]) mkdirSync(dir)
    for (const dir of [invalidProd, invalidStaging]) {
      writeFileSync(join(dir, "events.jsonl"), "event\n")
      writeFileSync(join(dir, "genesis-state.json"), "sidecar\n")
    }
    const invalidResult = spawnSync(join(invalid.dir, "tools", "ops", "privacy-gate.sh"), ["--tier", "both"], {
      encoding: "utf8",
      cwd: executionCwd,
      env: {
        ...env,
        SYSTEMA_RELEASE_ROOT: invalid.dir,
        SYSTEMA_RELEASE_ID: invalid.id,
        SYSTEMA_OPS_STATUS_DIR: invalidStatus,
        SYSTEMA_PRIVACY_LEDGER: join(invalidStatus, "privacy.log"),
        SYSTEMA_PROD_RECORD_ROOT: invalidProd,
        SYSTEMA_STAGING_RECORD_ROOT: invalidStaging,
      },
    })
    expect(invalidResult.status).toBe(2)
    expect(readdirSync(executionCwd)).toEqual([])
    expect(JSON.parse(readFileSync(join(invalidStatus, "privacy-both.json"), "utf8"))).toMatchObject({ outcome: "failed" })
  })

  it("runs the default production privacy gate with all staging configuration absent", () => {
    const scanner = `#!/usr/bin/env bash
prod=\${3}
printf '{"schema":"systema.privacy-scan.v1","clean":true,"findings":0,"targets":[{"root":"%s","shape":"raw","events":1,"sidecar":true,"artifacts":["events.jsonl","genesis-state.json"]}]}\\n' "$(realpath -e -- "$prod")"
`
    const release = operationalFixture("privacy-gate.sh", { "node_modules/.bin/tsx": scanner })
    const status = join(release.dir, "status")
    const prod = join(release.dir, "prod")
    mkdirSync(status)
    mkdirSync(prod)
    writeFileSync(join(prod, "events.jsonl"), "event\n")
    writeFileSync(join(prod, "genesis-state.json"), "sidecar\n")
    const result = spawnSync(join(release.dir, "tools", "ops", "privacy-gate.sh"), [], {
      encoding: "utf8",
      env: {
        ...process.env,
        NODE_ENV: "test", SYSTEMA_RELEASE_TEST_MODE: "1",
        SYSTEMA_RELEASE_ROOT: release.dir, SYSTEMA_RELEASE_ID: release.id,
        SYSTEMA_OPS_STATUS_DIR: status, SYSTEMA_PRIVACY_LEDGER: join(status, "privacy.log"),
        SYSTEMA_PROD_RECORD_ROOT: prod,
        SYSTEMA_STAGING_RECORD_ROOT: "",
      },
    })
    expect(result.status, result.stderr).toBe(0)
    expect(JSON.parse(readFileSync(join(status, "privacy-prod.json"), "utf8"))).toMatchObject({
      check: "privacy-prod", outcome: "ok", facts: { tier: "production", recordsChecked: [prod] },
    })
  })

  it("bounds shadow-diff evidence and records early configuration failures", () => {
    const release = operationalFixture("shadow-diff.sh")
    const status = join(release.dir, "status")
    const record = join(release.dir, "record")
    const reportRoot = join(release.dir, "reports")
    const reports = join(reportRoot, "prod")
    for (const path of [status, record, reports]) mkdirSync(path, { recursive: true })
    writeFileSync(join(record, "events.jsonl"), "event\n")
    writeFileSync(join(record, "genesis-state.json"), "sidecar\n")
    const names = [
      "diff-2026-09-10T00-00-00-000Z.json",
      "diff-2026-09-11T00-00-00-000Z.json",
      "diff-2026-09-12T00-00-00-000Z.json",
    ]
    for (const name of names) writeFileSync(join(reports, name), "{}\n")
    writeFileSync(join(reports, "diff-latest.json"), "{}\n")

    const script = join(release.dir, "tools", "ops", "shadow-diff.sh")
    const baseEnv: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: "test", SYSTEMA_RELEASE_TEST_MODE: "1",
      SYSTEMA_RELEASE_ROOT: release.dir, SYSTEMA_RELEASE_ID: release.id,
      SYSTEMA_OPS_STATUS_DIR: status,
      SYSTEMA_PROD_RECORD_ROOT: record,
      SYSTEMA_PROD_HEALTH_URL: "http://127.0.0.1:3009/api/health",
      SYSTEMA_DIAGNOSTICS_PROD_DB_ROLE: "systema_diagnostics",
      SYSTEMA_DIAGNOSTICS_PROD_DB_NAME: "systema",
      SYSTEMA_SHADOW_DIFF_REPORT_ROOT: reportRoot,
      SYSTEMA_SHADOW_DIFF_KEEP: "2",
      SYSTEMA_SHADOW_DIFF_DATABASE_URL_FILE: join(release.dir, "absent-credential"),
    }
    const early = spawnSync(script, ["prod"], {
      encoding: "utf8",
      env: { ...baseEnv, SYSTEMA_PROD_HEALTH_URL: "" },
    })
    expect(early.status).not.toBe(0)
    expect(early.stderr).toContain("SYSTEMA_PROD_HEALTH_URL is required")
    expect(JSON.parse(readFileSync(join(status, "shadow-diff-prod.json"), "utf8"))).toMatchObject({
      check: "shadow-diff-prod", outcome: "failed", facts: { tier: "prod" },
    })

    const result = spawnSync(script, ["prod"], { encoding: "utf8", env: baseEnv })
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain("diagnostics database credential is absent")
    expect(JSON.parse(readFileSync(join(status, "shadow-diff-prod.json"), "utf8"))).toMatchObject({
      check: "shadow-diff-prod", outcome: "failed", facts: { tier: "prod" },
    })
    expect(readFileSync(join(reports, "diff-latest.json"), "utf8")).toBe("{}\n")
    expect(names.filter(name => {
      try { readFileSync(join(reports, name)); return true } catch { return false }
    })).toEqual(names)
  })

  it("accepts complete green and red shadow evidence and rejects malformed or release-mismatched output", () => {
    const fakeRunner = `#!/usr/bin/env bash
set -eu
mode=\${FAKE_SHADOW_MODE:-clean}
if [ "$mode" = malformed ]; then printf '{}\\n'; exit 0; fi
report_root=$(realpath -e -- "$SHADOW_DIFF_REPORT_DIR")
report="$report_root/diff-2026-09-13T12-00-00-000Z.json"
release=\${FAKE_RELEASE_ID:-$SYSTEMA_RELEASE_ID}
clean=true
total=0
rc=0
if [ "$mode" = red ] || [ "$mode" = red-prune-failure ]; then clean=false; total=1; rc=2; fi
detailed=$(jq -n --arg release "$release" --arg hash "$(printf 'a%.0s' {1..64})" \\
  --arg database "$(printf 'b%.0s' {1..64})" --arg governance "$(printf 'c%.0s' {1..64})" \\
  --argjson clean "$clean" --argjson total "$total" \\
  '{clean:$clean,releaseId:$release,generatedAt:"2026-09-13T12:00:00.000Z",atSeq:0,atHash:$hash,
    databaseInstance:$database,events:1,summary:{acts:$total,total:$total},dialDrift:[],
    rulesetAuthorization:{profile:"systema.protocol-v2-ruleset-authorization.v1",
      legacyFallback:"63f749598c2b074b7987bf1e3a510ee8af1346b5e4f2bca6430f2213c6c01c26",
      legacyUnboundDecisions:1,firstPolicySeq:null,
      active:{rulesetHash:"63f749598c2b074b7987bf1e3a510ee8af1346b5e4f2bca6430f2213c6c01c26",source:"legacy-fallback"}},
    transitionCompatibilities:[],coinEffectCompatibilities:[],
    ingotManifestProfiles:["systema.ingot-manifest-profile.v2-pre-ratification"],
    bedrockCommitment:{attestationSeq:1,attestationHash:$hash,manifestHash:$database,governanceAtCommit:$governance},
    authoritativeRemainders:(["agent","challenge","coherenceFlag","contribution","correction","definition","edge","entry","galleryVote","holdback","house","judgeVote","judgeVoteRevision","label","lineage","nudge","raid","stake","user"] |
      map({category:.,rows:0,digest:$hash,retained:true,baseline:{rows:0,digest:$hash}})),
    keylessVotersExcluded:0}')
case "$mode" in
  missing-manifest-profile) detailed=$(jq 'del(.ingotManifestProfiles)' <<<"$detailed") ;;
  malformed-manifest-profile) detailed=$(jq '.ingotManifestProfiles = [3]' <<<"$detailed") ;;
  missing-bedrock-commitment) detailed=$(jq 'del(.bedrockCommitment)' <<<"$detailed") ;;
  malformed-bedrock-commitment) detailed=$(jq '.bedrockCommitment.attestationSeq = 0' <<<"$detailed") ;;
  missing-authoritative-remainders) detailed=$(jq 'del(.authoritativeRemainders)' <<<"$detailed") ;;
  malformed-authoritative-remainders) detailed=$(jq '.authoritativeRemainders[0].digest = "bad"' <<<"$detailed") ;;
  unretained-green-remainder) detailed=$(jq '.authoritativeRemainders[0].retained = false' <<<"$detailed") ;;
  missing-ruleset-authorization) detailed=$(jq 'del(.rulesetAuthorization)' <<<"$detailed") ;;
  malformed-ruleset-authorization) detailed=$(jq '.rulesetAuthorization.active.source = "recorded-dial"' <<<"$detailed") ;;
esac
printf '%s\\n' "$detailed" >"$report"
if [ "$clean" = true ]; then printf '%s\\n' "$detailed" >"$report_root/diff-last-clean.json"; fi
result=$(jq --arg report "$report" '. + {report:$report}' <<<"$detailed")
printf '%s\\n' "$result" >"$report_root/diff-latest.json"
jq -n --argjson result "$result" --arg hash "$(printf 'a%.0s' {1..64})" \\
  --arg database "$(printf 'b%.0s' {1..64})" '$result + {observedRuntimeHead:{seq:0,hash:$hash,halted:null,databaseInstance:$database,applicationReleaseId:$result.releaseId}}'
if [ "$mode" = prune-failure ] || [ "$mode" = red-prune-failure ]; then
  for day in 01 02 03; do printf '{}\\n' >"$report_root/diff-2026-09-$day"T00-00-00-000Z.json; done
  chmod 0500 "$report_root"
fi
exit "$rc"
`
    const release = operationalFixture("shadow-diff.sh", { "node_modules/.bin/tsx": fakeRunner })
    const status = join(release.dir, "status")
    const record = join(release.dir, "record")
    const reportRoot = join(release.dir, "reports")
    const reports = join(reportRoot, "prod")
    for (const path of [status, record, reports]) mkdirSync(path, { recursive: true })
    writeFileSync(join(record, "events.jsonl"), "event\n")
    writeFileSync(join(record, "genesis-state.json"), "sidecar\n")
    const credential = join(release.dir, "database-url")
    writeFileSync(credential, "postgresql://systema_diagnostics:secret@127.0.0.1:5432/systema?schema=public&connection_limit=1\n", { mode: 0o600 })
    const script = join(release.dir, "tools", "ops", "shadow-diff.sh")
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: "test", SYSTEMA_RELEASE_TEST_MODE: "1",
      SYSTEMA_RELEASE_ROOT: release.dir, SYSTEMA_RELEASE_ID: release.id,
      SYSTEMA_OPS_STATUS_DIR: status,
      SYSTEMA_PROD_RECORD_ROOT: record,
      SYSTEMA_PROD_HEALTH_URL: "http://127.0.0.1:3009/api/health",
      SYSTEMA_DIAGNOSTICS_PROD_DB_ROLE: "systema_diagnostics",
      SYSTEMA_DIAGNOSTICS_PROD_DB_NAME: "systema",
      SYSTEMA_SHADOW_DIFF_REPORT_ROOT: reportRoot,
      SYSTEMA_SHADOW_DIFF_KEEP: "2",
      SYSTEMA_SHADOW_DIFF_DATABASE_URL_FILE: credential,
    }

    const green = spawnSync(script, ["prod"], { encoding: "utf8", env })
    expect(green.status, green.stderr).toBe(0)
    expect(JSON.parse(readFileSync(join(status, "shadow-diff-prod.json"), "utf8"))).toMatchObject({
      outcome: "ok", releaseId: release.id, facts: { clean: true, cut: { seq: 0 } },
    })

    const red = spawnSync(script, ["prod"], { encoding: "utf8", env: { ...env, FAKE_SHADOW_MODE: "red" } })
    expect(red.status, red.stderr).toBe(2)
    expect(JSON.parse(readFileSync(join(status, "shadow-diff-prod.json"), "utf8"))).toMatchObject({
      outcome: "failed", releaseId: release.id,
      facts: { clean: false, cut: { seq: 0 }, dialDriftCount: 0 },
    })
    expect(readFileSync(join(reports, "diff-last-clean.json"), "utf8")).toContain('"clean": true')

    const malformed = spawnSync(script, ["prod"], { encoding: "utf8", env: { ...env, FAKE_SHADOW_MODE: "malformed" } })
    expect(malformed.status).not.toBe(0)
    expect(JSON.parse(readFileSync(join(status, "shadow-diff-prod.json"), "utf8"))).toMatchObject({ outcome: "failed" })

    const mismatch = spawnSync(script, ["prod"], {
      encoding: "utf8",
      env: { ...env, FAKE_RELEASE_ID: "c".repeat(64) },
    })
    expect(mismatch.status).not.toBe(0)
    expect(JSON.parse(readFileSync(join(status, "shadow-diff-prod.json"), "utf8"))).toMatchObject({ outcome: "failed" })

    for (const mode of [
      "missing-manifest-profile", "malformed-manifest-profile",
      "missing-bedrock-commitment", "malformed-bedrock-commitment",
      "missing-authoritative-remainders", "malformed-authoritative-remainders", "unretained-green-remainder",
      "missing-ruleset-authorization", "malformed-ruleset-authorization",
    ]) {
      const invalidEvidence = spawnSync(script, ["prod"], {
        encoding: "utf8",
        env: { ...env, FAKE_SHADOW_MODE: mode },
      })
      expect(invalidEvidence.status, mode).not.toBe(0)
      expect(JSON.parse(readFileSync(join(status, "shadow-diff-prod.json"), "utf8")), mode)
        .toMatchObject({ outcome: "failed" })
    }

    const retentionFailure = spawnSync(script, ["prod"], {
      encoding: "utf8",
      env: { ...env, FAKE_SHADOW_MODE: "prune-failure" },
    })
    chmodSync(reports, 0o700)
    expect(retentionFailure.status).not.toBe(0)
    expect(JSON.parse(readFileSync(join(status, "shadow-diff-prod.json"), "utf8"))).toMatchObject({
      outcome: "failed", detail: "shadow diff produced evidence but bounded retention failed",
    })

    const redRetentionFailure = spawnSync(script, ["prod"], {
      encoding: "utf8",
      env: { ...env, FAKE_SHADOW_MODE: "red-prune-failure" },
    })
    chmodSync(reports, 0o700)
    expect(redRetentionFailure.status).toBe(2)

    const invalidStatusDir = join(release.dir, "status-is-a-file")
    writeFileSync(invalidStatusDir, "not a directory\n")
    const statusFailure = spawnSync(script, ["prod"], {
      encoding: "utf8", env: { ...env, SYSTEMA_OPS_STATUS_DIR: invalidStatusDir },
    })
    expect(statusFailure.status, `${statusFailure.stderr}\n${statusFailure.stdout}`).not.toBe(0)
    expect(statusFailure.stderr).toContain("could not persist its current status receipt")
  }, 30_000)

  it("reruns the Forge witness at an unchanged head when the selected release changes", () => {
    const fakeRunner = `#!/usr/bin/env bash
printf '%s\\n' "$*" >"$FAKE_WITNESS_MARKER"
`
    const release = operationalFixture("forge-v3-witness-run.sh", { "node_modules/.bin/tsx": fakeRunner })
    const record = join(release.dir, "record")
    const output = join(release.dir, "witness")
    const marker = join(release.dir, "witness-invocation")
    mkdirSync(record); mkdirSync(output)
    const hash = "a".repeat(64)
    writeFileSync(join(record, "events.jsonl"), `${JSON.stringify({ seq: 0, hash })}\n`)
    const latest = (releaseId: string) => ({
      schema: "systema.mechanical-witness.v1", environment: "staging", releaseId,
      phase: "candidate", recordHeadSeq: 0, recordHeadHash: `0x${hash}`,
    })
    writeFileSync(join(output, "latest.json"), JSON.stringify(latest(release.id)))
    const script = join(release.dir, "tools", "ops", "forge-v3-witness-run.sh")
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: "test", SYSTEMA_RELEASE_TEST_MODE: "1",
      SYSTEMA_RELEASE_ROOT: release.dir, SYSTEMA_RELEASE_ID: release.id,
      SYSTEMA_STAGING_RECORD_ROOT: record, STAGING_WITNESS_DIR: output,
      FAKE_WITNESS_MARKER: marker,
    }
    const unchanged = spawnSync(script, ["staging", "--if-changed"], { encoding: "utf8", env })
    expect(unchanged.status, readFileSync(join(output, "runner.log"), "utf8")).toBe(0)
    expect(existsSync(marker)).toBe(false)

    writeFileSync(join(output, "latest.json"), JSON.stringify(latest("f".repeat(64))))
    const newRelease = spawnSync(script, ["staging", "--if-changed"], { encoding: "utf8", env })
    expect(newRelease.status, readFileSync(join(output, "runner.log"), "utf8")).toBe(0)
    expect(readFileSync(marker, "utf8")).toContain(`--release-id ${release.id}`)
  })

  it("rejects reused Forge service accounts with undeclared host groups", () => {
    const helper = join(ops, "lib", "service-identity.sh")
    const probe = (groups: string, exact: boolean) => spawnSync("bash", ["-c", `
id() {
  case "\${1:-}" in
    -gn) printf 'systema-test\\n' ;;
    -nG) printf '%s\\n' "$FAKE_GROUPS" ;;
    *) return 0 ;;
  esac
}
getent() { printf 'systema-test:x:998:998::/nonexistent:/usr/sbin/nologin\\n'; }
passwd() { printf 'systema-test L 2026-09-13 0 99999 7 -1\\n'; }
sudo() { "$@"; }
. "$1"
${exact ? "systema_assert_service_account_exact" : "systema_assert_existing_service_account_shape"} \
  systema-test systema-test systema-record-readers
`, "service-account-probe", helper], {
      encoding: "utf8", env: { ...process.env, FAKE_GROUPS: groups },
    })

    expect(probe("systema-test", false).status).toBe(0)
    expect(probe("systema-test systema-record-readers", true).status).toBe(0)
    const inherited = probe("systema-test docker", false)
    expect(inherited.status).not.toBe(0)
    expect(inherited.stderr).toContain("forbidden supplementary group docker")
    expect(probe("systema-test", true).status).not.toBe(0)

    const production = readFileSync(join(ops, "forge-v3-enable-prod-witness.sh"), "utf8")
    const staging = readFileSync(join(ops, "forge-v3-enable-staging-automation.sh"), "utf8")
    const topology = readFileSync(helper, "utf8")
    expect(production).toContain("systema_assert_existing_service_account_shape systema-forge-verifier")
    expect(staging).toContain("systema_assert_existing_service_account_shape systema-forge-staging")
    expect(staging.indexOf("systema_assert_existing_service_account_shape systema-forge-staging"))
      .toBeLessThan(staging.indexOf("validate_and_install verifier"))
    expect(production).toContain("systema_require_service_path_topology")
    expect(staging).toContain("systema_require_service_path_topology")
    expect(topology).toContain("service path ancestor is a symlink")
    expect(topology).toContain("service path leaf has unexpected owner")
    expect(topology).toContain("numeric & 01000")
  })

  it("binds activation and shared readers to the root-owned host topology", () => {
    const installer = readFileSync(join(ops, "install-ops-units.sh"), "utf8")
    const releaseInstaller = readFileSync(join(ops, "install-release.sh"), "utf8")
    const launcher = readFileSync(join(ops, "systema-release-exec.sh"), "utf8")
    const stack = readFileSync(join(ops, "lib", "stack-release.sh"), "utf8")
    const archive = readFileSync(join(ops, "export-archive.sh"), "utf8")
    const replica = readFileSync(join(ops, "replicate-log.sh"), "utf8")
    const checkpoint = readFileSync(join(ops, "systema-checkpoint.sh"), "utf8")

    expect(releaseInstaller).toContain("/opt/systema/releases/constructum")
    expect(releaseInstaller).toContain("/opt/systema/releases/stack")
    expect(releaseInstaller).toContain("systema_validate_stack_manifest")
    expect(stack).toContain('exact_keys(["schema", "scope", "components", "verifier", "lawbook", "rulesets", "ops", "tiers"])')
    expect(stack).toContain('(.schema == "systema.stack-release.v2")')
    expect(stack).toContain('exact_keys(["constructum", "postgres", "window", "mcp", "chain"])')
    expect(stack).toContain(".components.postgres.gitCommit == .ops.gitCommit")
    expect(stack).toContain('"productionComposeRunnerSha256"')
    expect(launcher).toContain("SYSTEMA_STACK_RELEASE_ROOT")
    expect(launcher).toContain("stack release id does not bind the selected manifest bytes")
    expect(installer).toContain("CONFIRM_SYSTEMA_RECORD_PERMISSION_MIGRATION=stopped-copy-verified")
    expect(installer).toContain("systema-replicator -g systema-backup -m 2750 /var/lib/systema/scratch/replica")
    expect(installer).toContain("root -g systema-replay -m 0750 /var/backups/systema/reconstruction")
    expect(installer).toContain("sealed chain archive is not root-owned, read-only, and publicly readable")
    expect(archive).toContain('install -d -m 0755 "$ARCHIVE_ROOT/.generations"')
    expect(replica).toContain('mkdir -p -m 0750 "$SCRATCH/.generations"')
    expect(checkpoint).toContain("systema.checkpoint-success.v1")
    expect(checkpoint).toContain("/var/lib/systema/containers/status/production/checkpoint/last-success.json")
  })

  it("keeps private job ledgers out of the canonical record and retries a flaky chain read", () => {
    // Both found in production on 2026-09-16: an owner-only attempts/ directory inside the record made
    // replication refuse the whole tree, and one failed RPC read failed the entire pin check.
    const checkpoint = readFileSync(join(ops, "systema-checkpoint.sh"), "utf8")
    expect(checkpoint).toContain('attempts="${SYSTEMA_OPS_STATUS_DIR:-/var/backups/systema/status/checkpoint}/attempts"')
    expect(checkpoint).not.toContain('attempts="$RECEIPTS/attempts"')
    const pins = readFileSync(join(ops, "verify-pins.sh"), "utf8")
    // 2026-09-17: a ~60 s public-RPC refusal outlasted a 6 s retry window; the retries now span 65 s.
    expect(pins).toMatch(/for attempt in 1 2 3 4 5; do/)
    expect(pins).toContain('case "$attempt" in 1) sleep 5 ;; 2) sleep 10 ;; 3) sleep 20 ;; 4) sleep 30 ;; esac')
    expect(pins).toContain("CHAIN READ FAILED")
  })

  it("re-derives every checkpoint pin in one fold of the record", () => {
    // A fold per pin grew on both axes — 41 min on 2026-09-19, 51 min on 2026-09-22 — until the
    // nightly run passed its 45-minute budget and died having proved nothing.
    const pins = readFileSync(join(ops, "verify-pins.sh"), "utf8")
    expect(pins).toContain('--at-seqs "$modern_seqs"')
    expect(pins).not.toContain('--at-seq "$seq"')
    // The status receipt still has to be written when the run ends, batching or not.
    expect(pins).toMatch(/finish\(\) \{[\s\S]*systema_status_write[\s\S]*rm -f --[\s\S]*\}/)
    expect((pins.match(/^trap /gm) ?? []).length).toBe(1)
  })

  it("keeps the record page's proven cuts off the request thread", () => {
    // Until 2026-09-25 the cuts were rebuilt by a complete retained replay at every boot and once a
    // day (95 s of a frozen app at seq 14,922), and once by a reader (2026-09-23). Now they ride the
    // writer's own fold, persist with its recovery checkpoint, and a replay remains only as the
    // fallback when nothing is persisted (yielding) and as the daily self-check.
    const index = readFileSync(join(root, "src", "lib", "graphHistoryIndex.ts"), "utf8")
    expect(index).toContain("await new Promise(resolve => setImmediate(resolve))")
    expect(index).toContain("export function observeGraphHistoryState")
    expect(index).toContain("export function writeGraphHistoryCheckpoint")
    expect(index).toContain("export function loadGraphHistoryCheckpoint")
    expect(index).toContain("export function scheduleDailySelfCheck")
    expect(index).toContain("SELF_CHECK_HOUR_UTC")
    const route = readFileSync(join(root, "src", "app", "api", "graph", "history", "route.ts"), "utf8")
    expect(route).toContain("export async function warmGraphHistoryIndex")
    expect(route).not.toContain("replayMixedRecord")
    const runtime = readFileSync(join(root, "src", "lib", "recordRuntime.ts"), "utf8")
    expect(runtime).toContain("observeGraphHistoryState(state)")
    expect(runtime).toContain("writeGraphHistoryCheckpoint(")
    expect(runtime).toContain("writeJudgmentProjectionCheckpoint(")
    const boot = readFileSync(join(root, "src", "instrumentation.ts"), "utf8")
    expect(boot).toContain("warmGraphHistoryIndex")
    // After readiness, not before it: the app must answer while any fallback fold runs.
    expect(boot).toMatch(/void import\("\.\/app\/api\/graph\/history\/route"\)/)
  })

  it("never streams a large restored projection through container-exec", () => {
    // Measured on 2026-09-16: podman 3.4 truncates a large exec stream at about 230 kB and still exits 0,
    // so the drill read a fragment of the restored projection and called its cursor unbound.
    const drill = readFileSync(join(ops, "restore-drill-systema.sh"), "utf8")
    expect(drill).not.toMatch(/exec -i[^\n]*\n[^\n]*\n\s*<"\$ROOT\/tools\/ops\/restored-projection-snapshot\.sql"/)
    expect(drill).not.toContain('<"$ROOT/tools/ops/restored-projection-snapshot.sql"')
    expect(drill).toContain('"$PG_CONTAINER:/tmp/restored-projection-snapshot.sql"')
    for (const out of ["restored-projections.json", "recovered-projections.json"]) {
      expect(drill, out).toContain(`"$PG_CONTAINER:/tmp/${out}"`)
    }
  })

  it("starts the drill database the way the packaged image is built", () => {
    // Found by the 2026-09-15 first drills: Podman 3.4 rejects uid=/gid= tmpfs options, and the packaged
    // PostgreSQL image refuses to bootstrap unless it is given systema_admin and the four role passwords.
    const drill = readFileSync(join(ops, "restore-drill-systema.sh"), "utf8")
    expect(drill).not.toMatch(/--tmpfs "[^"]*uid=\$POSTGRES_UID/)
    expect(drill).toContain("-e POSTGRES_USER=systema_admin -e POSTGRES_DB=drill")
    for (const role of ["MIGRATOR", "RUNTIME", "BACKUP", "DIAGNOSTICS"]) {
      expect(drill, role).toContain(`-e SYSTEMA_DB_${role}_PASSWORD=systema-restore-drill-`)
    }
    expect(drill).not.toMatch(/-U systema -d drill/)
    // the catch-up reaches the restored database as the runtime role, as production does, and the
    // release's grants are re-applied to the restored objects first
    expect(drill).toContain("postgresql://systema:systema-restore-drill-runtime@127.0.0.1:5432/drill")
    expect(drill).toContain("GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO systema;")
    expect(drill).toContain('--user "$POSTGRES_UID:$POSTGRES_GID"')
  })

  it("waits for the real drill server over loopback TCP, never the init server's socket", () => {
    // Found by the 2026-10-09 03:46 production data drill: the image's entrypoint runs a temporary
    // socket-only server (listen_addresses='') for its init scripts, then stops it and starts the
    // real one. A socket-only pg_isready answered from the temporary server, and the dump restore
    // then hit a socket that had just gone away. Only the real server listens on 127.0.0.1:5432.
    const drill = readFileSync(join(ops, "restore-drill-systema.sh"), "utf8")
    const probes = drill.match(/pg_isready[^\n]*/g) ?? []
    expect(probes.length).toBeGreaterThan(0)
    for (const probe of probes) {
      expect(probe).toMatch(/-h 127\.0\.0\.1 -p 5432\b/)
    }
    // the same loopback address the catch-up reaches through --network container:$PG_CONTAINER
    expect(drill).toContain("@127.0.0.1:5432/drill")
  })

  it("never asks a RestrictSUIDSGID sandbox for special mode bits and seals only after renaming", () => {
    // Found by the 2026-09-15 production first runs: the installer makes the record, replica and archive
    // roots set-group-ID, GNU chmod/install/cp re-assert that bit, and the units refuse it.
    const movers = ["publish-log.sh", "export-archive.sh", "replicate-log.sh", "backup-systema.sh", "offsite-push.sh"]
    for (const name of movers) {
      // Commands sent to the macOS recovery host over SSH run outside the sandbox.
      const body = readFileSync(join(ops, name), "utf8").split("\n").filter(line => !line.includes('"$MINI"')).join("\n")
      expect(body, name).not.toMatch(/\bcp -a\b/)
      expect(body, name).not.toMatch(/install -d -m [2-7][0-7]{3}\b/)
      expect(body, name).not.toMatch(/-type d\b[^\n]*chmod 0[0-7]{3}\b/)
    }
    const helper = (name: string) => {
      const body = readFileSync(join(ops, name), "utf8")
      return body.slice(body.indexOf("copy_plain_tree() {"), body.indexOf("\n}\n", body.indexOf("copy_plain_tree() {")) + 3)
    }
    expect(helper("backup-systema.sh")).toBe(helper("replicate-log.sh"))
    // The rsynced remote generation arrives read-only; macOS also refuses to rename it into another parent.
    const replication = readFileSync(join(ops, "replicate-log.sh"), "utf8")
    expect(replication).toContain("else chmod u+w '$remote_incoming'; mv '$remote_incoming' '$remote_generation';")
    // BSD mv follows an existing symlink to a directory and moves the source inside it, so the remote
    // selector is relinked without dereferencing (GNU -n and BSD -h share the -n spelling).
    expect(replication).toContain("ln -sfn '.generations/$K/$generation' '$MINI_DIR/$K'")
    expect(replication).not.toContain("mv -f '$MINI_DIR/.$K.next'")

    const dir = mkdtempSync(join(tmpdir(), "systema-plain-copy-"))
    scratch.push(dir)
    mkdirSync(join(dir, "src", "attempts"), { recursive: true })
    writeFileSync(join(dir, "src", "1001016.json"), "{}\n")
    writeFileSync(join(dir, "src", "attempts", "a.json"), "{}\n")
    chmodSync(join(dir, "src"), 0o2750)
    const copy = (from: string, to: string) => spawnSync("bash", ["-c", `${helper("backup-systema.sh")}\ncopy_plain_tree "$1" "$2"`, "_", from, to], { encoding: "utf8" })
    expect(copy(join(dir, "src"), join(dir, "copy")).status).toBe(0)
    expect(readFileSync(join(dir, "copy", "attempts", "a.json"), "utf8")).toBe("{}\n")
    symlinkSync("/etc/hostname", join(dir, "src", "link"))
    expect(copy(join(dir, "src"), join(dir, "refused")).status).not.toBe(0)
    expect(existsSync(join(dir, "refused"))).toBe(false)

    // Publication and archive promotion: a sealed tree is renamed into another parent by a non-root owner.
    for (const [name, from, to] of [["publish-log.sh", 'find "$TMP" -type f -exec chmod 00444', 'chmod 00555 "$final"'],
      ["export-archive.sh", 'find "$TMP" -type f -exec chmod 00444', 'chmod 00555 "$final"']] as const) {
      const body = readFileSync(join(ops, name), "utf8")
      const snippet = body.slice(body.indexOf(from), body.indexOf(to) + to.length)
      const work = mkdtempSync(join(tmpdir(), "systema-seal-"))
      scratch.push(work)
      mkdirSync(join(work, "staging", "tree", "nested"), { recursive: true })
      mkdirSync(join(work, "generations"))
      writeFileSync(join(work, "staging", "tree", "nested", "file"), "x\n")
      const result = spawnSync("bash", ["-ec", `TMP=${JSON.stringify(join(work, "staging", "tree"))}; final=${JSON.stringify(join(work, "generations", "g"))}\n${snippet}`], { encoding: "utf8" })
      expect(result.status, `${name}: ${result.stderr}`).toBe(0)
      spawnSync("chmod", ["-R", "u+w", work])
    }
  })

  it("commits offsite generations under an explicit identity", () => {
    // GIT_CONFIG_GLOBAL=/dev/null and a nonexistent home leave git no author; commit would refuse.
    const offsite = readFileSync(join(ops, "offsite-push.sh"), "utf8")
    expect(offsite).toContain("export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1")
    expect(offsite).toMatch(/-c user\.name="systema offsite" -c user\.email=offsite@systema \\\n\s+commit -q/)
  })

  it("runs every TypeScript tool from the sealed release root", () => {
    // Units start in /, where tsx cannot see the release tsconfig.json that maps "@/" imports; the
    // first production shadow diff failed on 2026-09-15 with "Cannot find module '@/core/dials'".
    for (const name of readdirSync(ops).filter(file => file.endsWith(".sh") && file !== "seal-release.sh")) {
      const lines = readFileSync(join(ops, name), "utf8").split("\n")
      const rootCd = lines.findIndex(line => /^cd "\$(ROOT|REPO)"/.test(line))
      lines.forEach((line, index) => {
        if (!line.includes("node_modules/.bin/tsx") || line.trimStart().startsWith("#")) return
        const context = lines.slice(Math.max(0, index - 3), index + 1).join(" ")
        const ok = (rootCd >= 0 && rootCd < index) || /cd "\$(ROOT|REPO)"/.test(context) ||
          line.includes("--no-cache") || context.includes("CONSTRUCTUM_IMAGE")
        expect(ok, `${name}:${index + 1}`).toBe(true)
      })
    }
  })

  it("accepts the Forge installers' declared record readers and nothing else", () => {
    const installer = readFileSync(join(ops, "install-ops-units.sh"), "utf8")
    const start = installer.indexOf("forge_record_readers=()")
    const end = installer.indexOf("fi\n", installer.indexOf("systema_assert_group_members_subset systema-record-readers")) + 3
    expect(start).toBeGreaterThan(0)
    const block = installer.slice(start, end)
    const run = (members: string, existing: string[]) => {
      const dir = mkdtempSync(join(tmpdir(), "systema-record-readers-"))
      writeFileSync(join(dir, "getent"), `#!/bin/sh\n[ "$2" = systema-record-readers ] && echo "systema-record-readers:x:998:${members}"\n`)
      writeFileSync(join(dir, "id"), `#!/bin/sh\ncase " ${existing.join(" ")} " in *" $1 "*) exit 0 ;; esac\nexit 1\n`)
      chmodSync(join(dir, "getent"), 0o755)
      chmodSync(join(dir, "id"), 0o755)
      const script = `set -euo pipefail\n. ${JSON.stringify(join(ops, "lib", "service-identity.sh"))}\n` +
        `record_readers=(systema-publisher systema-backup)\n${block}\necho accepted\n`
      const result = spawnSync("bash", ["-c", script], { env: { ...process.env, PATH: `${dir}:${process.env.PATH}` }, encoding: "utf8" })
      rmSync(dir, { recursive: true, force: true })
      return result
    }
    expect(run("systema-publisher,systema-witness,systema-forge-relayer", ["systema-witness", "systema-forge-relayer"]).stdout).toContain("accepted")
    const intruder = run("systema-publisher,systema-intruder", ["systema-witness"])
    expect(intruder.status).not.toBe(0)
    expect(intruder.stderr).toContain("undeclared member systema-intruder")
    // A declared Forge name that is not an existing account is not silently trusted.
    expect(run("systema-publisher,systema-witness", []).stderr).toContain("undeclared member systema-witness")
  })
})

describe("service isolation and actionable liveness", () => {
  it("gives every installed service a bounded identity and resource envelope", () => {
    const unitNames = [
      "systema-forge-witness-prod.service", "systema-forge-lifecycle-prod.service",
      "systema-forge-receipts-prod.service", "systema-forge-attest-prod.service",
      "systema-forge-relay-prod.service", "systema-forge-lifecycle-staging.service",
      "systema-publish.service", "systema-replication.service", "systema-privacy.service",
      "systema-verify-pins.service", "systema-backup-prod.service", "systema-backup-staging.service",
      "systema-restore-data@.service",
      "systema-restore-full-prod.service", "systema-restore-full-staging.service",
      "systema-ops-watchdog.service", "systema-replay@.service",
      "systema-shadow-diff@.service", "systema-archive-export.service", "systema-offsite-push.service",
    ]
    for (const name of unitNames) {
      const body = readFileSync(join(ops, "systemd", name), "utf8")
      expect(body, name).toMatch(/^User=systema-/m)
      expect(body, name).toMatch(/^MemoryMax=/m)
      expect(body, name).toMatch(/^TasksMax=/m)
      expect(body, name).toContain("CapabilityBoundingSet=")
      expect(body, name).not.toMatch(/^User=(?!systema-)/m)
      expect(body, name).not.toContain("/srv/")
      expect(body, name).not.toContain("SupplementaryGroups=docker")
      expect(body, name).not.toContain("docker.service")
      if (name.startsWith("systema-restore-")) {
        expect(body, name).toContain("NoNewPrivileges=false")
        expect(body, name).toContain("RestrictNamespaces=false")
        expect(body, name).toContain("RestrictSUIDSGID=false")
        // Measured minimum for rootless Podman here: the bounding set also bounds the container runtime
        // inside its user namespace. Nothing beyond these four may be retained by a setuid helper.
        expect(body, name).toMatch(/^CapabilityBoundingSet=CAP_SETUID CAP_SETGID CAP_DAC_OVERRIDE CAP_SYS_ADMIN$/m)
      } else {
        expect(body, name).toContain("NoNewPrivileges=true")
        expect(body, name).toMatch(/^CapabilityBoundingSet=$/m)
      }
    }
  })

  it("keeps backup, restore, and diagnostic jobs outside the root-equivalent Docker boundary", () => {
    const backup = readFileSync(join(ops, "backup-systema.sh"), "utf8")
    const restore = readFileSync(join(ops, "restore-drill-systema.sh"), "utf8")
    const shadow = readFileSync(join(ops, "shadow-diff.sh"), "utf8")
    const units = readFileSync(join(ops, "systemd", "systema-backup-prod.service"), "utf8") +
      readFileSync(join(ops, "systemd", "systema-backup-staging.service"), "utf8") +
      readFileSync(join(ops, "systemd", "systema-restore-data@.service"), "utf8") +
      readFileSync(join(ops, "systemd", "systema-restore-full-prod.service"), "utf8") +
      readFileSync(join(ops, "systemd", "systema-restore-full-staging.service"), "utf8") +
      readFileSync(join(ops, "systemd", "systema-shadow-diff@.service"), "utf8")

    expect(backup).toContain("SYSTEMA_PG_DUMP_SHA256")
    expect(backup).toContain("SYSTEMA_PSQL_SHA256")
    expect(backup).toContain("SYSTEMA_BACKUP_PROD_DB_ROLE")
    expect(backup).toContain("SYSTEMA_BACKUP_STAGING_DB_ROLE")
    expect(backup).toContain("sqlite3.connect")
    expect(restore).toContain("SYSTEMA_ROOTLESS_CONTAINER_SHA256")
    expect(restore).toContain("SYSTEMA_OPENSSL_SHA256")
    expect(restore).toContain("restore drills require a local rootless container engine")
    expect(restore).toContain("--pull=never")
    expect(restore).toContain("recoveryGeneration")
    expect(restore).toContain("recoveryManifestSha256")
    expect(restore).toContain("projectionReceiptSha256")
    expect(restore).toContain("restore drill could not persist its final status receipt")
    const installer = readFileSync(join(ops, "install-ops-units.sh"), "utf8")
    expect(installer).toContain("/etc/subuid /etc/subgid")
    expect(installer).toContain("systema-record-readers")
    expect(shadow).toContain("SYSTEMA_SHADOW_DIFF_DATABASE_URL_FILE")
    expect(shadow).toContain("SYSTEMA_SHADOW_DIFF_REPORT_ROOT")
    expect(shadow).toContain("systema_diagnostics")
    expect(shadow).toContain("APP_ENVIRONMENT=production")
    expect(shadow).toContain("APP_ENVIRONMENT=staging")
    expect(shadow).toContain('SYSTEMA_SHADOW_DIFF_EXPECTED_ENVIRONMENT="$APP_ENVIRONMENT"')
    expect(shadow).not.toContain('SYSTEMA_ENVIRONMENT="$tier"')
    expect(shadow).toContain("SHADOW_DIFF_REPORT_DIR")
    expect(shadow).toContain('systema_status_write "shadow-diff-$tier"')
    expect(units).toContain("LoadCredential=database-url:/etc/systema/credentials/diagnostics/database-url-%i")
    expect(units).toContain("ReadOnlyPaths=/opt/systema/releases /var/lib/systema/records/%i")
    expect(units).toContain("ReadWritePaths=/var/backups/systema/status/shadow-diff/%i /var/backups/systema/shadow-diff/%i")
    expect(units).not.toMatch(/ReadWritePaths=.*systema-shadow/)
    expect(`${backup}\n${shadow}`).not.toMatch(/(?:^|[;&|]\s*)(?:docker|podman)\s+(?:exec|run|cp)\b/im)
    expect(units).not.toContain("SupplementaryGroups=docker")
    expect(units).not.toContain("docker.service")
    expect(units).toContain("IPAddressDeny=any")
    expect(units).toContain("IPAddressAllow=127.0.0.0/8")
  })

  it("does not fall back from service credentials to the legacy shared secret tree", () => {
    const authorityScripts = [
      "forge-v3-lifecycle-prod.sh", "forge-v3-attest-prod.sh", "forge-v3-relay-prod.sh",
      "forge-v3-lifecycle-staging.sh", "forge-v3-attest-staging.sh",
      "forge-v3-relay-staging.sh", "forge-v3-melt-staging.sh", "systema-checkpoint.sh",
    ]
    for (const name of authorityScripts) {
      expect(readFileSync(join(ops, name), "utf8"), name).not.toContain("/srv/")
    }
  })

  it("sources each installed secret capability from its isolated credential directory", () => {
    const unitDir = join(ops, "systemd")
    const names = [
      "systema-archive-export.service", "systema-backup-prod.service", "systema-backup-staging.service",
      "systema-checkpoint.service",
      "systema-offsite-push.service", "systema-ops-alert@.service", "systema-replication.service",
      "systema-replay@.service", "systema-restore-full-prod.service",
      "systema-restore-full-staging.service", "systema-shadow-diff@.service",
    ]
    for (const name of names) {
      const body = readFileSync(join(unitDir, name), "utf8")
      for (const line of body.split("\n").filter((candidate) => candidate.startsWith("LoadCredential="))) {
        expect(line, name).toMatch(/^LoadCredential=[A-Za-z0-9._-]+:\/etc\/systema\/credentials\/[A-Za-z0-9._/%-]+$/)
      }
    }
  })

  it("separates dual-realm backup credentials and full-restore key capabilities", () => {
    const unitDir = join(ops, "systemd")
    const backupProd = readFileSync(join(unitDir, "systema-backup-prod.service"), "utf8")
    const backupStaging = readFileSync(join(unitDir, "systema-backup-staging.service"), "utf8")
    const production = readFileSync(join(unitDir, "systema-restore-full-prod.service"), "utf8")
    const staging = readFileSync(join(unitDir, "systema-restore-full-staging.service"), "utf8")
    expect(backupProd).toContain("LoadCredential=backup-db-password-prod:")
    expect(backupProd).toContain("LoadCredential=office-key-bundle-prod:")
    expect(backupProd).not.toContain("backup-db-password-staging")
    expect(backupStaging).toContain("LoadCredential=backup-db-password-staging:")
    expect(backupStaging).not.toContain("backup-db-password-prod")
    expect(backupStaging).not.toContain("office-key-bundle")
    expect(production).toContain("LoadCredential=chainkey-master-prod:")
    expect(production).toContain("LoadCredential=office-key-password-prod:")
    expect(production).not.toContain("chainkey-master-staging")
    expect(staging).toContain("LoadCredential=chainkey-master-staging:")
    expect(staging).not.toContain("chainkey-master-prod")
    expect(staging).not.toContain("office-key-password")
  })

  it("runs live parity read-only and keeps its evidence outside the record tree", () => {
    const runner = readFileSync(join(root, "src", "record", "run-diff.ts"), "utf8")
    const cli = readFileSync(join(root, "tools", "shadow-diff-cli.ts"), "utf8")
    const health = readFileSync(join(root, "src", "app", "api", "health", "route.ts"), "utf8")
    const applicationRelease = readFileSync(join(root, "src", "lib", "applicationRelease.ts"), "utf8")
    expect(runner).toContain('tx.$executeRawUnsafe("SET TRANSACTION READ ONLY")')
    expect(runner).toContain('"SHOW transaction_read_only"')
    expect(runner).toContain("reports and canonical record must be disjoint trees")
    expect(runner).toContain("acquireDiffLock(reportDir)")
    expect(runner).toContain('join(/* turbopackIgnore: true */ reportDir, "diff-latest.json")')
    expect(runner).toContain('FROM public."systema_diagnostics_projection_cursor" WHERE "name" = \'canonical\'')
    expect(runner).not.toMatch(/tx\.[A-Za-z]+\.find(?:Many|Unique)/)
    expect(runner).not.toContain('from "../lib/prisma"')
    expect(cli).toContain("SYSTEMA_SHADOW_DIFF_DATABASE_URL_FILE")
    expect(cli).toContain("shadow-diff database URL must be a private regular file")
    expect(cli).toContain("SYSTEMA_SHADOW_DIFF_HEALTH_URL")
    expect(cli).toContain('redirect: "error"')
    expect(cli).toContain('rulesetRoot: `${required("SYSTEMA_RELEASE_ROOT")}/rulesets`')
    expect(cli).toContain("runtimePolicy.authority.shadowLog !== true")
    expect(cli).toContain("assertRuntimeDialShape(health.runtimePolicy.dials)")
    expect(cli).toContain("expectedRuntime:")
    expect(runner).toContain("assertExactRuntimeCut(cut, options.expectedRuntime)")
    const shadowWrapper = readFileSync(join(ops, "shadow-diff.sh"), "utf8")
    const restoreWrapper = readFileSync(join(ops, "restore-drill-systema.sh"), "utf8")
    expect(shadowWrapper).toContain("SYSTEMA_SHADOW_DIFF_KEEP")
    expect(shadowWrapper).toContain("systema-staging-bedrock-provenance-v1.json")
    expect(shadowWrapper).toContain('BEDROCK_MANIFEST_PATH="$BEDROCK_MANIFEST"')
    expect(shadowWrapper).toContain("authoritativeRemainders | type == \"array\" and length == 19")
    const familyRoster = Object.keys(AUTHORITATIVE_PARITY_SPECS)
    expect(familyRoster).toHaveLength(19)
    for (const family of familyRoster) {
      expect(shadowWrapper, `shadow wrapper missing ${family}`).toContain(`\"${family}\"`)
      expect(restoreWrapper, `restore wrapper missing ${family}`).toContain(`\"${family}\"`)
    }
    expect(health).toContain("runtimePolicy")
    expect(health).toContain("dials: liveDials()")
    expect(health).toContain("databaseInstance")
    expect(health).toContain("applicationReleaseId({")
    expect(health).not.toContain("const applicationReleaseId = process.env.SYSTEMA_RELEASE_ID")
    expect(applicationRelease).toContain('join(root, ".release-id")')
    expect(applicationRelease).toContain('join(root, "RELEASE.sha256")')
    expect(applicationRelease).toContain("manifestId !== releaseId")
    const grants = readFileSync(join(root, "prisma", "migrations", "20260913070000_diagnostics_read_role", "migration.sql"), "utf8")
    expect(grants).toContain("rolname = 'systema_diagnostics'")
    expect(grants).toContain("has_schema_privilege('systema_diagnostics', namespace.oid, 'CREATE')")
    expect(grants).toContain("REVOKE ALL PRIVILEGES ON SCHEMA %I FROM systema_diagnostics")
    expect(grants).toContain("namespace.nspname NOT LIKE 'pg\\_%' ESCAPE '\\'")
    expect(readFileSync(join(root, "src", "record", "diagnostics-capability.ts"), "utf8"))
      .toContain("has_schema_privilege(current_user, namespace.oid, 'CREATE')")
    for (const table of [
      "Entry", "Definition", "Edge", "label", "chain_key", "Agent", "User", "house",
      "judge_vote", "stake", "gallery_vote", "Challenge", "raid", "holdback", "nudge",
      "coherence_flag", "judge_vote_revision", "Contribution", "ingot", "house_credential",
      "projection_cursor",
    ]) {
      expect(grants, table).toContain(`ON TABLE \"${table}\" TO systema_diagnostics`)
    }
    expect(grants).not.toMatch(/GRANT SELECT \([^;]*\"identity\"[^;]*\) ON TABLE \"(?:gallery_vote|nudge)\"/)
    expect(grants).not.toMatch(/(?:private_key|hashed_password|key_hash|nullifier|plan_ciphertext|response_ciphertext)/)
    expect(grants).not.toMatch(/GRANT SELECT ON ALL TABLES|GRANT (?:INSERT|UPDATE|DELETE)/)
  })

  it("checks semantic health and names every monitored proof independently", () => {
    const watchdog = readFileSync(join(ops, "systema-ops-watchdog.sh"), "utf8")
    const watchdogUnit = readFileSync(join(ops, "systemd", "systema-ops-watchdog.service"), "utf8")
    for (const check of ["app-health", "public-record", "replay-$kingdom", "forge-witness", "forge-witness-staging", "forge-staging-lifecycle"]) {
      expect(watchdog).toContain(check)
    }
    expect(watchdog).toContain(".record.seq == .projection.seq")
    expect(watchdog).toContain("for _ in 1 2 3; do")
    expect(watchdog).toContain("--max-time 10")
    expect(watchdog).toContain('systema_verify_manifest "$resolved" FILES.sha256')
    expect(watchdog).toContain('sha256sum "$resolved/FILES.sha256"')
    expect(watchdog).toContain(".evidence.releaseId == $release")
    expect(watchdog).toContain(".releaseId == $release")
    expect(watchdog).toContain(".runtimePolicy.environment == $environment")
    expect(watchdog).toContain(".runtimePolicy.authority.shadowLog == true")
    expect(watchdog).toContain(".runtimePolicy.authority.flipWrites == true")
    expect(watchdog).toContain("health URL must be exact literal loopback")
    expect(watchdogUnit).toContain("systema-ops-watchdog.sh --tier production")
    // The watchdog reads Forge role status and re-hashes the recovery set (found on the 2026-09-15 rehearsal).
    expect(watchdogUnit).toContain("SupplementaryGroups=systema-forge-readers systema-backup")
    const backupScript = readFileSync(join(ops, "backup-systema.sh"), "utf8")
    expect(backupScript).toContain('chmod 00750 "$REALM_RECOVERY_ROOT" "$REALM_RECOVERY_ROOT/.generations"')
    expect(backupScript).toContain('find "$final" -type f -exec chmod 00440 {} +')
    expect(readFileSync(join(ops, "systema-prometheus-rules.yml"), "utf8")).toContain('systema_ops_check{deferred!="true"} == 0')
    expect(watchdogUnit).toContain("IPAddressDeny=any")
    expect(watchdogUnit).toContain("IPAddressAllow=127.0.0.0/8")
    expect(watchdogUnit).toContain("IPAddressAllow=::1/128")
    expect(readFileSync(join(ops, "lib", "status.sh"), "utf8")).toContain("releaseId:$release")
    expect(watchdog).toContain("systema_ops_check{check=")
    expect(watchdog).toContain("systema_ops_watchdog_timestamp_seconds")
    expect(watchdog).toContain("restore-full")
    const rules = readFileSync(join(ops, "systema-prometheus-rules.yml"), "utf8")
    expect(rules).toContain("time() - systema_ops_watchdog_timestamp_seconds > 600")
    expect(rules).toContain("absent(systema_ops_watchdog_timestamp_seconds)")
  })

  it("returns nonzero and writes a named failure when one proof turns red", async () => {
    const release = operationalFixture("systema-ops-watchdog.sh")
    const data = join(release.dir, "fixture")
    const status = join(data, "status")
    const publicBase = join(data, "public")
    const publicRoot = join(publicBase, "prod")
    const recordRoot = join(data, "record")
    const replayRoot = join(data, "replay")
    const witnessRoot = join(data, "witness")
    const recoveryRoot = join(data, "recovery")
    for (const path of [status, publicBase, recordRoot, replayRoot, witnessRoot, recoveryRoot]) {
      mkdirSync(path, { recursive: true })
    }
    const hash = "a".repeat(64)
    writeFileSync(join(recordRoot, "events.jsonl"), `${JSON.stringify({ seq: 0, hash })}\n`)
    const publicIncoming = join(publicBase, ".generations", "prod", "incoming")
    mkdirSync(publicIncoming, { recursive: true })
    const publicManifest = JSON.stringify({ v: 1, head: { seq: 0, hash } })
    writeFileSync(join(publicIncoming, "manifest.json"), publicManifest)
    const publicInventory = `${sha(publicManifest)}  manifest.json\n`
    writeFileSync(join(publicIncoming, "FILES.sha256"), publicInventory)
    const publicGeneration = sha(publicInventory)
    renameSync(publicIncoming, join(publicBase, ".generations", "prod", publicGeneration))
    symlinkSync(`.generations/prod/${publicGeneration}`, publicRoot)
    const prodStatusNames = [
      "publish-prod", "privacy-prod", "replication-prod", "backup-prod", "restore-data-prod",
      "restore-full-prod", "verify-pins-prod", "checkpoint", "shadow-diff-prod", "archive-export",
    ]
    const prodStatusSpecs = [
      "publish-prod:7200", "privacy-prod:108000", "replication-prod:7200", "backup-prod:108000",
      "restore-data-prod:691200", "restore-full-prod:2764800", "verify-pins-prod:108000",
      "checkpoint:108000", "shadow-diff-prod:108000", "archive-export:108000",
    ].join(" ")
    const recoveryIncoming = join(recoveryRoot, "production", ".generations", "incoming")
    mkdirSync(recoveryIncoming, { recursive: true })
    const recoveryComponent = "record-prod.tar.gz"
    const recoveryComponentBody = "fixture recovery bytes\n"
    const recoveryManifest = JSON.stringify({
      schema: "systema.recovery-set.v3", environment: "production", releaseId: release.id,
      components: [recoveryComponent],
    })
    writeFileSync(join(recoveryIncoming, "RECOVERY.json"), recoveryManifest)
    writeFileSync(join(recoveryIncoming, recoveryComponent), recoveryComponentBody)
    const recoveryInventory = [
      `${sha(recoveryManifest)}  RECOVERY.json`,
      `${sha(recoveryComponentBody)}  ${recoveryComponent}`,
    ].join("\n") + "\n"
    writeFileSync(join(recoveryIncoming, "SHA256SUMS"), recoveryInventory)
    const recoveryGeneration = sha(recoveryInventory)
    const recoveryLeaf = join(recoveryRoot, "production", ".generations", recoveryGeneration)
    renameSync(recoveryIncoming, recoveryLeaf)
    symlinkSync(`.generations/${recoveryGeneration}`, join(recoveryRoot, "production", "current"))
    for (const name of prodStatusNames) {
      writeFileSync(join(status, `${name}.json`), JSON.stringify({
        schema: "systema.ops-status.v1", check: name, outcome: "ok", at: new Date().toISOString(),
        releaseId: release.id,
        facts: name === "backup-prod" ? {
          environment: "production", recoverySetPromoted: true, failedComponents: 0,
          completedComponents: 1, requiredComponents: 1, generation: recoveryGeneration,
        } : {},
      }))
    }
    const tableNames = Object.keys(REPLAY_COMPARISON_SPECS)
    const tables = Object.fromEntries(tableNames.map((name) => [name, {
      compared: 0, mismatches: [], mismatchCount: 0, onlyInReal: 0, onlyInProjected: 0,
    }]))
    const replay = (kingdom: string) => ({
      schema: "systema.replay-parity.v1", kingdom, clean: true,
      cut: { stable: true, seq: 0, hash }, tables,
      evidence: {
        releaseId: release.id,
        baselineStatementSha256: "b".repeat(64),
        referenceStatementSha256: "d".repeat(64),
        referenceDumpSha256: "c".repeat(64),
        scratchDatabaseIdentity: "e".repeat(64),
        reviewMode: "independent",
      },
    })
    writeFileSync(join(replayRoot, "replay-prod-latest.json"), JSON.stringify(replay("prod")))
    writeFileSync(join(witnessRoot, "latest.json"), JSON.stringify({
      schema: "systema.mechanical-witness.v1", environment: "prod", releaseId: release.id, phase: "candidate",
      recordHeadSeq: 0, recordHeadHash: `0x${hash}`,
      verification: { constitutionalRecord: true, stateReplay: true, coinLotAssay: true, deploymentBindings: true },
    }))
    mkdirSync(join(witnessRoot, "roles", "observe"), { recursive: true })
    writeFileSync(join(witnessRoot, "roles", "observe", "status.json"), JSON.stringify({
      schema: "systema.forge-v3-lifecycle.v1", environment: "prod", releaseId: release.id, role: "observe", policy: "observe",
      phase: "idle", error: null, authority: { ownerActions: false },
      receipts: { lastAdmittedFinalizedBlock: "0", lastObservedFinalizedBlock: "0", pendingTransactionHashes: [] },
    }))
    const healthyResponse = {
      ready: true,
      record: { seq: 0, hash, halted: null }, projection: { seq: 0, hash }, lag: 0,
      databaseInstance: "b".repeat(64), applicationReleaseId: release.id,
      runtimePolicy: { environment: "production", authority: { shadowLog: true, flipWrites: true } },
    }
    const fakeCurl = join(data, "curl")
    writeFileSync(fakeCurl, "#!/bin/sh\nprintf '%s\\n' \"$FAKE_HEALTH_RESPONSE\"\n")
    chmodSync(fakeCurl, 0o755)

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: "test", SYSTEMA_RELEASE_TEST_MODE: "1",
      SYSTEMA_RELEASE_ROOT: release.dir, SYSTEMA_RELEASE_ID: release.id,
      SYSTEMA_OPS_STATUS_DIR: status, SYSTEMA_CURL_BIN: fakeCurl,
      SYSTEMA_PROD_HEALTH_URL: "http://127.0.0.1:3009/api/health",
      SYSTEMA_PUBLIC_RECORD_ROOT: publicRoot, SYSTEMA_PROD_RECORD_ROOT: recordRoot,
      SYSTEMA_REPLAY_STATUS_ROOT: replayRoot, PROD_WITNESS_DIR: witnessRoot,
      SYSTEMA_RECOVERY_SET_ROOT: recoveryRoot,
      SYSTEMA_STAGING_RECORD_ROOT: "", STAGING_WITNESS_DIR: "",
      SYSTEMA_WATCHDOG_PROD_STATUS_SPECS: prodStatusSpecs, SYSTEMA_PROD_LIFECYCLE_MODE: "observe",
      SYSTEMA_WATCHDOG_STATUS_LAYOUT: "flat",
      SYSTEMA_WATCHDOG_NOW: String(Math.floor(Date.now() / 1000)),
      SYSTEMA_WATCHDOG_RETRY_DELAY: "0",
      FAKE_HEALTH_RESPONSE: JSON.stringify(healthyResponse),
    }
    const script = join(release.dir, "tools", "ops", "systema-ops-watchdog.sh")
    const healthy = await spawnAsync(script, [], env)
    expect(healthy.status, healthy.stderr).toBe(0)

    const omittedStatus = await spawnAsync(
      script, [], { ...env, SYSTEMA_WATCHDOG_PROD_STATUS_SPECS: "publish-prod:7200" },
    )
    expect(omittedStatus.status).not.toBe(0)
    expect(omittedStatus.stderr).toContain("watchdog-config")
    const weakenedAge = await spawnAsync(script, [], {
      ...env,
      SYSTEMA_WATCHDOG_PROD_STATUS_SPECS: prodStatusSpecs.replace("publish-prod:7200", "publish-prod:7201"),
    })
    expect(weakenedAge.status).not.toBe(0)
    expect(weakenedAge.stderr).toContain("watchdog-config")
    // A keeper may defer only the clean-reconstruction proof: still exported, labelled, and not paging.
    const replayFile = join(replayRoot, "replay-prod-latest.json")
    const replayBody = readFileSync(replayFile, "utf8")
    rmSync(replayFile)
    const undeferred = await spawnAsync(script, [], env)
    expect(undeferred.status).not.toBe(0)
    expect(undeferred.stderr).toContain("replay-prod")
    const deferredReplay = await spawnAsync(script, [], { ...env, SYSTEMA_WATCHDOG_DEFERRED_CHECKS: "replay-prod" })
    expect(deferredReplay.status, deferredReplay.stderr).toBe(0)
    expect(deferredReplay.stderr).toContain("DEFERRED replay-prod")
    expect(readFileSync(join(status, "systema-ops.prom"), "utf8")).toContain('systema_ops_check{check="replay-prod",deferred="true"} 0')
    const deferredOther = await spawnAsync(script, [], { ...env, SYSTEMA_WATCHDOG_DEFERRED_CHECKS: "publish-prod" })
    expect(deferredOther.status).toBe(64)
    // Retired (keeper, 2026-10-06): not evaluated, not red, but named with its reason and exported.
    const reason = "no database snapshot was frozen at the log's genesis"
    const retiredReplay = await spawnAsync(script, [], {
      ...env, SYSTEMA_WATCHDOG_RETIRED_CHECKS: "replay-prod", SYSTEMA_WATCHDOG_RETIRED_REASON: reason,
    })
    expect(retiredReplay.status, retiredReplay.stderr).toBe(0)
    expect(retiredReplay.stderr).toContain(`RETIRED replay-prod`)
    expect(retiredReplay.stderr).toContain(reason)
    const retiredMetrics = readFileSync(join(status, "systema-ops.prom"), "utf8")
    expect(retiredMetrics).toContain('systema_ops_check_retired{check="replay-prod"} 1')
    expect(retiredMetrics).not.toContain('systema_ops_check{check="replay-prod"')
    expect((await spawnAsync(script, [], { ...env, SYSTEMA_WATCHDOG_RETIRED_CHECKS: "replay-prod" })).status).toBe(64)
    expect((await spawnAsync(script, [], {
      ...env, SYSTEMA_WATCHDOG_RETIRED_CHECKS: "publish-prod", SYSTEMA_WATCHDOG_RETIRED_REASON: reason,
    })).status).toBe(64)
    expect((await spawnAsync(script, [], {
      ...env, SYSTEMA_WATCHDOG_RETIRED_CHECKS: "replay-prod", SYSTEMA_WATCHDOG_DEFERRED_CHECKS: "replay-prod",
      SYSTEMA_WATCHDOG_RETIRED_REASON: reason,
    })).status).toBe(64)
    writeFileSync(replayFile, replayBody)

    const unboundedFreshness = await spawnAsync(script, [], { ...env, SYSTEMA_PUBLIC_MAX_AGE: "7201" })
    expect(unboundedFreshness.status).not.toBe(0)
    expect(unboundedFreshness.stderr).toContain("no greater than 7200")

    const healthMutations = [
      { ...healthyResponse, applicationReleaseId: "f".repeat(64) },
      { ...healthyResponse, runtimePolicy: { ...healthyResponse.runtimePolicy, environment: "staging" } },
      { ...healthyResponse, runtimePolicy: { ...healthyResponse.runtimePolicy, authority: { shadowLog: false, flipWrites: true } } },
      { ...healthyResponse, runtimePolicy: { ...healthyResponse.runtimePolicy, authority: { shadowLog: true, flipWrites: false } } },
    ]
    for (const response of healthMutations) {
      const wrongRuntime = await spawnAsync(
        script, [], { ...env, FAKE_HEALTH_RESPONSE: JSON.stringify(response) },
      )
      expect(wrongRuntime.status).not.toBe(0)
      expect(wrongRuntime.stderr).toContain("app-health")
    }
    const remoteHealth = await spawnAsync(
      script, [], { ...env, SYSTEMA_PROD_HEALTH_URL: "https://example.test/api/health" },
    )
    expect(remoteHealth.status).not.toBe(0)
    expect(remoteHealth.stderr).toContain("exact literal loopback")

    const witness = JSON.parse(readFileSync(join(witnessRoot, "latest.json"), "utf8"))
    writeFileSync(join(witnessRoot, "latest.json"), JSON.stringify({ ...witness, releaseId: "f".repeat(64) }))
    const staleWitness = await spawnAsync(script, [], env)
    expect(staleWitness.status).not.toBe(0)
    expect(staleWitness.stderr).toContain("forge-witness")
    // A witness proof one fact behind a live record is current, not stale: the kingdom keeps filing
    // between witness runs (observed in production 2026-09-16). A proof the record does not contain,
    // or one ahead of the head, is still refused.
    writeFileSync(join(witnessRoot, "latest.json"), JSON.stringify(witness))
    const recordOnly = readFileSync(join(recordRoot, "events.jsonl"), "utf8")
    writeFileSync(join(recordRoot, "events.jsonl"), `${recordOnly}${JSON.stringify({ seq: 1, hash: "b".repeat(64) })}\n`)
    const freshNow = () => ({ ...env, SYSTEMA_WATCHDOG_NOW: String(Math.floor(Date.now() / 1000) + 1) })
    const behindWitness = await spawnAsync(script, [], freshNow())
    expect(behindWitness.stderr).not.toContain("forge-witness")
    writeFileSync(join(recordRoot, "events.jsonl"), recordOnly)
    writeFileSync(join(witnessRoot, "latest.json"), JSON.stringify({ ...witness, recordHeadHash: `0x${"d".repeat(64)}` }))
    const forgedWitness = await spawnAsync(script, [], freshNow())
    expect(forgedWitness.status).not.toBe(0)
    expect(forgedWitness.stderr).toContain("forge-witness")
    writeFileSync(join(witnessRoot, "latest.json"), JSON.stringify({ ...witness, recordHeadSeq: 99 }))
    const aheadWitness = await spawnAsync(script, [], freshNow())
    expect(aheadWitness.status).not.toBe(0)
    expect(aheadWitness.stderr).toContain("forge-witness")
    writeFileSync(join(witnessRoot, "latest.json"), JSON.stringify(witness))

    // A quiet kingdom is not a stale witness: the runner skips rebuilding a proof whose head has
    // not moved, and judging liveness by that proof's mtime alone paged through the night of
    // 2026-09-18. A check marker naming the same head keeps it green; one naming another head does not.
    const witnessLatest = join(witnessRoot, "latest.json")
    const witnessCheck = join(witnessRoot, "last-check.json")
    const aged = new Date((Math.floor(Date.now() / 1000) - 7_200) * 1000)
    utimesSync(witnessLatest, aged, aged)
    const agedWitness = await spawnAsync(script, [], freshNow())
    expect(agedWitness.status).not.toBe(0)
    expect(agedWitness.stderr).toContain("forge-witness")
    writeFileSync(witnessCheck, JSON.stringify({
      schema: "systema.mechanical-witness-check.v1", environment: "prod",
      releaseId: release.id, recordHeadSeq: 0, at: new Date().toISOString(), action: "unchanged",
    }))
    const checkedWitness = await spawnAsync(script, [], freshNow())
    expect(checkedWitness.stderr, checkedWitness.stderr).not.toContain("forge-witness")
    writeFileSync(witnessCheck, JSON.stringify({
      schema: "systema.mechanical-witness-check.v1", environment: "prod",
      releaseId: release.id, recordHeadSeq: 99, at: new Date().toISOString(), action: "unchanged",
    }))
    const mismatchedCheck = await spawnAsync(script, [], freshNow())
    expect(mismatchedCheck.status).not.toBe(0)
    expect(mismatchedCheck.stderr).toContain("forge-witness")
    rmSync(witnessCheck)
    const nowStamp = new Date()
    utimesSync(witnessLatest, nowStamp, nowStamp)

    // Evidence written while the watchdog is running is fresh, not missing. The Forge roles rewrite
    // their status every two minutes and a run takes about ten seconds; judging those stamps against
    // the clock read at startup failed healthy roles at random and paged for them (2026-09-17).
    const rolePath = join(witnessRoot, "roles", "observe", "status.json")
    const inFlight = new Date((Math.floor(Date.now() / 1000) + 8) * 1000)
    utimesSync(rolePath, inFlight, inFlight)
    const writtenDuringRun = await spawnAsync(script, [], env)
    expect(writtenDuringRun.status, writtenDuringRun.stderr).toBe(0)
    const publishReceipt = join(status, "publish-prod.json")
    const publishBody = JSON.parse(readFileSync(publishReceipt, "utf8"))
    writeFileSync(publishReceipt, JSON.stringify({
      ...publishBody,
      at: new Date((Math.floor(Date.now() / 1000) + 8) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z"),
    }))
    utimesSync(publishReceipt, inFlight, inFlight)
    const receiptDuringRun = await spawnAsync(script, [], env)
    expect(receiptDuringRun.status, receiptDuringRun.stderr).toBe(0)
    writeFileSync(publishReceipt, JSON.stringify(publishBody))
    // A stamp further ahead than the skew is a real clock fault and still fails.
    const absurd = new Date((Math.floor(Date.now() / 1000) + 4_000) * 1000)
    utimesSync(rolePath, absurd, absurd)
    const impossibleStamp = await spawnAsync(script, [], env)
    expect(impossibleStamp.status).not.toBe(0)
    expect(impossibleStamp.stderr).toContain("forge-observe")
    const now = new Date()
    utimesSync(rolePath, now, now)

    const prodLifecyclePath = rolePath
    const prodLifecycle = JSON.parse(readFileSync(prodLifecyclePath, "utf8"))
    writeFileSync(prodLifecyclePath, JSON.stringify({ ...prodLifecycle, releaseId: "f".repeat(64) }))
    const staleProdLifecycle = await spawnAsync(script, [], env)
    expect(staleProdLifecycle.status).not.toBe(0)
    expect(staleProdLifecycle.stderr).toContain("forge-observe")
    writeFileSync(prodLifecyclePath, JSON.stringify(prodLifecycle))

    writeFileSync(join(status, "publish-prod.json"), JSON.stringify({
      schema: "systema.ops-status.v1", check: "publish-prod", outcome: "ok", at: new Date().toISOString(),
      releaseId: "f".repeat(64), facts: {},
    }))
    const staleRelease = await spawnAsync(script, [], env)
    expect(staleRelease.status).not.toBe(0)
    expect(staleRelease.stderr).toContain("publish")
    writeFileSync(join(status, "publish-prod.json"), JSON.stringify({
      schema: "systema.ops-status.v1", check: "publish-prod", outcome: "ok", at: new Date().toISOString(),
      releaseId: release.id, facts: {},
    }))

    writeFileSync(join(status, "publish-prod.json"), JSON.stringify({
      schema: "systema.ops-status.v1", check: "publish-prod", outcome: "ok", at: "2020-01-01T00:00:00Z",
      releaseId: release.id, facts: {},
    }))
    const copiedOldStatus = await spawnAsync(script, [], env)
    expect(copiedOldStatus.status).not.toBe(0)
    expect(copiedOldStatus.stderr).toContain("publish-prod")
    writeFileSync(join(status, "publish-prod.json"), JSON.stringify({
      schema: "systema.ops-status.v1", check: "publish-prod", outcome: "ok", at: new Date().toISOString(),
      releaseId: release.id, facts: {},
    }))

    writeFileSync(join(recoveryLeaf, recoveryComponent), "tampered recovery bytes\n")
    const missingCurrentBackup = await spawnAsync(script, [], env)
    expect(missingCurrentBackup.status).not.toBe(0)
    expect(missingCurrentBackup.stderr).toContain("backup-prod")
    writeFileSync(join(recoveryLeaf, recoveryComponent), recoveryComponentBody)

    writeFileSync(join(publicRoot, "manifest.json"), `${publicManifest}\n`)
    const tamperedPublic = await spawnAsync(script, [], env)
    expect(tamperedPublic.status).not.toBe(0)
    expect(tamperedPublic.stderr).toContain("public-record")
    writeFileSync(join(publicRoot, "manifest.json"), publicManifest)

    const mismatchReplay = replay("prod")
    mismatchReplay.tables[tableNames[0]].mismatchCount = 1
    writeFileSync(join(replayRoot, "replay-prod-latest.json"), JSON.stringify(mismatchReplay))
    const hiddenMismatch = await spawnAsync(script, [], env)
    expect(hiddenMismatch.status).not.toBe(0)
    expect(hiddenMismatch.stderr).toContain("replay-prod")

    writeFileSync(join(replayRoot, "replay-prod-latest.json"), JSON.stringify({ clean: false, cut: { stable: true } }))
    const failed = await spawnAsync(script, [], env)
    expect(failed.status).not.toBe(0)
    expect(failed.stderr).toContain("replay-prod")
    expect(JSON.parse(readFileSync(join(status, "watchdog-prod.json"), "utf8"))).toMatchObject({ outcome: "failed" })
    expect(readFileSync(join(status, "systema-ops.prom"), "utf8")).toContain('systema_ops_check{check="replay-prod"} 0')
  // This runs complete release-gated evaluations for every runtime/evidence binding mutation. The
  // allowance is for full-suite process scheduling; production curl timeouts remain asserted above.
  }, 120_000)
})

describe("Forge production lifecycle RPC weather", () => {
  // The stub inspector answers as the run's STUB_INSPECT says: "ok" prints an idle inspection,
  // a number exits with it (75 = transport failure, 1 = any other refusal).
  const inspector = `#!/usr/bin/env bash
case "\${STUB_INSPECT:?}" in
  ok) printf '%s\\n' '{"receiptScan":{"throughBlock":"100","transactionHashes":[]},"witness":{"phase":null},"checkpoint":{"latestSeq":"0","verifierThreshold":2,"verifierRoster":["0x1","0x2"],"action":"idle","reason":"no unrelayed claims","candidateSeq":null,"unrelayedEventSeqs":[]}}' ;;
  *) printf 'Forge V3 lifecycle inspection refused: stub\\n' >&2; exit "$STUB_INSPECT" ;;
esac
`
  function lifecycleFixture() {
    const release = operationalFixture("forge-v3-lifecycle-prod.sh", { "node_modules/.bin/tsx": inspector })
    const witness = join(release.dir, "witness")
    const record = join(release.dir, "record-prod")
    mkdirSync(witness, { recursive: true })
    mkdirSync(record, { recursive: true })
    writeFileSync(join(record, "events.jsonl"), "")
    const run = (outcome: string) => spawnSync(join(release.dir, "tools", "ops", "forge-v3-lifecycle-prod.sh"), [], {
      encoding: "utf8",
      env: {
        ...process.env,
        NODE_ENV: "test", SYSTEMA_RELEASE_TEST_MODE: "1",
        SYSTEMA_RELEASE_ROOT: release.dir, SYSTEMA_RELEASE_ID: release.id,
        PROD_WITNESS_DIR: witness, SYSTEMA_PROD_RECORD_ROOT: record,
        SYSTEMA_PROD_FORGE_RPC_URL: "https://rpc.invalid", SYSTEMA_PROD_APP_URL: "http://127.0.0.1:3009",
        SYSTEMA_PROD_LIFECYCLE_ROLE: "observe", SYSTEMA_PROD_LIFECYCLE_MODE: "observe",
        STUB_INSPECT: outcome,
      },
    })
    const role = join(witness, "roles", "observe")
    const status = () => JSON.parse(readFileSync(join(role, "status.json"), "utf8"))
    return { run, status, marker: join(role, "rpc-unreachable") }
  }
  // The watchdog's own test of a healthy role (systema-ops-watchdog.sh): an allowed phase and no error.
  const watchdogHealthy = (status: { phase: string; error: unknown }) =>
    ["idle", "observing", "reconciling", "attesting", "relaying", "replaying", "awaiting_finality",
      "awaiting_checkpoint", "awaiting_cosignature", "awaiting_relay"].includes(status.phase) && status.error === null

  it("absorbs one unreachable RPC, fails on the second in a row, and resets on success", () => {
    const lifecycle = lifecycleFixture()

    const first = lifecycle.run("75")
    expect(first.status).toBe(0)
    expect(existsSync(lifecycle.marker)).toBe(true)
    expect(lifecycle.status().detail).toContain("production RPC unreachable on this run")
    expect(watchdogHealthy(lifecycle.status())).toBe(true)

    const second = lifecycle.run("75")
    expect(second.status).toBe(75)
    expect(lifecycle.status().phase).toBe("blocked")
    expect(watchdogHealthy(lifecycle.status())).toBe(false)

    const third = lifecycle.run("75")
    expect(third.status).toBe(75)

    const recovered = lifecycle.run("ok")
    expect(recovered.status).toBe(0)
    expect(existsSync(lifecycle.marker)).toBe(false)
    expect(lifecycle.status().phase).toBe("idle")

    expect(lifecycle.run("75").status).toBe(0)
  })

  it("never absorbs a refusal that is not transport weather", () => {
    const lifecycle = lifecycleFixture()
    const refused = lifecycle.run("1")
    expect(refused.status).toBe(1)
    expect(existsSync(lifecycle.marker)).toBe(false)
    expect(lifecycle.status().phase).toBe("blocked")
  })
})
