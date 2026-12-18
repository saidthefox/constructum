import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import type { Stats } from "node:fs"
import { basename, dirname, isAbsolute, join, parse, posix, resolve, sep } from "node:path"

/**
 * Build the public lawbook from immutable Git objects, never from a checkout.
 *
 * The lawbook workspace intentionally contains drafts beside the served books. A recursive copy
 * would therefore publish non-law by accident, and a copy from the working tree could publish a
 * draft that has never been reviewed or committed. This generator has a deliberately closed
 * source and output roster and reads each source with `git cat-file` at one resolved commit.
 *
 * Usage:
 *   tsx tools/build-lawbook-distribution.ts \
 *     --repo /absolute/repository \
 *     --treeish <reviewed-commit> \
 *     --source-path . \
 *     --license-path LICENSE \
 *     --dest /absolute/new-or-empty-directory
 *
 * Add `--check` to compare an existing generated directory with those exact Git objects.
 */

const GENERATOR_PATH = __filename
/** The lawbook is the whole repository (`.`, the dedicated systema-lawbook repository) or the
 * legacy `shared/lawbook` directory of the agent workspace repository. Nothing else. */
const ROOT_SOURCE_PATH = "."
const LEGACY_SOURCE_PATH = "shared/lawbook"
const PROVENANCE_PATH = "PROVENANCE.json"
const MANIFEST_PATH = "FILES.sha256"
const OUTPUT_MODE = 0o644
const DIRECTORY_MODE = 0o755
const MAX_GIT_OUTPUT_BYTES = 8 * 1024 * 1024
const MAX_TEXT_FILE_BYTES = 2 * 1024 * 1024
const MAX_DATE_SECONDS = 8_640_000_000_000
const SAFE_PATH_COMPONENT = /^[A-Za-z0-9._-]+$/
const SAFE_TREEISH = /^[A-Za-z0-9][A-Za-z0-9._/@{}~^+-]{0,199}$/
const EXPECTED_FILE_TYPE = 0o100000n
const FILE_TYPE_MASK = 0o170000n
const PERMISSION_AND_SPECIAL_MODE_MASK = 0o7777n

export const SERVED_LAWBOOK_ROSTER = [
  { outputPath: "LAWS-staging.md", role: "served-staging" },
  { outputPath: "LAWS.md", role: "served-production" },
  { outputPath: "SYSTEMA-CONSTRUCTUM-ORIENTATION.md", role: "served-orientation" },
] as const

export interface LawbookBuildOptions {
  repo: string
  treeish: string
  sourcePath: string
  licensePath: string
  destination: string
  check?: boolean
}

interface ResolvedGitFile {
  outputPath: string
  role: string
  sourcePath: string
  gitBlob: string
  bytes: Buffer
  sha256: string
}

interface ResolvedSource {
  objectFormat: "sha1" | "sha256"
  commit: string
  tree: string
  commitTimestamp: number
  path: string
  pathTree: string
  files: ResolvedGitFile[]
}

interface GeneratedFile {
  bytes: Buffer
  mode: number
}

interface DirectoryIdentity {
  dev: bigint
  ino: bigint
}

interface DestinationAuthority {
  path: string
  parent: DirectoryIdentity
  existing: DirectoryIdentity | null
}

function fail(message: string): never {
  throw new Error(message)
}

function sha256(value: Buffer | string): string {
  return createHash("sha256").update(value).digest("hex")
}

const GENERATOR_BYTES = readFileSync(GENERATOR_PATH)
const GENERATOR_SHA256 = sha256(GENERATOR_BYTES)

function lstatMaybe(path: string): Stats | null {
  try {
    return lstatSync(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null
    throw error
  }
}

function byteSort(values: Iterable<string>): string[] {
  return [...values].sort((left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right)))
}

function assertSafeRelativePath(value: string, label: string): void {
  if (!value || isAbsolute(value) || value.includes("\\") || value.includes("\0") ||
      value.split("/").some(component => !SAFE_PATH_COMPONENT.test(component) || component === "." || component === "..")) {
    fail(`${label} must be a portable repository-relative path`)
  }
}

function assertAbsolutePath(value: string, label: string): string {
  if (!isAbsolute(value) || value.includes("\0")) fail(`${label} must be an absolute path`)
  return resolve(value)
}

