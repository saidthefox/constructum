import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import { createHash } from "node:crypto"
import { join } from "node:path"
import { describe, expect, it } from "vitest"

const root = join(__dirname, "..", "..")

function sourceFiles(directory: string): string[] {
  return readdirSync(directory).flatMap(name => {
    const path = join(directory, name)
    return statSync(path).isDirectory() ? sourceFiles(path) : [path]
  })
}

describe("application container authority boundary", () => {
  it("starts the application without implicitly mutating the database schema", () => {
    const dockerfile = readFileSync(join(root, "Dockerfile"), "utf8")
    const command = dockerfile.split("\n").find(line => line.trimStart().startsWith("CMD ")) ?? ""
    expect(command).toContain('["npm", "start"]')
    expect(command).not.toContain("migrate")
  })

  it("pins the shared base image and defaults to an unprivileged runtime", () => {
    for (const name of ["Dockerfile", "Dockerfile.verifier"]) {
      const dockerfile = readFileSync(join(root, name), "utf8")
      expect(dockerfile, name).toMatch(/^FROM node:24-slim@sha256:[0-9a-f]{64}(?: AS [a-z-]+)?$/m)
      expect(dockerfile, name).toMatch(/^USER node$/m)
    }
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
    expect(pkg.engines).toEqual({ node: ">=24 <25" })
    expect(pkg.packageManager).toBe("npm@11.19.0")
    expect(pkg.allowScripts).toEqual({
      "@prisma/client@5.22.0": true,
      "@prisma/engines@5.22.0": true,
      "esbuild@0.28.2": true,
      "fsevents@2.3.3": true,
      "prisma@5.22.0": true,
      "unrs-resolver@1.12.2": true,
    })
    expect(readFileSync(join(root, ".npmrc"), "utf8")).toContain("strict-allow-scripts=true")
    expect(readFileSync(join(root, ".npmrc"), "utf8")).toContain("engine-strict=true")
    expect(readFileSync(join(root, ".npmrc"), "utf8")).toContain("audit=false")
  })

  it("ships the exact first-party MIT grant without mislabeling the whole application image", () => {
    const license = readFileSync(join(root, "LICENSE"), "utf8")
    expect(createHash("sha256").update(license).digest("hex"))
      .toBe("9252247221026434396bea78806a1fcd06ce66df2845028c393fec0caa1395da")
    const application = readFileSync(join(root, "Dockerfile"), "utf8")
    const verifier = readFileSync(join(root, "Dockerfile.verifier"), "utf8")
    expect(application).not.toContain("org.opencontainers.image.licenses")
    expect(application).toContain("org.systema.first-party-license.expression=MIT")
    expect(application).toContain("org.systema.first-party-license.scope=/app/LICENSE")
    expect(application).toContain("org.systema.third-party-compliance.path=/app/THIRD_PARTY_COMPLIANCE")
    expect(application).toContain("COPY LICENSE ./LICENSE")
    expect(verifier).not.toContain("org.opencontainers.image.licenses")
    expect(verifier).toContain("org.systema.first-party-license.expression=MIT")
    expect(verifier).toContain("org.systema.first-party-license.scope=/app/LICENSE")
    expect(verifier).toContain("COPY . .")
    expect(readFileSync(join(root, "Dockerfile.verifier.dockerignore"), "utf8"))
      .not.toMatch(/^LICENSE$/m)
  })

  it("does not convey unused Sharp/libvips or social-image rendering runtimes", () => {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
    const lock = JSON.parse(readFileSync(join(root, "package-lock.json"), "utf8"))
    const nextConfig = readFileSync(join(root, "next.config.ts"), "utf8")
    const dockerfile = readFileSync(join(root, "Dockerfile"), "utf8")
    const policy = JSON.parse(readFileSync(join(root, "third_party", "application-image", "runtime-policy.json"), "utf8"))

    expect(pkg.dependencies).not.toHaveProperty("sharp")
    expect(lock.packages[""].dependencies).not.toHaveProperty("sharp")
    expect(lock.packages["node_modules/next"].optionalDependencies.sharp).toBe("^0.35.3")
    expect(nextConfig).toContain("images: { unoptimized: true }")
    for (const path of sourceFiles(join(root, "src")).filter(path => /\.[cm]?[jt]sx?$/.test(path))) {
      const source = readFileSync(path, "utf8")
      expect(source, path).not.toMatch(/(?:from|require\s*\()\s*["'](?:next\/image|sharp)["']/)
      expect(source, path).not.toContain("/_next/image")
      expect(source, path).not.toContain("next/og")
      expect(source, path).not.toContain("@vercel/og")
      expect(source, path).not.toContain("ImageResponse")
      expect(path, path).not.toMatch(/(?:opengraph-image|twitter-image)/)
    }

    expect(policy.schema).toBe("systema.runtime-compliance-policy.v2")
    expect(policy.expectedPackageCount).toBe(65)
    expect(policy.expectedRosterSha256).toBe("a4ff1ff8e0cfdc03cc028d6b28d82bd1db198fc40057a728a9a62970a2135657")
    expect(policy.expectedLegalFileCount).toBe(187)
    expect(policy.expectedLegalFileRosterSha256).toBe("43c80ef2f3ee156adfc277de861fda285edbf586d31d085fdcb76296a3adb3fe")
    expect(policy.expectedEmbeddedManifestCount).toBe(452)
    expect(policy.expectedEmbeddedManifestRosterSha256).toBe("794875d8fb13a7691d0b4fc30cfdd230f52fa4a14e8b90a24d379c3e27d5af87")
    expect(policy.expectedGeneratedArtifactCount).toBe(1)
    expect(policy.expectedGeneratedArtifactRosterSha256).toBe("57e378b55eecea01dec53a9fb3a7b180cfa4a6e91d134c453a554bb2096f7d44")
    expect(policy.allowedLicenseExpressions).not.toContain("LGPL-3.0-or-later")
    expect(policy.allowedEmbeddedLicenseExpressions).not.toContain("MPL-2.0")
    expect(policy.excludedRuntimePackages).toEqual(expect.arrayContaining([
      expect.objectContaining({
        name: "@img/sharp-libvips-linux-x64",
        version: "1.3.3",
        license: "LGPL-3.0-or-later",
        integrity: "sha512-4vKmvAst9nrowcqquKFAyZJUDolUaIp8uRiN0mWFguJ1IplC9/pitXtlnnlU4aa/eJw3J7i67V+pwUL+wZGdsA==",
      }),
      expect.objectContaining({
        name: "@img/sharp-libvips-linuxmusl-x64",
        version: "1.3.3",
        license: "LGPL-3.0-or-later",
        integrity: "sha512-fj8Mv0HHfD1Rr+4I68+3agJynxDWtBFgicTbSOb9Bke6pIwzGcJ+RX/yHjmiEGFMCavY/dxvem7MyNaJF+wDiw==",
      }),
    ]))
    expect(policy.excludedEmbeddedPayloads).toEqual([
      expect.objectContaining({
        path: "node_modules/next/dist/compiled/@vercel/og",
        ownerPackagePath: "node_modules/next",
        ownerName: "next",
        ownerVersion: "16.3.3",
        name: "@vercel/og",
        version: "0.11.1",
        license: "MPL-2.0",
        manifestSha256: "9a36609740a2b848fe40672bf9bb8805542196fd5ec3722535cf619dbbd15f2a",
        fileCount: 12,
        treeSha256: "f69e680d348bed99df8c059a3443912e9505c6f704afbeff9ae1b439871c0ef0",
      }),
    ])
    expect(policy.prunedFeatureAudit.forbiddenSourceStrings).toEqual(expect.arrayContaining([
      "next/image", "/_next/image", "sharp", "next/og", "@vercel/og", "ImageResponse",
    ]))
    expect(policy.generatedArtifactTrees).toEqual([
      expect.objectContaining({
        path: "node_modules/.prisma",
        producerName: "@prisma/client",
        expectedFileCount: 13,
        expectedTreeSha256: "57d6178e33bfd6ceeb7c45d685c819c7c3c89db1b58177c7e7501d54bfb6d1ac",
      }),
    ])
    expect(dockerfile).toContain("FROM release-toolchain AS runtime-dependencies")
    expect(dockerfile).toContain("npm ci --omit=dev")
    expect(dockerfile).toContain("build-runtime-compliance.mjs")
    expect(dockerfile).toContain("THIRD_PARTY_COMPLIANCE/FILES.sha256")
    expect(dockerfile).toContain("--verify-pruned-features")
    expect(dockerfile).toContain("test ! -e node_modules/next/dist/compiled/@vercel/og")
    expect(dockerfile).toContain("-exec grep -lF '@vercel/og'")
    expect(dockerfile).toContain("-name 'sharp.node' -o -name 'libvips*'")
    expect(dockerfile).toMatch(/^FROM release-toolchain AS application-build$/m)
    expect(dockerfile).toMatch(/^FROM release-toolchain AS application$/m)
    expect(dockerfile).not.toContain("COPY --from=application-build /app /app")
    expect(dockerfile).toContain("COPY --from=runtime-dependencies /app/node_modules ./node_modules")
    expect(dockerfile).toContain("COPY --from=runtime-dependencies /app/THIRD_PARTY_COMPLIANCE ./THIRD_PARTY_COMPLIANCE")
  })

  it("retains a closed third-party notice inventory in the application image", () => {
    const dockerfile = readFileSync(join(root, "Dockerfile"), "utf8")
    const seal = readFileSync(join(root, "tools", "ops", "seal-release.sh"), "utf8")
    const build = readFileSync(join(root, "tools", "ops", "build-release-image.sh"), "utf8")
    const notice = readFileSync(join(root, "third_party", "application-image", "README.md"), "utf8")
    const expectedLicenses = new Map([
      ["idkit-MIT.txt", "ae0c4c6013dcfc740c7ebd35a0c3d42d162de51bb480cff42548685ee87a2659"],
      ["minikit-js-MIT.txt", "901d63b3f8141c9ed3584549741573cedbf84e8c4df8d21b63029abe9d7c84ef"],
      ["siwe-Apache-2.0.txt", "c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4"],
    ])
    for (const [name, expected] of expectedLicenses) {
      const bytes = readFileSync(join(root, "third_party", "application-image", "licenses", name))
      expect(createHash("sha256").update(bytes).digest("hex"), name).toBe(expected)
    }
    expect(dockerfile).toContain("COPY third_party/application-image ./third_party/application-image")
    expect(dockerfile).toContain("org.systema.first-party-license.scope=/app/LICENSE")
    expect(dockerfile).toContain("org.systema.third-party-compliance.path=/app/THIRD_PARTY_COMPLIANCE")
    expect(dockerfile).toMatch(/^\s+NODE_ENV=production \\$/m)
    expect(seal).toContain("third_party/application-image")
    expect(seal).toContain("tools/ops/build-runtime-compliance.mjs")
    expect(build).toContain("/app/THIRD_PARTY_COMPLIANCE")
    expect(build).toContain("sha256sum --quiet --strict -c FILES.sha256")
    expect(build).toContain("systema.runtime-compliance.v2")
    expect(build).toContain("org.opencontainers.image.licenses")
    expect(notice).toContain("recursively retains every publisher-supplied")
    expect(notice).toContain("inventories every embedded `package.json`")
    expect(notice).toMatch(/does not relicense\s+dependencies or the base image/)
    expect(notice).toContain("unused prebuilt")
    expect(notice).toContain("exact 12-file payload")
    expect(notice).toContain("no standard\nOCI whole-image `org.opencontainers.image.licenses` claim")
  })

  it("keeps only the shipped proof library under contracts/", () => {
    const readme = readFileSync(join(root, "contracts", "README.md"), "utf8")
    expect(readme).toContain("[MIT License](../LICENSE)")
    expect(readme).toContain("systema-contracts")
    expect(existsSync(join(root, "contracts", "tools", "forge-v3-proof.mjs"))).toBe(true)
    expect(existsSync(join(root, "contracts", "package.json"))).toBe(false)
    expect(existsSync(join(root, "contracts", "src"))).toBe(false)
  })

  it("does not turn a pinned base into a moving apt build", () => {
    for (const name of ["Dockerfile", "Dockerfile.verifier"]) {
      const dockerfile = readFileSync(join(root, name), "utf8")
      expect(dockerfile, name).toContain("snapshot.debian.org/archive/debian/20260421T000000Z")
      expect(dockerfile, name).toContain("snapshot.debian.org/archive/debian-security/20260421T000000Z")
      expect(dockerfile, name).toMatch(/openssl=[0-9][^\s\\]+/)
      expect(dockerfile, name).toMatch(/libssl3=[0-9][^\s\\]+/)
      expect(dockerfile, name).not.toMatch(/apt-get install[^\n]*\butil-linux\b/)
    }
  })

  it("keeps secrets and host debris out of image build context", () => {
    const ignore = readFileSync(join(root, ".dockerignore"), "utf8")
    expect(ignore).toMatch(/^\.env\.\*$/m)
    expect(ignore).toMatch(/^\*\*\/\._\*$/m)
    expect(ignore).toMatch(/^node_modules$/m)
    expect(ignore).toMatch(/^\.git$/m)
  })

  it("builds the app only from the sealed, release-bound source roster", () => {
    const dockerfile = readFileSync(join(root, "Dockerfile"), "utf8")
    const seal = readFileSync(join(root, "tools", "ops", "seal-release.sh"), "utf8")
    expect(dockerfile).toMatch(/^ARG SYSTEMA_RELEASE_ID$/m)
    expect(dockerfile).toMatch(/^ARG SYSTEMA_IMAGE_SOURCE_ID$/m)
    expect(dockerfile).toMatch(/^ARG SYSTEMA_VCS_REF$/m)
    expect(dockerfile).toMatch(/^ARG SYSTEMA_SOURCE_DATE_EPOCH$/m)
    expect(dockerfile).toContain("org.systema.image-source-manifest=$SYSTEMA_IMAGE_SOURCE_ID")
    expect(dockerfile).not.toMatch(/^COPY \. \.$/m)
    expect(dockerfile).toContain("COPY LICENSE ./LICENSE")
    expect(dockerfile).toContain("COPY RELEASE.json RELEASE.runtime.sha256 RELEASE.image-source.sha256 RELEASE.sha256 .release-id ./")
    expect(dockerfile).toContain("sha256sum --quiet --strict -c RELEASE.image-source.sha256")
    expect(dockerfile).toContain('test "$(sha256sum RELEASE.sha256 | awk')
    expect(dockerfile).toContain('test "$(sha256sum RELEASE.image-source.sha256 | awk')
    expect(dockerfile).toContain("SYSTEMA_BUILD_ID=$SYSTEMA_VCS_REF")
    expect(dockerfile).toContain("RUN ./tools/ops/verify-prisma-engine.sh")
    expect(dockerfile).toContain("RUN ./tools/ops/release-build.sh")
    expect(dockerfile).toContain("find -P /app -xdev -type d ! -perm -0005")
    expect(dockerfile).toContain("find -P /app -xdev -type f ! -perm -0004")
    expect(dockerfile).toContain("test -x node_modules/.bin/next")
    expect(dockerfile).not.toMatch(/find[^\n]+-exec chmod/)
    expect(dockerfile).not.toContain("RUN npm run build")
    expect(readFileSync(join(root, "next.config.ts"), "utf8")).toContain("generateBuildId")

    const releaseBuild = readFileSync(join(root, "tools", "ops", "release-build.sh"), "utf8")
    expect(releaseBuild).toContain("systema.next.preview-id.v1")
    expect(releaseBuild).toContain("systema.next.server-actions-key.v1")
    expect(releaseBuild).toContain("preview mode and Server Actions to remain disabled")
    expect(releaseBuild).toContain(".next/prerender-manifest.json")
    expect(releaseBuild).toContain("Next preview manifest has an unsupported shape")
    expect(releaseBuild).toContain("server-reference-manifest.json")
    expect(releaseBuild).toContain("rm -rf -- .next/cache .next/trace .next/trace-build")

    const generated = new Set([
      "RELEASE.json", "RELEASE.runtime.sha256", "RELEASE.image-source.sha256",
      "RELEASE.sha256", ".release-id",
    ])
    const imageInputs = seal.match(/image_inputs=\(\n([\s\S]*?)\n\)/)?.[1].trim().split(/\s+/) ?? []
    expect(imageInputs.length).toBeGreaterThan(0)
    const sealedInputs = new Set(imageInputs)
    for (const line of dockerfile.split("\n").filter(candidate => candidate.startsWith("COPY "))) {
      if (line.startsWith("COPY --from=")) continue
      const fields = line.trim().split(/\s+/).slice(1, -1)
      for (const source of fields) {
        if (!generated.has(source)) {
          expect(existsSync(join(root, source)), `Dockerfile COPY source does not exist: ${source}`).toBe(true)
          expect(sealedInputs.has(source), `Dockerfile COPY source is absent from the sealed image manifest: ${source}`).toBe(true)
        }
      }
    }
  })

  it("builds the verifier from an exhaustive committed archive, not a development checkout", () => {
    const dockerfile = readFileSync(join(root, "Dockerfile.verifier"), "utf8")
    const runner = readFileSync(join(root, "tools", "verifier-run.sh"), "utf8")
    const ignore = readFileSync(join(root, "Dockerfile.verifier.dockerignore"), "utf8")
    expect(dockerfile).toContain("sha256sum --quiet --strict -c .verifier-source.sha256")
    expect(dockerfile).toContain('test "$(cat .verifier-source-tree)" = "$VCS_TREE"')
    expect(runner).toContain('git archive --format=tar "$REV"')
    expect(runner).toContain('find -P . -xdev -type f ! -name .verifier-source.sha256')
    expect(runner).toContain('--metadata-file "$BUILD_METADATA"')
    expect(runner).toContain('systema_image_id_from_metadata "$BUILD_METADATA"')
    expect(runner).toContain("docker build --pull=false --provenance=false")
    expect(runner).toContain('docker image inspect --format')
    expect(runner).toContain('org.systema.first-party-license.expression')
    expect(runner).toContain('has("org.opencontainers.image.licenses") | not')
    expect(runner).toContain('"$IMAGE_ID" "$@"')
    expect(runner).toContain('exec 9<"$LOCK_DIR"')
    expect(runner).not.toContain("/tmp/systema-verifier-image.lock")
    expect(runner).toContain("network_mode=none")
    expect(runner).toContain("host networking requires a loopback DATABASE_URL")
    expect(runner).not.toContain('docker image inspect --format \'{{ index .Config.Labels "org.opencontainers.image.revision" }}\' "$IMAGE" 2>/dev/null')
    expect(runner).not.toContain('-f Dockerfile.verifier -t "$IMAGE" .')
    expect(ignore).not.toMatch(/^_analysis$/m)
  })

  it("prepares and builds releases through the pinned toolchain and immutable image ids", () => {
    const prepare = readFileSync(join(root, "tools", "ops", "prepare-release.sh"), "utf8")
    const build = readFileSync(join(root, "tools", "ops", "build-release-image.sh"), "utf8")
    expect(prepare).toContain("--platform linux/amd64 --target release-toolchain")
    expect(prepare).toContain("docker build --pull=false --provenance=false")
    expect(prepare).toContain('systema_image_id_from_metadata "$BUILD_METADATA"')
    expect(prepare).toContain('container[5]="none"')
    expect(prepare).toContain('"$TOOLCHAIN_IMAGE_ID" npm ci --include=dev')
    expect(prepare).toContain("./tools/ops/verify-prisma-engine.sh")
    expect(prepare).toContain("./tools/ops/release-build.sh")
    expect(prepare).toContain("normalize_release_modes")
    expect(prepare).toContain("-type f ! -perm /111 -exec chmod 0644")
    expect(build).toContain('systema_verify_full_manifest "$RELEASE"')
    expect(build).toContain('--build-arg "SYSTEMA_IMAGE_SOURCE_ID=$IMAGE_SOURCE_ID"')
    expect(build).toContain('docker image inspect --format')
    expect(build).toContain("docker build --pull=false --provenance=false")
    expect(build).toContain('systema_image_id_from_metadata "$BUILD_METADATA"')
    expect(build).not.toMatch(/docker build[^\n]+-t\s/)
  })
})
