import { spawnSync } from "node:child_process"
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

const SOURCE_ROOT = join(__dirname, "..", "..")

describe("verify-systema portable gates", () => {
  let root: string
  let calls: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "systema-verify-portable."))
    const tools = join(root, "tools")
    const bin = join(root, "bin")
    for (const directory of [tools, bin]) mkdirSync(directory, { recursive: true })
    copyFileSync(join(SOURCE_ROOT, "tools", "verify-systema.sh"), join(tools, "verify-systema.sh"))
    calls = join(root, "calls.log")
    // Each stub records its arguments; npm fails the one script named in SYSTEMA_TEST_FAIL_SCRIPT.
    for (const name of ["git", "npm"]) {
      writeFileSync(join(bin, name), `#!/usr/bin/env bash
printf '%s %s\\n' "${name}" "$*" >>"${calls}"
[ "${name}" != npm ] || [ "$*" != "run \${SYSTEMA_TEST_FAIL_SCRIPT:-}" ] || exit 2
`)
      chmodSync(join(bin, name), 0o755)
    }
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  const verify = (env: Record<string, string> = {}) => spawnSync("bash", [join(root, "tools", "verify-systema.sh")], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${join(root, "bin")}:${process.env.PATH}`, ...env },
  })

  it("type-checks the source, which neither the tests nor lint do", () => {
    // 2026-10-13: d36f464 passed npm run verify and then failed tsc and next build.
    const result = verify()
    expect(result.status, result.stderr).toBe(0)
    expect(readFileSync(calls, "utf8").trim().split("\n")).toEqual([
      "git diff --check",
      "npm run ruleset:check",
      "npm test",
      "npm run lint",
      "npm run typecheck",
    ])
    expect(result.stdout).toContain("SYSTEMA VERIFY: PASS (5 gates)")
    const pkg = JSON.parse(readFileSync(join(SOURCE_ROOT, "package.json"), "utf8"))
    expect(pkg.scripts.typecheck).toBe("tsc --noEmit")
  })

  it("fails loudly when the type check fails", () => {
    const result = verify({ SYSTEMA_TEST_FAIL_SCRIPT: "typecheck" })
    expect(result.status).not.toBe(0)
    expect(result.stdout).toContain("type check")
    expect(result.stdout).not.toContain("SYSTEMA VERIFY: PASS")
  })
})
