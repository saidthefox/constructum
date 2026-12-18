import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { NextRequest } from "next/server"
import { afterAll, describe, expect, it, vi } from "vitest"

// The running writer holds the whole record; the file on disk here holds only its last two events,
// standing in for the 512 KB tail. A read must list from the record, and say so.
const event = (seq: number, kind: string, actor: string, payload: Record<string, unknown> = {}) =>
  ({ seq, kind, ts: `2026-11-10T00:${String(seq).padStart(2, "0")}:00Z`, actor, hash: `h${seq}`, payload })
const record = [
  event(0, "GENESIS", "system:sequencer"),
  event(1, "VOTE_COMMIT", "fp-hermes", { targetType: "EDGE", targetId: "g1" }),
  event(2, "COURT_RULING", "fp-court", { targetType: "ENTRY", targetId: "e1" }),
  event(3, "ACT_FILED", "fp-seth", { actKind: "ENTRY", name: "x" }),
  event(4, "VOTE_COMMIT", "fp-mira", { targetType: "EDGE", targetId: "g1" }),
  event(5, "TICK", "system:sequencer"),
  event(6, "ACT_FILED", "fp-seth", { actKind: "EDGE" }),
  event(7, "TICK", "system:sequencer"),
]
let held: typeof record | null = record

vi.mock("@/lib/prisma", () => ({
  prisma: {
    chainKey: { findMany: async () => [
      { fingerprint: "fp-hermes", ownerId: "a1", ownerType: "agent" },
      { fingerprint: "fp-other", ownerId: "a2", ownerType: "agent" },
    ] },
    agent: { findMany: async () => [{ id: "a1", label: "Hermes" }, { id: "a2", label: "Hermes" }] },
    user: { findMany: async () => [] },
  },
}))
vi.mock("@/lib/recordRuntime", () => ({
  commandEvents: () => {
    if (held === null) throw new Error("shadow writer lease is not held")
    return held
  },
}))

const dir = mkdtempSync(join(tmpdir(), "api-log-record-"))
writeFileSync(join(dir, "events.jsonl"), record.slice(-2).map(e => JSON.stringify(e)).join("\n") + "\n")
process.env.SHADOW_LOG_DIR = dir
const { GET } = await import("./route")
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const read = async (query: string) => (await GET(new NextRequest(`http://systema.test/api/log${query}`))).json()

describe("GET /api/log reach", () => {
  it("lists one actor's events from the whole record, past the file's tail", async () => {
    const body = await read("?fp=fp-hermes&limit=200")
    expect(body.events.map((e: { seq: number }) => e.seq)).toEqual([1])
    expect(body.reach).toEqual({ source: "record", fromSeq: 0, fromTs: "2026-11-10T00:00:00Z" })
    expect(body).toMatchObject({ head: 7, headHash: "h7" })
  })

  it("finds a rare kind that the tail no longer holds", async () => {
    const body = await read("?kinds=COURT_RULING&limit=200")
    expect(body.events.map((e: { seq: number }) => e.seq)).toEqual([2])
  })

  it("matches a fingerprint exactly, where a label may name two actors", async () => {
    expect((await read("?actor=hermes")).events.map((e: { seq: number }) => e.seq)).toEqual([1])
    expect((await read("?fp=fp-other")).count).toBe(0)
    expect((await read("?fp=fp-seth&since=2026-11-10T00:04:00Z")).events.map((e: { seq: number }) => e.seq)).toEqual([6])
  })

  it("falls back to the file's tail, and says so, when no writer holds the record", async () => {
    held = null
    try {
      const body = await read("?fp=fp-hermes&limit=200")
      expect(body.count).toBe(0)
      expect(body.reach).toEqual({ source: "tail", fromSeq: 6, fromTs: "2026-11-10T00:06:00Z" })
      expect(body).toMatchObject({ head: 7, headHash: "h7" })
    } finally {
      held = record
    }
  })
})
