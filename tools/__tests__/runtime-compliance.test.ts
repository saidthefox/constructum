import { createHash } from "node:crypto"
import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { describe, expect, it } from "vitest"

const script = join(__dirname, "..", "ops", "build-runtime-compliance.mjs")
const integrity = "sha512-Zml4dHVyZQ=="

function rosterSha(packages: Array<{ path: string; name: string; version: string; license: string; integrity: string }>) {
  const canonical = `${packages
    .sort((a, b) => a.path.localeCompare(b.path))
    .map(item => [item.path, item.name, item.version, item.license, item.integrity].join("\0"))
    .join("\n")}\n`
  return createHash("sha256").update(canonical).digest("hex")
}

function legalRosterSha(files: Array<{ ownerPackagePath: string; path: string; bytes: string }>) {
  const canonical = files
    .sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)))
    .map(item => [item.ownerPackagePath, item.path, createHash("sha256").update(item.bytes).digest("hex")].join("\0") + "\n")
    .join("")
  return createHash("sha256").update(canonical).digest("hex")
}

function embeddedRosterSha(files: Array<{
  ownerPackagePath: string
  path: string
  bytes: string
  name: string | null
  version: string | null
  license: string | null
}>) {
  const canonical = files
    .sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)))
    .map(item => `${JSON.stringify([
      item.ownerPackagePath,
      item.path,
      createHash("sha256").update(item.bytes).digest("hex"),
      item.name,
      item.version,
      item.license,
    ])}\n`)
    .join("")
  return createHash("sha256").update(canonical).digest("hex")
}

function payloadTreeSha(files: Array<{ path: string; bytes: string }>) {
  const canonical = files
    .sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)))
    .map(item => `${createHash("sha256").update(item.bytes).digest("hex")}\0${item.path}\n`)
    .join("")
  return createHash("sha256").update(canonical).digest("hex")
}

