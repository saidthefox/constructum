import { createHash } from "node:crypto"
import { execFileSync, spawnSync } from "node:child_process"
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, join, relative } from "node:path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { listRegularTree } from "../build-verify-pkg"
import { installedVerifierIdentity } from "../systema-verify"

const ROOT = join(__dirname, "..", "..")
const TEMPLATE = join(ROOT, "tools", "verify-package")
const BUILDER = join(ROOT, "tools", "build-verify-pkg.ts")
const TSX = join(ROOT, "node_modules", ".bin", "tsx")
const INSTALLED_RUNNER = join(ROOT, "tools", "ops", "run-installed-verifier.sh")
const MARKER = ".systema-verify-generated.json"
const UNRECOVERABLE = [
  "654b30879ad715cf701a95fa8c3eefcb10905c1ddf4e1d1fd128b055f32dc7cc",
  "7a1e29d2e8f61c6a8356410e6c7efb4bdb55bae1e9ec79f18b2b0e56f517d0bb",
]
const MISSING_SIDECARS = ["src/core/._forge-receipts.ts", "src/core/._protocol-v2.ts"]
const scratchPaths: string[] = []
let dest = ""

const sha256 = (value: string | Buffer): string => createHash("sha256").update(value).digest("hex")
const fileMode = (path: string): string => (lstatSync(path).mode & 0o777).toString(8).padStart(4, "0")

function scratch(label: string): string {
  const path = mkdtempSync(join(tmpdir(), `${label}-`))
  scratchPaths.push(path)
  return path
}

function invoke(args: string[]): string {
  return execFileSync(TSX, [BUILDER, ...args], { encoding: "utf8", stdio: "pipe" })
}

function rebuild(): void {
  invoke([dest])
}

function fileRoster(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name)
      const info = lstatSync(path)
      if (info.isSymbolicLink()) throw new Error(`unexpected symbolic link: ${path}`)
      if (info.isDirectory()) walk(path)
      else if (info.isFile()) out.push(relative(root, path))
      else throw new Error(`unexpected non-regular output: ${path}`)
    }
  }
  walk(root)
  return out.sort()
}

