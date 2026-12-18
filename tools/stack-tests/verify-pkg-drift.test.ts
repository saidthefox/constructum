import { describe, it, expect } from "vitest"
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs"
import { createHash } from "node:crypto"
import { join, relative } from "node:path"
import { requiredStackDirectory, requiredStackFile, requiredStackSubdirectory } from "./paths"

/**
 * THE PUBLISHED VERIFIER MUST NOT FALL BEHIND THE LAW.
 *
 * `systema-verify` ships a copy of `src/core/` because folding the record IS the law. On
 * 2026-08-19 that copy — made by hand — was four hours old and did not know `ALIAS_REVOKED`, so
 * it declared the staging kingdom **INVALID**. The record was fine. The instrument was stale, and
 * it was the one instrument pointed at strangers, who have no way to tell those two apart.
 *
 * The package is generated now, but a generator nobody runs is just a slower hand-copy. This
 * cross-repository copy check runs in the explicit stack suite; the portable unit suite separately
 * proves that the generator emits and checks an exact package in a temporary directory.
 */
const PKG = requiredStackDirectory("SYSTEMA_VERIFY_PKG_DIR")
const PKG_CORE = requiredStackSubdirectory(PKG, "src/core", "verifier package core")
const CORE = join(__dirname, "..", "..", "src", "core")

const coreFiles = () => readdirSync(CORE).filter(f => f.endsWith(".ts") && !f.startsWith("._")).sort()

function distributionFiles(root: string): string[] {
  const files: string[] = []
  const walk = (directory: string): void => {
    for (const name of readdirSync(directory).sort()) {
      const path = join(directory, name)
      const info = lstatSync(path)
      expect(info.isSymbolicLink(), `verifier distribution contains symlink ${path}`).toBe(false)
      if (info.isDirectory()) walk(path)
      else {
        expect(info.isFile(), `verifier distribution contains special file ${path}`).toBe(true)
        files.push(relative(root, path))
      }
    }
  }
  walk(root)
  return files.sort()
}

describe("systema-verify package", () => {
  it("carries the SAME law as src/core — byte for byte", () => {
    const drifted: string[] = []
    for (const f of coreFiles()) {
      const mine = readFileSync(join(CORE, f), "utf8")
      const theirs = existsSync(join(PKG_CORE, f)) ? readFileSync(join(PKG_CORE, f), "utf8") : null
      if (theirs === null) drifted.push(`${f} (missing from the package)`)
      else if (theirs !== mine) drifted.push(f)
    }
    // A file the core has DROPPED must also be gone from the package: a reducer that still
    // handles a retired kind is drift in the other direction.
    const known = new Set(coreFiles())
    for (const f of readdirSync(PKG_CORE)) if (!f.startsWith("._") && !known.has(f)) drifted.push(`${f} (package has a file the core does not)`)

    expect(drifted, `rebuild it: npx tsx tools/build-verify-pkg.ts ${PKG}`).toEqual([])
  })

  it("records a codeHash that matches the core it was cut from", () => {
    const h = createHash("sha256")
    for (const f of coreFiles()) h.update(f).update("\0").update(readFileSync(join(CORE, f)))
    const sourcesPath = requiredStackFile(PKG, "SOURCES.json", "verifier package provenance")
    const sources = JSON.parse(readFileSync(sourcesPath, "utf8")) as { codeHash: string }
    // This is the value a published pin is compared against. If it is wrong, the verifier tells
    // strangers the wrong story about whose rulebook disagreed.
    expect(sources.codeHash).toBe(h.digest("hex"))
  })

  it("is one canonical content-addressable v3 distribution", () => {
    const sourcesPath = requiredStackFile(PKG, "SOURCES.json", "verifier package provenance")
    const filesPath = requiredStackFile(PKG, "FILES.sha256", "verifier package file inventory")
    const sources = JSON.parse(readFileSync(sourcesPath, "utf8")) as {
      schema: string
      generatedFileCount: number
      sentinels: Record<string, string>
      outputs: Record<string, { mode: string; sha256: string | null }>
    }
    expect(sources.schema).toBe("systema.verify-package-sources.v3")
    expect(sources.sentinels).toEqual({ "FILES.sha256": "MANIFEST", "SOURCES.json": "SELF" })
    const actual = distributionFiles(PKG)
    expect(Object.keys(sources.outputs).sort()).toEqual(actual)
    expect(sources.generatedFileCount).toBe(actual.length)

    const manifest = readFileSync(filesPath, "utf8")
    expect(manifest.endsWith("\n")).toBe(true)
    const lines = manifest.slice(0, -1).split("\n")
    const listed = lines.map(line => line.slice(66))
    expect(listed).toEqual(actual.filter(path => path !== "FILES.sha256"))
    expect(new Set(listed).size).toBe(listed.length)
    for (const line of lines) {
      const path = line.slice(66)
      expect(line.slice(0, 64)).toBe(createHash("sha256").update(readFileSync(join(PKG, path))).digest("hex"))
    }
  })

  it("typechecks current verifier code without rewriting retained historical rulesets", () => {
    const configPath = requiredStackFile(PKG, "tsconfig.json", "verifier TypeScript configuration")
    const packagePath = requiredStackFile(PKG, "package.json", "verifier package manifest")
    const config = JSON.parse(readFileSync(configPath, "utf8")) as {
      include?: string[]
      exclude?: string[]
    }
    const pkg = JSON.parse(readFileSync(packagePath, "utf8")) as {
      scripts?: Record<string, string>
    }
    expect(config.include).toEqual(["verify.ts", "src/**/*.ts"])
    expect(config.exclude).toContain("rulesets")
    expect(pkg.scripts?.typecheck).toBe("tsc --noEmit")
    expect(pkg.scripts?.test).toBe("npm run typecheck")
  })
})
