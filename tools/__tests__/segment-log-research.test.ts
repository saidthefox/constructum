import { createHash } from "node:crypto"
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { spawnSync } from "node:child_process"
import { afterEach, describe, expect, it } from "vitest"
import { makeWorld } from "../../src/core/__tests__/harness"
import { buildResearchSnapshot, serializeResearchSnapshot } from "../../src/research/snapshot"

const dirs: string[] = []
const fresh = () => {
  const dir = mkdtempSync(join(tmpdir(), "systema-segment-research-"))
  dirs.push(dir)
  return dir
}
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex")

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe("segmented research publication", () => {
  it("binds the snapshot bytes to the exact record head and refuses drift", () => {
    const root = fresh()
    const log = join(root, "log")
    const out = join(root, "out")
    mkdirSync(log)
    const world = makeWorld({ A7_ACTIVE: false })
    world.spawnAgent()
    writeFileSync(join(log, "events.jsonl"), world.sim.events.map(event => JSON.stringify(event)).join("\n") + "\n")
    const snapshot = buildResearchSnapshot(world.sim.events, world.sim.state, { realm: "test" })
    const research = join(root, "research-export.json")
    writeFileSync(research, serializeResearchSnapshot(snapshot))

    const cli = join(process.cwd(), "node_modules", "tsx", "dist", "cli.mjs")
    const tool = join(process.cwd(), "tools", "segment-log.ts")
    const result = spawnSync(process.execPath, [cli, tool, log, out, "--research", research], { encoding: "utf8" })
    expect(result.status, result.stderr).toBe(0)
    const manifest = JSON.parse(readFileSync(join(out, "manifest.json"), "utf8"))
    const published = readFileSync(join(out, "research-v2.json"))
    expect(manifest.research).toMatchObject({
      file: "research-v2.json", schema: "systema.research-snapshot.v2",
      headSeq: world.sim.state.seq, stateHash: snapshot.source.foldedState.stateHash,
      bytes: published.length, sha256: hash(published),
    })

    const drifted = { ...snapshot, source: { ...snapshot.source, record: {
      ...snapshot.source.record, head: { ...snapshot.source.record.head, seq: snapshot.source.record.head.seq + 1 },
    } } }
    writeFileSync(research, serializeResearchSnapshot(drifted))
    const refused = spawnSync(process.execPath, [cli, tool, log, join(root, "drifted"), "--research", research], { encoding: "utf8" })
    expect(refused.status).toBe(2)
    expect(refused.stderr).toContain("different record head")

    // an export frozen under the first schema still publishes, under the first schema's name
    writeFileSync(research, serializeResearchSnapshot({ ...snapshot, schema: "systema.research-snapshot.v1" } as never))
    const first = spawnSync(process.execPath, [cli, tool, log, join(root, "first"), "--research", research], { encoding: "utf8" })
    expect(first.status, first.stderr).toBe(0)
    expect(JSON.parse(readFileSync(join(root, "first", "manifest.json"), "utf8")).research).toMatchObject({
      file: "research-v1.json", schema: "systema.research-snapshot.v1",
    })
    // and a schema nobody published is refused
    writeFileSync(research, serializeResearchSnapshot({ ...snapshot, schema: "systema.research-snapshot.v3" } as never))
    const unknown = spawnSync(process.execPath, [cli, tool, log, join(root, "unknown"), "--research", research], { encoding: "utf8" })
    expect(unknown.status).toBe(2)
    expect(unknown.stderr).toContain("not a supported schema")
  })
})
