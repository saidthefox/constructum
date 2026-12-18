import { describe, it, expect, afterEach } from "vitest"
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { execFileSync } from "node:child_process"
import { isPrivateCredentialFile, type CredentialFs } from "../credential-mode"

/**
 * systemd >= 254 exposes LoadCredential= files as root-owned 0440 inside a root-owned, mode-0550
 * per-unit directory; systemd 249 used 0400. Every credential check must accept exactly that
 * systemd shape and keep rejecting everything else.
 */
const TOOLS = join(__dirname, "..")
const SCRIPTS = [
  "replay-test.sh", "ops/replicate-log.sh", "ops/export-archive.sh", "ops/forge-v3-relay-staging.sh",
  "ops/forge-v3-relay-prod.sh", "ops/forge-v3-lifecycle-prod.sh", "ops/backup-systema.sh",
  "ops/systema-checkpoint.sh", "ops/forge-v3-attest-prod.sh", "ops/forge-v3-lifecycle-staging.sh",
  "ops/systema-ops-alert.sh", "ops/forge-v3-attest-staging.sh", "ops/offsite-push.sh",
  "ops/forge-v3-melt-staging.sh", "ops/restore-drill-systema.sh", "ops/shadow-diff.sh",
]

function helperOf(script: string): string {
  const body = readFileSync(join(TOOLS, script), "utf8")
  const start = body.indexOf("credential_effective_mode() {")
  expect(start, `${script} defines credential_effective_mode`).toBeGreaterThan(-1)
  return body.slice(start, body.indexOf("\n}\n", start) + 2)
}

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })
function scratch(): string { const d = mkdtempSync(join(tmpdir(), "cred-mode-")); dirs.push(d); return d }

/** Run the shell helper; `rootOwned` shims `stat -c %u` to report uid 0 (tests cannot chown to root). */
function shellMode(path: string, env: Record<string, string>, rootOwned = false): string {
  const bin = scratch()
  if (rootOwned) {
    writeFileSync(join(bin, "stat"), '#!/bin/sh\nif [ "$2" = "%u" ]; then echo 0; else exec /usr/bin/stat "$@"; fi\n')
    chmodSync(join(bin, "stat"), 0o755)
  }
  const script = `${helperOf(SCRIPTS[0])}\ncredential_effective_mode "$1" || echo FAILED`
  return execFileSync("bash", ["-c", script, "helper", path], {
    env: { NODE_ENV: "test", PATH: `${bin}:/usr/bin:/bin`, ...env }, encoding: "utf8",
  }).trim()
}

function credential(mode: number, dir = scratch()): { dir: string; file: string } {
  const file = join(dir, "credential")
  writeFileSync(file, "secret\n")
  chmodSync(file, mode)
  return { dir, file }
}

describe("credential_effective_mode (shell operator scripts)", () => {
  it("is defined identically in every script that checks a credential mode", () => {
    const canonical = helperOf(SCRIPTS[0])
    for (const script of SCRIPTS) expect(helperOf(script), script).toBe(canonical)
  })

  it("leaves no raw `stat -c '%a'` 0400/0600 credential check behind", () => {
    for (const script of SCRIPTS) {
      const lines = readFileSync(join(TOOLS, script), "utf8").split("\n")
      lines.forEach((line, i) => {
        const checksMode = line.includes("400|600") || (lines[i + 1] ?? "").includes("400|600")
        if (checksMode) expect(line, `${script}:${i + 1}`).not.toContain(`stat -c '%a' "$`)
      })
    }
  })

  it("reports 0400 and 0600 unchanged", () => {
    expect(shellMode(credential(0o400).file, {})).toBe("400")
    expect(shellMode(credential(0o600).file, {})).toBe("600")
  })

  it("accepts a root-owned 0440 file inside a root-owned, non-world credentials directory as 0400", () => {
    const { dir, file } = credential(0o440)
    chmodSync(dir, 0o550)
    try {
      expect(shellMode(file, { CREDENTIALS_DIRECTORY: dir }, true)).toBe("400")
    } finally { chmodSync(dir, 0o700) }
  })

  it("keeps rejecting every other shape", () => {
    // 0440 but not owned by root
    const owned = credential(0o440)
    expect(shellMode(owned.file, { CREDENTIALS_DIRECTORY: owned.dir })).toBe("440")
    // 0440 root-owned but outside the credentials directory
    const outside = credential(0o440)
    expect(shellMode(outside.file, { CREDENTIALS_DIRECTORY: scratch() }, true)).toBe("440")
    // 0440 root-owned, no CREDENTIALS_DIRECTORY at all
    expect(shellMode(credential(0o440).file, {}, true)).toBe("440")
    // credentials directory readable by others
    const open = credential(0o440)
    chmodSync(open.dir, 0o755)
    expect(shellMode(open.file, { CREDENTIALS_DIRECTORY: open.dir }, true)).toBe("440")
    // group/world-readable modes stay what they are
    expect(shellMode(credential(0o640).file, {})).toBe("640")
    expect(shellMode(credential(0o644).file, {})).toBe("644")
    // a missing file fails closed
    expect(shellMode(join(scratch(), "absent"), {})).toBe("FAILED")
  })
})

