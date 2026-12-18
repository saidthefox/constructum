import { createHash } from "node:crypto"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { LEGACY_PROTOCOL_V2_RULESET_HASH } from "../../src/core/ruleset-policy"

const REPO = join(__dirname, "..", "..")
const CORE = join(REPO, "src", "core")
const ROOT = join(REPO, "rulesets")

const coreHash = (): string => {
  const h = createHash("sha256")
  for (const file of readdirSync(CORE).filter(f => f.endsWith(".ts") && !f.startsWith("._")).sort()) {
    h.update(file).update("\0").update(readFileSync(join(CORE, file)))
  }
  return h.digest("hex")
}

describe("content-addressed ruleset artifacts", () => {
  it("retains and registers the exact current rulebook", () => {
    const hash = coreHash()
    const artifact = join(ROOT, hash)
    expect(existsSync(artifact)).toBe(true)

    const index = JSON.parse(readFileSync(join(ROOT, "index.json"), "utf8")) as {
      format: number
      artifacts: { rulesetHash: string; path: string }[]
    }
    expect(index.format).toBe(1)
    expect(index.artifacts.some(a => a.rulesetHash === hash && a.path === `rulesets/${hash}`)).toBe(true)

    const manifest = JSON.parse(readFileSync(join(artifact, "manifest.json"), "utf8")) as {
      rulesetHash: string
      activation: number | null
      status: string
      files: Record<string, string>
    }
    expect(manifest).toMatchObject({ rulesetHash: hash, activation: null, status: "candidate" })

    for (const [rel, expected] of Object.entries(manifest.files)) {
      const source = readFileSync(join(REPO, rel))
      const retained = readFileSync(join(artifact, rel))
      expect(retained.equals(source), rel).toBe(true)
      expect(createHash("sha256").update(retained).digest("hex"), rel).toBe(expected)
    }
  })

  it("contains no duplicate registry hashes", () => {
    const index = JSON.parse(readFileSync(join(ROOT, "index.json"), "utf8")) as {
      artifacts: { rulesetHash: string }[]
    }
    const hashes = index.artifacts.map(a => a.rulesetHash)
    expect(new Set(hashes).size).toBe(hashes.length)
    expect(hashes.every(h => /^[0-9a-f]{64}$/.test(h))).toBe(true)
  })

  it("freezes the pre-policy fallback instead of selecting mutable current source", () => {
    const runtime = readFileSync(join(REPO, "src", "lib", "recordRuntime.ts"), "utf8")
    expect(LEGACY_PROTOCOL_V2_RULESET_HASH).toBe(
      "63f749598c2b074b7987bf1e3a510ee8af1346b5e4f2bca6430f2213c6c01c26",
    )
    expect(existsSync(join(ROOT, LEGACY_PROTOCOL_V2_RULESET_HASH, "manifest.json"))).toBe(true)
    expect(runtime).not.toContain("PROTOCOL_V2_RULESET_HASH")
    expect(runtime).not.toContain(coreHash())
  })
})
