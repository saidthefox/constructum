import { execFileSync } from "node:child_process"
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

describe("clean reconstruction harness safety", () => {
  const source = readFileSync(join(process.cwd(), "tools/clean-reconstruction-test.sh"), "utf8")

  it("requires independently reviewed evidence, a sealed release, a realm, and a named cut", () => {
    for (const flag of [
      "--baseline-manifest", "--reference-manifest", "--release-root", "--environment",
      "--review-threshold", "--trusted-reviewer-key", "--max-seq", "--acknowledge-custodial-baseline",
    ]) expect(source).toContain(flag)
    expect(source).toContain("verify-reconstruction-reference.ts")
    expect(source).toContain("audit-reconstruction-reference-database.ts")
    expect(source).toContain("same installed release it verifies")
    expect(source).toContain("SYSTEMA_ENVIRONMENT does not match")
    expect(source).toContain("! -uid 0 -o -perm /022")
    expect(source).toContain("NODE_OPTIONS must be unset")
  })

  it("proves actual database identity and rejects broad-role or shared-database targets", () => {
    expect(source).toContain("pg_control_system()")
    expect(source).toContain("databaseOid")
    expect(source).toContain("resolve to the same PostgreSQL database")
    expect(source).toContain("role has unsafe cluster capabilities")
  })

  it("accepts only empty databases across non-system schemas and never drops one", () => {
    expect(source).toContain("systema_reconstruction_*")
    expect(source).toContain("assert_empty")
    expect(source).toContain("pg_catalog.pg_namespace")
    expect(source).toContain("pg_catalog.pg_proc")
    expect(source).toContain("pg_catalog.pg_type")
    expect(source).toContain("audit-reconstruction-database.ts")
    expect(source).not.toMatch(/DROP DATABASE|dropdb|systema-postgres|systema-postgres-test/)
  })

  it("uses only validated custom archives and local installed Node executables", () => {
    expect(source).toContain('= "PGDMP"')
    expect(source).toContain("pg_restore --list")
    expect(source).toContain("--single-transaction")
    expect(source).not.toMatch(/gzip -d|psql .* -f/)
    expect(source).toContain('TSX="$RELEASE_ROOT/node_modules/.bin/tsx"')
    expect(source).toContain('PRISMA="$RELEASE_ROOT/node_modules/.bin/prisma"')
    expect(source).not.toContain("npx")
    expect(source.match(/verify-reconstruction-baseline\.ts/g)?.length).toBeGreaterThanOrEqual(2)
    expect(source.match(/verify-reconstruction-reference\.ts/g)?.length).toBeGreaterThanOrEqual(2)
  })

  it("freezes every caller-controlled evidence file before any semantic verifier consumes it", () => {
    const firstFreeze = source.indexOf(
      'freeze_evidence "$BASELINE_DUMP" "$EVIDENCE_ROOT/baseline.dump"',
    )
    const privateBindings = source.indexOf('BASELINE_DUMP="$EVIDENCE_ROOT/baseline.dump"')
    const firstVerification = source.indexOf(
      '"$TSX" tools/verify-reconstruction-baseline.ts "${baseline_args[@]}"',
    )
    expect(firstFreeze).toBeGreaterThan(0)
    expect(privateBindings).toBeGreaterThan(firstFreeze)
    expect(firstVerification).toBeGreaterThan(privateBindings)
    for (const invocation of [
      'freeze_evidence "$BASELINE_DUMP" "$EVIDENCE_ROOT/baseline.dump"',
      'freeze_evidence "$BASELINE_MANIFEST" "$EVIDENCE_ROOT/baseline.json"',
      'freeze_evidence "$REFERENCE_DUMP" "$EVIDENCE_ROOT/reference.dump"',
      'freeze_evidence "$REFERENCE_MANIFEST" "$EVIDENCE_ROOT/reference.json"',
      'freeze_evidence "$SHADOW_DIR/events.jsonl" "$FROZEN_SHADOW_DIR/events.jsonl"',
      'freeze_evidence "$SHADOW_DIR/genesis-state.json" "$FROZEN_SHADOW_DIR/genesis-state.json"',
      'freeze_evidence "${TRUSTED_REVIEWER_KEYS[$index]}" "$frozen_key"',
    ]) expect(source).toContain(invocation)
    expect(source).toContain('chmod 0700 "$TMP_ROOT"')
    expect(source).toContain('chmod 0400 -- "$destination"')
    expect(source).toContain('SHADOW_DIR="$FROZEN_SHADOW_DIR"')
    expect(source).toContain('TRUSTED_REVIEWER_KEYS=("${FROZEN_REVIEWER_KEYS[@]}")')
  })

  it("pins frozen bytes across a source-path swap and swap-back", () => {
    const functionStart = source.indexOf("freeze_evidence() {")
    const functionEnd = source.indexOf("\n}\n\nfreeze_evidence ", functionStart)
    expect(functionStart).toBeGreaterThan(0)
    expect(functionEnd).toBeGreaterThan(functionStart)
    const freezeFunction = source.slice(functionStart, functionEnd + 2)
    const root = mkdtempSync(join(tmpdir(), "systema-freeze-regression-"))
    const evidence = join(root, "evidence")
    const original = join(root, "record.jsonl")
    const saved = join(root, "record.saved")
    const replacement = join(root, "record.replacement")
    const frozen = join(evidence, "record.jsonl")
    mkdirSync(evidence, { mode: 0o700 })
    writeFileSync(original, "reviewed-bytes\n", { mode: 0o600 })
    writeFileSync(replacement, "unreviewed-bytes\n", { mode: 0o600 })

    try {
      const output = execFileSync("bash", ["-c", `
        set -euo pipefail
        ${freezeFunction}
        freeze_evidence "$ORIGINAL" "$FROZEN" "record"
        [ "$(cat "$FROZEN")" = reviewed-bytes ]
        mv -- "$ORIGINAL" "$SAVED"
        mv -- "$REPLACEMENT" "$ORIGINAL"
        consumed_during_swap=$(cat "$FROZEN")
        mv -- "$ORIGINAL" "$REPLACEMENT"
        mv -- "$SAVED" "$ORIGINAL"
        consumed_after_swap_back=$(cat "$FROZEN")
        printf '%s\\n%s\\n' "$consumed_during_swap" "$consumed_after_swap_back"
      `], {
        encoding: "utf8",
        env: { ...process.env, ORIGINAL: original, SAVED: saved, REPLACEMENT: replacement, FROZEN: frozen },
      })
      expect(output).toBe("reviewed-bytes\nreviewed-bytes\n")
      expect(readFileSync(original, "utf8")).toBe("reviewed-bytes\n")
      expect(readFileSync(replacement, "utf8")).toBe("unreviewed-bytes\n")
      expect(readFileSync(frozen, "utf8")).toBe("reviewed-bytes\n")
      expect(statSync(evidence).mode & 0o777).toBe(0o700)
      expect(statSync(frozen).mode & 0o777).toBe(0o400)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it("proves signed baseline values both before and after applying migrations", () => {
    const before = source.indexOf("--phase before-migrations")
    const migrate = source.indexOf('DATABASE_URL=$TARGET_URL "$PRISMA" migrate deploy')
    const after = source.indexOf("--phase after-migrations")
    expect(before).toBeGreaterThan(0)
    expect(migrate).toBeGreaterThan(before)
    expect(after).toBeGreaterThan(migrate)
    expect(source.match(/tools\/audit-retained-state\.ts/g)).toHaveLength(2)
  })

  it("leaves exactly the final replay verdict on stdout and forwards proof inputs into the CLI", () => {
    expect(source.match(/verify-reconstruction-baseline\.ts[^\n]*1>&2/g)).toHaveLength(2)
    expect(source.match(/verify-reconstruction-reference\.ts "\$\{reference_args\[@\]\}" 1>&2/g)).toHaveLength(2)
    const referenceArgs = source.slice(source.indexOf("reference_args=("), source.indexOf("# This must precede"))
    for (const flag of [
      "--manifest", "--dump", "--shadow-dir", "--max-seq", "--environment", "--release-root",
      "--review-threshold", "reviewer_args",
    ]) expect(referenceArgs).toContain(flag)
    expect(source).toContain("tools/reconcile-house-credentials.ts")
    expect(source).toContain("--acknowledge-stopped-writes 1>&2")
    expect(source).toContain('DISPOSABLE_DATABASES_IDENTIFIED')
    expect(source).toContain("' 1>&2")
    const replay = source.slice(source.lastIndexOf('"$TSX" src/projector/replay-cli.ts'))
    for (const flag of [
      "--baseline-manifest", "--baseline-dump", "--reference-manifest", "--reference-dump",
      "--release-root", "--environment", "--review-threshold", "reviewer_args",
    ]) expect(replay).toContain(flag)
    expect(replay).not.toContain("1>&2")
  })

  it("keeps database credentials out of command arguments", () => {
    expect(source).toContain("--target-url-env")
    expect(source).toContain("--reference-url-env")
    expect(source).toContain("must not contain passwords")
    expect(source).toContain("PGDATABASE=$1 psql")
    expect(source).not.toContain("--target-url)")
    expect(source).not.toContain("--reference-url)")
  })
})