describe("isPrivateCredentialFile (TypeScript tools)", () => {
  const rootFs = (dir: string, dirMode: number): CredentialFs => ({
    realpathSync: (p) => p,
    statSync: (p) => (p === dir ? { mode: 0o040000 | dirMode, uid: 0 } : { mode: 0o100440, uid: 0 }),
  })

  it("accepts owner-only modes", () => {
    expect(isPrivateCredentialFile("/x", { mode: 0o100400, uid: 1000 }, {})).toBe(true)
    expect(isPrivateCredentialFile("/x", { mode: 0o100600, uid: 1000 }, {})).toBe(true)
  })

  it("accepts the systemd credentials shape and nothing looser", () => {
    const env = { CREDENTIALS_DIRECTORY: "/run/credentials/u.service" }
    const file = "/run/credentials/u.service/token"
    expect(isPrivateCredentialFile(file, { mode: 0o100440, uid: 0 }, env, rootFs(env.CREDENTIALS_DIRECTORY, 0o550))).toBe(true)
    expect(isPrivateCredentialFile(file, { mode: 0o100440, uid: 0 }, env, rootFs(env.CREDENTIALS_DIRECTORY, 0o555))).toBe(false)
    expect(isPrivateCredentialFile(file, { mode: 0o100440, uid: 1000 }, env, rootFs(env.CREDENTIALS_DIRECTORY, 0o550))).toBe(false)
    expect(isPrivateCredentialFile("/elsewhere/token", { mode: 0o100440, uid: 0 }, env, rootFs(env.CREDENTIALS_DIRECTORY, 0o550))).toBe(false)
    expect(isPrivateCredentialFile(file, { mode: 0o100440, uid: 0 }, {}, rootFs(env.CREDENTIALS_DIRECTORY, 0o550))).toBe(false)
    expect(isPrivateCredentialFile(file, { mode: 0o100640, uid: 0 }, env, rootFs(env.CREDENTIALS_DIRECTORY, 0o550))).toBe(false)
    expect(isPrivateCredentialFile(file, { mode: 0o100444, uid: 0 }, env, rootFs(env.CREDENTIALS_DIRECTORY, 0o550))).toBe(false)
  })

  it("fails closed when the credentials directory cannot be resolved", () => {
    const broken: CredentialFs = { realpathSync: () => { throw new Error("ENOENT") }, statSync: () => ({ mode: 0, uid: 0 }) }
    expect(isPrivateCredentialFile("/x/token", { mode: 0o100440, uid: 0 }, { CREDENTIALS_DIRECTORY: "/x" }, broken)).toBe(false)
  })

  it("is what shadow-diff-cli uses for its database URL credential", () => {
    const cli = readFileSync(join(TOOLS, "shadow-diff-cli.ts"), "utf8")
    expect(cli).toContain("isPrivateCredentialFile(path, stat)")
    expect(cli).not.toMatch(/\(stat\.mode & 0o077\) !== 0/)
  })
})
