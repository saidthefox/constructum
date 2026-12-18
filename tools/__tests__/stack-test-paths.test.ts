import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  requiredStackDirectory,
  requiredStackFile,
  requiredStackSubdirectory,
} from "../stack-tests/paths"

const VARIABLE = "SYSTEMA_TEST_STACK_ROOT"
const scratch: string[] = []

function temp(label: string): string {
  const path = mkdtempSync(join(tmpdir(), `${label}-`))
  scratch.push(path)
  return path
}

afterEach(() => {
  delete process.env[VARIABLE]
  for (const path of scratch.splice(0).reverse()) rmSync(path, { recursive: true, force: true })
})

describe("fail-closed stack paths", () => {
  it("requires an explicit absolute real directory", () => {
    expect(() => requiredStackDirectory(VARIABLE)).toThrow(`${VARIABLE} is required`)

    process.env[VARIABLE] = "relative/path"
    expect(() => requiredStackDirectory(VARIABLE)).toThrow("must be an absolute directory path")

    const parent = temp("systema-stack-root-link")
    const actual = join(parent, "actual")
    const alias = join(parent, "alias")
    mkdirSync(actual)
    symlinkSync(actual, alias, "dir")
    process.env[VARIABLE] = alias
    expect(() => requiredStackDirectory(VARIABLE)).toThrow("not a symbolic link")
  })

  it("accepts only regular children contained by the canonical root", () => {
    const root = temp("systema-stack-root")
    mkdirSync(join(root, "nested"))
    writeFileSync(join(root, "nested", "artifact.txt"), "reviewed bytes\n")
    process.env[VARIABLE] = root
    const canonicalRoot = requiredStackDirectory(VARIABLE)

    expect(requiredStackFile(canonicalRoot, "nested/artifact.txt", "artifact"))
      .toBe(join(canonicalRoot, "nested", "artifact.txt"))
    expect(requiredStackSubdirectory(canonicalRoot, "nested", "artifact directory"))
      .toBe(join(canonicalRoot, "nested"))
    expect(() => requiredStackFile(canonicalRoot, "nested", "artifact"))
      .toThrow("not a regular file")
    expect(() => requiredStackSubdirectory(canonicalRoot, "nested/artifact.txt", "artifact directory"))
      .toThrow("not a directory")
    expect(() => requiredStackFile(canonicalRoot, "../outside", "artifact"))
      .toThrow("escapes its configured stack root")
  })

  it("rejects a symbolic-link child even when its target exists", () => {
    const root = temp("systema-stack-root")
    const outside = temp("systema-stack-outside")
    writeFileSync(join(outside, "artifact.txt"), "substituted bytes\n")
    symlinkSync(join(outside, "artifact.txt"), join(root, "artifact.txt"))
    process.env[VARIABLE] = root

    expect(() => requiredStackFile(requiredStackDirectory(VARIABLE), "artifact.txt", "artifact"))
      .toThrow("contains a symbolic link")
  })
})
