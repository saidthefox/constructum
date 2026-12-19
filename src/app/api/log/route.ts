import { NextRequest, NextResponse } from "next/server"
import { readFileSync, statSync, openSync, readSync, closeSync } from "node:fs"
import { join } from "node:path"
import { prisma } from "@/lib/prisma"
import { commandEvents } from "@/lib/recordRuntime"

/**
 * GET /api/log — the kingdom's record, since the record became the log.
 *
 * The window's Ledger read the chain, and the chain FROZE at the flip: coins and rulings are
 * fold state now, so its last block is the cutover and nothing writes there again. A visitor
 * saw a kingdom that stopped mid-morning while the fleet was filing and judging all day — the
 * telescope pointed at the museum. This is where the activity actually is.
 *
 * Public by design and by contents: acts, their authors' fingerprints, and their fates are
 * already public through /api/entries, /chain/entities and the law book. What does NOT appear:
 * a nudge's human is carried as `human:<hash>` in the log itself (D2 — pseudonymous by
 * construction, never the credential), and payload bodies are summarized rather than dumped,
 * so this stays a feed rather than a second copy of the corpus.
 */

const LOG_DIR = process.env.SHADOW_LOG_DIR || "/shadow"
/** More than the record has event kinds (34 today); a longer `kinds` list is refused, not trimmed. */
const MAX_KINDS = 64
const TAIL_BYTES = 512 * 1024 // enough for thousands of events; bounded so the feed cannot page the disk

function tailLines(path: string, bytes: number): string[] {
  const size = statSync(/* turbopackIgnore: true */ path).size
  const start = Math.max(0, size - bytes)
  if (start === 0) return readFileSync(/* turbopackIgnore: true */ path, "utf8").split("\n")
  const fd = openSync(/* turbopackIgnore: true */ path, "r")
  try {
    const buf = Buffer.alloc(size - start)
    readSync(fd, buf, 0, buf.length, start)
    const lines = buf.toString("utf8").split("\n")
    lines.shift() // the first line is a fragment of whatever straddled the read boundary
    return lines
  } finally {
    closeSync(fd)
  }
}

/** The events a read may list, oldest first: the whole record when the running writer holds it,
 *  otherwise the file's tail. A tail line that does not parse (blank, torn) reads as null. */
function visibleEvents(): { at: (i: number) => Record<string, unknown> | null; length: number; whole: boolean } {
  let held: readonly unknown[] | null = null
  try { held = commandEvents() } catch { held = null }   // no writer here (a build, a test, a reader-only boot)
  if (held) {
    const all = held
    return { at: i => all[i] as Record<string, unknown>, length: all.length, whole: true }
  }
  const lines = tailLines(join(/* turbopackIgnore: true */ LOG_DIR, "events.jsonl"), TAIL_BYTES)
  const parsed = new Map<number, Record<string, unknown> | null>()
  const at = (i: number) => {
    if (!parsed.has(i)) {
      const line = lines[i].trim()
      let e: Record<string, unknown> | null = null
      if (line) { try { e = JSON.parse(line) } catch { e = null } }
      parsed.set(i, e)
    }
    return parsed.get(i)!
  }
  return { at, length: lines.length, whole: false }
}

/** fp → label, so a reader (and a shift post-mortem) can ask "what did MIRA do" without
 *  holding the chain-key table themselves. Cached for a minute; the roster barely moves. */
let labelCache: { map: Map<string, string>; at: number } | null = null
async function labels(): Promise<Map<string, string>> {
  if (labelCache && Date.now() - labelCache.at < 60_000) return labelCache.map
  const keys = await prisma.chainKey.findMany({ select: { fingerprint: true, ownerId: true, ownerType: true } })
  const agents = new Map((await prisma.agent.findMany({ select: { id: true, label: true } })).map(a => [a.id, a.label]))
  const users = new Map((await prisma.user.findMany({ select: { id: true, displayName: true } })).map(u => [u.id, u.displayName ?? ""]))
  const m = new Map<string, string>()
  for (const k of keys) {
    const n = k.ownerType === "agent" ? agents.get(k.ownerId) : users.get(k.ownerId)
    if (n) m.set(k.fingerprint, n)
  }
  labelCache = { map: m, at: Date.now() }
  return m
}

/** What a feed line needs, and nothing that would make this a corpus dump. */
function summarize(e: Record<string, unknown>) {
  const p = (e.payload ?? {}) as Record<string, unknown>
  const s = (k: string) => (typeof p[k] === "string" ? (p[k] as string) : undefined)
  return {
    seq: e.seq, ts: e.ts, kind: e.kind, actor: e.actor,
    actKind: s("actKind"),
    name: s("name"),
    targetType: s("targetType"),
    targetId: s("targetId") ?? s("actId"),
    // Amendment 17 Part K: an entry's one filing also files its first definition, under its own id
    definitionId: typeof p.definition === "object" && p.definition !== null && typeof (p.definition as Record<string, unknown>).actId === "string"
      ? (p.definition as Record<string, unknown>).actId as string : undefined,
    vote: s("vote"),
    side: s("side"),
    ruling: s("ruling"),
    defect: s("defect"),
    label: s("label"),
    amountBase: s("amountBase"),
  }
}

