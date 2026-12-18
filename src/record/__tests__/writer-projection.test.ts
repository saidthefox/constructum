import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { ShadowWriter } from "../writer"

const keys = { court: "court", governance: "governance", sequencer: "sequencer" }

describe("writer projection pipeline", () => {
  it("does not fold a later event while the prior event is still projecting", async () => {
    const dir = mkdtempSync(join(tmpdir(), "systema-writer-projection-"))
    const trace: string[] = []
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const writer = new ShadowWriter({
      dir, genesis: { keys },
      projectAccepted: async event => {
        trace.push(`start:${event.seq}`)
        if (event.seq === 1) await gate
        trace.push(`end:${event.seq}`)
      },
    })

    const first = writer.tick()
    const second = writer.tick()
    let idle = false
    const drained = writer.whenIdle().then(() => { idle = true })
    await new Promise(resolve => setTimeout(resolve, 10))
    expect(trace).toEqual(["start:1"])
    expect(writer.state.seq).toBe(1)
    expect(idle).toBe(false)

    release()
    await Promise.all([first, second, drained])
    expect(idle).toBe(true)
    expect(trace).toEqual(["start:1", "end:1", "start:2", "end:2"])
    expect(writer.state.seq).toBe(2)
  })

  it("keeps the accepted event durable, records the gap, and halts on projection failure", async () => {
    const dir = mkdtempSync(join(tmpdir(), "systema-writer-projection-fail-"))
    const writer = new ShadowWriter({
      dir, genesis: { keys },
      projectAccepted: async () => { throw new Error("database unavailable") },
    })

    const failed = await writer.tick()
    expect(failed.accepted).toBe(true)
    expect(failed.projectionError).toBe("database unavailable")
    expect(writer.events).toHaveLength(2)
    expect(writer.halted).toContain("projection failed at seq 1")
    expect(readFileSync(join(dir, "projection-gaps.jsonl"), "utf8")).toContain('"seq":1')

    const refused = await writer.tick()
    expect(refused.accepted).toBe(false)
    expect(refused.reason).toContain("writer halted")
    expect(writer.events).toHaveLength(2)
  })
})