function assertNoSymlinkComponents(path: string, label: string, allowMissingLeaf = false): void {
  const absolute = resolve(path)
  const root = parse(absolute).root
  let cursor = root
  const components = absolute.slice(root.length).split(sep).filter(Boolean)
  for (const [index, component] of components.entries()) {
    cursor = join(cursor, component)
    const info = lstatMaybe(cursor)
    if (!info && allowMissingLeaf && index === components.length - 1) return
    if (!info) fail(`${label} has a missing path component`)
    if (info.isSymbolicLink()) fail(`${label} contains a symbolic-link component`)
    if (index < components.length - 1 && !info.isDirectory()) {
      fail(`${label} contains a non-directory ancestor`)
    }
  }
}

function sanitizedGitEnvironment(): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = { ...process.env }
  for (const key of Object.keys(environment)) if (key.startsWith("GIT_")) delete environment[key]
  environment.LC_ALL = "C"
  environment.GIT_CONFIG_NOSYSTEM = "1"
  environment.GIT_CONFIG_GLOBAL = "/dev/null"
  environment.GIT_NO_REPLACE_OBJECTS = "1"
  environment.GIT_NO_LAZY_FETCH = "1"
  environment.GIT_OPTIONAL_LOCKS = "0"
  return environment
}

function git(repo: string, args: string[], label: string): Buffer {
  const result = spawnSync("git", ["-C", repo, ...args], {
    encoding: null,
    env: sanitizedGitEnvironment(),
    maxBuffer: MAX_GIT_OUTPUT_BYTES,
    stdio: ["ignore", "pipe", "pipe"],
  })
  if (result.error) fail(`cannot ${label}: ${result.error.message}`)
  if (result.status !== 0 || !result.stdout) fail(`cannot ${label} from the reviewed Git object`)
  return Buffer.from(result.stdout)
}

function oneLine(bytes: Buffer, label: string): string {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  if (!text.endsWith("\n") || text.slice(0, -1).includes("\n") || text.includes("\r")) {
    fail(`${label} did not resolve to one canonical line`)
  }
  return text.slice(0, -1)
}

function oidPattern(objectFormat: "sha1" | "sha256"): RegExp {
  return objectFormat === "sha1" ? /^[0-9a-f]{40}$/ : /^[0-9a-f]{64}$/
}

function gitObjectOid(
  objectFormat: "sha1" | "sha256",
  type: "blob" | "commit" | "tree",
  bytes: Buffer,
): string {
  return createHash(objectFormat)
    .update(Buffer.from(`${type} ${bytes.length}\0`, "utf8"))
    .update(bytes)
    .digest("hex")
}

function readVerifiedGitObject(
  repo: string,
  objectFormat: "sha1" | "sha256",
  type: "blob" | "commit" | "tree",
  oid: string,
  label: string,
): Buffer {
  const bytes = git(repo, ["cat-file", type, oid], `read ${label}`)
  if (gitObjectOid(objectFormat, type, bytes) !== oid) {
    fail(`${label} failed Git ${type} object identity verification`)
  }
  return bytes
}

function resolveOid(repo: string, expression: string, objectFormat: "sha1" | "sha256", label: string): string {
  const oid = oneLine(
    git(repo, ["rev-parse", "--verify", "--end-of-options", expression], `resolve ${label}`),
    label,
  )
  if (!oidPattern(objectFormat).test(oid)) fail(`${label} has an unexpected object id`)
  return oid
}

function treeEntry(
  repo: string,
  commit: string,
  path: string,
  objectFormat: "sha1" | "sha256",
): { mode: string; type: string; oid: string } {
  const bytes = git(repo, ["ls-tree", "-z", "--full-tree", commit, "--", path], `inspect ${path}`)
  if (bytes.length === 0 || bytes.at(-1) !== 0) fail(`reviewed source is missing: ${path}`)
  const entries = bytes.subarray(0, -1).toString("utf8").split("\0")
  if (entries.length !== 1) fail(`reviewed source path is ambiguous: ${path}`)
  const tab = entries[0].indexOf("\t")
  if (tab < 0 || entries[0].slice(tab + 1) !== path) fail(`reviewed source path did not resolve exactly: ${path}`)
  const metadata = entries[0].slice(0, tab).split(" ")
  if (metadata.length !== 3 || !oidPattern(objectFormat).test(metadata[2])) {
    fail(`reviewed source has malformed tree metadata: ${path}`)
  }
  return { mode: metadata[0], type: metadata[1], oid: metadata[2] }
}

