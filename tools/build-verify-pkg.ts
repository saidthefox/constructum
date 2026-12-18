import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import type { Stats } from "node:fs"
import { createHash } from "node:crypto"
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path"

/**
 * BUILD THE STANDALONE VERIFIER — because the law must not exist twice.
 *
 * `systema-verify` has to ship with a copy of `src/core/`: it folds the record, and folding is
 * the law. That copy was made by hand on 2026-08-19 and had drifted from the kingdom's core
 * FOUR HOURS LATER — it did not know `ALIAS_REVOKED`, so it reported the staging kingdom
 * **INVALID**. The first stranger to run it would have concluded the record was forged, and
 * they would have been reading a stale reducer.
 *
 * That is the same defect the settlement bugs were: one rule, two implementations, drifting
 * apart in silence. The fix is the same one this codebase reaches for everywhere else — make
 * the second copy a GENERATED ARTIFACT with a guard that fails when it goes stale, rather than
 * a sibling maintained by discipline.
 *
 *   ./node_modules/.bin/tsx tools/build-verify-pkg.ts <dest>            regenerate the package
 *   ./node_modules/.bin/tsx tools/build-verify-pkg.ts <dest> --check    fail if it is stale
 *
 * `--check` is what runs before publishing. A verifier that has fallen behind the kingdom is
 * worse than no verifier: it produces a confident FAILED against a record that is fine.
 */

const REPO = realpathSync(join(__dirname, ".."))
const PACKAGE_TEMPLATE_ROOT = join(REPO, "tools", "verify-package")
const OPERATOR_PACKAGE_LOCK = join(REPO, "package-lock.json")
const OWNERSHIP_MARKER_PATH = ".systema-verify-generated.json"
const OWNERSHIP_MARKER = JSON.stringify({
  schema: "systema.verify-package-owner.v1",
  package: "systema-verify",
  generator: "systema-constructum/tools/build-verify-pkg.ts",
  managedTrees: ["src", "rulesets", "bin"],
  warning: "This marker authorizes the named generator to replace managed package files.",
}, null, 2) + "\n"
const MANAGED_TREES = ["src", "rulesets", "bin"] as const
const RESERVED_TOP_LEVEL = new Set([".git", "node_modules"])
const SOURCE_GENERATOR_PATH = join(REPO, "tools", "build-verify-pkg.ts")
const SOURCES_PATH = "SOURCES.json"
const FILES_PATH = "FILES.sha256"
const PROVENANCE_SENTINELS = {
  [FILES_PATH]: "MANIFEST",
  [SOURCES_PATH]: "SELF",
} as const
const PROVENANCE_DIGEST_RECIPE =
  "sha256 over UTF-8 lines sorted by path bytes: path + NUL + four-digit octal mode + NUL + (sha256(content) or the declared sentinel for SOURCES.json and FILES.sha256) + LF"
const VERIFIER_COMPONENT = /^[A-Za-z0-9._-]+$/

const sha256 = (s: string | Buffer) => createHash("sha256").update(s).digest("hex")

interface GeneratedFile {
  content: string
  mode: number
}

interface UnrecoverableRuleset {
  rulesetHash: string
  reason: string
  missingFiles: string[]
}

interface RetainedCorpusEvidence {
  artifacts: number
  unrecoverable: UnrecoverableRuleset[]
}

interface RulesetIndexEntry {
  rulesetHash: string
  path: string
  status: "candidate" | "compatibility-baseline" | "unrecoverable"
  protocols: number[]
  unrecoverable?: { reason: string; missingFiles: string[] }
}

interface RulesetIndex {
  format: 1
  artifacts: RulesetIndexEntry[]
}

interface RulesetManifest {
  format: 1
  rulesetHash: string
  protocols: number[]
  files: Record<string, string>
}

function fail(message: string): never {
  throw new Error(message)
}

function lstatMaybe(path: string): Stats | null {
  try {
    return lstatSync(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null
    throw error
  }
}

function modeOf(mode: number): string {
  return (mode & 0o777).toString(8).padStart(4, "0")
}

function byteSorted(paths: Iterable<string>): string[] {
  return [...paths].sort((left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right)))
}

function isWithin(parent: string, child: string): boolean {
  const rel = relative(parent, child)
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel))
}

function assertSafeRelativePath(path: string, label: string): void {
  if (!path || isAbsolute(path) || path.includes("\\") || path.split(/[\\/]/).some(part => !part || part === "." || part === "..")) {
    fail(`${label} is not a safe relative path: ${path}`)
  }
}

function assertRegularFile(path: string, label: string): void {
  const info = lstatMaybe(path)
  if (!info || info.isSymbolicLink() || !info.isFile()) fail(`${label} is not a real regular file: ${path}`)
}

function assertNoSymlinkAncestors(path: string, label: string): void {
  const absolute = resolve(path)
  const root = parse(absolute).root
  let cursor = root
  for (const part of absolute.slice(root.length).split(sep).filter(Boolean)) {
    cursor = join(cursor, part)
    const info = lstatMaybe(cursor)
    if (!info) fail(`${label} does not exist: ${cursor}`)
    if (info.isSymbolicLink()) fail(`${label} has a symbolic-link component: ${cursor}`)
    if (!info.isDirectory()) fail(`${label} has a non-directory ancestor: ${cursor}`)
  }
}

