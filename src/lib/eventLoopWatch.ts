/**
 * Event-loop freeze log (2026-10-01). The app is one Node process: while its event loop is blocked,
 * every request waits, and clients that reuse pooled keep-alive sockets get them reset (fixed on
 * the client side in systema-mcp caef920 and systema-window 72f8cea). An outside probe can see
 * THAT the app froze, never WHY. This logs one line for every freeze of at least FREEZE_MS, naming
 * the requests that were in flight and the process's memory, and one line for every garbage
 * collection pause of at least GC_LOG_MS, so a freeze can be attributed from the container log.
 *
 * It only observes. Requests are seen through Node's `http.server.request.start` diagnostics
 * channel; nothing is wrapped or patched, and no request or response is touched.
 */
import { subscribe, unsubscribe } from "node:diagnostics_channel"
import type { IncomingMessage, ServerResponse } from "node:http"
import { PerformanceObserver, performance } from "node:perf_hooks"

const REQUEST_START = "http.server.request.start"
const TICK_MS = 250
const FREEZE_MS = 1000
const GC_LOG_MS = 500
const MAX_LISTED = 20

export interface FreezeReport {
  /** How long the loop was blocked beyond its tick, in ms. */
  ms: number
  endedAt: string
  /** Requests open when the freeze was noticed; ageMs >= ms means it began before the freeze. */
  inflight: { method: string; path: string; ageMs: number }[]
  /** Requests open beyond the first MAX_LISTED, oldest first, which are counted but not listed. */
  more: number
  rssMb: number
  heapUsedMb: number
}

interface WatchOptions {
  now?: () => number
  wallClock?: () => Date
  tickMs?: number
  freezeMs?: number
  memory?: () => { rss: number; heapUsed: number }
  report?: (report: FreezeReport) => void
}

/** The path of a request target, without its query: identifiers stay, query values do not. */
export function pathOnly(url: string | undefined): string {
  const raw = String(url ?? "")
  const cut = raw.search(/[?#]/)
  return (cut === -1 ? raw : raw.slice(0, cut)).slice(0, 200) || "/"
}

/** The clock-and-ledger core, separate from timers and channels so it can be driven in tests. */
export function createFreezeWatch(options: WatchOptions = {}) {
  const now = options.now ?? (() => performance.now())
  const wallClock = options.wallClock ?? (() => new Date())
  const tickMs = options.tickMs ?? TICK_MS
  const freezeMs = options.freezeMs ?? FREEZE_MS
  const memory = options.memory ?? (() => process.memoryUsage())
  const report = options.report ?? (r => console.warn("event-loop freeze", JSON.stringify(r)))
  const inflight = new Map<number, { method: string; path: string; startedAt: number }>()
  let nextId = 0
  let last = now()

  return {
    inflight,
    /** Record a request as open; the returned function closes it (idempotent). */
    track(method: string, path: string): () => void {
      const id = nextId++
      inflight.set(id, { method, path, startedAt: now() })
      return () => { inflight.delete(id) }
    },
    /** Call every tickMs. Returns the report when this tick arrived at least freezeMs late. */
    tick(): FreezeReport | null {
      const at = now()
      const late = at - last - tickMs
      last = at
      if (late < freezeMs) return null
      const open = [...inflight.values()].sort((a, b) => a.startedAt - b.startedAt)
      const mem = memory()
      const r: FreezeReport = {
        ms: Math.round(late),
        endedAt: wallClock().toISOString(),
        inflight: open.slice(0, MAX_LISTED).map(o => ({ method: o.method, path: o.path, ageMs: Math.round(at - o.startedAt) })),
        more: Math.max(0, open.length - MAX_LISTED),
        rssMb: Math.round(mem.rss / 1048576),
        heapUsedMb: Math.round(mem.heapUsed / 1048576),
      }
      report(r)
      return r
    },
  }
}

type Watch = ReturnType<typeof createFreezeWatch>
const KEY = Symbol.for("systema.eventLoopWatch")
type Registry = { [KEY]?: { watch: Watch; stop: () => void } }

/**
 * Start the process-wide watch once (Next may evaluate this module in more than one route bundle;
 * the registry lives on globalThis). Returns false when it was already running. `stop` exists for
 * tests; production never calls it.
 */
export function startEventLoopWatch(options: WatchOptions & { gcLogMs?: number } = {}): { started: boolean; stop: () => void } {
  const registry = globalThis as Registry
  const running = registry[KEY]
  if (running) return { started: false, stop: running.stop }

  const watch = createFreezeWatch(options)
  const onRequest = (message: unknown) => {
    const { request, response } = message as { request: IncomingMessage; response: ServerResponse }
    const done = watch.track(request.method ?? "?", pathOnly(request.url))
    response.once("close", done)
  }
  subscribe(REQUEST_START, onRequest)
  const timer = setInterval(() => watch.tick(), options.tickMs ?? TICK_MS)
  timer.unref()

  const gcLogMs = options.gcLogMs ?? GC_LOG_MS
  const gc = new PerformanceObserver(list => {
    for (const entry of list.getEntries()) {
      if (entry.duration >= gcLogMs) {
        const kind = (entry as unknown as { detail?: { kind?: number } }).detail?.kind
        console.warn("gc pause", JSON.stringify({ ms: Math.round(entry.duration), kind: kind ?? null }))
      }
    }
  })
  gc.observe({ entryTypes: ["gc"] })

  const stop = () => {
    clearInterval(timer)
    unsubscribe(REQUEST_START, onRequest)
    gc.disconnect()
    delete registry[KEY]
  }
  registry[KEY] = { watch, stop }
  return { started: true, stop }
}
