import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
} from "node:fs"
import { join } from "node:path"
import { spawn, type ChildProcess } from "node:child_process"

const ACQUIRED = "SYSTEMA_WRITER_LEASE_ACQUIRED\n"

export interface WriterLease {
  readonly lockPath: string
  /** Synchronous refusal used at every write boundary and immediately before stopped-cut commit. */
  assertHeld(): void
  release(): Promise<void>
}

type LeaseIdentity = { dev: number; ino: number }

function openedIdentity(
  descriptor: number,
  path: string,
  kind: "file" | "directory",
  label: string,
): LeaseIdentity {
  const opened = fstatSync(descriptor)
  const named = lstatSync(path)
  const rightKind = kind === "file" ? opened.isFile() && named.isFile() : opened.isDirectory() && named.isDirectory()
  if (!rightKind || named.isSymbolicLink() || opened.dev !== named.dev || opened.ino !== named.ino) {
    throw new Error(`${label} is a symlink or changed while it was opened`)
  }
  return { dev: opened.dev, ino: opened.ino }
}

function assertNamedIdentity(path: string, expected: LeaseIdentity, kind: "file" | "directory", label: string): void {
  let named
  try {
    named = lstatSync(path)
  } catch {
    throw new Error(`${label} disappeared while its lease was held`)
  }
  const rightKind = kind === "file" ? named.isFile() : named.isDirectory()
  if (!rightKind || named.isSymbolicLink() || named.dev !== expected.dev || named.ino !== expected.ino) {
    throw new Error(`${label} was replaced while its lease was held`)
  }
}

/**
 * Hold a kernel advisory lock for the lifetime of the writer process.
 *
 * The lock file and record directory live on the mounted record volume, so separate containers
 * contend on the same inodes. Locking both matters: a process with record-directory write access
 * can rename a lock file, otherwise letting a second writer lock a fresh inode at the same path.
 * The holder acquires both inherited descriptors and then execs its sleep in place: if either the
 * app or container dies, the kernel releases both leases immediately and there is no stale-lock
 * timeout to guess.
 */
export async function acquireWriterLease(
  dir: string,
  onLost: (err: Error) => void = () => undefined,
): Promise<WriterLease> {
  mkdirSync(/* turbopackIgnore: true */ dir, { recursive: true })
  const lockPath = join(/* turbopackIgnore: true */ dir, ".systema-writer.lock")
  let lockDescriptor: number | null = null
  let directoryDescriptor: number | null = null
  let lockIdentity: LeaseIdentity
  let directoryIdentity: LeaseIdentity
  let child: ChildProcess
  try {
    // O_NOFOLLOW makes a pre-positioned symlink a refusal, while passing the already-open file
    // descriptors to flock removes its own path-open race.
    lockDescriptor = openSync(lockPath, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW, 0o600)
    directoryDescriptor = openSync(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW)
    lockIdentity = openedIdentity(lockDescriptor, lockPath, "file", "writer lease file")
    directoryIdentity = openedIdentity(directoryDescriptor, dir, "directory", "writer record directory")
    // `flock 3 command ...` treats `3` as a path, not an inherited descriptor. Acquire each
    // descriptor lock without a command, then keep both descriptors open across the holder's
    // exec. This also lets a read-only application root work as intended.
    child = spawn("sh", [
      "-c",
      `flock --nonblock 3 || exit $?\n` +
      `flock --nonblock 4 || exit $?\n` +
      `printf '${ACQUIRED}'\n` +
      `exec sleep infinity`,
    ], {
      cwd: dir,
      stdio: ["ignore", "pipe", "pipe", lockDescriptor, directoryDescriptor],
    })
  } catch (error) {
    throw new Error(`${lockPath}: could not open the writer lease safely: ${error instanceof Error ? error.message : String(error)}`)
  } finally {
    if (lockDescriptor !== null) closeSync(lockDescriptor)
    if (directoryDescriptor !== null) closeSync(directoryDescriptor)
  }

  let stderr = ""
  child.stderr?.on("data", chunk => { stderr += String(chunk) })

  await new Promise<void>((resolve, reject) => {
    let stdout = ""
    const timer = setTimeout(() => {
      child.kill("SIGKILL")
      reject(new Error(`${lockPath}: timed out acquiring the writer lease`))
    }, 5_000)

    const cleanup = () => {
      clearTimeout(timer)
      child.stdout?.removeListener("data", onData)
      child.removeListener("error", onError)
      child.removeListener("exit", onExit)
    }
    const onData = (chunk: Buffer | string) => {
      stdout += String(chunk)
      if (!stdout.includes(ACQUIRED)) return
      cleanup()
      resolve()
    }
    const onError = (err: Error) => {
      cleanup()
      reject(new Error(`${lockPath}: could not start flock: ${err.message}`))
    }
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      cleanup()
      const detail = stderr.trim() ? `: ${stderr.trim()}` : ""
      reject(new Error(`${lockPath}: writer lease already held or flock exited (${code ?? signal})${detail}`))
    }

    child.stdout?.on("data", onData)
    child.once("error", onError)
    child.once("exit", onExit)
  })

  let released = false
  child.once("exit", (code, signal) => {
    if (!released) onLost(new Error(`${lockPath}: writer lease was lost (${code ?? signal})`))
  })
  child.unref()
  ;(child.stdout as NodeJS.ReadableStream & { unref?: () => void } | null)?.unref?.()
  ;(child.stderr as NodeJS.ReadableStream & { unref?: () => void } | null)?.unref?.()

  const assertHeld = () => {
    if (released || child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`${lockPath}: writer lease holder is not running`)
    }
    assertNamedIdentity(lockPath, lockIdentity, "file", "writer lease file")
    assertNamedIdentity(dir, directoryIdentity, "directory", "writer record directory")
  }
  try {
    assertHeld()
  } catch (error) {
    released = true
    await stopHolder(child)
    throw error
  }

  return {
    lockPath,
    assertHeld,
    async release() {
      if (released) return
      released = true
      await stopHolder(child)
    },
  }
}

async function stopHolder(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return
  await new Promise<void>(resolve => {
    const done = () => { clearTimeout(timer); resolve() }
    const timer = setTimeout(() => {
      child.kill("SIGKILL")
      resolve()
    }, 2_000)
    child.once("exit", done)
    child.kill("SIGTERM")
  })
}
