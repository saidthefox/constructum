import { execFileSync, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { deflateSync } from "node:zlib"
import {
  chmodSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, it } from "vitest"
import { decodeLawbook, verifyLawbookBundle } from "../../src/lib/lawbookBundle"
import { buildLawbookDistribution, SERVED_LAWBOOK_ROSTER } from "../build-lawbook-distribution"

const ROOT = join(__dirname, "..", "..")
const BUILDER = join(ROOT, "tools", "build-lawbook-distribution.ts")
const TSX = join(ROOT, "node_modules", ".bin", "tsx")
const SOURCE_PATH = "shared/lawbook"
const LICENSE_PATH = `${SOURCE_PATH}/LICENSE`
const FIXTURE_TIME = 1_700_000_000
const scratchPaths: string[] = []

const CONTENT = {
  "LAWS-staging.md": "# Staging law fixture\n\nNot canonical law.\n",
  "LAWS.md": "# Production law fixture\n\nNot canonical law.\n",
  "SYSTEMA-CONSTRUCTUM-ORIENTATION.md": "# Orientation fixture\n\nFor tests only.\n",
  LICENSE: "Fixture-only first-party license text. This is not a project license choice.\n",
}

function scratch(label: string): string {
  const path = mkdtempSync(join(tmpdir(), `${label}-`))
  scratchPaths.push(path)
  return path
}

function runGit(repo: string, args: string[], timestamp = FIXTURE_TIME): string {
  return execFileSync("git", ["-C", repo, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_DATE: `${timestamp} +0000`,
      GIT_COMMITTER_DATE: `${timestamp} +0000`,
    },
    stdio: "pipe",
  }).trim()
}

function commit(repo: string, message: string, timestamp = FIXTURE_TIME): string {
  runGit(repo, ["add", "-A"], timestamp)
  runGit(repo, ["commit", "-q", "-m", message], timestamp)
  return runGit(repo, ["rev-parse", "HEAD"], timestamp)
}

function repository(options: { license?: boolean; objectFormat?: "sha1" | "sha256" } = {}): {
  repo: string
  commit: string
} {
  const repo = scratch("systema-lawbook-source")
  runGit(repo, ["init", "-q", `--object-format=${options.objectFormat ?? "sha1"}`])
  runGit(repo, ["config", "user.email", "fixture@example.invalid"])
  runGit(repo, ["config", "user.name", "Lawbook fixture"])
  const root = join(repo, SOURCE_PATH)
  mkdirSync(root, { recursive: true })
  for (const item of SERVED_LAWBOOK_ROSTER) writeFileSync(join(root, item.outputPath), CONTENT[item.outputPath])
  if (options.license !== false) writeFileSync(join(root, "LICENSE"), CONTENT.LICENSE)
  writeFileSync(join(root, "TRACKED-DRAFT.md"), "# Deliberately excluded tracked draft\n")
  return { repo, commit: commit(repo, "fixture source") }
}

function overwriteLooseGitObject(repo: string, oid: string, type: "blob" | "commit", bytes: Buffer): void {
  const objectPath = join(repo, ".git", "objects", oid.slice(0, 2), oid.slice(2))
  chmodSync(objectPath, 0o644)
  writeFileSync(objectPath, deflateSync(Buffer.concat([
    Buffer.from(`${type} ${bytes.length}\0`, "utf8"),
    bytes,
  ])))
}

function destination(label = "systema-lawbook-output"): string {
  return join(scratch(label), "distribution")
}

function options(repo: string, treeish: string, dest: string, check = false) {
  return {
    repo,
    treeish,
    sourcePath: SOURCE_PATH,
    licensePath: LICENSE_PATH,
    destination: dest,
    check,
  }
}

function sha256(value: Buffer | string): string {
  return createHash("sha256").update(value).digest("hex")
}

function fileNames(root: string): string[] {
  return readdirSync(root).sort((left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right)))
}

function manifestEntries(root: string): Array<{ sha256: string; path: string }> {
  const text = readFileSync(join(root, "FILES.sha256"), "utf8")
  expect(text.endsWith("\n")).toBe(true)
  return text.slice(0, -1).split("\n").map(line => ({ sha256: line.slice(0, 64), path: line.slice(66) }))
}

function built(repo: string, treeish: string): string {
  const dest = destination()
  buildLawbookDistribution(options(repo, treeish, dest))
  return dest
}

