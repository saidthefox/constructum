import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { PRISMA_MODEL_REPLAY_COVERAGE, REPLAY_COMPARISON_SPECS } from "../compare"

describe("replay proof schema coverage", () => {
  it("classifies every Prisma model and assigns comparators to every record-owned class", () => {
    const schema = readFileSync(join(process.cwd(), "prisma/schema.prisma"), "utf8")
    const models = [...schema.matchAll(/^model\s+(\w+)\s*\{/gm)].map(match => match[1]).sort()
    expect(Object.keys(PRISMA_MODEL_REPLAY_COVERAGE).sort()).toEqual(models)

    for (const [model, coverage] of Object.entries(PRISMA_MODEL_REPLAY_COVERAGE)) {
      expect(coverage.reason, `${model} needs an evidence-backed classification`).not.toHaveLength(0)
      if (coverage.class === "operational") {
        expect(coverage.comparisons, `${model} is operational and must not imply canonical parity`).toEqual([])
      } else {
        expect(coverage.comparisons.length, `${model} has record or retained-baseline state but no comparator`).toBeGreaterThan(0)
      }
    }
  })

  it("binds every declared comparison to a non-empty executable field contract", () => {
    const declared = Object.values(PRISMA_MODEL_REPLAY_COVERAGE).flatMap(coverage => coverage.comparisons).sort()
    expect(Object.keys(REPLAY_COMPARISON_SPECS).sort()).toEqual(declared)
    for (const [comparison, spec] of Object.entries(REPLAY_COMPARISON_SPECS)) {
      expect(spec.naturalKey.length, `${comparison} needs a collision-safe row identity`).toBeGreaterThan(0)
      expect(spec.compared.length, `${comparison} must compare values, not merely count rows`).toBeGreaterThan(0)
      expect(spec.scope, `${comparison} must disclose its filter/scope`).not.toHaveLength(0)
    }
  })
})
