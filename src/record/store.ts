import {
  appendFileSync,
  closeSync,
  existsSync,
  fstatSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmdirSync,
  statSync,
  writeFileSync,
  unlinkSync,
} from "node:fs"
import { randomUUID } from "node:crypto"
import { dirname } from "node:path"
import type { AnyEventEnvelope, EventEnvelope } from "../core/types"

/**
 * The persistent log store — append-only JSONL, one event per line, fsynced per append.
 *
 * Deliberately boring (DECOSTUME: no Kafka, no framework): the envelope is JSON-pure by
 * construction (amounts ride as decimal strings inside payloads), so a line IS an event and
 * the file IS the log. An append-only ledger must not lose a block it already acknowledged —
 * the same durability lesson systema-chain learned (`synchronous = FULL`), applied here as
 * an explicit fsync per line. The record's write rate is intentionally modest; acknowledgement
 * waits for durability rather than treating an accepted event as expendable telemetry.
 *
 * Torn final lines (a crash mid-write) are detected at load and refused loudly — a canonical
 * log that silently drops its tail would fold to a state that lies.
 */
export class JsonlLog<TEvent extends AnyEventEnvelope = EventEnvelope> {
  private readonly lockPath: string

  constructor(private readonly path: string) {
    mkdirSync(dirname(/* turbopackIgnore: true */ path), { recursive: true })
    this.lockPath = `${path}.writer-lock`
  }

  load(): TEvent[] {
    if (!existsSync(/* turbopackIgnore: true */ this.path)) return []
    const raw = readFileSync(/* turbopackIgnore: true */ this.path, "utf8")
    if (!raw.length) return []
    const body = raw.endsWith("\n") ? raw.slice(0, -1) : raw
    const events: TEvent[] = []
    for (const [i, line] of body.split("\n").entries()) {
      try {
        events.push(JSON.parse(line) as TEvent)
      } catch {
        throw new Error(`${this.path}: line ${i + 1} is not a valid event — a torn write? refusing to fold a lying log`)
      }
    }
    return events
  }

  /** Prove that an already-folded in-memory record still names the exact canonical disk head.
   * The v1 -> v2 handoff uses this instead of parsing and refolding the entire JSONL file a
   * second time. Taking the append lock makes the comparison stable even if a stale process is
   * still present; no receipt or fact is written by this check. */
  assertHead(expectedHead: Pick<TEvent, "seq" | "hash">): void {
    this.withWriterLock(() => {
      const head = this.readHead()
      if (!head || head.seq !== expectedHead.seq || head.hash !== expectedHead.hash) {
        throw new Error(
          `disk head moved: expected seq ${expectedHead.seq} hash ${expectedHead.hash}, ` +
          `found ${head ? `seq ${head.seq} hash ${head.hash}` : "empty log"}`,
        )
      }
    })
  }

  append(e: TEvent): void {
    this.withWriterLock(() => {
      const existed = existsSync(/* turbopackIgnore: true */ this.path)
      const head = this.readHead()
      if (head) {
        if (e.seq !== head.seq + 1 || e.prev !== head.hash) {
          throw new Error(
            `disk head moved: expected seq ${head.seq + 1} prev ${head.hash}, ` +
            `candidate has seq ${e.seq} prev ${e.prev}`,
          )
        }
      } else if (e.seq !== 0) {
        throw new Error(`empty log can only begin at seq 0, candidate has seq ${e.seq}`)
      }

      const fd = openSync(/* turbopackIgnore: true */ this.path, "a")
      try {
        appendFileSync(fd, JSON.stringify(e) + "\n")
        fsyncSync(fd)
      } finally {
        closeSync(fd)
      }
      // fsyncing a newly created file proves its bytes, not the directory entry that names it.
      // Without this second barrier a power loss can erase an acknowledged log at genesis.
      if (!existed) fsyncDirectory(dirname(/* turbopackIgnore: true */ this.path))
    })
  }

  /**
   * Commit a prepared decision against one exact disk head. `prepare` runs while the same
   * cross-process lock that protects the canonical append is held and must durably write the
   * recovery receipt before returning. A stale process therefore fails before it can reserve an
   * idempotency key, while a crash after prepare leaves enough bytes for startup to finish the
   * append. V2 currently emits at most one fact; reject a wider batch until torn-tail recovery
   * for multi-line transactions exists.
   */
  appendPrepared(
    expectedHead: Pick<TEvent, "seq" | "hash">,
    events: TEvent[],
    prepare: () => void,
  ): void {
    if (events.length > 1) throw new Error("prepared append currently supports at most one canonical fact")
    this.withWriterLock(() => {
      const head = this.readHead()
      if (!head || head.seq !== expectedHead.seq || head.hash !== expectedHead.hash) {
        throw new Error(
          `disk head moved: expected seq ${expectedHead.seq} hash ${expectedHead.hash}, ` +
          `found ${head ? `seq ${head.seq} hash ${head.hash}` : "empty log"}`,
        )
      }
      const event = events[0]
      if (event && (event.seq !== head.seq + 1 || event.prev !== head.hash)) {
        throw new Error(
          `prepared event does not extend disk head: expected seq ${head.seq + 1} prev ${head.hash}, ` +
          `candidate has seq ${event.seq} prev ${event.prev}`,
        )
      }

      prepare()
      if (event) this.appendUnlocked(event)
    })
  }