afterAll(() => {
  for (const path of scratchPaths.reverse()) rmSync(path, { recursive: true, force: true })
})

function rootRepository(): { repo: string; commit: string } {
  const repo = scratch("systema-lawbook-root-source")
  runGit(repo, ["init", "-q", "--object-format=sha1"])
  runGit(repo, ["config", "user.email", "fixture@example.invalid"])
  runGit(repo, ["config", "user.name", "Lawbook fixture"])
  for (const item of SERVED_LAWBOOK_ROSTER) writeFileSync(join(repo, item.outputPath), CONTENT[item.outputPath])
  writeFileSync(join(repo, "LICENSE"), CONTENT.LICENSE)
  writeFileSync(join(repo, "TRACKED-DRAFT.md"), "# Deliberately excluded tracked draft\n")
  return { repo, commit: commit(repo, "fixture root source") }
}

describe("deterministic public lawbook distribution", () => {
  it("builds from a repository whose root is the lawbook", () => {
    const fixture = rootRepository()
    const dest = destination()
    buildLawbookDistribution({ ...options(fixture.repo, fixture.commit, dest), sourcePath: ".", licensePath: "LICENSE" })
    expect(fileNames(dest)).toEqual([
      "FILES.sha256",
      "LAWS-staging.md",
      "LAWS.md",
      "LICENSE",
      "PROVENANCE.json",
      "SYSTEMA-CONSTRUCTUM-ORIENTATION.md",
    ])
    expect(fileNames(dest)).not.toContain("TRACKED-DRAFT.md")
    const provenance = JSON.parse(readFileSync(join(dest, "PROVENANCE.json"), "utf8"))
    expect(provenance.source).toMatchObject({
      path: ".",
      pathTree: runGit(fixture.repo, ["rev-parse", `${fixture.commit}^{tree}`]),
    })
    for (const entry of provenance.outputs) expect(entry.sourcePath).toBe(entry.outputPath)
    expect(() => buildLawbookDistribution({
      ...options(fixture.repo, fixture.commit, destination()), sourcePath: ".", licensePath: "shared/LICENSE",
    })).toThrow(/inside --source-path/)
    expect(() => buildLawbookDistribution({
      ...options(fixture.repo, fixture.commit, destination()), sourcePath: "lawbook", licensePath: "lawbook/LICENSE",
    })).toThrow(/repository root|legacy/)
  })

  it("exports exact reviewed Git-object bytes and excludes tracked and dirty drafts", () => {
    const fixture = repository()
    const sourceRoot = join(fixture.repo, SOURCE_PATH)
    writeFileSync(join(sourceRoot, "LAWS.md"), "dirty unreviewed replacement\n")
    writeFileSync(join(sourceRoot, "UNTRACKED-RATIFICATION-DRAFT.md"), "must never leave the workspace\n")

    const dest = built(fixture.repo, fixture.commit)
    expect(fileNames(dest)).toEqual([
      "FILES.sha256",
      "LAWS-staging.md",
      "LAWS.md",
      "LICENSE",
      "PROVENANCE.json",
      "SYSTEMA-CONSTRUCTUM-ORIENTATION.md",
    ])
    expect(readFileSync(join(dest, "LAWS.md"), "utf8")).toBe(CONTENT["LAWS.md"])
    expect(fileNames(dest)).not.toContain("TRACKED-DRAFT.md")
    expect(fileNames(dest)).not.toContain("UNTRACKED-RATIFICATION-DRAFT.md")

    const provenance = JSON.parse(readFileSync(join(dest, "PROVENANCE.json"), "utf8"))
    expect(provenance.schema).toBe("systema.lawbook-distribution-provenance.v1")
    expect(provenance.generatedBy).toBe("tools/build-lawbook-distribution.ts")
    expect(provenance.generatorSha256).toBe(sha256(readFileSync(BUILDER)))
    expect(provenance.source).toMatchObject({
      objectFormat: "sha1",
      commit: fixture.commit,
      tree: runGit(fixture.repo, ["rev-parse", `${fixture.commit}^{tree}`]),
      commitTimestamp: FIXTURE_TIME,
      path: SOURCE_PATH,
      pathTree: runGit(fixture.repo, ["rev-parse", `${fixture.commit}:${SOURCE_PATH}`]),
    })
    expect(provenance.outputs.map((entry: { outputPath: string }) => entry.outputPath)).toEqual([
      "LAWS-staging.md",
      "LAWS.md",
      "LICENSE",
      "SYSTEMA-CONSTRUCTUM-ORIENTATION.md",
    ])
    for (const entry of provenance.outputs) {
      expect(entry.sourcePath.startsWith(`${SOURCE_PATH}/`)).toBe(true)
      expect(entry.gitBlob).toMatch(/^[0-9a-f]{40}$/)
      expect(entry.sha256).toBe(sha256(readFileSync(join(dest, entry.outputPath))))
      expect(entry.bytes).toBe(readFileSync(join(dest, entry.outputPath)).length)
    }
  })

  it("emits the canonical exhaustive manifest accepted by current API and stack formats", () => {
    const fixture = repository()
    const dest = built(fixture.repo, fixture.commit)
    const entries = manifestEntries(dest)
    const paths = entries.map(entry => entry.path)
    expect(paths).toEqual([
      "LAWS-staging.md",
      "LAWS.md",
      "LICENSE",
      "PROVENANCE.json",
      "SYSTEMA-CONSTRUCTUM-ORIENTATION.md",
    ])
    expect(new Set(paths).size).toBe(paths.length)
    expect(paths).not.toContain("FILES.sha256")
    expect(paths).toEqual([...paths].sort((left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right))))
    for (const entry of entries) {
      expect(entry.sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(entry.sha256).toBe(sha256(readFileSync(join(dest, entry.path))))
    }
    expect(fileNames(dest).filter(path => path !== "FILES.sha256")).toEqual(paths)
    execFileSync("sha256sum", ["--quiet", "--strict", "-c", "FILES.sha256"], {
      cwd: dest,
      stdio: "pipe",
    })

    const manifest = readFileSync(join(dest, "FILES.sha256"))
    for (const selected of ["LAWS.md", "LAWS-staging.md"] as const) {
      const law = readFileSync(join(dest, selected))
      expect(decodeLawbook(law)).toBe(CONTENT[selected])
      expect(verifyLawbookBundle(`/laws/${selected}`, law, manifest)).toEqual({
        file: selected,
        contentSha256: sha256(law),
        filesManifestSha256: sha256(manifest),
      })
    }
  })

  it("reproduces bytes, normalized modes, timestamps, provenance, and identity", () => {
    const fixture = repository()
    const first = built(fixture.repo, fixture.commit)
    const second = built(fixture.repo, fixture.commit)
    const firstFiles = fileNames(first)
    expect(fileNames(second)).toEqual(firstFiles)
    for (const path of firstFiles) {
      expect(readFileSync(join(second, path))).toEqual(readFileSync(join(first, path)))
      expect(lstatSync(join(first, path)).mode & 0o777).toBe(0o644)
      expect(Math.round(lstatSync(join(first, path)).mtimeMs)).toBe(FIXTURE_TIME * 1000)
      expect(lstatSync(join(second, path)).mode & 0o777).toBe(0o644)
      expect(Math.round(lstatSync(join(second, path)).mtimeMs)).toBe(FIXTURE_TIME * 1000)
    }
    expect(lstatSync(first).mode & 0o777).toBe(0o755)
    expect(Math.round(lstatSync(first).mtimeMs)).toBe(FIXTURE_TIME * 1000)
    expect(sha256(readFileSync(join(second, "FILES.sha256"))))
      .toBe(sha256(readFileSync(join(first, "FILES.sha256"))))
    expect(() => buildLawbookDistribution(options(fixture.repo, fixture.commit, first, true))).not.toThrow()
  })

  it("supports and independently verifies SHA-256 Git object identities", () => {
    const fixture = repository({ objectFormat: "sha256" })
    const dest = built(fixture.repo, fixture.commit)
    const provenance = JSON.parse(readFileSync(join(dest, "PROVENANCE.json"), "utf8"))
    expect(provenance.source.objectFormat).toBe("sha256")
    expect(provenance.source.commit).toMatch(/^[0-9a-f]{64}$/)
    expect(provenance.source.tree).toMatch(/^[0-9a-f]{64}$/)
    expect(provenance.source.pathTree).toMatch(/^[0-9a-f]{64}$/)
    for (const output of provenance.outputs) expect(output.gitBlob).toMatch(/^[0-9a-f]{64}$/)
  })

  it("rejects object-store substitution instead of attributing bytes to a false Git identity", () => {
    const blobFixture = repository()
    const blob = runGit(blobFixture.repo, [
      "rev-parse",
      `${blobFixture.commit}:${SOURCE_PATH}/LAWS.md`,
    ])
    overwriteLooseGitObject(blobFixture.repo, blob, "blob", Buffer.from("substituted law bytes\n"))
    expect(() => buildLawbookDistribution(options(blobFixture.repo, blobFixture.commit, destination())))
      .toThrow("failed Git blob object identity verification")

    const commitFixture = repository()
    const commitBytes = execFileSync("git", [
      "-C",
      commitFixture.repo,
      "cat-file",
      "commit",
      commitFixture.commit,
    ])
    overwriteLooseGitObject(
      commitFixture.repo,
      commitFixture.commit,
      "commit",
      Buffer.concat([commitBytes, Buffer.from("unhashed substitution\n")]),
    )
    expect(() => buildLawbookDistribution(options(commitFixture.repo, commitFixture.commit, destination())))
      .toThrow()
  })

  it("requires an explicit committed first-party license and exact source root", () => {
    const noLicense = repository({ license: false })
    expect(() => buildLawbookDistribution(options(noLicense.repo, noLicense.commit, destination())))
      .toThrow("reviewed source is missing")

    const fixture = repository()
    expect(() => buildLawbookDistribution({
      ...options(fixture.repo, fixture.commit, destination()),
      licensePath: `${SOURCE_PATH}/LAWS.md`,
    })).toThrow("LICENSE or LICENSE.*")
    expect(() => buildLawbookDistribution({
      ...options(fixture.repo, fixture.commit, destination()),
      licensePath: "LICENSE",
    })).toThrow("inside --source-path")
    expect(() => buildLawbookDistribution({
      ...options(fixture.repo, fixture.commit, destination()),
      sourcePath: "other/lawbook",
      licensePath: "other/lawbook/LICENSE",
    })).toThrow(/lawbook repository root/)
  })

  it("rejects symbolic links, gitlinks, executable files, invalid UTF-8, and non-commit treeish inputs", () => {
    const linked = repository()
    rmSync(join(linked.repo, SOURCE_PATH, "LAWS.md"))
    symlinkSync("LAWS-staging.md", join(linked.repo, SOURCE_PATH, "LAWS.md"))
    const linkedCommit = commit(linked.repo, "linked source", FIXTURE_TIME + 1)
    expect(() => buildLawbookDistribution(options(linked.repo, linkedCommit, destination())))
      .toThrow("must not be a symbolic link")

    const executable = repository()
    chmodSync(join(executable.repo, SOURCE_PATH, "LAWS.md"), 0o755)
    const executableCommit = commit(executable.repo, "executable source", FIXTURE_TIME + 1)
    expect(() => buildLawbookDistribution(options(executable.repo, executableCommit, destination())))
      .toThrow("non-executable mode 100644")

    const malformed = repository()
    writeFileSync(join(malformed.repo, SOURCE_PATH, "LAWS.md"), Buffer.from([0xff, 0xfe]))
    const malformedCommit = commit(malformed.repo, "invalid text", FIXTURE_TIME + 1)
    expect(() => buildLawbookDistribution(options(malformed.repo, malformedCommit, destination())))
      .toThrow()

    const gitlinked = repository()
    runGit(gitlinked.repo, [
      "update-index",
      "--add",
      "--cacheinfo",
      `160000,${gitlinked.commit},${SOURCE_PATH}/LAWS.md`,
    ], FIXTURE_TIME + 1)
    runGit(gitlinked.repo, ["commit", "-q", "-m", "gitlink source"], FIXTURE_TIME + 1)
    const gitlinkCommit = runGit(gitlinked.repo, ["rev-parse", "HEAD"])
    expect(() => buildLawbookDistribution(options(gitlinked.repo, gitlinkCommit, destination())))
      .toThrow("regular Git blob")

    const fixture = repository()
    const tree = runGit(fixture.repo, ["rev-parse", `${fixture.commit}^{tree}`])
    expect(() => buildLawbookDistribution(options(fixture.repo, tree, destination())))
      .toThrow("reviewed commit")
  })

  it("accepts an empty destination and refuses non-empty or linked authority paths", () => {
    const fixture = repository()
    const empty = destination()
    mkdirSync(empty)
    expect(() => buildLawbookDistribution(options(fixture.repo, fixture.commit, empty))).not.toThrow()

    const nonempty = destination()
    mkdirSync(nonempty)
    writeFileSync(join(nonempty, "keep.txt"), "owned by someone else\n")
    expect(() => buildLawbookDistribution(options(fixture.repo, fixture.commit, nonempty)))
      .toThrow("must be empty")
    expect(readFileSync(join(nonempty, "keep.txt"), "utf8")).toBe("owned by someone else\n")

    const parent = scratch("systema-lawbook-linked-destination")
    const target = join(parent, "target")
    mkdirSync(target)
    const linked = join(parent, "linked")
    symlinkSync(target, linked)
    expect(() => buildLawbookDistribution(options(fixture.repo, fixture.commit, linked)))
      .toThrow("symbolic-link")

    const repoLink = join(parent, "repo-link")
    symlinkSync(fixture.repo, repoLink)
    expect(() => buildLawbookDistribution(options(repoLink, fixture.commit, destination())))
      .toThrow("symbolic-link")
    expect(() => buildLawbookDistribution(options(fixture.repo, fixture.commit, "relative-output")))
      .toThrow("absolute path")
  })

  it("check mode rejects missing, extra, linked, special, mode-drifted, timestamp-drifted, and changed paths", () => {
    const fixture = repository()
    const mutate = (change: (dest: string) => void, expected: string, normalizeRoot = true): void => {
      const dest = built(fixture.repo, fixture.commit)
      change(dest)
      if (normalizeRoot) {
        const normalized = new Date(FIXTURE_TIME * 1000)
        utimesSync(dest, normalized, normalized)
      }
      expect(() => buildLawbookDistribution(options(fixture.repo, fixture.commit, dest, true))).toThrow(expected)
    }
    mutate(dest => rmSync(join(dest, "LICENSE")), "missing or extra")
    mutate(dest => writeFileSync(join(dest, "EXTRA"), "extra\n"), "missing or extra")
    mutate(dest => {
      rmSync(join(dest, "LICENSE"))
      symlinkSync("LAWS.md", join(dest, "LICENSE"))
    }, "symbolic link")
    mutate(dest => {
      rmSync(join(dest, "LICENSE"))
      execFileSync("mkfifo", [join(dest, "LICENSE")])
    }, "non-regular")
    mutate(dest => chmodSync(join(dest, "LICENSE"), 0o600), "mode differs")
    mutate(dest => chmodSync(join(dest, "LICENSE"), 0o4644), "mode differs")
    mutate(dest => {
      const alias = join(scratch("systema-lawbook-hard-link"), "LICENSE.alias")
      linkSync(join(dest, "LICENSE"), alias)
    }, "hard-linked file")
    mutate(dest => utimesSync(join(dest, "LICENSE"), new Date(0), new Date(0)), "timestamp differs")
    mutate(dest => {
      const path = join(dest, "LAWS.md")
      const bytes = readFileSync(path)
      bytes[0] ^= 1
      writeFileSync(path, bytes)
      const normalized = new Date(FIXTURE_TIME * 1000)
      utimesSync(path, normalized, normalized)
    }, "bytes differ")
    mutate(dest => chmodSync(dest, 0o700), "root mode")
    mutate(dest => utimesSync(dest, new Date(0), new Date(0)), "root timestamp", false)
  })

  it("CLI requires every explicit authority input and reports only resolved identities", () => {
    const fixture = repository()
    const dest = destination()
    const result = spawnSync(TSX, [
      BUILDER,
      "--repo", fixture.repo,
      "--treeish", fixture.commit,
      "--source-path", SOURCE_PATH,
      "--license-path", LICENSE_PATH,
      "--dest", dest,
    ], { encoding: "utf8", stdio: "pipe" })
    expect(result.status, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual({
      schema: "systema.lawbook-distribution-build.v1",
      sourceCommit: fixture.commit,
      sourceTree: runGit(fixture.repo, ["rev-parse", `${fixture.commit}^{tree}`]),
      filesManifestSha256: sha256(readFileSync(join(dest, "FILES.sha256"))),
    })
    const missing = spawnSync(TSX, [BUILDER, "--repo", fixture.repo], { encoding: "utf8", stdio: "pipe" })
    expect(missing.status).toBe(1)
    expect(missing.stderr).toContain("LAWBOOK BUILD REFUSED")
    expect(missing.stderr).toContain("usage:")
  })
})