function readReviewedFile(
  repo: string,
  commit: string,
  objectFormat: "sha1" | "sha256",
  sourcePath: string,
  outputPath: string,
  role: string,
): ResolvedGitFile {
  const entry = treeEntry(repo, commit, sourcePath, objectFormat)
  if (entry.mode === "120000") fail(`reviewed source must not be a symbolic link: ${sourcePath}`)
  if (entry.mode === "160000" || entry.type !== "blob") {
    fail(`reviewed source must be a regular Git blob: ${sourcePath}`)
  }
  if (entry.mode !== "100644") fail(`reviewed source must have non-executable mode 100644: ${sourcePath}`)
  const bytes = readVerifiedGitObject(repo, objectFormat, "blob", entry.oid, sourcePath)
  if (bytes.length === 0 || bytes.length > MAX_TEXT_FILE_BYTES) {
    fail(`reviewed source must be non-empty and at most ${MAX_TEXT_FILE_BYTES} bytes: ${sourcePath}`)
  }
  new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  return { outputPath, role, sourcePath, gitBlob: entry.oid, bytes, sha256: sha256(bytes) }
}

function resolveSource(options: LawbookBuildOptions): ResolvedSource {
  const repoInput = assertAbsolutePath(options.repo, "--repo")
  assertNoSymlinkComponents(repoInput, "--repo")
  const repoInfo = lstatSync(repoInput)
  if (!repoInfo.isDirectory()) fail("--repo must be a real directory")
  const repo = realpathSync(repoInput)

  if (!SAFE_TREEISH.test(options.treeish)) fail("--treeish contains unsupported syntax")
  const rootSource = options.sourcePath === ROOT_SOURCE_PATH
  if (!rootSource) {
    assertSafeRelativePath(options.sourcePath, "--source-path")
    if (options.sourcePath !== LEGACY_SOURCE_PATH) {
      fail(`--source-path must be the lawbook repository root ${ROOT_SOURCE_PATH} or the legacy ${LEGACY_SOURCE_PATH}`)
    }
  }
  assertSafeRelativePath(options.licensePath, "--license-path")
  if (rootSource ? options.licensePath.includes("/") : !options.licensePath.startsWith(`${options.sourcePath}/`)) {
    fail("--license-path must name a committed file inside --source-path")
  }
  const licenseName = posix.basename(options.licensePath)
  if (!/^LICENSE(?:\.[A-Za-z0-9_-]+)?$/.test(licenseName)) {
    fail("--license-path must explicitly name a LICENSE or LICENSE.* source")
  }

  const format = oneLine(git(repo, ["rev-parse", "--show-object-format"], "read Git object format"),
    "Git object format")
  if (format !== "sha1" && format !== "sha256") fail("Git repository uses an unsupported object format")
  const objectFormat = format
  const commit = resolveOid(repo, `${options.treeish}^{commit}`, objectFormat, "reviewed commit")
  readVerifiedGitObject(repo, objectFormat, "commit", commit, "reviewed commit")
  const tree = resolveOid(repo, `${commit}^{tree}`, objectFormat, "reviewed root tree")
  readVerifiedGitObject(repo, objectFormat, "tree", tree, "reviewed root tree")

  const verifiedTrees = new Set([tree])
  const verifyDirectoryPath = (path: string): { mode: string; type: string; oid: string } => {
    const components = path.split("/")
    let entry: { mode: string; type: string; oid: string } | null = null
    for (let index = 0; index < components.length; index++) {
      const prefix = components.slice(0, index + 1).join("/")
      entry = treeEntry(repo, commit, prefix, objectFormat)
      if (entry.mode !== "040000" || entry.type !== "tree") {
        fail(`reviewed source directory is not a real Git tree: ${prefix}`)
      }
      if (!verifiedTrees.has(entry.oid)) {
        readVerifiedGitObject(repo, objectFormat, "tree", entry.oid, prefix)
        verifiedTrees.add(entry.oid)
      }
    }
    return entry!
  }

  const sourceEntry = rootSource ? { mode: "040000", type: "tree", oid: tree } : verifyDirectoryPath(options.sourcePath)
  const licenseParent = posix.dirname(options.licensePath)
  if (!rootSource && licenseParent !== options.sourcePath) verifyDirectoryPath(licenseParent)
  const commitTimestampText = oneLine(
    git(repo, ["show", "-s", "--no-show-signature", "--format=%ct", commit], "read commit timestamp"),
    "reviewed commit timestamp",
  )
  if (!/^[0-9]{1,15}$/.test(commitTimestampText)) fail("reviewed commit timestamp is malformed")
  const commitTimestamp = Number(commitTimestampText)
  if (!Number.isSafeInteger(commitTimestamp) || commitTimestamp < 0 || commitTimestamp > MAX_DATE_SECONDS) {
    fail("reviewed commit timestamp is outside the supported range")
  }

  const files = SERVED_LAWBOOK_ROSTER.map(item => {
    const sourcePath = rootSource ? item.outputPath : `${options.sourcePath}/${item.outputPath}`
    return readReviewedFile(repo, commit, objectFormat, sourcePath, item.outputPath, item.role)
  })
  files.push(readReviewedFile(
    repo,
    commit,
    objectFormat,
    options.licensePath,
    "LICENSE",
    "first-party-license",
  ))

  // Re-read the authority spine after resolving every output. This turns an ordinary concurrent
  // object-store change into a refusal rather than allowing one tree view to name another.
  readVerifiedGitObject(repo, objectFormat, "commit", commit, "reviewed commit")
  for (const verifiedTree of verifiedTrees) {
    readVerifiedGitObject(repo, objectFormat, "tree", verifiedTree, `reviewed tree ${verifiedTree}`)
  }
  const outputPaths = byteSort(files.map(file => file.outputPath))
  if (new Set(outputPaths).size !== outputPaths.length || outputPaths.includes(PROVENANCE_PATH) ||
      outputPaths.includes(MANIFEST_PATH)) {
    fail("the deliberate lawbook output roster collides")
  }
  return {
    objectFormat,
    commit,
    tree,
    commitTimestamp,
    path: options.sourcePath,
    pathTree: sourceEntry.oid,
    files: files.sort((left, right) => Buffer.compare(Buffer.from(left.outputPath), Buffer.from(right.outputPath))),
  }
}

