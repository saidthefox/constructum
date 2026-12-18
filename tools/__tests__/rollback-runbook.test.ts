import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const runbook = readFileSync(join(__dirname, "..", "..", "docs", "runbooks", "ROLLBACK-RUNBOOK.md"), "utf8")

describe("incident recovery guidance", () => {
  it("never presents an uncheckpointed canonical tail as safe to erase", () => {
    expect(runbook).toContain("There is no “invisible” truncation boundary")
    expect(runbook).toMatch(/lack of a checkpoint never makes erasure\s+honest/)
    expect(runbook).not.toContain("Nobody can tell")
    expect(runbook).not.toContain("nothing is owed")
    expect(runbook).not.toMatch(/rollback (?:to a seq )?ABOVE/i)
  })

  it("uses immutable recovery evidence rather than mutable legacy commands", () => {
    expect(runbook).toContain("pre-migration recovery pointer on the original host is host inventory, not a portable selector")
    expect(runbook).toContain("selected immutable release")
    expect(runbook).toContain("exact projection parity")
    expect(runbook).toContain("`v2-decisions.jsonl` is not a cache")
    expect(runbook).not.toContain("/srv/scripts")
    expect(runbook).not.toContain("docker start")
    expect(runbook).not.toContain("tar -xzf")
  })
})
