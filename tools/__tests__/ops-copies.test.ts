import { describe, it, expect } from "vitest"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"

/**
 * `tools/ops/` is the reviewed release source. Production must execute only a sealed copy selected
 * by `/usr/local/libexec/systema-release-exec`; the host's legacy scripts directory is a mutable installation and
 * deliberately is not treated as a test oracle. Deployment rehearsal separately compares the
 * installed release id and unit definitions after an approved activation.
 */
const OPS = join(__dirname, "..", "ops")

describe("tools/ops — the versioned operator scripts", () => {
  it("routes services through the selected immutable release instead of legacy mutable copies", () => {
    const bypasses: string[] = []
    const units = join(OPS, "systemd")
    for (const name of readdirSync(units)) {
      if (!name.endsWith(".service")) continue
      const body = readFileSync(join(units, name), "utf8")
      if (body.includes("/srv/")) bypasses.push(name)
    }
    expect(bypasses).toEqual([])
  })

  it("carry no real LAN address — this repository is headed for publication", () => {
    const leaked: string[] = []
    for (const name of readdirSync(OPS)) {
      const p = join(OPS, name)
      try {
        const body = readFileSync(p, "utf8")
        if (/\b(?:192\.168|10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/.test(body)) leaked.push(name)
      } catch { /* a directory under ops/ — skip */ }
    }
    expect(leaked).toEqual([])
  })

  it("preserve the protocol-v2 recovery journal in operational copies", () => {
    const backup = readFileSync(join(OPS, "backup-systema.sh"), "utf8")
    const replicate = readFileSync(join(OPS, "replicate-log.sh"), "utf8")
    const drill = readFileSync(join(OPS, "restore-drill-systema.sh"), "utf8")
    expect(backup).toContain("v2-decisions.jsonl")
    expect(backup).toContain("v2-recovery-checkpoint.json")
    expect(replicate).toContain("v2-decisions.jsonl v1-handoff-checkpoint.json v2-recovery-checkpoint.json")
    expect(replicate).toContain("v2DecisionsSha256")
    expect(replicate).toContain("systema.replica-generation.v1")
    expect(drill).toContain("manifested immutable generation")
    expect(drill).toContain("systema.record-backup.v1")
  })
})