function fixture(options: { sharp?: boolean; embeddedPayload?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), "systema-runtime-compliance-"))
  const application = {
    path: "node_modules/example",
    name: "example",
    version: "1.0.0",
    license: "MIT",
    integrity,
  }
  mkdirSync(join(root, application.path), { recursive: true })
  writeFileSync(join(root, application.path, "package.json"), JSON.stringify(application))
  const rootLicense = "Copyright fixture\n\nMIT fixture grant\n"
  const nestedNotice = "Copyright nested fixture\n"
  const embeddedManifest = JSON.stringify({ name: "vendored-fixture", version: "2.0.0", license: "MIT" })
  const generatedManifest = JSON.stringify({ name: "generated-fixture", version: "1.0.0" })
  const generatedEngine = "exact generated engine fixture\n"
  writeFileSync(join(root, application.path, "LICENSE"), rootLicense)
  mkdirSync(join(root, application.path, "vendor"), { recursive: true })
  writeFileSync(join(root, application.path, "vendor", "CopyrightNotice.txt"), nestedNotice)
  writeFileSync(join(root, application.path, "vendor", "package.json"), embeddedManifest)
  writeFileSync(join(root, application.path, "engine.bin"), generatedEngine)
  mkdirSync(join(root, "node_modules", ".prisma", "client"), { recursive: true })
  writeFileSync(join(root, "node_modules", ".prisma", "client", "package.json"), generatedManifest)
  writeFileSync(join(root, "node_modules", ".prisma", "client", "engine.bin"), generatedEngine)
  const legalFiles = [
    { ownerPackagePath: application.path, path: `${application.path}/LICENSE`, bytes: rootLicense },
    { ownerPackagePath: application.path, path: `${application.path}/vendor/CopyrightNotice.txt`, bytes: nestedNotice },
  ]
  const embeddedManifests = [
    {
      ownerPackagePath: application.path,
      path: `${application.path}/vendor/package.json`,
      bytes: embeddedManifest,
      name: "vendored-fixture",
      version: "2.0.0",
      license: "MIT",
    },
    {
      ownerPackagePath: application.path,
      path: "node_modules/.prisma/client/package.json",
      bytes: generatedManifest,
      name: "generated-fixture",
      version: "1.0.0",
      license: null,
    },
  ]
  const generatedFiles = [
    { path: "client/engine.bin", bytes: generatedEngine },
    { path: "client/package.json", bytes: generatedManifest },
  ]
  const generatedTreeSha = payloadTreeSha(generatedFiles)
  const packages: Record<string, object> = {
    "": { name: "fixture", version: "1.0.0" },
    [application.path]: { version: application.version, integrity, resolved: "https://invalid.example/example.tgz" },
  }
  const excluded = [] as object[]
  const excludedEmbedded = [] as object[]
  if (options.sharp) {
    const path = "node_modules/sharp"
    mkdirSync(join(root, path), { recursive: true })
    writeFileSync(join(root, path, "package.json"), JSON.stringify({ name: "sharp", version: "9.9.9", license: "Apache-2.0" }))
    packages[path] = { version: "9.9.9", integrity }
    excluded.push({ path, name: "sharp", version: "9.9.9", license: "Apache-2.0", integrity, reason: "fixture" })
  }
  if (options.embeddedPayload) {
    const path = join(application.path, "dist", "compiled", "renderer")
    const manifest = JSON.stringify({ name: "renderer", version: "3.0.0", license: "MPL-2.0" })
    const implementation = "export const renderer = true\n"
    const license = "Mozilla Public License Version 2.0\n"
    mkdirSync(join(root, path), { recursive: true })
    writeFileSync(join(root, path, "package.json"), manifest)
    writeFileSync(join(root, path, "renderer.js"), implementation)
    writeFileSync(join(root, path, "LICENSE"), license)
    const files = [
      { path: "LICENSE", bytes: license },
      { path: "package.json", bytes: manifest },
      { path: "renderer.js", bytes: implementation },
    ]
    excludedEmbedded.push({
      path,
      ownerPackagePath: application.path,
      ownerName: application.name,
      ownerVersion: application.version,
      ownerIntegrity: integrity,
      name: "renderer",
      version: "3.0.0",
      license: "MPL-2.0",
      manifestSha256: createHash("sha256").update(manifest).digest("hex"),
      fileCount: files.length,
      treeSha256: payloadTreeSha(files),
      reason: "fixture",
    })
  }
  writeFileSync(join(root, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages }))
  mkdirSync(join(root, "third_party", "application-image", "licenses"), { recursive: true })
  writeFileSync(join(root, "third_party", "application-image", "README.md"), "fixture notice\n")
  writeFileSync(join(root, "next.config.ts"), "export default { images: { unoptimized: true } }\n")
  mkdirSync(join(root, "src"), { recursive: true })
  writeFileSync(join(root, "src", "safe.ts"), "export const safe = true\n")
  writeFileSync(join(root, "third_party", "application-image", "runtime-policy.json"), JSON.stringify({
    schema: "systema.runtime-compliance-policy.v2",
    target: { fixture: true },
    expectedPackageCount: 1,
    expectedRosterSha256: rosterSha([application]),
    expectedLegalFileCount: legalFiles.length,
    expectedLegalFileRosterSha256: legalRosterSha(legalFiles),
    expectedEmbeddedManifestCount: embeddedManifests.length,
    expectedEmbeddedManifestRosterSha256: embeddedRosterSha(embeddedManifests),
    expectedGeneratedArtifactCount: 1,
    expectedGeneratedArtifactRosterSha256: createHash("sha256")
      .update(`node_modules/.prisma\0${generatedFiles.length}\0${generatedTreeSha}\n`)
      .digest("hex"),
    allowedLicenseExpressions: ["MIT"],
    allowedEmbeddedLicenseExpressions: ["MIT"],
    excludedRuntimePackages: excluded,
    excludedEmbeddedPayloads: excludedEmbedded,
    prunedFeatureAudit: {
      requiredText: [{ path: "next.config.ts", includes: "images: { unoptimized: true }" }],
      forbiddenSourceStrings: ["next/og", "@vercel/og", "ImageResponse"],
      forbiddenSourcePathFragments: ["opengraph-image", "twitter-image"],
    },
    generatedArtifactTrees: [{
      path: "node_modules/.prisma",
      producerPackagePath: application.path,
      producerName: application.name,
      producerVersion: application.version,
      producerIntegrity: integrity,
      expectedFileCount: generatedFiles.length,
      expectedTreeSha256: generatedTreeSha,
      expectedPackageManifests: [{
        path: "client/package.json",
        sha256: createHash("sha256").update(generatedManifest).digest("hex"),
        name: "generated-fixture",
        version: "1.0.0",
        license: null,
      }],
      exactCopies: [{
        path: "client/engine.bin",
        sourcePath: `${application.path}/engine.bin`,
        sha256: createHash("sha256").update(generatedEngine).digest("hex"),
      }],
    }],
    licenseFallbacks: {},
    requiredBaseNotices: [],
  }))
  return root
}

function run(root: string) {
  execFileSync(process.execPath, [script, "--root", root, "--output", join(root, "THIRD_PARTY_COMPLIANCE")])
}