function assertPathInsideRoot(
  root: string,
  path: string,
  label: string,
  finalType: "directory" | "file",
): void {
  const absolute = resolve(path)
  if (!isWithin(root, absolute)) fail(`${label} escapes its root: ${path}`)
  let cursor = root
  const parts = relative(root, absolute).split(sep).filter(Boolean)
  for (const [index, part] of parts.entries()) {
    cursor = join(cursor, part)
    const info = lstatMaybe(cursor)
    if (!info) fail(`${label} does not exist: ${cursor}`)
    if (info.isSymbolicLink()) fail(`${label} contains a symbolic link: ${cursor}`)
    const last = index === parts.length - 1
    if (!last && !info.isDirectory()) fail(`${label} contains a non-directory ancestor: ${cursor}`)
    if (last && finalType === "directory" && !info.isDirectory()) fail(`${label} is not a directory: ${cursor}`)
    if (last && finalType === "file" && !info.isFile()) fail(`${label} is not a regular file: ${cursor}`)
  }
}

function readSourceFile(path: string): string {
  assertPathInsideRoot(REPO, path, "package source", "file")
  return readFileSync(path, "utf8")
}

function readSourceBytes(path: string): Buffer {
  assertPathInsideRoot(REPO, path, "package source", "file")
  return readFileSync(path)
}

/** Rewrite the repo's import paths for the package's flatter shape. */
const REWRITES: [RegExp, string][] = [
  [/from "\.\.\/src\/core\//g, 'from "./src/core/'],
  [/from "\.\.\/src\/record\//g, 'from "./src/record/'],
  [/from "\.\.\/src\/verifier\//g, 'from "./src/verifier/'],
]

function rewrite(s: string): string {
  return REWRITES.reduce((acc, [re, to]) => acc.replace(re, to), s)
}

/** Every file the package needs, and where it lands. */
export function listRegularTree(root: string): string[] {
  const absoluteRoot = resolve(root)
  const rootInfo = lstatMaybe(absoluteRoot)
  if (!rootInfo || rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) {
    fail(`source tree is not a real directory: ${root}`)
  }
  const out: string[] = []
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name)
      const info = lstatSync(path)
      if (info.isSymbolicLink()) fail(`source tree contains a symbolic link: ${relative(absoluteRoot, path)}`)
      if (info.isDirectory()) { walk(path); continue }
      if (!info.isFile()) fail(`source tree contains a non-regular file: ${relative(absoluteRoot, path)}`)
      const rel = relative(absoluteRoot, path)
      assertSafeRelativePath(rel, "source file")
      out.push(rel)
    }
  }
  walk(absoluteRoot)
  return out.sort()
}

function treeSources(relRoot: string): { from: string; to: string }[] {
  const root = join(REPO, relRoot)
  assertSafeRelativePath(relRoot, "source tree")
  assertPathInsideRoot(REPO, root, "source tree", "directory")
  return listRegularTree(root).map(rel => {
    const source = join(relRoot, rel)
    return { from: source, to: source }
  })
}

function topLevelTypescriptSources(relRoot: string): { from: string; to: string }[] {
  const root = join(REPO, relRoot)
  assertPathInsideRoot(REPO, root, "TypeScript source directory", "directory")
  const out: { from: string; to: string }[] = []
  for (const name of readdirSync(root).sort()) {
    const path = join(root, name)
    const info = lstatSync(path)
    if (info.isSymbolicLink()) fail(`TypeScript source directory contains a symbolic link: ${relative(REPO, path)}`)
    if (info.isDirectory()) continue
    if (!info.isFile()) fail(`TypeScript source directory contains a non-regular file: ${relative(REPO, path)}`)
    if (!name.endsWith(".ts")) continue
    if (name.startsWith("._")) fail(`TypeScript source directory contains an unsafe AppleDouble source: ${relative(REPO, path)}`)
    const rel = join(relRoot, name)
    out.push({ from: rel, to: rel })
  }
  return out
}

function sources(): { from: string; to: string }[] {
  return [
    ...topLevelTypescriptSources(join("src", "core")),
    ...treeSources("rulesets"),
    { from: join("src", "record", "codec.ts"), to: join("src", "record", "codec.ts") },
    ...topLevelTypescriptSources(join("src", "verifier")),
    { from: join("tools", "systema-verify.ts"), to: "verify.ts" },
  ]
}

/** The law as the checkpoint receipt hashes it — recorded so a human can compare the package's
 *  law to any published pin without running anything. */
function codeHash(): string {
  const h = createHash("sha256")
  for (const source of topLevelTypescriptSources(join("src", "core"))) {
    const filename = source.from.split(sep).at(-1)!
    h.update(filename).update("\0").update(readSourceFile(join(REPO, source.from)))
  }
  return h.digest("hex")
}

