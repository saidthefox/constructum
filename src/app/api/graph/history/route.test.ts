import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const harness = vi.hoisted(() => ({
  index: vi.fn(),
  primed: vi.fn(),
  archive: vi.fn(),
  schedule: vi.fn(),
}))
vi.mock("@/lib/graphHistoryIndex", () => ({
  historyIndex: () => harness.index(),
  graphHistoryPrimed: () => harness.primed(),
  ensureArchiveCuts: () => harness.archive(),
  scheduleDailySelfCheck: (run: unknown) => harness.schedule(run),
  runDailySelfCheck: vi.fn(),
}))
vi.mock("@/lib/judgmentSelfCheck", () => ({ createJudgmentSelfCheck: vi.fn() }))

import { GET, warmGraphHistoryIndex } from "./route"

const cutTs = "2026-08-20T00:00:00.000Z"
const index = () => ({
  headSeq: 100,
  headTs: cutTs,
  entries: [{ id: "e1", canonicalName: "signal", createdAt: new Date("2026-08-01T00:00:00Z"), referent: "THING" }],
  definitions: [],
  edges: [],
  entryBit: new Map([["e1", 0]]),
  definitionBit: new Map(),
  edgeBit: new Map(),
  cuts: [
    { seq: -1, ts: "2026-07-01T00:00:00.000Z", accepted: Buffer.from([0]), era: "founding", certainty: "reconstructed" },
    { seq: 100, ts: cutTs, accepted: Buffer.from([1]), provisional: Buffer.from([0]), era: "record", certainty: "canonical" },
  ],
  archiveSeam: { block: 3, hash: "b".repeat(64), ts: "2026-08-01T00:00:00.000Z" },
  archiveAvailable: true,
})

beforeEach(() => {
  harness.index.mockReset().mockResolvedValue(index())
  harness.primed.mockReset().mockReturnValue(true)
  harness.archive.mockReset().mockResolvedValue(null)
  harness.schedule.mockReset()
})
afterEach(() => vi.unstubAllEnvs())

describe("graph history route", () => {
  it("warms from the seeded index and arms the daily self-check", async () => {
    const warm = await warmGraphHistoryIndex()
    expect(warm).toMatchObject({ warmed: true, headSeq: 100, seeded: true })
    expect(harness.archive).toHaveBeenCalledOnce()
    expect(harness.schedule).toHaveBeenCalledOnce()
  })

  it("serves metadata and a rendered cut from the index without any replay of its own", async () => {
    const meta = await (await GET(new Request("http://x/api/graph/history"))).json()
    expect(meta).toMatchObject({ historyHead: { seq: 100 }, eras: { founding: { firstCut: 0 }, record: { firstCut: 1, lastCut: 1 } } })
    const cut = await (await GET(new Request("http://x/api/graph/history?cut=1"))).json()
    expect(cut.nodes.map((node: { id: string }) => node.id)).toEqual(["e1"])
    expect(cut.historical).toMatchObject({ cut: 1, cuts: 2, seq: 100, era: "record" })
    const bad = await GET(new Request("http://x/api/graph/history?cut=9"))
    expect(bad.status).toBe(400)
  })

  it("reports rather than fails when nothing can prime the index", async () => {
    harness.primed.mockReturnValue(false)
    harness.index.mockRejectedValueOnce(new Error("no canonical record to build the history from"))
    const warm = await warmGraphHistoryIndex()
    expect(warm).toMatchObject({ warmed: false, seeded: false })
    expect(warm.reason).toContain("no canonical record")
    vi.stubEnv("SYSTEMA_WARM_GRAPH_HISTORY", "0")
    expect((await warmGraphHistoryIndex()).reason).toContain("SYSTEMA_WARM_GRAPH_HISTORY=0")
  })
})