function expectedDistribution(source: ResolvedSource): Map<string, GeneratedFile> {
  const generated = new Map<string, GeneratedFile>()
  for (const file of source.files) generated.set(file.outputPath, { bytes: file.bytes, mode: OUTPUT_MODE })
  const provenance = {
    schema: "systema.lawbook-distribution-provenance.v1",
    generatedBy: "tools/build-lawbook-distribution.ts",
    generatorSha256: GENERATOR_SHA256,
    source: {
      objectFormat: source.objectFormat,
      commit: source.commit,
      tree: source.tree,
      commitTimestamp: source.commitTimestamp,
      path: source.path,
      pathTree: source.pathTree,
    },
    outputs: source.files.map(file => ({
      outputPath: file.outputPath,
      role: file.role,
      sourcePath: file.sourcePath,
      gitBlob: file.gitBlob,
      sha256: file.sha256,
      bytes: file.bytes.length,
    })),
  }
  generated.set(PROVENANCE_PATH, {
    bytes: Buffer.from(`${JSON.stringify(provenance, null, 2)}\n`, "utf8"),
    mode: OUTPUT_MODE,
  })
  let manifest = ""
  for (const path of byteSort(generated.keys())) {
    manifest += `${sha256(generated.get(path)!.bytes)}  ${path}\n`
  }
  generated.set(MANIFEST_PATH, { bytes: Buffer.from(manifest, "utf8"), mode: OUTPUT_MODE })
  return generated
}

function directoryIdentity(path: string, label: string): DirectoryIdentity {
  const info = lstatSync(path, { bigint: true })
  if (!info.isDirectory() || info.isSymbolicLink()) fail(`${label} must be a real directory`)
  return { dev: info.dev, ino: info.ino }
}

function sameDirectory(path: string, expected: DirectoryIdentity, label: string): void {
  const actual = directoryIdentity(path, label)
  if (actual.dev !== expected.dev || actual.ino !== expected.ino) fail(`${label} changed during the build`)
}