function parseJsonSource(path: string, label: string): unknown {
  try {
    return JSON.parse(readSourceFile(path)) as unknown
  } catch (error) {
    fail(`${label} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`
  if (isObject(value)) {
    return `{${Object.keys(value).sort().map(key =>
      `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`
  }
  return JSON.stringify(value)
}

function linuxAmd64Compatible(entry: Record<string, unknown>): boolean {
  const allows = (raw: unknown, expected: string): boolean => {
    if (raw === undefined) return true
    if (!Array.isArray(raw) || raw.some(value => typeof value !== "string")) return false
    const values = raw as string[]
    const positive = values.filter(value => !value.startsWith("!"))
    return !values.includes(`!${expected}`) && (!positive.length || positive.includes(expected))
  }
  return allows(entry.os, "linux") && allows(entry.cpu, "x64")
}

/**
 * The immutable operator deliberately executes this package with TSX from the sealed Constructum
 * release instead of putting node_modules inside the content-addressed verifier leaf. Those two
 * installation modes must therefore resolve the same Linux/amd64 transpiler bytes. A separately
 * regenerated verifier lock once selected TSX 4.23.13 while the operator release still executed
 * 4.22.3; both trees were individually pinned, but they were not the same runtime.
 */
function tsxRuntimeClosure(lockPath: string, label: string): Record<string, unknown> {
  const raw = parseJsonSource(lockPath, label)
  if (!isObject(raw) || !isObject(raw.packages)) fail(`${label} has no package-lock packages map`)
  const packages = raw.packages
  const root = "node_modules/tsx"
  if (!isObject(packages[root])) fail(`${label} does not resolve ${root}`)

  const resolveDependency = (from: string, dependency: string): string | null => {
    let cursor = from
    while (true) {
      const candidate = cursor ? `${cursor}/node_modules/${dependency}` : `node_modules/${dependency}`
      const entry = packages[candidate]
      if (isObject(entry) && linuxAmd64Compatible(entry)) return candidate
      if (!cursor) return null
      const nested = cursor.lastIndexOf("/node_modules/")
      cursor = nested >= 0 ? cursor.slice(0, nested) : ""
    }
  }

  const pending = [root]
  const seen = new Set<string>()
  const closure: Record<string, unknown> = {}
  while (pending.length) {
    const path = pending.pop()!
    if (seen.has(path)) continue
    seen.add(path)
    const entry = packages[path]
    if (!isObject(entry)) fail(`${label} has a malformed runtime entry for ${path}`)
    closure[path] = entry
    for (const field of ["dependencies", "optionalDependencies"] as const) {
      const dependencies = entry[field]
      if (dependencies === undefined) continue
      if (!isObject(dependencies)) fail(`${label} has malformed ${field} for ${path}`)
      for (const dependency of Object.keys(dependencies).sort()) {
        const resolved = resolveDependency(path, dependency)
        if (resolved) pending.push(resolved)
        else if (field === "dependencies") fail(`${label} cannot resolve ${dependency} from ${path}`)
      }
    }
  }
  return Object.fromEntries(Object.entries(closure).sort(([left], [right]) =>
    Buffer.compare(Buffer.from(left), Buffer.from(right))))
}

function validateOperatorRuntimeParity(): void {
  const operator = tsxRuntimeClosure(OPERATOR_PACKAGE_LOCK, "Constructum package lock")
  const standalone = tsxRuntimeClosure(
    join(PACKAGE_TEMPLATE_ROOT, "package-lock.json"),
    "standalone verifier package lock",
  )
  if (canonicalJson(operator) !== canonicalJson(standalone)) {
    fail("standalone verifier TSX runtime differs from the sealed Constructum operator runtime")
  }
}

function assertSha256(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/.test(value)) fail(`${label} is not a lowercase SHA-256 digest`)
}

function checkedProtocols(value: unknown, label: string): number[] {
  if (!Array.isArray(value) || value.length === 0 || value.some(protocol => !Number.isInteger(protocol) || protocol < 1)) {
    fail(`${label} is not a non-empty protocol-number list`)
  }
  const protocols = value as number[]
  if (new Set(protocols).size !== protocols.length || [...protocols].sort((a, b) => a - b).some((v, i) => v !== protocols[i])) {
    fail(`${label} must be sorted and unique`)
  }
  return protocols
}

function assertDirectoryRoster(path: string, expected: string[], label: string): void {
  assertPathInsideRoot(REPO, path, label, "directory")
  const actual = readdirSync(path).sort()
  const wanted = [...expected].sort()
  if (JSON.stringify(actual) !== JSON.stringify(wanted)) {
    fail(`${label} roster differs from its registry: expected [${wanted.join(", ")}], found [${actual.join(", ")}]`)
  }
}

/**
 * Prove the retained corpus before it can enter a distribution. Usable artifacts must be complete
 * and content-addressed. An incomplete historical artifact remains byte-for-byte present only when
 * the registry explicitly calls it unrecoverable and names the exact missing manifest files.
 */
function validateRetainedCorpus(): RetainedCorpusEvidence {
  const root = join(REPO, "rulesets")
  const indexPath = join(root, "index.json")
  const raw = parseJsonSource(indexPath, "ruleset registry")
  if (!isObject(raw) || raw.format !== 1 || !Array.isArray(raw.artifacts)) fail("unsupported ruleset registry")
  const index = raw as unknown as RulesetIndex
  const hashes: string[] = []
  const unrecoverable: UnrecoverableRuleset[] = []

  for (const [position, rawEntry] of index.artifacts.entries()) {
    if (!isObject(rawEntry)) fail(`ruleset registry entry ${position} is not an object`)
    const entry = rawEntry as unknown as RulesetIndexEntry
    assertSha256(entry.rulesetHash, `ruleset registry entry ${position} address`)
    if (hashes.includes(entry.rulesetHash)) fail(`ruleset registry repeats ${entry.rulesetHash}`)
    hashes.push(entry.rulesetHash)
    if (entry.path !== `rulesets/${entry.rulesetHash}`) fail(`ruleset registry path mismatch for ${entry.rulesetHash}`)
    if (!["candidate", "compatibility-baseline", "unrecoverable"].includes(entry.status)) {
      fail(`ruleset registry has unsupported status for ${entry.rulesetHash}: ${String(entry.status)}`)
    }
    const protocols = checkedProtocols(entry.protocols, `ruleset registry protocols for ${entry.rulesetHash}`)
    const artifact = join(root, entry.rulesetHash)
    assertDirectoryRoster(artifact, ["manifest.json", "src"], `retained ruleset ${entry.rulesetHash}`)
    assertDirectoryRoster(join(artifact, "src"), ["core"], `retained ruleset ${entry.rulesetHash} src`)

    const manifestRaw = parseJsonSource(join(artifact, "manifest.json"), `retained ruleset ${entry.rulesetHash} manifest`)
    if (!isObject(manifestRaw) || manifestRaw.format !== 1 || manifestRaw.rulesetHash !== entry.rulesetHash
      || !isObject(manifestRaw.files)) {
      fail(`retained ruleset ${entry.rulesetHash} manifest does not match its address`)
    }
    const manifest = manifestRaw as unknown as RulesetManifest
    const manifestProtocols = checkedProtocols(manifest.protocols, `manifest protocols for ${entry.rulesetHash}`)
    if (JSON.stringify(protocols) !== JSON.stringify(manifestProtocols)) {
      fail(`retained ruleset ${entry.rulesetHash} registry and manifest protocols differ`)
    }

    const expectedFiles = Object.keys(manifest.files).sort()
    if (expectedFiles.length === 0) fail(`retained ruleset ${entry.rulesetHash} manifest has no files`)
    for (const rel of expectedFiles) {
      assertSafeRelativePath(rel, `retained ruleset ${entry.rulesetHash} manifest file`)
      const parts = rel.split("/")
      if (parts.length !== 3 || parts[0] !== "src" || parts[1] !== "core" || !parts[2].endsWith(".ts")) {
        fail(`retained ruleset ${entry.rulesetHash} manifest names a non-core source: ${rel}`)
      }
      assertSha256(manifest.files[rel], `retained ruleset ${entry.rulesetHash} digest for ${rel}`)
    }

    const core = join(artifact, "src", "core")
    assertPathInsideRoot(REPO, core, `retained ruleset ${entry.rulesetHash} core`, "directory")
    const actualFiles = readdirSync(core).sort()
    for (const filename of actualFiles) {
      const file = join(core, filename)
      const info = lstatSync(file)
      if (info.isSymbolicLink() || !info.isFile()) {
        fail(`retained ruleset ${entry.rulesetHash} contains a non-regular source: src/core/${filename}`)
      }
    }
    const actualRel = actualFiles.map(filename => `src/core/${filename}`)
    const unexpected = actualRel.filter(rel => !expectedFiles.includes(rel))
    if (unexpected.length) fail(`retained ruleset ${entry.rulesetHash} has unmanifested files: ${unexpected.join(", ")}`)
    const missing = expectedFiles.filter(rel => !actualRel.includes(rel))

    for (const rel of actualRel) {
      const bytes = readSourceBytes(join(artifact, rel))
      if (sha256(bytes) !== manifest.files[rel]) fail(`retained ruleset ${entry.rulesetHash} changed ${rel}`)
    }

    if (entry.status === "unrecoverable") {
      const metadata = entry.unrecoverable
      if (!isObject(metadata) || typeof metadata.reason !== "string" || metadata.reason.trim() !== metadata.reason
        || metadata.reason.length === 0 || !Array.isArray(metadata.missingFiles)) {
        fail(`unrecoverable ruleset ${entry.rulesetHash} lacks an exact reason and missing-file roster`)
      }
      const declaredMissing = metadata.missingFiles
      if (declaredMissing.some(value => typeof value !== "string")) {
        fail(`unrecoverable ruleset ${entry.rulesetHash} has a non-string missing-file entry`)
      }
      for (const rel of declaredMissing) assertSafeRelativePath(rel, `unrecoverable ruleset ${entry.rulesetHash} missing file`)
      if (new Set(declaredMissing).size !== declaredMissing.length
        || JSON.stringify([...declaredMissing].sort()) !== JSON.stringify(declaredMissing)) {
        fail(`unrecoverable ruleset ${entry.rulesetHash} missing-file roster must be sorted and unique`)
      }
      if (declaredMissing.length === 0 || JSON.stringify(missing) !== JSON.stringify(declaredMissing)) {
        fail(`unrecoverable ruleset ${entry.rulesetHash} missing-file roster differs from disk`)
      }
      unrecoverable.push({ rulesetHash: entry.rulesetHash, reason: metadata.reason, missingFiles: [...declaredMissing] })
      continue
    }

    if (entry.unrecoverable !== undefined) fail(`usable ruleset ${entry.rulesetHash} carries unrecoverable metadata`)
    if (missing.length) fail(`retained ruleset ${entry.rulesetHash} is missing manifest files: ${missing.join(", ")}`)
    const aggregate = createHash("sha256")
    for (const rel of expectedFiles) {
      const filename = rel.split("/").at(-1)!
      aggregate.update(filename).update("\0").update(readSourceBytes(join(artifact, rel)))
    }
    if (aggregate.digest("hex") !== entry.rulesetHash) {
      fail(`retained ruleset ${entry.rulesetHash} aggregate hash mismatch`)
    }
  }

  const sortedHashes = [...hashes].sort()
  if (JSON.stringify(hashes) !== JSON.stringify(sortedHashes)) fail("ruleset registry entries must be sorted by address")
  assertDirectoryRoster(root, ["README.md", "index.json", ...hashes], "retained ruleset corpus")
  return { artifacts: hashes.length, unrecoverable }
}

const BIN = `#!/usr/bin/env node
// A shim, not logic. The verifier is TypeScript because the LAW is TypeScript — shipping a
// compiled copy would put a third version of the reducer into the world, which is the exact
// failure this package was rebuilt to prevent. So we run the sources.
require("tsx/cjs")
require("../verify.ts").main().catch(e => {
  console.error("\\nerror: " + (e && e.message ? e.message : e))
  process.exit(2)
})
`

const README = (hash: string) => `# systema-verify

Independent command-line verification for the public
[Systema Constructum](https://systema.quartermachines.website) record.

The verifier downloads or opens a published record, checks every declared artifact, replays the
record under its retained rulesets, and compares the resulting state commitment with the checkpoint
published on World Chain. The operator's database and application are not trusted inputs.

## Requirements

- Node.js 20 or newer
- Network access to the published record and a World Chain JSON-RPC endpoint

## Quick start

    git clone https://github.com/saidthefox/systema-verify.git
    cd systema-verify
    npm ci
    ./bin/systema-verify https://systema.quartermachines.website/log

To verify a local copy instead, pass the directory containing \`manifest.json\`:

    ./bin/systema-verify ../systema-record/prod

Use \`--rpc <url>\` to select another World Chain endpoint. Use \`--no-chain\` for an explicitly
local-only replay that does not claim external anchoring.

## Verification pipeline

The verifier stops at the first failed stage:

1. **Artifact integrity** — every published artifact matches the SHA-256 digest in the manifest.
2. **Record integrity** — the hash chain, actor streams, and recomputed envelope hashes agree.
3. **Ruleset replay** — each lived protocol-v1 prefix replays under an integrity-checked retained
   executor bound to its exact genesis, handoff head, and handoff-state commitment; protocol-v2
   decisions replay under the exact content-addressed ruleset recorded by each cause. One closed,
   hash-bound staging fact uses the separately named transition artifact documented below.
4. **Signatures** — signatures are enforced from the recorded activation sequence onward.
5. **External checkpoint** — the folded state digest is compared with the commitment read from
   World Chain.

The checkpoint address is compiled into this verifier rather than accepted from the record being
checked:

- **Network:** World Chain mainnet (chain ID \`480\`)
- **Contract:** \`0x0EFa83693F6c64683B6E4a601BfB6dcfb6BCc720\`
- **Read:** \`headAt(<height>)\`

## Results and exit codes

| Exit | Result | Meaning |
|---:|---|---|
| 0 | \`VERIFIED\` | Artifact, record, replay, signature, and checkpoint checks passed. |
| 1 | \`FAILED\` | The supplied record failed a verification check. |
| 2 | error | The run could not complete because of an operational error. |
| 3 | \`INCONCLUSIVE\` | This verifier lacks a ruleset or event type required by the record. |

\`INCONCLUSIVE\` is never treated as a pass. Update the repository and run the check again.

## Trust boundaries

The verifier does not establish either of the following:

- **The truth of the genesis snapshot.** Its bytes and commitment are checked, but assertions about
  the pre-log era cannot be reconstructed from later events.
- **That a publisher served the longest available prefix.** A newer checkpoint whose sequence is
  above the supplied head can reveal truncation; an unavailable future checkpoint cannot.
- **Which unrecorded source originally admitted each protocol-v1 fact.** V1 envelopes carried no
  ruleset address. The retained profile proves exact reproduction to the committed handoff state,
  not retroactive provenance for the original mutable deployment.

An accepted ontology claim is a recorded governance outcome, not an external certification of its
factual accuracy.

## Ruleset compatibility

The current bundled core hashes to:

    ${hash}

Compare this value with \`pin.codeHash\` in a published \`manifest.json\`. A different hash is not
automatically a failure: the record can span multiple rulesets, and the verifier retains
content-addressed historical bundles under \`rulesets/\`. Each bundle's manifest, file hashes, and
aggregate address are validated before it is loaded.

Registry entries marked \`unrecoverable\` preserve an honest historical gap: their directories,
manifests, and surviving bytes remain in the distribution, but the verifier will never execute
them. It reports the artifact unavailable, including the recorded reason and exact missing-file
roster, rather than treating an incomplete bundle as valid law.

Production and staging v1 history both reproduce under retained artifact
\`b4345092bce3…\`. The selector is fail-closed: production binds genesis \`1a5bbf1d05ba…\` to
handoff \`3285:47b4362aed11…\` and state \`a6b42005cb27…\`; staging binds genesis
\`8e6464aee7a9…\` to handoff \`80938:67af2f06582d…\` and state \`5f9e79586f14…\`. This is
explicitly reported as compatibility reproduction, because v1 facts themselves did not name it.

One historical staging exception is bundled openly as
\`systema.transition-compatibility.staging-smelt-133187.v1\`. It applies only to staging genesis
\`8e6464aee7a9…\` and fact 133187/\`71574f27d27c…\`: admission remains with cause ruleset
\`378acbbfde1c…\`, while factual evolution uses integrity-checked artifact \`294fc9996caa…\` and
must reproduce the committed pre/strict/lived state hashes. It is fixed source data, not a flag or
general policy for selecting transitions; it is not configurable.

## Development and provenance

This repository is a generated distribution. \`FILES.sha256\` is the byte-sorted, exhaustive
inventory of every generated regular file except itself; SHA-256 of those exact manifest bytes is
the distribution identity. \`SOURCES.json\` identifies the generator, bundled core hash,
retained-corpus status, and the paths, modes, and digests of every generated output. Its versioned
\`SELF\` and \`MANIFEST\` sentinels break the otherwise unavoidable self-hash cycle; neither is an
unverified wildcard because \`FILES.sha256\` hashes \`SOURCES.json\` and an external identity hashes
\`FILES.sha256\`.

An immutable content-addressed installation deliberately contains no \`node_modules\`: adding an
install tree would change its exhaustive identity and make generator \`--check\` fail. A normal Git
checkout uses \`npm ci\` as shown above. Systema's operator path executes this exact distribution's
\`verify.ts\` with the TSX runtime from the separately sealed Constructum release; it never copies
dependencies into this distribution or substitutes the release's own verifier source.
Do not hand-edit \`src/core/\`, \`src/verifier/\`,
\`src/record/codec.ts\`, or \`verify.ts\`; those files are regenerated together so the verifier cannot silently drift from the
rules it claims to replay. See [CONTRIBUTING.md](CONTRIBUTING.md) for the supported workflow.

\`npm test\` typechecks the current verifier and current core. Content-addressed directories under
\`rulesets/\` are immutable historical programs: the verifier validates their manifest, file roster,
individual hashes, and aggregate address before loading them at replay time. They are intentionally
excluded from reinterpretation by the current TypeScript compiler.

## License

The verifier software is available under the [MIT License](LICENSE). The public ontology dataset has
a separate [CC0 dedication and historical-rights boundary](https://systema.quartermachines.website/data-license).
`

const CONTRIBUTING = `# Contributing

\`systema-verify\` is generated from the same core sources used to replay the Systema Constructum
record. Direct edits to \`src/core/\`, \`src/verifier/\`, \`src/record/codec.ts\`, \`verify.ts\`, or retained ruleset bundles
will be overwritten and can make the verifier's claims unreliable.

Use GitHub issues for reproducible verifier failures, compatibility reports, documentation defects,
or bounded feature proposals. Include the verifier commit, manifest URL or record cut, command,
exit code, and complete non-secret output.

Do not attach credentials, private keys, unpublished event tails, database exports, or personal
identifiers. Security-sensitive reports belong under [SECURITY.md](SECURITY.md), not in a public
issue.
`

const SECURITY = `# Security policy

## Reporting a vulnerability

Do not disclose credentials, private keys, unpublished record material, personal identifiers, or a
working exploit in a public issue.

Use GitHub private vulnerability reporting for this repository. Include the affected verifier
version, the smallest reproducible record or manifest, expected and observed behavior, and whether
the issue could make an invalid record appear verified or a valid record appear failed.

If private vulnerability reporting is unavailable, contact the repository owner through an
established private channel and reference this policy without publishing exploit details.

## Scope

High-priority reports include signature bypasses, incorrect replay, ruleset substitution, checkpoint
confusion, artifact-hash bypasses, and unsafe handling of remote record content. A disagreement with
an accepted ontology claim is not a verifier vulnerability.
`

function addGenerated(
  out: Map<string, GeneratedFile>,
  path: string,
  content: string,
  mode = 0o644,
): void {
  assertSafeRelativePath(path, "generated output")
  if (path.split(sep).some(component => !VERIFIER_COMPONENT.test(component))) {
    fail(`generated output cannot be represented safely in FILES.sha256: ${path}`)
  }
  if (out.has(path)) fail(`generator produced ${path} twice`)
  out.set(path, { content, mode })
}

function build(): Map<string, GeneratedFile> {
  validateOperatorRuntimeParity()
  const retainedCorpus = validateRetainedCorpus()
  const out = new Map<string, GeneratedFile>()
  for (const source of sources()) {
    const content = readSourceFile(join(REPO, source.from))
    // Only the CLI moves relative to its repository source path. Everything else, especially the
    // content-addressed retained corpus, must enter the distribution as exact source bytes.
    addGenerated(out, source.to, source.to === "verify.ts" ? rewrite(content) : content)
  }
  const hash = codeHash()
  // Keep the dependency manifest and lock together as generator inputs. Regeneration must never
  // consult the registry or silently select a newer toolchain: a verifier that strangers cannot
  // install byte-for-byte is not an independently reproducible verifier.
  addGenerated(out, "package.json", readSourceFile(join(PACKAGE_TEMPLATE_ROOT, "package.json")))
  addGenerated(out, "package-lock.json", readSourceFile(join(PACKAGE_TEMPLATE_ROOT, "package-lock.json")))
  addGenerated(out, "README.md", README(hash))
  addGenerated(out, "CONTRIBUTING.md", CONTRIBUTING)
  addGenerated(out, "SECURITY.md", SECURITY)
  addGenerated(out, "bin/systema-verify", BIN, 0o755)
  // The licence travels with the package. package.json has claimed MIT since this thing existed;
  // without the file that claim is a string in a manifest, and "all rights reserved" is what
  // actually applies — which would make a tool whose entire purpose is for OTHER PEOPLE to run
  // one that other people may not lawfully redistribute.
  addGenerated(out, "LICENSE", readSourceFile(join(REPO, "LICENSE")))
  addGenerated(out, ".gitignore", "node_modules/\n")
  addGenerated(out, "tsconfig.json", `{\n  "compilerOptions": {\n    "target": "ES2022",\n    "module": "Node16",\n    "strict": true,\n    "esModuleInterop": true,\n    "skipLibCheck": true,\n    "moduleResolution": "Node16"\n  },\n  "include": ["verify.ts", "src/**/*.ts"],\n  "exclude": ["node_modules", "rulesets"]\n}\n`)
  addGenerated(out, OWNERSHIP_MARKER_PATH, OWNERSHIP_MARKER)

  // SOURCES.json cannot contain its own digest, and it cannot contain FILES.sha256's digest because
  // FILES.sha256 in turn hashes SOURCES.json. The closed v3 provenance schema names those two
  // exceptional edges explicitly. FILES.sha256 is then generated last and hashes every other
  // output, including SOURCES.json; sha256(FILES.sha256) is the external distribution identity.
  const outputPaths = byteSorted([...out.keys(), SOURCES_PATH, FILES_PATH])
  const outputs: Record<string, { mode: string; sha256: string | null }> = {}
  for (const path of outputPaths) {
    const generated = out.get(path)
    outputs[path] = generated
      ? { mode: modeOf(generated.mode), sha256: sha256(generated.content) }
      : { mode: "0644", sha256: null }
  }
  const distribution = createHash("sha256")
  for (const path of outputPaths) {
    const output = outputs[path]
    const sentinel = PROVENANCE_SENTINELS[path as keyof typeof PROVENANCE_SENTINELS]
    distribution.update(path).update("\0").update(output.mode).update("\0")
      .update(output.sha256 ?? sentinel).update("\n")
  }
  addGenerated(out, SOURCES_PATH, JSON.stringify({
    schema: "systema.verify-package-sources.v3",
    generatedBy: "tools/build-verify-pkg.ts",
    generatorSha256: sha256(readSourceFile(SOURCE_GENERATOR_PATH)),
    codeHash: hash,
    packageLockSha256: sha256(out.get("package-lock.json")!.content),
    generatedFileCount: outputPaths.length,
    digestRecipe: PROVENANCE_DIGEST_RECIPE,
    distributionDigest: distribution.digest("hex"),
    retainedRulesets: retainedCorpus,
    sentinels: PROVENANCE_SENTINELS,
    outputs,
  }, null, 2) + "\n")

  let files = ""
  for (const path of byteSorted(out.keys())) {
    files += `${sha256(out.get(path)!.content)}  ${path}\n`
  }
  addGenerated(out, FILES_PATH, files)
  return out
}

interface Cli {
  destination: string
  check: boolean
}

interface ManagedInventory {
  files: Set<string>
  directories: Set<string>
}

function parseCli(args: string[]): Cli {
  let check = false
  const positional: string[] = []
  for (const arg of args) {
    if (arg === "--check") {
      if (check) fail("--check may be supplied only once")
      check = true
    } else if (arg.startsWith("-")) {
      fail(`unknown option: ${arg}`)
    } else {
      positional.push(arg)
    }
  }
  if (positional.length !== 1) {
    fail("usage: ./node_modules/.bin/tsx tools/build-verify-pkg.ts <empty-or-owned-destination> [--check]")
  }
  return { destination: resolve(positional[0]), check }
}

function expectedManagedDirectories(built: ReadonlyMap<string, GeneratedFile>): Set<string> {
  const expected = new Set<string>(MANAGED_TREES)
  for (const path of built.keys()) {
    if (!MANAGED_TREES.some(tree => path === tree || path.startsWith(`${tree}${sep}`))) continue
    let parent = dirname(path)
    while (parent !== ".") {
      expected.add(parent)
      parent = dirname(parent)
    }
  }
  return expected
}

/** Inventory managed destinations with lstat only. No symbolic link is ever traversed. */
function managedInventory(destination: string): ManagedInventory {
  const inventory: ManagedInventory = { files: new Set(), directories: new Set() }
  const walk = (relDir: string): void => {
    const absolute = join(destination, relDir)
    const rootInfo = lstatMaybe(absolute)
    if (!rootInfo) return
    if (rootInfo.isSymbolicLink() || !rootInfo.isDirectory()) {
      fail(`refusing unsafe generated-tree root: ${relDir}`)
    }
    inventory.directories.add(relDir)
    for (const name of readdirSync(absolute).sort()) {
      if (RESERVED_TOP_LEVEL.has(name)) fail(`refusing reserved entry inside generated tree: ${join(relDir, name)}`)
      const rel = join(relDir, name)
      const info = lstatSync(join(destination, rel))
      if (info.isSymbolicLink()) fail(`refusing symbolic link in generated tree: ${rel}`)
      if (info.isDirectory()) { walk(rel); continue }
      if (!info.isFile()) fail(`refusing non-regular file in generated tree: ${rel}`)
      inventory.files.add(rel)
    }
  }
  for (const tree of MANAGED_TREES) walk(tree)
  return inventory
}

function validateDestination(
  destination: string,
  built: ReadonlyMap<string, GeneratedFile>,
  check: boolean,
): ManagedInventory {
  if (isWithin(destination, REPO) || isWithin(REPO, destination)) {
    fail(`destination must not be the source repository, one of its ancestors, or inside it: ${destination}`)
  }
  assertNoSymlinkAncestors(destination, "destination")
  const entries = readdirSync(destination).sort()
  if (entries.length === 0) {
    if (check) fail(`cannot check an empty, unowned destination: ${destination}`)
    return { files: new Set(), directories: new Set() }
  }

  const marker = join(destination, OWNERSHIP_MARKER_PATH)
  assertRegularFile(marker, "verifier-package ownership marker")
  if (readFileSync(marker, "utf8") !== OWNERSHIP_MARKER) {
    fail(`destination has the wrong verifier-package ownership marker: ${destination}`)
  }

  const expectedTopLevel = new Set([...built.keys()].map(path => path.split(sep)[0]))
  for (const name of entries) {
    const absolute = join(destination, name)
    const info = lstatSync(absolute)
    if (info.isSymbolicLink()) fail(`refusing symbolic-link destination entry: ${name}`)
    if (RESERVED_TOP_LEVEL.has(name)) {
      if (name === "node_modules" && !info.isDirectory()) fail("destination node_modules is not a real directory")
      if (name === ".git" && !info.isDirectory() && !info.isFile()) fail("destination .git is not a regular file or directory")
      continue
    }
    if (!expectedTopLevel.has(name)) fail(`refusing unexpected top-level destination entry: ${name}`)
    if (MANAGED_TREES.includes(name as typeof MANAGED_TREES[number])) {
      if (!info.isDirectory()) fail(`generated-tree destination is not a real directory: ${name}`)
    } else if (!info.isFile()) {
      fail(`generated-file destination is not a real regular file: ${name}`)
    }
  }
  return managedInventory(destination)
}

function checkBuild(
  destination: string,
  built: ReadonlyMap<string, GeneratedFile>,
  inventory: ManagedInventory,
): void {
  const drift: string[] = []
  for (const [rel, generated] of built) {
    const path = join(destination, rel)
    const info = lstatMaybe(path)
    if (!info) { drift.push(`missing: ${rel}`); continue }
    if (info.isSymbolicLink() || !info.isFile()) { drift.push(`unsafe type: ${rel}`); continue }
    if (readFileSync(path, "utf8") !== generated.content) drift.push(`stale: ${rel}`)
    if ((info.mode & 0o777) !== generated.mode) {
      drift.push(`wrong mode: ${rel} (expected ${modeOf(generated.mode)}, found ${modeOf(info.mode)})`)
    }
  }
  const expectedFiles = new Set([...built.keys()].filter(path =>
    MANAGED_TREES.some(tree => path.startsWith(`${tree}${sep}`)),
  ))
  for (const path of [...inventory.files].sort()) {
    if (!expectedFiles.has(path)) drift.push(`unexpected: ${path}`)
  }
  const expectedDirectories = expectedManagedDirectories(built)
  for (const path of [...inventory.directories].sort()) {
    if (!expectedDirectories.has(path)) drift.push(`unexpected directory: ${path}`)
  }
  if (drift.length) {
    console.error(`systema-verify package is STALE — it would fold with a different law than the kingdom:\n  ${drift.join("\n  ")}`)
    console.error(`\nregenerate:  ./node_modules/.bin/tsx tools/build-verify-pkg.ts ${destination}`)
    process.exitCode = 1
    return
  }
  console.log(`systema-verify package is in step with src/core (codeHash ${codeHash().slice(0, 12)}…)`)
}

function writeBuild(destination: string, built: ReadonlyMap<string, GeneratedFile>): void {
  // A valid marker authorizes replacement only of these exact trees. Reserved repository state
  // and top-level files are never recursively removed. First-build ownership is recorded last, so
  // a failed partial build can never masquerade as a complete managed package.
  for (const tree of MANAGED_TREES) {
    const path = join(destination, tree)
    if (lstatMaybe(path)) rmSync(path, { recursive: true })
  }
  const ordered = [...built.entries()].filter(([path]) => path !== OWNERSHIP_MARKER_PATH && path !== FILES_PATH)
    .sort(([a], [b]) => a.localeCompare(b))
  for (const [rel, generated] of ordered) {
    const path = join(destination, rel)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, generated.content)
    chmodSync(path, generated.mode)
  }
  const files = built.get(FILES_PATH)!
  writeFileSync(join(destination, FILES_PATH), files.content)
  chmodSync(join(destination, FILES_PATH), files.mode)
  const marker = built.get(OWNERSHIP_MARKER_PATH)!
  writeFileSync(join(destination, OWNERSHIP_MARKER_PATH), marker.content)
  chmodSync(join(destination, OWNERSHIP_MARKER_PATH), marker.mode)
}

export function main(args = process.argv.slice(2)): void {
  const { destination, check } = parseCli(args)
  const built = build()
  const inventory = validateDestination(destination, built, check)

  if (check) {
    checkBuild(destination, built, inventory)
    return
  }
  writeBuild(destination, built)
  console.log(`built ${built.size} files into ${destination} (codeHash ${codeHash().slice(0, 12)}…)`)
}

if (require.main === module) main()
