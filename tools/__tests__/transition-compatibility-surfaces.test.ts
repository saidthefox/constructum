import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const ROOT = join(__dirname, "..", "..")
const read = (path: string): string => readFileSync(join(ROOT, path), "utf8")

function productionTypescript(relativeDir: string): string[] {
  const found: string[] = []
  for (const entry of readdirSync(join(ROOT, relativeDir), { withFileTypes: true })) {
    const relative = join(relativeDir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name !== "__tests__" && relative !== join("src", "core")) {
        found.push(...productionTypescript(relative))
      }
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      found.push(relative)
    }
  }
  return found.sort()
}

function callSites(symbol: string): Array<{ path: string; count: number }> {
  const pattern = new RegExp(`\\b${symbol}\\(`, "g")
  return [...productionTypescript("src"), ...productionTypescript("tools")]
    .filter(path => path !== join("src", "verifier", "ruleset-resolver.ts"))
    .map(path => ({ path, count: read(path).match(pattern)?.length ?? 0 }))
    .filter(site => site.count > 0)
}

describe("historical transition compatibility disclosure", () => {
  it("has no runtime configuration path", () => {
    const source = read("src/verifier/transition-compatibility.ts")
    expect(source).not.toContain("process.env")
    expect(source).not.toContain("process.argv")
    expect(source).not.toContain("config.")
    expect(source).toContain("329329dd125b8874f474daa73edbf08b2b4e7650df5c07ae170c04c991f65f36")
    expect(source).toContain("034fa236edc619b62c0f674914eb3e73b9f031e50c673daa405f2e7fb125d6b9")
    expect(source).toContain("d1be186196dd840f178b6a14147fb3c8a2404486781d6234f8e748ce90897eef")
  })

  it("is named by every verifier-derived public or operational evidence surface", () => {
    for (const path of [
      "src/projector/projector.ts",
      "src/projector/replay-cli.ts",
      "src/record/writer-v2.ts",
      "tools/systema-verify.ts",
      "tools/forge-v3-witness.ts",
      "tools/checkpoint-digest.ts",
      "tools/mirror.ts",
      "tools/verify-coin-provenance.ts",
      "tools/audit-vote-revisions.ts",
      "tools/repair-vote-revisions.ts",
      "tools/export-research-snapshot.ts",
    ]) {
      expect(read(path), path).toContain("transitionCompatibilities")
    }
  })

  it("wraps both default and injected replay/writer resolvers at the only consumer boundaries", () => {
    const mixed = read("src/verifier/mixed-record.ts")
    const writer = read("src/record/writer-v2.ts")
    const shadowEmit = read("src/lib/recordRuntime.ts")
    expect(mixed).toContain("withTransitionCompatibility(\n    baseResolver,\n    bounded,")
    expect(writer).toContain(
      "withExecutionTransitionCompatibility(cfg.resolveRuleset, this.record)",
    )
    expect(shadowEmit).toContain(
      "resolveRuleset: createRetainedExecutionResolver(rulesetRoot)",
    )
    expect(shadowEmit).toContain("resolveV1Execution: createRetainedV1CompatibilityResolver(")
    expect(read("src/projector/coin-assay.ts")).toContain(
      "withExecutionTransitionCompatibility(\n    createRetainedExecutionResolver(rulesetRoot),\n    events,",
    )

    expect(callSites("createRetainedRulesetResolver")).toEqual([
      { path: join("src", "verifier", "mixed-record.ts"), count: 2 },
      // The candidate gate builds retained resolvers only to inject them into replayMixedRecord,
      // which wraps injected resolvers with the same transition compatibility as its default.
      { path: join("tools", "candidate-fold-equivalence.ts"), count: 1 },
    ])
    const gate = read("tools/candidate-fold-equivalence.ts")
    expect(gate.match(/\breplayMixedRecord\(/g)).toHaveLength(1)
    expect(gate).toContain("resolveRuleset,")
    expect(gate).not.toMatch(/verifyMixedConstitutionalLog|applyRetainedFactV2|evolveFactV2\(|verifyDecisionV2\(/)
    expect(callSites("createRetainedExecutionResolver")).toEqual([
      { path: join("src", "lib", "recordRuntime.ts"), count: 1 },
      { path: join("src", "projector", "coin-assay.ts"), count: 1 },
    ])
    expect(callSites("createRetainedDecisionResolver")).toEqual([])
    expect(callSites("verifyMixedConstitutionalLog")).toEqual([
      { path: join("src", "verifier", "mixed-record.ts"), count: 1 },
    ])
    expect(callSites("applyRetainedFactV2")).toEqual([
      { path: join("src", "record", "writer-v2.ts"), count: 2 },
      { path: join("src", "verifier", "mixed-record.ts"), count: 1 },
    ])

    const directConsumers = [
      ...mixed.matchAll(/verifyMixedConstitutionalLog\(/g),
      ...writer.matchAll(/applyRetainedFactV2\(/g),
    ]
    expect(directConsumers).toHaveLength(3)
  })

  it("is disclosed with its exact scope in operator and generated-verifier documentation", () => {
    for (const path of ["README.md", "TRUST-MODEL.md", "rulesets/README.md", "tools/build-verify-pkg.ts"]) {
      const source = read(path)
      expect(source, path).toContain("133187")
      expect(source, path).toContain("294fc9")
      expect(source, path).toMatch(/not (?:a )?(?:configurable|prospective)|neither configurable/)
    }
  })
})
