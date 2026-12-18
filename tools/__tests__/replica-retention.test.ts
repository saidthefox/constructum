import { spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"

/**
 * Replica retention (2026-09-28): the one rule both recovery targets prune by. Exercised through
 * bash exactly as replicate-log.sh sources it, against synthetic generation trees.
 */
const ops = join(__dirname, "..", "ops")
const lib = join(ops, "lib", "replica-retention.sh")
const NOW = Date.parse("2026-09-28T12:00:00Z") / 1000
const id = (n: number) => n.toString(16).padStart(64, "0")
const scratch: string[] = []
afterEach(() => { for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true }) })

function tree(generations: { n: number; hoursAgo: number; manifest?: boolean }[], extra: string[] = []) {
  const root = mkdtempSync(join(tmpdir(), "systema-retention-"))
  scratch.push(root)
  for (const g of generations) {
    const dir = join(root, id(g.n))
    mkdirSync(dir)
    if (g.manifest !== false) {
      const takenAt = new Date((NOW - g.hoursAgo * 3600) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z")
      writeFileSync(join(dir, "MANIFEST.json"), JSON.stringify({
        schema: "systema.replica-generation.v1", kingdom: "prod", generation: id(g.n), takenAt,
        head: { seq: 1000 - g.n, hash: "0".repeat(64) },
      }))
    }
  }
  for (const name of extra) mkdirSync(join(root, name))
  return root
}

/** An independent statement of the rule: selected ∪ newest `recent` ∪ newest-of-each-day within `days`. */
function oracle(gens: { n: number; hoursAgo: number }[], selected: string, recent = 48, days = 14, now = NOW) {
  const rows = gens.map(g => ({ id: id(g.n), epoch: now - g.hoursAgo * 3600 })).sort((a, b) => b.epoch - a.epoch || a.id.localeCompare(b.id))
  const keep = new Map<string, string>()
  keep.set(selected, "selected")
  rows.slice(0, recent).forEach(r => { if (!keep.has(r.id)) keep.set(r.id, "recent") })
  const seen = new Set<number>()
  for (const r of rows) {
    if (r.epoch < now - days * 86400) continue
    const day = Math.floor(r.epoch / 86400)
    if (seen.has(day)) continue
    seen.add(day)
    if (!keep.has(r.id)) keep.set(r.id, "daily")
  }
  return { keep, delete: rows.filter(r => !keep.has(r.id)).map(r => r.id) }
}

function plan(root: string, selected: string, recent = 48, days = 14, now = NOW) {
  const result = spawnSync("bash", ["-c", `. '${lib}'; systema_replica_prune_plan "$@"`, "plan", root, selected, String(recent), String(days), String(now)], { encoding: "utf8" })
  expect(result.status, result.stderr).toBe(0)
  const rows = result.stdout.trim().split("\n").filter(Boolean).map(line => line.split(" "))
  const by = (verb: string) => rows.filter(r => r[0] === verb).map(r => r[1])
  return { rows, keep: by("keep"), delete: by("delete"), skip: by("skip"), reasons: Object.fromEntries(rows.filter(r => r[0] !== "delete").map(r => [r[1], r[2]])) }
}

describe("replica retention plan", () => {
  it("keeps the selected, the newest 48, and one per day for 14 days; deletes the rest", () => {
    // 100 generations every 2 hours = 8.3 days; the newest 48 cover 4 days, daily keeps the rest
    const gens = Array.from({ length: 100 }, (_, n) => ({ n, hoursAgo: n * 2 }))
    const root = tree(gens)
    const p = plan(root, id(0))
    const expected = oracle(gens, id(0))
    expect(p.reasons[id(0)]).toBe("selected")
    expect(p.reasons[id(1)]).toBe("recent")
    expect(p.reasons[id(47)]).toBe("recent")
    expect(Object.fromEntries(p.keep.map(k => [k, p.reasons[k]]))).toEqual(Object.fromEntries(expected.keep))
    expect([...p.delete].sort()).toEqual([...expected.delete].sort())
    // the newest 48 cover four days; every older day within the window keeps exactly its newest generation
    const dailies = p.rows.filter(r => r[2] === "daily").map(r => r[1])
    expect(dailies.length).toBeGreaterThanOrEqual(4)
    for (const kept of dailies) {
      const n = parseInt(kept, 16)
      const day = Math.floor((NOW - n * 2 * 3600) / 86400)
      const sameDay = gens.map(g => g.n).filter(m => Math.floor((NOW - m * 2 * 3600) / 86400) === day)
      expect(n).toBe(Math.min(...sameDay)) // smallest n = newest
    }
    expect(p.keep.length + p.delete.length).toBe(100)
  })

  it("never plans to delete the selected generation even when it is old", () => {
    const gens = Array.from({ length: 100 }, (_, n) => ({ n, hoursAgo: n * 2 }))
    const root = tree(gens)
    const p = plan(root, id(90))
    expect(p.reasons[id(90)]).toBe("selected")
    expect(p.delete).not.toContain(id(90))
    expect([...p.delete].sort()).toEqual([...oracle(gens, id(90)).delete].sort())
  })

  it("skips names that are not generations and generations without a readable manifest", () => {
    const root = tree([{ n: 0, hoursAgo: 0 }, { n: 1, hoursAgo: 1 }, { n: 2, hoursAgo: 2, manifest: false }], [".incoming.abc", "junk"])
    writeFileSync(join(root, id(1), "MANIFEST.json"), "not json") // no schema, no takenAt
    const p = plan(root, id(0))
    expect(p.reasons[id(2)]).toBe("no-manifest")
    expect(p.reasons[id(1)]).toBe("unreadable-manifest")
    expect(p.rows.map(r => r[1])).not.toContain(".incoming.abc") // dot-directories are the staging area, swept separately
    expect(p.reasons["junk"]).toBe("not-a-generation")
    expect(p.delete).toHaveLength(0)
  })

  it("prunes nothing when the selected generation is missing, malformed or absent from the tree", () => {
    const root = tree(Array.from({ length: 60 }, (_, n) => ({ n, hoursAgo: n })))
    expect(plan(root, "").delete).toHaveLength(0)
    expect(plan(root, "").skip).toHaveLength(60)
    expect(plan(root, "zz".repeat(32)).delete).toHaveLength(0)
    expect(plan(root, id(5000)).delete).toHaveLength(0)
    expect(plan(root, id(5000)).reasons[id(0)]).toBe("selected-not-found")
  })

  it("refuses a malformed policy and an absent root without touching anything", () => {
    const root = tree([{ n: 0, hoursAgo: 0 }])
    expect(plan(root, id(0), NaN as never).rows[0]).toEqual(["skip", "-", "malformed-policy"])
    const missing = plan(join(root, "absent"), id(0))
    expect(missing.rows[0]).toEqual(["skip", "-", "root-missing"])
  })

  it("is sourced by replication with dials, an off switch, and a receipt fact per kingdom", () => {
    const replication = readFileSync(join(ops, "replicate-log.sh"), "utf8")
    expect(replication).toContain('. "$ROOT/tools/ops/lib/replica-retention.sh"')
    expect(replication).toContain("RETENTION=${SYSTEMA_REPLICA_RETENTION:-on}")
    expect(replication).toContain("RETAIN_RECENT=${SYSTEMA_REPLICA_RETAIN_RECENT:-48}")
    expect(replication).toContain("RETAIN_DAYS=${SYSTEMA_REPLICA_RETAIN_DAYS:-14}")
    expect(replication).toContain('prune_generations "$K" "$generation"')
    expect(replication).toContain("retention:$retention")
    // the Mac runs the same library; deletions there are bounded the same way
    expect(replication).toContain('$(cat "$ROOT/tools/ops/lib/replica-retention.sh")')
    expect(replication).toContain('[ "\\$id" != "\\$sel" ]')
    // the library must stay runnable by macOS /bin/bash 3.2
    const library = readFileSync(lib, "utf8")
    expect(library).not.toMatch(/declare -A|mapfile|\[\[/)
  })

  it("the selector symlink is dereferenced to a generation id the way the Mac side does it", () => {
    const root = mkdtempSync(join(tmpdir(), "systema-retention-link-"))
    scratch.push(root)
    mkdirSync(join(root, ".generations", "prod"), { recursive: true })
    symlinkSync(`.generations/prod/${id(7)}`, join(root, "prod"))
    const result = spawnSync("bash", ["-c", 'sel=$(readlink "$1/prod"); printf %s "${sel##*/}"', "x", root], { encoding: "utf8" })
    expect(result.stdout).toBe(id(7))
  })
})

/**
 * The hub's housekeeping, run as replicate-log.sh runs it: the real prune_generations under the
 * script's own `set -Eeuo pipefail`, with the Mac unreachable. On 2026-09-29 the first run a day
 * after a reboot killed a copy swept that copy's stale staging directory, the sweep's `find` failed,
 * and set -e aborted a run whose generation had already verified on both targets.
 */
describe("hub retention never fails a replication", () => {
  const replication = readFileSync(join(ops, "replicate-log.sh"), "utf8")
  const start = replication.indexOf("prune_generations() {")
  const prune = replication.slice(start, replication.indexOf("\n}\n", start) + 3)

  function prunedScratch(stale: { name: string; hoursAgo: number }[]) {
    const scratchRoot = mkdtempSync(join(tmpdir(), "systema-replica-hub-"))
    scratch.push(scratchRoot)
    const root = join(scratchRoot, ".generations", "prod")
    mkdirSync(join(root, id(0)), { recursive: true })
    writeFileSync(join(root, id(0), "MANIFEST.json"), JSON.stringify({
      schema: "systema.replica-generation.v1", kingdom: "prod", generation: id(0), takenAt: "2026-09-28T12:00:00Z",
    }))
    for (const s of stale) {
      mkdirSync(join(root, s.name))
      writeFileSync(join(root, s.name, "events.jsonl"), "{}\n")
      const at = new Date(Date.now() - s.hoursAgo * 3600_000)
      utimesSync(join(root, s.name), at, at)
    }
    return { scratchRoot, root }
  }

  function run(scratchRoot: string, failingChmod: boolean) {
    const bin = mkdtempSync(join(tmpdir(), "systema-replica-bin-"))
    scratch.push(bin)
    if (failingChmod) writeFileSync(join(bin, "chmod"), "#!/bin/sh\nexit 1\n", { mode: 0o755 })
    const harness = [
      "set -Eeuo pipefail",
      `ROOT='${join(ops, "..", "..")}'`,
      '. "$ROOT/tools/ops/lib/replica-retention.sh"',
      "say() { printf '%s\\n' \"$*\"; }",
      `RETENTION=on RETAIN_RECENT=48 RETAIN_DAYS=14 SCRATCH='${scratchRoot}' RETENTION_FACTS='{}'`,
      "MINI=mini MINI_DIR=/nonexistent SSH=(false)",
      prune,
      `prune_generations prod ${id(0)}`,
      "printf 'FACTS %s\\n' \"$RETENTION_FACTS\"",
    ].join("\n")
    return spawnSync("bash", ["-c", harness], { encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } })
  }

  it("sweeps staging directories older than a day and leaves younger ones", () => {
    const { scratchRoot, root } = prunedScratch([{ name: ".incoming.killed", hoursAgo: 25 }, { name: ".incoming.live", hoursAgo: 1 }])
    const result = run(scratchRoot, false)
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain("prod retention (hub): kept 1, deleted 0, skipped 0 (newest 48 + one per day for 14 days + selected)\n")
    expect(existsSync(join(root, ".incoming.killed"))).toBe(false)
    expect(existsSync(join(root, ".incoming.live"))).toBe(true)
    const facts = JSON.parse(result.stdout.split("FACTS ")[1])
    expect(facts.prod.hub).toEqual({ kept: 1, deleted: 0, skipped: 0 })
  })

  it("records a failed sweep in the receipt instead of aborting the run", () => {
    const { scratchRoot } = prunedScratch([{ name: ".incoming.killed", hoursAgo: 25 }])
    const result = run(scratchRoot, true)
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain("prod retention (hub): kept 1, deleted 0, skipped 0 (newest 48 + one per day for 14 days + selected) — stale staging directories could not all be removed\n")
    const facts = JSON.parse(result.stdout.split("FACTS ")[1])
    expect(facts.prod.hub.error).toBe("stale staging directories could not all be removed")
    expect(facts.prod.mac.error).toBe("remote prune did not complete")
  })
})