  /** Read only the final envelope. This is the compare half of compare-and-append: a writer
   * that folded an older head must never be allowed to append its private branch to newer disk
   * state. The scan walks backward in bounded chunks so the check stays cheap as the log grows. */
  private readHead(): TEvent | null {
    if (!existsSync(/* turbopackIgnore: true */ this.path)) return null
    const fd = openSync(/* turbopackIgnore: true */ this.path, "r")
    try {
      const size = fstatSync(fd).size
      if (!size) return null

      let dataEnd = size
      const byte = Buffer.allocUnsafe(1)
      readSync(fd, byte, 0, 1, size - 1)
      if (byte[0] === 0x0a) dataEnd-- // the record deliberately ends with a newline
      if (!dataEnd) return null

      const chunkSize = 64 * 1024
      let cursor = dataEnd
      let lineStart = 0
      while (cursor > 0) {
        const start = Math.max(0, cursor - chunkSize)
        const chunk = Buffer.allocUnsafe(cursor - start)
        readSync(fd, chunk, 0, chunk.length, start)
        const newline = chunk.lastIndexOf(0x0a)
        if (newline !== -1) {
          lineStart = start + newline + 1
          break
        }
        cursor = start
      }

      const line = Buffer.allocUnsafe(dataEnd - lineStart)
      readSync(fd, line, 0, line.length, lineStart)
      try {
        return JSON.parse(line.toString("utf8")) as TEvent
      } catch {
        throw new Error(`${this.path}: final line is not a valid event — refusing to append`)
      }
    } finally {
      closeSync(fd)
    }
  }

  private appendUnlocked(e: TEvent): void {
    const existed = existsSync(/* turbopackIgnore: true */ this.path)
    const fd = openSync(/* turbopackIgnore: true */ this.path, "a")
    try {
      appendFileSync(fd, JSON.stringify(e) + "\n")
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    if (!existed) fsyncDirectory(dirname(/* turbopackIgnore: true */ this.path))
  }

  /** `O_APPEND` makes one write indivisible but does not make "inspect head, then append"
   * indivisible. The adjacent lock directory does: mkdir is atomic across processes and across
   * Next route bundles. A crashed owner is recoverable after 30 seconds; a healthy append holds
   * the lock only for the tail check and one fsync. */
  private withWriterLock<T>(fn: () => T): T {
    const deadline = Date.now() + 5_000
    const sleeper = new Int32Array(new SharedArrayBuffer(4))
    while (true) {
      try {
        mkdirSync(/* turbopackIgnore: true */ this.lockPath)
        break
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err
        try {
          if (Date.now() - statSync(/* turbopackIgnore: true */ this.lockPath).mtimeMs > 30_000) {
            rmdirSync(/* turbopackIgnore: true */ this.lockPath)
            continue
          }
        } catch (statErr) {
          if ((statErr as NodeJS.ErrnoException).code === "ENOENT") continue
          throw statErr
        }
        if (Date.now() >= deadline) throw new Error(`${this.path}: writer lock held for more than 5 seconds`)
        Atomics.wait(sleeper, 0, 0, 10)
      }
    }

    try {
      return fn()
    } finally {
      try {
        rmdirSync(/* turbopackIgnore: true */ this.lockPath)
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err
      }
    }
  }

  /** Side-channel append for rejections and diagnostics (never part of the log's identity). */
  note(sidecarPath: string, record: unknown): void {
    mkdirSync(dirname(/* turbopackIgnore: true */ sidecarPath), { recursive: true })
    const existed = existsSync(/* turbopackIgnore: true */ sidecarPath)
    const fd = openSync(/* turbopackIgnore: true */ sidecarPath, "a")
    try {
      appendFileSync(fd, JSON.stringify(record) + "\n")
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    if (!existed) fsyncDirectory(dirname(/* turbopackIgnore: true */ sidecarPath))
  }
}

/** Persist a sidecar before an event commits to it. `exclusive` prevents a stale or partial
 * ceremony from being silently overwritten; callers must inspect and explicitly resume it. */
export function writeDurableFile(path: string, data: string): void {
  mkdirSync(dirname(/* turbopackIgnore: true */ path), { recursive: true })
  const fd = openSync(/* turbopackIgnore: true */ path, "wx")
  try {
    writeFileSync(fd, data)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  fsyncDirectory(dirname(/* turbopackIgnore: true */ path))
}

/** Atomically refresh a rebuildable sidecar: fsync new bytes, rename over the prior cut, then
 * fsync the directory entry. The authoritative append-only files never use this operation. */
export function replaceDurableFile(path: string, data: string): void {
  const dir = dirname(/* turbopackIgnore: true */ path)
  mkdirSync(dir, { recursive: true })
  const temporary = `${path}.tmp-${process.pid}-${randomUUID()}`
  const fd = openSync(/* turbopackIgnore: true */ temporary, "wx")
  try {
    writeFileSync(fd, data)
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  try {
    renameSync(temporary, path)
  } finally {
    if (existsSync(/* turbopackIgnore: true */ temporary)) unlinkSync(temporary)
  }
  fsyncDirectory(dir)
}

/** Re-establish the durability barriers for an exact, already-written file. This is the safe
 * resume path for a crash between the snapshot sidecar and its GENESIS commitment. */
export function syncDurableFile(path: string): void {
  const fd = openSync(/* turbopackIgnore: true */ path, "r")
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  fsyncDirectory(dirname(/* turbopackIgnore: true */ path))
}

function fsyncDirectory(path: string): void {
  const fd = openSync(/* turbopackIgnore: true */ path, "r")
  try {
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}
