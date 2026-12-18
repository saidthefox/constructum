import http from "node:http"
import type { AddressInfo } from "node:net"
import { afterEach, describe, expect, it, vi } from "vitest"
import { createFreezeWatch, pathOnly, startEventLoopWatch, type FreezeReport } from "./eventLoopWatch"

describe("event-loop freeze watch", () => {
  afterEach(() => vi.restoreAllMocks())

  it("keeps a request's path but never its query or fragment", () => {
    expect(pathOnly("/api/act/abc?key=secret#x")).toBe("/api/act/abc")
    expect(pathOnly("/api/health")).toBe("/api/health")
    expect(pathOnly(undefined)).toBe("/")
    expect(pathOnly("?only=query")).toBe("/")
  })

  it("reports nothing for an on-time tick and the blocked time for a late one", () => {
    let clock = 0
    const reports: FreezeReport[] = []
    const watch = createFreezeWatch({
      now: () => clock, wallClock: () => new Date("2026-10-01T20:10:16Z"), tickMs: 250, freezeMs: 1000,
      memory: () => ({ rss: 900 * 1048576, heapUsed: 300 * 1048576 }), report: r => reports.push(r),
    })
    const doneOld = watch.track("GET", "/api/graph")
    clock = 250
    expect(watch.tick()).toBeNull()
    clock = 300
    watch.track("POST", "/api/judge")
    clock = 250 + 250 + 5900 // the next tick arrives 5.9 s late
    const r = watch.tick()
    expect(r).toEqual({
      ms: 5900, endedAt: "2026-10-01T20:10:16.000Z",
      inflight: [{ method: "GET", path: "/api/graph", ageMs: 6400 }, { method: "POST", path: "/api/judge", ageMs: 6100 }],
      more: 0, rssMb: 900, heapUsedMb: 300,
    })
    expect(reports).toHaveLength(1)
    doneOld(); doneOld() // closing twice is harmless
    expect([...watch.inflight.values()].map(o => o.path)).toEqual(["/api/judge"])
  })

  it("lists at most twenty open requests, oldest first, and counts the rest", () => {
    let clock = 0
    const watch = createFreezeWatch({ now: () => clock, report: () => undefined })
    for (let i = 0; i < 25; i++) { clock = i; watch.track("GET", `/r/${i}`) }
    clock = 25 + 250 + 2000
    const r = watch.tick()!
    expect(r.inflight).toHaveLength(20)
    expect(r.inflight[0].path).toBe("/r/0")
    expect(r.more).toBe(5)
  })

  it("names the request whose handler blocked the loop, and starts only once per process", async () => {
    const reports: FreezeReport[] = []
    const first = startEventLoopWatch({ tickMs: 20, freezeMs: 200, gcLogMs: 60_000, report: r => reports.push(r) })
    try {
      expect(first.started).toBe(true)
      expect(startEventLoopWatch().started).toBe(false) // a second route bundle reuses the running watch
      const server = http.createServer((req, res) => {
        if (req.url?.startsWith("/busy")) {
          const until = Date.now() + 400
          while (Date.now() < until) { /* the stall */ }
          setTimeout(() => res.end("ok"), 100) // still open when the late tick reports
        } else res.end("ok")
      })
      await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
      const { port } = server.address() as AddressInfo
      try {
        const response = await fetch(`http://127.0.0.1:${port}/busy?token=hidden`, { headers: { connection: "close" } })
        expect(await response.text()).toBe("ok")
      } finally {
        await new Promise(resolve => server.close(resolve))
      }
      const freeze = reports.find(r => r.inflight.some(o => o.path === "/busy"))
      expect(freeze, JSON.stringify(reports)).toBeDefined()
      expect(freeze!.ms).toBeGreaterThanOrEqual(200)
      expect(JSON.stringify(reports)).not.toContain("hidden")
    } finally {
      first.stop()
    }
    expect(startEventLoopWatch({ report: () => undefined }).started).toBe(true) // stop really cleared it
    startEventLoopWatch().stop()
  })
})