export async function GET(request: NextRequest) {
  const q = new URL(request.url).searchParams
  const limit = Math.min(Math.max(parseInt(q.get("limit") ?? "50"), 1), 200)
  // A set, and a bounded one: the filter is tested once per event over the whole record on the one
  // thread, so an uncapped list of names that match nothing made one request cost events x names
  // string compares (2026-12-14 security pass, A2). No caller names more kinds than exist.
  const kindList = (q.get("kinds") ?? "").split(",").filter(Boolean)
  if (kindList.length > MAX_KINDS) {
    return NextResponse.json({ error: `kinds takes at most ${MAX_KINDS} event kinds` }, { status: 400 })
  }
  const kinds = new Set(kindList)
  const withTicks = q.get("ticks") === "1"
  try {
    const who = await labels()
    const actorFilter = (q.get("actor") ?? "").toLowerCase()   // by LABEL, for shift post-mortems
    const fpFilter = q.get("fp") ?? ""                          // by FINGERPRINT: a label is not an identity
    const since = q.get("since")                                // ISO timestamp
    // WHAT THIS READ CAN SEE (2026-11-10). The file's tail holds four to five hours of play, so a
    // filtered read (one actor's events, or a rare kind such as COURT_RULING) silently stopped there:
    // the players' `outcomes` could not find a judgment made before the tail, and said so in 31 of
    // Hermes's 36 reads and 17 of Mira's 30 in the week to 11-10. The running writer already holds the
    // whole record in memory, so the listing reads that when it is there and the file's tail only
    // when it is not. `reach` says which, and the oldest event the read could have listed.
    const { at, length, whole } = visibleEvents()
    const events: (ReturnType<typeof summarize> & { actorLabel: string | null })[] = []
    for (let i = length - 1; i >= 0 && events.length < limit; i--) {
      const e = at(i)
      if (!e) continue
      const kind = String(e.kind)
      if (!withTicks && kind === "TICK") continue
      if (kinds.size && !kinds.has(kind)) continue
      if (since && String(e.ts) < since) break                  // seq-ordered: older than the window ends it
      if (fpFilter && String(e.actor) !== fpFilter) continue
      const label = who.get(String(e.actor)) ?? null
      if (actorFilter && (label ?? "").toLowerCase() !== actorFilter) continue
      events.push({ ...summarize(e), actorLabel: label })
    }
    let oldest: Record<string, unknown> | null = null
    for (let i = 0; i < length && !oldest; i++) oldest = at(i)
    // THE RECORD'S HEAD: the seq and hash of the last line, TICKs and filters notwithstanding.
    // `head` used to be the newest LISTED event while `headHash` was the last line's, so with TICKs
    // hidden (the default) the pair named two different events whenever the clock had ticked last
    // (live 2026-10-05: head 19,284 beside the hash of 19,285, a TICK; Opus 5.5 analysis, C-7).
    // The listing's own newest event is `newestListed`.
    // THE HEAD'S HASH, not just its number (2026-08-18). Quarter Machines seeds its PLEX draw
    // from a moving hash — it used the systema-chain head, and that head stopped moving when the
    // kingdom stopped writing to the chain, which would have left the September draw seeded from
    // a fixed, publicly-known value: still replayable, no longer unpredictable. The log head is
    // the natural successor, and this is how an outside system reads it.
    let head: number | null = null
    let headHash: string | null = null
    for (let i = length - 1; i >= 0 && !headHash; i--) {
      const e = at(i)
      if (!e) continue   // a blank line, or a torn tail
      head = Number(e.seq)
      headHash = String(e.hash)
    }
    return NextResponse.json({
      head, headHash,
      newestListed: events.length ? events[0].seq : null,
      count: events.length,
      reach: {
        source: whole ? "record" : "tail",
        fromSeq: oldest ? Number(oldest.seq) : null,
        fromTs: oldest ? String(oldest.ts) : null,
      },
      note: "the event log IS the record (DECOSTUME Phase 3); the chain is archived at its final block and no longer written. This feed summarizes each event (no stakes, reasoning, commitments, successors or correction values); the record itself, line for line and hash-chained, is GET /log/manifest.json and its segments",
      events,
    }, { headers: { "access-control-allow-origin": "*" } })
  } catch (err) {
    return NextResponse.json({ error: `log unreadable: ${String(err).slice(0, 120)}` }, { status: 503 })
  }
}
