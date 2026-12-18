import { createHash } from "node:crypto"
import { constants, closeSync, fstatSync, lstatSync, openSync, readFileSync } from "node:fs"
import { join } from "node:path"

const RELEASE_ID = /^[0-9a-f]{64}$/

export interface ApplicationReleaseOptions {
  root?: string
  required?: boolean
  enforceImmutable?: boolean
  configuredReleaseId?: string | null
}

function missing(error: unknown): boolean {
  return !!error && typeof error === "object" && "code" in error && error.code === "ENOENT"
}

function readRegularFile(path: string, enforceImmutable: boolean): Buffer | null {
  let descriptor: number
  try {
    descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  } catch (error) {
    if (missing(error)) return null
    throw new Error(`release evidence is unreadable or unsafe: ${path}`)
  }
  try {
    const stat = fstatSync(descriptor)
    if (!stat.isFile()) throw new Error(`release evidence is not a regular file: ${path}`)
    if (enforceImmutable && (stat.uid !== 0 || (stat.mode & 0o022) !== 0)) {
      throw new Error(`release evidence is not root-owned and read-only: ${path}`)
    }
    return readFileSync(descriptor)
  } finally {
    closeSync(descriptor)
  }
}

/**
 * Derive the running application release from immutable evidence shipped in the image. An
 * environment value may corroborate this identity, but can never manufacture or replace it.
 */
export function applicationReleaseId(options: ApplicationReleaseOptions = {}): string | null {
  const root = options.root ?? process.cwd()
  const required = options.required ?? false
  const enforceImmutable = options.enforceImmutable ?? false
  const configured = options.configuredReleaseId ?? null

  if (enforceImmutable) {
    let rootStat
    try {
      rootStat = lstatSync(root)
    } catch {
      throw new Error("application release root is unavailable")
    }
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink() || rootStat.uid !== 0 ||
        (rootStat.mode & 0o022) !== 0) {
      throw new Error("application release root is not a root-owned, read-only directory")
    }
  }

  const idBytes = readRegularFile(join(root, ".release-id"), enforceImmutable)
  const manifestBytes = readRegularFile(join(root, "RELEASE.sha256"), enforceImmutable)
  if (!idBytes && !manifestBytes && !required) {
    if (configured) throw new Error("configured release id has no file-backed evidence")
    return null
  }
  if (!idBytes || !manifestBytes) throw new Error("application release evidence is incomplete")
  if (idBytes.length !== 65 || idBytes[64] !== 0x0a) {
    throw new Error("application release id file must contain one lowercase sha256 line")
  }
  const releaseId = idBytes.subarray(0, 64).toString("ascii")
  if (!RELEASE_ID.test(releaseId)) {
    throw new Error("application release id is malformed")
  }
  const manifestId = createHash("sha256").update(manifestBytes).digest("hex")
  if (manifestId !== releaseId) {
    throw new Error("application release id does not bind the shipped full manifest")
  }
  if (configured !== null && configured !== releaseId) {
    throw new Error("configured application release differs from shipped evidence")
  }
  if (required && configured === null) {
    throw new Error("SYSTEMA_RELEASE_ID must corroborate shipped release evidence")
  }
  return releaseId
}