describe("runtime compliance generator", () => {
  it("emits a deterministic manifest for an exact runtime roster", () => {
    const root = fixture()
    run(root)
    const output = join(root, "THIRD_PARTY_COMPLIANCE")
    const inventory = JSON.parse(readFileSync(join(output, "npm-packages.json"), "utf8"))
    expect(inventory.packageCount).toBe(1)
    expect(inventory.legalFileCount).toBe(2)
    expect(inventory.embeddedManifestCount).toBe(2)
    expect(inventory.generatedArtifactCount).toBe(1)
    expect(inventory.packages[0]).toMatchObject({ name: "example", version: "1.0.0", license: "MIT", integrity })
    expect(inventory.packages[0].licenseEvidence).toEqual(expect.arrayContaining([
      expect.objectContaining({ source: "node_modules/example/LICENSE" }),
      expect.objectContaining({ source: "node_modules/example/vendor/CopyrightNotice.txt" }),
    ]))
    expect(inventory.embeddedPackageManifests).toEqual(expect.arrayContaining([
      expect.objectContaining({
        path: "node_modules/example/vendor/package.json",
        name: "vendored-fixture",
        version: "2.0.0",
        license: "MIT",
      }),
      expect.objectContaining({
        path: "node_modules/.prisma/client/package.json",
        name: "generated-fixture",
        license: null,
      }),
    ]))
    expect(inventory.generatedArtifacts[0]).toMatchObject({
      path: "node_modules/.prisma",
      producerName: "example",
      fileCount: 2,
    })
    execFileSync("sha256sum", ["--quiet", "--strict", "-c", "FILES.sha256"], { cwd: output })
  })

  it("removes only an exact reviewed Sharp package before inventory", () => {
    const root = fixture({ sharp: true })
    run(root)
    expect(existsSync(join(root, "node_modules", "sharp"))).toBe(false)
  })

  it("removes only an exact reviewed embedded payload before inventory", () => {
    const root = fixture({ embeddedPayload: true })
    run(root)
    expect(existsSync(join(root, "node_modules", "example", "dist", "compiled", "renderer"))).toBe(false)
    const inventory = JSON.parse(readFileSync(join(root, "THIRD_PARTY_COMPLIANCE", "npm-packages.json"), "utf8"))
    expect(inventory.embeddedPackageManifests).toHaveLength(2)
    expect(inventory.excludedEmbeddedPayloads[0]).toMatchObject({ name: "renderer", license: "MPL-2.0" })
  })

  it("fails closed when the installed roster changes", () => {
    const root = fixture()
    const path = join(root, "node_modules", "surprise")
    mkdirSync(path)
    writeFileSync(join(path, "package.json"), JSON.stringify({ name: "surprise", version: "1.0.0", license: "MIT" }))
    writeFileSync(join(path, "LICENSE"), "MIT fixture\n")
    const lockPath = join(root, "package-lock.json")
    const lock = JSON.parse(readFileSync(lockPath, "utf8"))
    lock.packages["node_modules/surprise"] = { version: "1.0.0", integrity }
    writeFileSync(lockPath, JSON.stringify(lock))
    const result = spawnSync(process.execPath, [script, "--root", root, "--output", join(root, "THIRD_PARTY_COMPLIANCE")], { encoding: "utf8" })
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain("runtime package roster changed")
  })

  it("fails closed when a license declaration changes", () => {
    const root = fixture()
    const manifest = join(root, "node_modules", "example", "package.json")
    writeFileSync(manifest, JSON.stringify({ name: "example", version: "1.0.0", license: "LGPL-3.0-or-later" }))
    const result = spawnSync(process.execPath, [script, "--root", root, "--output", join(root, "THIRD_PARTY_COMPLIANCE")], { encoding: "utf8" })
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain("unreviewed license")
  })

  it("fails closed on an unreviewed embedded license declaration", () => {
    const root = fixture()
    const manifest = join(root, "node_modules", "example", "vendor", "package.json")
    writeFileSync(manifest, JSON.stringify({ name: "vendored-fixture", version: "2.0.0", license: "MPL-2.0" }))
    const result = spawnSync(process.execPath, [script, "--root", root, "--output", join(root, "THIRD_PARTY_COMPLIANCE")], { encoding: "utf8" })
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain("unreviewed embedded license")
  })

  it("fails closed when a publisher legal artifact changes", () => {
    const root = fixture()
    writeFileSync(join(root, "node_modules", "example", "vendor", "CopyrightNotice.txt"), "changed notice\n")
    const result = spawnSync(process.execPath, [script, "--root", root, "--output", join(root, "THIRD_PARTY_COMPLIANCE")], { encoding: "utf8" })
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain("publisher legal-file roster changed")
  })

  it("fails closed when a generated runtime artifact changes", () => {
    const root = fixture()
    writeFileSync(join(root, "node_modules", ".prisma", "client", "engine.bin"), "changed generated engine\n")
    const result = spawnSync(process.execPath, [script, "--root", root, "--output", join(root, "THIRD_PARTY_COMPLIANCE")], { encoding: "utf8" })
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain("generated artifact tree changed")
  })

  it("accepts the reviewed pruned-feature boundary and rejects a newly used feature", () => {
    const root = fixture()
    execFileSync(process.execPath, [script, "--root", root, "--verify-pruned-features"])
    writeFileSync(join(root, "src", "unsafe.ts"), "import { ImageResponse } from 'next/og'\n")
    const result = spawnSync(process.execPath, [script, "--root", root, "--verify-pruned-features"], { encoding: "utf8" })
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain("source requires a pruned runtime feature")
  })
})
