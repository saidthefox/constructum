import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { NextRequest } from "next/server"
import { afterAll, describe, expect, it, vi } from "vitest"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    chainKey: { findMany: async () => [] },
    agent: { findMany: async () => [] },
    user: { findMany: async () => [] },
  },
}))

const dir = mkdtempSync(join(tmpdir(), "api-log-"))
const line = (seq: number, kind: string) => JSON.stringify({ seq, kind, ts: `2026-10-05T00:0${seq}:00Z`, actor: "a", hash: `h${seq}`, payload: {} })
writeFileSync(join(dir, "events.jsonl"), [line(0, "ACT_FILED"), line(1, "VOTE_CAST"), line(2, "TICK"), ""].join("\n"))
process.env.SHADOW_LOG_DIR = dir
const { GET } = await import("./route")
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const read = async (query: string) => (await GET(new NextRequest(`http://systema.test/api/log${query}`))).json()

describe("GET /api/log head", () => {
  it("names one event: the record's last line, even when TICKs are hidden", async () => {
    const body = await read("?limit=5")
    expect(body).toMatchObject({ head: 2, headHash: "h2", newestListed: 1, count: 2 })
    expect(body.events.map((e: { seq: number }) => e.seq)).toEqual([1, 0])
  })

  it("keeps the same head when TICKs are listed or the listing is filtered", async () => {
    expect(await read("?limit=5&ticks=1")).toMatchObject({ head: 2, headHash: "h2", newestListed: 2 })
    expect(await read("?limit=1&ticks=1")).toMatchObject({ head: 2, headHash: "h2", newestListed: 2, count: 1 })
  })
})

// 2026-12-14 security pass, A2: the filter is tested once per event over the whole record on the one
// thread; an uncapped list of names that match nothing cost events x names string compares per request.
describe("GET /api/log kinds", () => {
  it("still filters by the kinds named", async () => {
    const body = await read("?limit=5&ticks=1&kinds=VOTE_CAST,TICK")
    expect(body.events.map((e: { kind: string }) => e.kind)).toEqual(["TICK", "VOTE_CAST"])
  })

  it("refuses a list longer than the record has kinds instead of scanning with it", async () => {
    const many = Array.from({ length: 65 }, (_, i) => `K${i}`).join(",")
    const response = await GET(new NextRequest(`http://systema.test/api/log?ticks=1&kinds=${many}`))
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: expect.stringContaining("at most 64") })
    const allowed = Array.from({ length: 64 }, (_, i) => `K${i}`).join(",")
    expect((await GET(new NextRequest(`http://systema.test/api/log?ticks=1&kinds=${allowed}`))).status).toBe(200)
  })
})