describe("standalone verifier generator", () => {
  beforeAll(() => {
    dest = scratch("systema-verify-generator")
    rebuild()
  })

  afterAll(() => {
    for (const path of scratchPaths.reverse()) rmSync(path, { recursive: true, force: true })
  })

  it("emits the reviewed manifest and lockfile as one reproducible install unit", () => {
    const manifest = JSON.parse(readFileSync(join(dest, "package.json"), "utf8"))
    const lock = JSON.parse(readFileSync(join(dest, "package-lock.json"), "utf8"))
    const templateLock = readFileSync(join(TEMPLATE, "package-lock.json"), "utf8")

    expect(readFileSync(join(dest, "package-lock.json"), "utf8")).toBe(templateLock)
    expect(lock.lockfileVersion).toBe(3)
    expect(lock.packages[""].dependencies).toEqual(manifest.dependencies)
    expect(lock.packages[""].devDependencies).toEqual(manifest.devDependencies)
    const operatorLock = JSON.parse(readFileSync(join(ROOT, "package-lock.json"), "utf8"))
    for (const runtimePath of [
      "node_modules/tsx",
      "node_modules/esbuild",
      "node_modules/@esbuild/linux-x64",
    ]) {
      expect(lock.packages[runtimePath], `${runtimePath} differs from the sealed operator runtime`)
        .toEqual(operatorLock.packages[runtimePath])
    }
    expect(manifest.dependencies.tsx).toBe(lock.packages["node_modules/tsx"].version)
    expect(readFileSync(join(dest, ".gitignore"), "utf8")).not.toContain("package-lock.json")
    expect(readFileSync(join(dest, "README.md"), "utf8")).toContain("npm ci")
    expect(readFileSync(join(dest, "README.md"), "utf8")).toContain(
      "systema.transition-compatibility.staging-smelt-133187.v1",
    )
    expect(readFileSync(join(dest, "README.md"), "utf8")).toContain("marked `unrecoverable`")
    expect(existsSync(join(dest, "src", "verifier", "mixed-record.ts"))).toBe(true)
    expect(existsSync(join(dest, "src", "verifier", "v1-compatibility.ts"))).toBe(true)
    expect(existsSync(join(dest, "src", "verifier", "transition-compatibility.ts"))).toBe(true)
    expect(existsSync(join(dest, "src", "record", "codec.ts"))).toBe(true)
    expect(existsSync(join(dest, "src", "codec.ts"))).toBe(false)
    expect(readFileSync(join(dest, "verify.ts"), "utf8")).toContain(
      'from "./src/verifier/mixed-record"',
    )
    expect(readFileSync(join(dest, "README.md"), "utf8")).toContain(
      "compatibility reproduction",
    )
    expect(readFileSync(join(dest, "bin", "systema-verify"), "utf8")).not.toContain(
      "SYSTEMA_VERIFY_NO_AUTORUN",
    )
  }, 20_000)

  it("records every generated path, mode, and content digest in reproducible provenance", () => {
    const provenance = JSON.parse(readFileSync(join(dest, "SOURCES.json"), "utf8"))
    const paths = Object.keys(provenance.outputs).sort()

    expect(provenance.schema).toBe("systema.verify-package-sources.v3")
    expect(provenance.generatedFileCount).toBe(paths.length)
    expect(fileRoster(dest)).toEqual(paths)
    expect(provenance.generatorSha256).toBe(sha256(readFileSync(BUILDER)))
    expect(provenance.packageLockSha256).toBe(sha256(readFileSync(join(dest, "package-lock.json"))))
    expect(provenance.sentinels).toEqual({
      "FILES.sha256": "MANIFEST",
      "SOURCES.json": "SELF",
    })

    const digest = createHash("sha256")
    for (const path of paths) {
      const evidence = provenance.outputs[path]
      expect(evidence.mode).toBe(fileMode(join(dest, path)))
      if (path === "SOURCES.json" || path === "FILES.sha256") expect(evidence.sha256).toBeNull()
      else expect(evidence.sha256).toBe(sha256(readFileSync(join(dest, path))))
      const sentinel = provenance.sentinels[path]
      digest.update(path).update("\0").update(evidence.mode).update("\0")
        .update(evidence.sha256 ?? sentinel).update("\n")
    }
    expect(provenance.distributionDigest).toBe(digest.digest("hex"))
    expect(provenance.outputs[MARKER].sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(provenance.outputs["bin/systema-verify"].mode).toBe("0755")

    const manifest = readFileSync(join(dest, "FILES.sha256"), "utf8")
    expect(manifest.endsWith("\n")).toBe(true)
    const manifestLines = manifest.slice(0, -1).split("\n")
    const manifestPaths = manifestLines.map(line => line.slice(66))
    expect(manifestPaths).toEqual(paths.filter(path => path !== "FILES.sha256"))
    expect(new Set(manifestPaths).size).toBe(manifestPaths.length)
    expect(manifestPaths).not.toContain("FILES.sha256")
    for (const line of manifestLines) {
      expect(line).toMatch(/^[0-9a-f]{64}  [A-Za-z0-9._/-]+$/)
      expect(line.slice(0, 64)).toBe(sha256(readFileSync(join(dest, line.slice(66)))))
    }
  }, 20_000)

  it("is an actual content-addressed distribution accepted by generator and install/publish gates", () => {
    const parent = scratch("systema-verify-content-addressed")
    const staged = join(parent, "staged")
    mkdirSync(staged)
    invoke([staged])
    const manifest = readFileSync(join(staged, "FILES.sha256"))
    expect(manifest).toEqual(readFileSync(join(dest, "FILES.sha256")))
    const identity = sha256(manifest)
    const leaf = join(parent, identity)
    renameSync(staged, leaf)

    expect(basename(leaf)).toBe(identity)
    expect(existsSync(join(leaf, "node_modules"))).toBe(false)
    expect(installedVerifierIdentity(leaf, false)).toEqual({
      distributionManifestSha256: identity,
      packagedCandidateSha256: JSON.parse(readFileSync(join(leaf, "SOURCES.json"), "utf8")).codeHash,
    })
    invoke([leaf, "--check"])
    const loadedFromLeaf = spawnSync(
      TSX,
      [join(leaf, "verify.ts"), "/unused", "--not-a-verifier-option"],
      { encoding: "utf8", env: { ...process.env, NODE_PATH: join(ROOT, "node_modules") } },
    )
    expect(loadedFromLeaf.status).toBe(2)
    expect(loadedFromLeaf.stderr).toContain("unknown verifier option: --not-a-verifier-option")
    const evidenceOutsideInstalledLeaf = spawnSync(
      TSX,
      [join(leaf, "verify.ts"), "/unused", "--ruleset-authorization-evidence", "production"],
      { encoding: "utf8", env: { ...process.env, NODE_PATH: join(ROOT, "node_modules") } },
    )
    expect(evidenceOutsideInstalledLeaf.status).toBe(2)
    expect(evidenceOutsideInstalledLeaf.stderr).toContain(
      "ruleset evidence requires the exact content-addressed installed verifier leaf",
    )
    const runner = readFileSync(INSTALLED_RUNNER, "utf8")
    expect(runner).toContain('systema_verify_full_manifest "$ROOT"')
    expect(runner).toContain("unset ESBUILD_BINARY_PATH NODE_OPTIONS TSX_TSCONFIG_PATH")
    expect(runner).toContain("for trusted_directory in / /opt /opt/systema /opt/systema/verifiers")
    expect(runner).toContain('TSX_TSCONFIG_PATH="$ROOT/tsconfig.json"')
    expect(runner).toContain('"$ROOT/node_modules/.bin/tsx" --no-cache "$ROOT/tools/build-verify-pkg.ts" "$VERIFY_PKG" --check')
    expect(runner).toContain('export NODE_PATH="$ROOT/node_modules"')
    expect(runner).toContain('export TSX_TSCONFIG_PATH="$VERIFY_PKG/tsconfig.json"')
    expect(runner).toContain('exec "$ROOT/node_modules/.bin/tsx" --no-cache "$VERIFY_PKG/verify.ts" "$@"')
    expect(runner).not.toContain('exec "$ROOT/node_modules/.bin/tsx" "$ROOT/tools/systema-verify.ts"')
    execFileSync("bash", ["-c", `
      set -euo pipefail
      . "$1"
      cd "$2"
      systema_verify_manifest "$2" FILES.sha256
      actual=$(find -P . -type f ! -name FILES.sha256 -printf '%P\\n' | LC_ALL=C sort)
      listed=$(cut -c67- FILES.sha256 | LC_ALL=C sort)
      test "$actual" = "$listed"
      test "$(basename "$2")" = "$(sha256sum FILES.sha256 | awk '{print $1}')"
    `, "bash", join(ROOT, "tools", "ops", "lib", "release-gate.sh"), leaf], { stdio: "pipe" })
  }, 30_000)

  it("derives the packaged candidate address from the installed current-core bytes", () => {
    const provenancePath = join(dest, "SOURCES.json")
    const provenance = JSON.parse(readFileSync(provenancePath, "utf8"))
    provenance.codeHash = "f".repeat(64)
    writeFileSync(provenancePath, `${JSON.stringify(provenance, null, 2)}\n`)
    const manifest = fileRoster(dest).filter(path => path !== "FILES.sha256").map(path =>
      `${sha256(readFileSync(join(dest, path)))}  ${path}\n`).join("")
    writeFileSync(join(dest, "FILES.sha256"), manifest)
    expect(() => installedVerifierIdentity(dest, false)).toThrow(
      "current core does not reproduce its packaged candidate address",
    )
    rebuild()
  }, 20_000)

  it("preserves and explicitly inventories the two unrecoverable retained artifacts", () => {
    const provenance = JSON.parse(readFileSync(join(dest, "SOURCES.json"), "utf8"))
    const index = JSON.parse(readFileSync(join(dest, "rulesets", "index.json"), "utf8"))
    expect(provenance.retainedRulesets.artifacts).toBe(index.artifacts.length)
    expect(provenance.retainedRulesets.unrecoverable.map((entry: { rulesetHash: string }) => entry.rulesetHash))
      .toEqual(UNRECOVERABLE)
    for (const hash of UNRECOVERABLE) {
      const entry = index.artifacts.find((candidate: { rulesetHash: string }) => candidate.rulesetHash === hash)
      expect(entry).toMatchObject({
        status: "unrecoverable",
        unrecoverable: { missingFiles: MISSING_SIDECARS },
      })
      expect(existsSync(join(dest, "rulesets", hash, "manifest.json"))).toBe(true)
      expect(existsSync(join(dest, "rulesets", hash, "src", "core", "protocol-v2.ts"))).toBe(true)
      expect(readFileSync(join(dest, "rulesets", hash, "manifest.json")))
        .toEqual(readFileSync(join(ROOT, "rulesets", hash, "manifest.json")))
      expect(readFileSync(join(dest, "rulesets", hash, "src", "core", "protocol-v2.ts")))
        .toEqual(readFileSync(join(ROOT, "rulesets", hash, "src", "core", "protocol-v2.ts")))
      for (const missing of MISSING_SIDECARS) {
        expect(existsSync(join(dest, "rulesets", hash, missing))).toBe(false)
      }
    }
  }, 20_000)

  it("binds the lockfile in provenance and rejects content or mode drift", () => {
    invoke([dest, "--check"])
    try {
      writeFileSync(join(dest, "package-lock.json"), "{}\n")
      expect(() => invoke([dest, "--check"])).toThrow()
    } finally {
      rebuild()
    }

    try {
      chmodSync(join(dest, "package-lock.json"), 0o600)
      expect(() => invoke([dest, "--check"])).toThrow()
    } finally {
      rebuild()
    }
    expect(fileMode(join(dest, "package-lock.json"))).toBe("0644")
  }, 20_000)

  it("rejects and prunes regular files outside the exact generated managed roster", () => {
    const stale = join(dest, "src", "verifier", "stale-copy.ts")
    writeFileSync(stale, "export const stale = true\n")
    expect(() => invoke([dest, "--check"])).toThrow()
    rebuild()
    expect(existsSync(stale)).toBe(false)
  }, 20_000)

  it("requires one explicit destination and rejects repository/root overlap read-only", () => {
    expect(() => invoke([])).toThrow()
    expect(() => invoke([dest, "--unknown"])).toThrow()
    const registryBefore = sha256(readFileSync(join(ROOT, "rulesets", "index.json")))
    expect(() => invoke([ROOT, "--check"])).toThrow()
    expect(() => invoke([dirname(ROOT), "--check"])).toThrow()
    expect(() => invoke(["/", "--check"])).toThrow()
    expect(sha256(readFileSync(join(ROOT, "rulesets", "index.json")))).toBe(registryBefore)
  }, 20_000)

  it("does not mutate arbitrary populated or wrong-marker destinations", () => {
    const arbitrary = scratch("systema-verify-arbitrary")
    const arbitrarySentinel = join(arbitrary, "keep-me.txt")
    writeFileSync(arbitrarySentinel, "untouched arbitrary bytes\n")
    expect(() => invoke([arbitrary])).toThrow()
    expect(readFileSync(arbitrarySentinel, "utf8")).toBe("untouched arbitrary bytes\n")
    expect(readdirSync(arbitrary)).toEqual(["keep-me.txt"])

    const wrong = scratch("systema-verify-wrong-marker")
    mkdirSync(join(wrong, "src"))
    const nestedSentinel = join(wrong, "src", "keep-me.txt")
    writeFileSync(nestedSentinel, "untouched owned-looking bytes\n")
    writeFileSync(join(wrong, MARKER), "{}\n")
    expect(() => invoke([wrong])).toThrow()
    expect(readFileSync(nestedSentinel, "utf8")).toBe("untouched owned-looking bytes\n")
    expect(readFileSync(join(wrong, MARKER), "utf8")).toBe("{}\n")
  }, 20_000)

  it("refuses unexpected top-level content even when the exact marker is present", () => {
    const sentinel = join(dest, "private-notes.txt")
    const lockBefore = sha256(readFileSync(join(dest, "package-lock.json")))
    try {
      writeFileSync(sentinel, "do not delete\n")
      expect(() => invoke([dest])).toThrow()
      expect(readFileSync(sentinel, "utf8")).toBe("do not delete\n")
      expect(sha256(readFileSync(join(dest, "package-lock.json")))).toBe(lockBefore)
    } finally {
      rmSync(sentinel, { force: true })
    }
  }, 20_000)

  it("refuses destination and generated-tree symlinks without touching their targets", () => {
    const external = scratch("systema-verify-external")
    const externalSentinel = join(external, "sentinel.txt")
    writeFileSync(externalSentinel, "external bytes\n")

    const aliasRoot = scratch("systema-verify-alias")
    const alias = join(aliasRoot, "destination")
    symlinkSync(dest, alias, "dir")
    expect(() => invoke([alias])).toThrow()
    expect(readFileSync(externalSentinel, "utf8")).toBe("external bytes\n")

    try {
      rmSync(join(dest, "package-lock.json"))
      symlinkSync(externalSentinel, join(dest, "package-lock.json"))
      expect(() => invoke([dest])).toThrow()
      expect(readFileSync(externalSentinel, "utf8")).toBe("external bytes\n")
    } finally {
      rmSync(join(dest, "package-lock.json"), { force: true })
      rebuild()
    }

    try {
      rmSync(join(dest, "src"), { recursive: true })
      symlinkSync(external, join(dest, "src"), "dir")
      expect(() => invoke([dest])).toThrow()
      expect(readFileSync(externalSentinel, "utf8")).toBe("external bytes\n")
    } finally {
      rmSync(join(dest, "src"), { force: true })
      rebuild()
    }

    try {
      const generated = join(dest, "src", "core", "types.ts")
      rmSync(generated)
      symlinkSync(externalSentinel, generated)
      expect(() => invoke([dest])).toThrow()
      expect(readFileSync(externalSentinel, "utf8")).toBe("external bytes\n")
    } finally {
      rmSync(join(dest, "src", "core", "types.ts"), { force: true })
      rebuild()
    }
  }, 20_000)

  it("never follows symbolic links while enumerating a source tree", () => {
    const source = scratch("systema-verify-source-tree")
    const external = scratch("systema-verify-source-target")
    writeFileSync(join(source, "regular.ts"), "export const regular = true\n")
    writeFileSync(join(external, "secret.ts"), "export const secret = true\n")
    symlinkSync(join(external, "secret.ts"), join(source, "linked.ts"))
    expect(() => listRegularTree(source)).toThrow(/symbolic link/)
    expect(readFileSync(join(external, "secret.ts"), "utf8")).toBe("export const secret = true\n")
  }, 20_000)

  it("preserves real reserved repository state across an authorized rebuild", () => {
    const gitSentinel = join(dest, ".git", "sentinel")
    const modulesSentinel = join(dest, "node_modules", "sentinel")
    mkdirSync(dirname(gitSentinel), { recursive: true })
    mkdirSync(dirname(modulesSentinel), { recursive: true })
    writeFileSync(gitSentinel, "git bytes\n")
    writeFileSync(modulesSentinel, "module bytes\n")
    rebuild()
    expect(readFileSync(gitSentinel, "utf8")).toBe("git bytes\n")
    expect(readFileSync(modulesSentinel, "utf8")).toBe("module bytes\n")
    rmSync(join(dest, ".git"), { recursive: true })
    rmSync(join(dest, "node_modules"), { recursive: true })
    invoke([dest, "--check"])
  }, 20_000)
})