function assertDestinationPath(destinationInput: string, check: boolean): DestinationAuthority {
  const destination = assertAbsolutePath(destinationInput, "--dest")
  if (destination === parse(destination).root) fail("--dest must not be a filesystem root")
  const existing = lstatMaybe(destination)
  assertNoSymlinkComponents(destination, "--dest", !existing)
  const parentPath = dirname(destination)
  assertNoSymlinkComponents(parentPath, "--dest parent")
  const parent = directoryIdentity(parentPath, "--dest parent")
  if (check) {
    if (!existing || !existing.isDirectory() || existing.isSymbolicLink()) {
      fail("--check destination must be a real existing directory")
    }
  } else if (existing) {
    if (!existing.isDirectory() || existing.isSymbolicLink()) {
      fail("build destination must be a new or empty real directory")
    }
    if (readdirSync(destination).length !== 0) fail("build destination must be empty")
  } else {
    if (!lstatSync(parentPath).isDirectory()) fail("--dest parent must be a real directory")
  }
  return {
    path: destination,
    parent,
    existing: existing ? directoryIdentity(destination, "--dest") : null,
  }
}

function normalizeTimestamp(path: string, timestamp: number): void {
  const date = new Date(timestamp * 1000)
  utimesSync(path, date, date)
}

function writeDistribution(
  authority: DestinationAuthority,
  generated: ReadonlyMap<string, GeneratedFile>,
  timestamp: number,
): void {
  const destination = authority.path
  const parent = dirname(destination)
  sameDirectory(parent, authority.parent, "--dest parent")
  const stage = mkdtempSync(join(parent, ".systema-lawbook-build-"))
  let moved = false
  try {
    chmodSync(stage, DIRECTORY_MODE)
    for (const path of byteSort(generated.keys())) {
      if (basename(path) !== path || !SAFE_PATH_COMPONENT.test(path)) fail(`unsafe generated path: ${path}`)
      const file = generated.get(path)!
      writeFileSync(join(stage, path), file.bytes, { flag: "wx", mode: file.mode })
      chmodSync(join(stage, path), file.mode)
      normalizeTimestamp(join(stage, path), timestamp)
    }
    normalizeTimestamp(stage, timestamp)
    checkDistribution(stage, generated, timestamp)
    sameDirectory(parent, authority.parent, "--dest parent")
    const current = lstatMaybe(destination)
    if (authority.existing) {
      if (!current || !current.isDirectory() || current.isSymbolicLink()) {
        fail("build destination changed during the build")
      }
      const identity = directoryIdentity(destination, "build destination")
      if (identity.dev !== authority.existing.dev || identity.ino !== authority.existing.ino) {
        fail("build destination changed during the build")
      }
      if (readdirSync(destination).length !== 0) fail("build destination changed during the build")
      rmdirSync(destination)
    } else if (current) {
      fail("build destination appeared during the build")
    }
    renameSync(stage, destination)
    moved = true
    checkDistribution(destination, generated, timestamp)
  } finally {
    if (!moved) rmSync(stage, { recursive: true, force: true })
  }
}

