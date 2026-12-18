import { lstatSync, realpathSync } from "node:fs"
import type { Stats } from "node:fs"
import { isAbsolute, relative, resolve, sep } from "node:path"

/**
 * Stack tests inspect artifacts outside this checkout. Every root is therefore explicit:
 * silently falling back to one operator's `/srv` layout can make a release pass against the
 * wrong checkout, while silently skipping a missing checkout makes the gate no gate at all.
 */
export function requiredStackDirectory(variable: string): string {
  const configured = process.env[variable]?.trim()
  if (!configured) {
    throw new Error(`${variable} is required for the fail-closed stack test suite`)
  }
  if (!isAbsolute(configured)) {
    throw new Error(`${variable} must be an absolute directory path, got: ${configured}`)
  }
  let info: Stats
  try {
    info = lstatSync(configured)
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`${variable} is unavailable at ${configured}: ${detail}`)
  }
  if (info.isSymbolicLink()) {
    throw new Error(`${variable} must name a real directory, not a symbolic link: ${configured}`)
  }
  if (!info.isDirectory()) {
    throw new Error(`${variable} is not a directory: ${configured}`)
  }
  return realpathSync(configured)
}

function isWithin(root: string, path: string): boolean {
  const rel = relative(root, path)
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

function requiredStackChild(
  root: string,
  relativePath: string,
  label: string,
  expected: "file" | "directory",
): string {
  const realRoot = realpathSync(root)
  if (realRoot !== root) {
    throw new Error(`${label} received a stack root that was not canonicalized: ${root}`)
  }
  const path = resolve(root, relativePath)
  if (!isWithin(root, path)) {
    throw new Error(`${label} escapes its configured stack root: ${relativePath}`)
  }

  // Reject every symbolic-link component, not merely an escaped final target. This keeps a
  // mutable link swap from changing which repository or artifact a release invocation checks.
  let cursor = root
  const components = relative(root, path).split(sep).filter(Boolean)
  for (const [index, component] of components.entries()) {
    cursor = resolve(cursor, component)
    let info: Stats
    try {
      info = lstatSync(cursor)
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw new Error(`${label} is unavailable at ${cursor}: ${detail}`)
    }
    if (info.isSymbolicLink()) throw new Error(`${label} contains a symbolic link: ${cursor}`)
    const final = index === components.length - 1
    if (!final && !info.isDirectory()) {
      throw new Error(`${label} has a non-directory ancestor: ${cursor}`)
    }
    if (final && expected === "file" && !info.isFile()) {
      throw new Error(`${label} is not a regular file: ${cursor}`)
    }
    if (final && expected === "directory" && !info.isDirectory()) {
      throw new Error(`${label} is not a directory: ${cursor}`)
    }
  }

  const canonical = realpathSync(path)
  if (!isWithin(root, canonical)) {
    throw new Error(`${label} resolves outside its configured stack root: ${canonical}`)
  }
  return canonical
}

export function requiredStackFile(root: string, relativePath: string, label: string): string {
  return requiredStackChild(root, relativePath, label, "file")
}

export function requiredStackSubdirectory(root: string, relativePath: string, label: string): string {
  return requiredStackChild(root, relativePath, label, "directory")
}
