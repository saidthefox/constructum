import { describe, expect, it } from "vitest"
import { spawnSync } from "node:child_process"
import { join } from "node:path"
import { requiredStackDirectory, requiredStackFile } from "./paths"

/**
 * One fold must answer every pin it passes exactly as a fold bounded at that pin would.
 *
 * verify-pins re-derived each pin in its own process, so a night cost one complete replay per pin
 * and grew on both axes: 41 minutes on 2026-09-19, 51 on 2026-09-22, when it passed its budget and
 * the check died having proved nothing. Batching is only safe if the digests are identical, so this
 * proves it against the real production record rather than a fixture.
 */
const RECORD = requiredStackDirectory("SYSTEMA_PROD_RECORD_ROOT")
requiredStackFile(RECORD, "events.jsonl", "production canonical record")
const ROOT = join(__dirname, "..", "..")
const TOOL = join(ROOT, "tools", "checkpoint-digest.ts")
const TSX = join(ROOT, "node_modules", ".bin", "tsx")
const SEQS = [500, 791, 1016]

function digests(args: string[]): string {
  const run = spawnSync(TSX, [TOOL, RECORD, ...args], { encoding: "utf8", cwd: ROOT, timeout: 900_000 })
  expect(run.status, run.stderr?.slice(0, 400)).toBe(0)
  return run.stdout
}

describe("checkpoint digests re-derived in one fold", () => {
  it("gives each pin exactly the digest its own bounded fold gives", () => {
    const batch = JSON.parse(digests(["--at-seqs", SEQS.join(",")]))
    expect(batch.missing, "every requested sequence must be answered or named").toEqual([])

    for (const seq of SEQS) {
      const alone = JSON.parse(digests(["--at-seq", String(seq)]))
      expect(batch.pins[String(seq)].digest, `pin ${seq}`).toBe(alone.digest)
      expect(batch.pins[String(seq)].stateHash, `pin ${seq} state`).toBe(alone.stateHash)
      expect(batch.pins[String(seq)].logHash, `pin ${seq} log`).toBe(alone.logHash)
      expect(batch.pins[String(seq)].seq).toBe(alone.seq)
    }
  }, 1_800_000)

  it("refuses a cut the record does not reach instead of reporting fewer pins", () => {
    const run = spawnSync(TSX, [TOOL, RECORD, "--at-seqs", `${SEQS[0]},999999999`],
      { encoding: "utf8", cwd: ROOT, timeout: 900_000 })
    expect(run.status).not.toBe(0)
    expect(run.stderr).toContain("unavailable")
  }, 1_800_000)
})
