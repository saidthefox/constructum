import { createHash } from "node:crypto"
import { chmodSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { applicationReleaseId } from "./applicationRelease"

function releaseFixture(): { root: string; id: string } {
  const root = mkdtempSync(join(tmpdir(), "systema-app-release-"))
  const manifest = "0".repeat(64) + "  README.md\n"
  const id = createHash("sha256").update(manifest).digest("hex")
  writeFileSync(join(root, "RELEASE.sha256"), manifest)
  writeFileSync(join(root, ".release-id"), `${id}\n`)
  return { root, id }
}

describe("application release identity", () => {
  it("derives identity from the shipped full manifest", () => {
    const fixture = releaseFixture()
    expect(applicationReleaseId({
      root: fixture.root,
      required: true,
      configuredReleaseId: fixture.id,
    })).toBe(fixture.id)
  })

  it("permits a genuinely unsealed development tree only when no id is claimed", () => {
    const root = mkdtempSync(join(tmpdir(), "systema-app-unsealed-"))
    expect(applicationReleaseId({ root })).toBeNull()
    expect(() => applicationReleaseId({ root, configuredReleaseId: "a".repeat(64) }))
      .toThrow("no file-backed evidence")
  })

  it("rejects partial, malformed, mismatched, and symlink evidence", () => {
    const partial = mkdtempSync(join(tmpdir(), "systema-app-partial-"))
    writeFileSync(join(partial, ".release-id"), `${"a".repeat(64)}\n`)
    expect(() => applicationReleaseId({ root: partial })).toThrow("incomplete")

    const malformed = releaseFixture()
    writeFileSync(join(malformed.root, ".release-id"), malformed.id)
    expect(() => applicationReleaseId({ root: malformed.root })).toThrow("one lowercase sha256 line")

    const mismatched = releaseFixture()
    expect(() => applicationReleaseId({
      root: mismatched.root,
      configuredReleaseId: "b".repeat(64),
    })).toThrow("differs from shipped evidence")

    const linked = mkdtempSync(join(tmpdir(), "systema-app-linked-"))
    symlinkSync(join(mismatched.root, ".release-id"), join(linked, ".release-id"))
    symlinkSync(join(mismatched.root, "RELEASE.sha256"), join(linked, "RELEASE.sha256"))
    expect(() => applicationReleaseId({ root: linked })).toThrow("unreadable or unsafe")
  })

  it("enforces immutable evidence for production and staging", () => {
    const fixture = releaseFixture()
    chmodSync(join(fixture.root, ".release-id"), 0o666)
    expect(() => applicationReleaseId({
      root: fixture.root,
      required: true,
      enforceImmutable: true,
      configuredReleaseId: fixture.id,
    })).toThrow(/root-owned|read-only/)
  })
})