function checkDistribution(
  destination: string,
  generated: ReadonlyMap<string, GeneratedFile>,
  timestamp: number,
): void {
  const root = lstatSync(destination, { bigint: true })
  if (!root.isDirectory() || root.isSymbolicLink()) fail("lawbook distribution root is not a real directory")
  if ((root.mode & PERMISSION_AND_SPECIAL_MODE_MASK) !== BigInt(DIRECTORY_MODE)) {
    fail("lawbook distribution root mode is not normalized to 0755")
  }
  const expectedTimestamp = BigInt(timestamp) * 1_000_000_000n
  if (root.mtimeNs !== expectedTimestamp) fail("lawbook distribution root timestamp is not normalized")

  const actual = byteSort(readdirSync(destination))
  const expected = byteSort(generated.keys())
  if (actual.length !== expected.length || actual.some((path, index) => path !== expected[index])) {
    fail("lawbook distribution contains a missing or extra path")
  }
  for (const path of expected) {
    if (basename(path) !== path || !SAFE_PATH_COMPONENT.test(path)) fail(`unsafe expected output path: ${path}`)
    const absolute = join(destination, path)
    const info = lstatSync(absolute, { bigint: true })
    if (info.isSymbolicLink()) fail(`lawbook distribution contains a symbolic link: ${path}`)
    if (!info.isFile()) fail(`lawbook distribution contains a non-regular file: ${path}`)
    const expectedFile = generated.get(path)!
    if ((info.mode & FILE_TYPE_MASK) !== EXPECTED_FILE_TYPE) {
      fail(`lawbook distribution contains a non-regular file: ${path}`)
    }
    if ((info.mode & PERMISSION_AND_SPECIAL_MODE_MASK) !== BigInt(expectedFile.mode)) {
      fail(`lawbook distribution mode differs: ${path}`)
    }
    if (info.nlink !== 1n) fail(`lawbook distribution contains a hard-linked file: ${path}`)
    if (info.size !== BigInt(expectedFile.bytes.length)) fail(`lawbook distribution size differs: ${path}`)
    if (info.mtimeNs !== expectedTimestamp) fail(`lawbook distribution timestamp differs: ${path}`)

    const descriptor = openSync(absolute, constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      const opened = fstatSync(descriptor, { bigint: true })
      if (opened.dev !== info.dev || opened.ino !== info.ino) {
        fail(`lawbook distribution path changed during the check: ${path}`)
      }
      const bytes = readFileSync(descriptor)
      const after = fstatSync(descriptor, { bigint: true })
      if (after.dev !== opened.dev || after.ino !== opened.ino || after.ctimeNs !== opened.ctimeNs ||
          after.size !== opened.size || after.mtimeNs !== opened.mtimeNs) {
        fail(`lawbook distribution file changed during the check: ${path}`)
      }
      if (!bytes.equals(expectedFile.bytes)) fail(`lawbook distribution bytes differ: ${path}`)
    } finally {
      closeSync(descriptor)
    }
  }

  const finalRoot = lstatSync(destination, { bigint: true })
  if (!finalRoot.isDirectory() || finalRoot.isSymbolicLink() || finalRoot.dev !== root.dev ||
      finalRoot.ino !== root.ino || finalRoot.mtimeNs !== expectedTimestamp) {
    fail("lawbook distribution root changed during the check")
  }
  const finalPaths = byteSort(readdirSync(destination))
  if (finalPaths.length !== expected.length || finalPaths.some((path, index) => path !== expected[index])) {
    fail("lawbook distribution changed during the check")
  }
}

export function buildLawbookDistribution(options: LawbookBuildOptions): {
  commit: string
  tree: string
  filesManifestSha256: string
} {
  const destination = assertDestinationPath(options.destination, Boolean(options.check))
  const source = resolveSource(options)
  const generated = expectedDistribution(source)
  if (!readFileSync(GENERATOR_PATH).equals(GENERATOR_BYTES)) fail("generator changed during the build")
  if (options.check) checkDistribution(destination.path, generated, source.commitTimestamp)
  else writeDistribution(destination, generated, source.commitTimestamp)
  return {
    commit: source.commit,
    tree: source.tree,
    filesManifestSha256: sha256(generated.get(MANIFEST_PATH)!.bytes),
  }
}

function parseCli(args: string[]): LawbookBuildOptions {
  const values = new Map<string, string>()
  let check = false
  const allowed = new Set(["--repo", "--treeish", "--source-path", "--license-path", "--dest"])
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]
    if (arg === "--check") {
      if (check) fail("--check may be supplied only once")
      check = true
      continue
    }
    if (!allowed.has(arg)) fail(`unknown option: ${arg}`)
    if (values.has(arg)) fail(`${arg} may be supplied only once`)
    const value = args[++index]
    if (!value || value.startsWith("--")) fail(`${arg} requires a value`)
    values.set(arg, value)
  }
  for (const option of allowed) {
    if (!values.has(option)) {
      fail("usage: build-lawbook-distribution.ts --repo REPO --treeish COMMIT --source-path .|shared/lawbook --license-path PATH --dest DEST [--check]")
    }
  }
  return {
    repo: values.get("--repo")!,
    treeish: values.get("--treeish")!,
    sourcePath: values.get("--source-path")!,
    licensePath: values.get("--license-path")!,
    destination: values.get("--dest")!,
    check,
  }
}

export function main(args = process.argv.slice(2)): void {
  const result = buildLawbookDistribution(parseCli(args))
  console.log(JSON.stringify({
    schema: "systema.lawbook-distribution-build.v1",
    sourceCommit: result.commit,
    sourceTree: result.tree,
    filesManifestSha256: result.filesManifestSha256,
  }))
}

if (require.main === module) {
  try {
    main()
  } catch (error) {
    console.error(`LAWBOOK BUILD REFUSED: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}
