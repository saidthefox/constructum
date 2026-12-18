import { createHash } from "node:crypto"
import { execFileSync, spawnSync } from "node:child_process"
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import {
  buildRulesetAuthorizationEvidence,
  installedVerifierIdentity,
} from "../systema-verify"

const ROOT = join(__dirname, "..", "..")
const STACK_LIB = join(ROOT, "tools", "ops", "lib", "stack-release.sh")
const INSTALLER = join(ROOT, "tools", "ops", "install-release.sh")
const sha256 = (value: string | Buffer): string => createHash("sha256").update(value).digest("hex")
const hash = (character: string): string => character.repeat(64)
const commit = (character: string): string => character.repeat(40)
const scratch: string[] = []
const VERIFIER_RECIPE =
  "sha256 over UTF-8 lines sorted by path bytes: path + NUL + four-digit octal mode + NUL + (sha256(content) or the declared sentinel for SOURCES.json and FILES.sha256) + LF"

function temp(label: string): string {
  const root = mkdtempSync(join(tmpdir(), `${label}-`))
  scratch.push(root)
  return root
}

function verifierFixturePaths(root: string): string[] {
  const paths: string[] = []
  const walk = (directory: string): void => {
    for (const name of readdirSync(directory)) {
      const absolute = join(directory, name)
      const info = lstatSync(absolute)
      if (info.isDirectory()) walk(absolute)
      else if (info.isFile()) paths.push(relative(root, absolute))
    }
  }
  walk(root)
  return paths.sort((left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right)))
}

function refreshVerifierFiles(root: string): string {
  const paths = verifierFixturePaths(root).filter(path => path !== "FILES.sha256")
  const files = paths.map(path => `${sha256(readFileSync(join(root, path)))}  ${path}\n`).join("")
  writeFileSync(join(root, "FILES.sha256"), files)
  chmodSync(join(root, "FILES.sha256"), 0o644)
  return files
}

function writeVerifierFixture(root: string): string {
  const lock = "{\"lockfileVersion\":3}\n"
  const verify = "export const marker = true\n"
  const core = "export const law = true\n"
  mkdirSync(join(root, "src", "core"), { recursive: true })
  chmodSync(join(root, "src"), 0o755)
  chmodSync(join(root, "src", "core"), 0o755)
  writeFileSync(join(root, "package-lock.json"), lock)
  writeFileSync(join(root, "verify.ts"), verify)
  writeFileSync(join(root, "src", "core", "law.ts"), core)
  chmodSync(join(root, "package-lock.json"), 0o644)
  chmodSync(join(root, "verify.ts"), 0o644)
  chmodSync(join(root, "src", "core", "law.ts"), 0o644)
  const candidate = sha256(Buffer.concat([Buffer.from("law.ts\0"), Buffer.from(core)]))
  const sentinels = { "FILES.sha256": "MANIFEST", "SOURCES.json": "SELF" }
  const outputs: Record<string, { mode: string; sha256: string | null }> = {}
  const paths = [
    "FILES.sha256", "SOURCES.json", ...verifierFixturePaths(root),
  ].sort((left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right)))
  for (const path of paths) {
    outputs[path] = {
      mode: "0644",
      sha256: path in sentinels ? null : sha256(readFileSync(join(root, path))),
    }
  }
  const distribution = createHash("sha256")
  for (const path of Object.keys(outputs).sort()) {
    const output = outputs[path]
    distribution.update(path).update("\0").update(output.mode).update("\0")
      .update(output.sha256 ?? sentinels[path as keyof typeof sentinels]).update("\n")
  }
  const sources = `${JSON.stringify({
    schema: "systema.verify-package-sources.v3",
    generatedBy: "tools/build-verify-pkg.ts",
    generatorSha256: hash("a"),
    codeHash: candidate,
    packageLockSha256: sha256(lock),
    generatedFileCount: Object.keys(outputs).length,
    digestRecipe: VERIFIER_RECIPE,
    distributionDigest: distribution.digest("hex"),
    retainedRulesets: { artifacts: 0, unrecoverable: [] },
    sentinels,
    outputs,
  }, null, 2)}\n`
  writeFileSync(join(root, "SOURCES.json"), sources)
  chmodSync(join(root, "SOURCES.json"), 0o644)
  return refreshVerifierFiles(root)
}

afterEach(() => {
  for (const root of scratch.splice(0).reverse()) rmSync(root, { recursive: true, force: true })
})

function successfulInput() {
  return {
    environment: "production" as const,
    verifier: {
      distributionManifestSha256: hash("b"),
      packagedCandidateSha256: hash("c"),
    },
    events: [
      { seq: 0, hash: hash("d") },
      { seq: 1, hash: hash("e") },
    ] as never,
    foldedState: { seq: 1 } as never,
    verdict: {
      valid: true,
      events: 2,
      rulesetAuthorization: {
        profile: "systema.protocol-v2-ruleset-authorization.v1",
        legacyFallback: hash("a"),
        legacyUnboundDecisions: 1,
        firstPolicySeq: 1,
        active: { rulesetHash: hash("c"), source: "recorded-dial" },
      },
    } as never,
  }
}

function evidence(environment: "production" | "staging", source: "legacy-fallback" | "recorded-dial") {
  const legacy = hash("a")
  const active = source === "legacy-fallback" ? legacy : hash("c")
  return {
    schema: "systema.ruleset-authorization-evidence.v1",
    generatedBy: "tools/systema-verify.ts",
    environment,
    verifier: {
      distributionManifestSha256: hash("b"),
      packagedCandidateSha256: hash("c"),
    },
    recordCut: {
      genesisHash: hash("d"),
      head: { seq: 8, hash: hash(environment === "production" ? "e" : "f") },
      stateHashV: 2,
      stateHash: hash(environment === "production" ? "1" : "2"),
    },
    rulesetAuthorization: {
      profile: "systema.protocol-v2-ruleset-authorization.v1",
      legacyFallback: legacy,
      legacyUnboundDecisions: 2,
      firstPolicySeq: source === "legacy-fallback" ? null : 4,
      active: { rulesetHash: active, source },
    },
    verification: { verdict: "VERIFIED", eventCount: 9 },
  }
}

function manifest(
  productionBytes: string,
  stagingBytes: string,
  scope: "production" | "both" = "both",
) {
  const image = (name: string) => ({
    repository: `registry.example/systema/${name}`,
    digest: `sha256:${hash("4")}`,
  })
  const component = (name: string) => ({
    gitCommit: commit("1"),
    images: scope === "production"
      ? { production: image(name) }
      : { production: image(name), staging: image(name) },
  })
  const authorization = (document: ReturnType<typeof evidence>, bytes: string) => ({
    evidenceSha256: sha256(bytes),
    recordCut: document.recordCut,
    profile: document.rulesetAuthorization.profile,
    legacyFallbackSha256: document.rulesetAuthorization.legacyFallback,
    legacyUnboundDecisions: document.rulesetAuthorization.legacyUnboundDecisions,
    firstPolicySeq: document.rulesetAuthorization.firstPolicySeq,
    nextCommand: {
      rulesetSha256: document.rulesetAuthorization.active.rulesetHash,
      source: document.rulesetAuthorization.active.source,
    },
  })
  const production = JSON.parse(productionBytes) as ReturnType<typeof evidence>
  const staging = JSON.parse(stagingBytes) as ReturnType<typeof evidence>
  const productionTier = {
    environment: "production", profile: "production", issuer: "systema",
    publicOrigin: "https://prod.systema.test", recordRoot: "/var/lib/systema/records/prod",
    publicSelector: "/var/lib/systema/public/prod", witnessSelector: "/var/lib/systema/witness/prod",
    rulesetAuthorization: authorization(production, productionBytes),
  }
  const stagingTier = {
    environment: "staging", profile: "staging", issuer: "systema-test",
    publicOrigin: "https://staging.systema.test", recordRoot: "/var/lib/systema/records/staging",
    publicSelector: "/var/lib/systema/public/staging", witnessSelector: "/var/lib/systema/witness/staging",
    rulesetAuthorization: authorization(staging, stagingBytes),
  }
  const productionOps = {
    productionComposeSha256: hash("3"),
    productionEnvironmentTemplateSha256: hash("3"),
    productionComposeRunnerSha256: hash("3"),
    manifestSchemaSha256: hash("3"), manifestValidatorSha256: hash("3"),
    manifestGeneratorSha256: hash("3"), hostPathMigrationSha256: hash("3"),
  }
  return {
    schema: "systema.stack-release.v2",
    scope,
    components: {
      constructum: {
        ...component("constructum"),
        release: {
          releaseId: hash("6"),
          imageSourceManifestSha256: hash("7"),
        },
      },
      postgres: { ...component("postgres"), gitCommit: commit("2") },
      window: component("window"),
      mcp: component("mcp"), chain: component("chain"),
    },
    verifier: {
      distributionManifestSha256: hash("b"),
      installPath: `/opt/systema/verifiers/${hash("b")}`,
    },
    lawbook: {
      filesManifestSha256: hash("5"),
      installPath: `/opt/systema/lawbooks/${hash("5")}`,
    },
    rulesets: {
      packagedCandidateSha256: hash("c"),
      requiredRetainedSha256: [hash("a"), hash("c")],
    },
    ops: {
      gitCommit: commit("2"),
      topology: {
        contract: "systema.host-paths.v2", releaseRoot: "/opt/systema/releases",
        lawbookRoot: "/opt/systema/lawbooks", verifierRoot: "/opt/systema/verifiers",
        stateRoot: "/var/lib/systema", recoveryRoot: "/var/backups/systema/recovery",
        configurationRoot: "/etc/systema",
      },
      fileHashes: {
        ...productionOps,
        ...(scope === "both" ? {
          composeSha256: hash("3"), environmentTemplateSha256: hash("3"),
          standaloneValidatorSha256: hash("3"),
        } : {}),
      },
    },
    tiers: scope === "production"
      ? { production: productionTier }
      : { production: productionTier, staging: stagingTier },
  }
}

function validateWithShell(manifestPath: string, tier?: string, evidencePath?: string): void {
  const invocation = tier
    ? 'systema_validate_stack_manifest "$2" && systema_validate_stack_ruleset_evidence "$2" "$3" "$4"'
    : 'systema_validate_stack_manifest "$2"'
  execFileSync("bash", ["-c", `. "$1"; ${invocation}`, "bash", STACK_LIB, manifestPath, tier ?? "", evidencePath ?? ""], {
    stdio: "pipe",
  })
}

function validateConstructumReleaseWithShell(
  manifestPath: string,
  releaseId = hash("6"),
  imageSource = hash("7"),
  gitCommit = commit("1"),
): void {
  execFileSync("bash", [
    "-c",
    '. "$1"; systema_validate_stack_manifest "$2" && systema_validate_stack_constructum_release "$2" "$3" "$4" "$5"',
    "bash",
    STACK_LIB,
    manifestPath,
    releaseId,
    imageSource,
    gitCommit,
  ], { stdio: "pipe" })
}

function expectedInstallRosterWithShell(manifestPath: string): string[] {
  return execFileSync("bash", [
    "-c",
    '. "$1"; systema_validate_stack_manifest "$2" && systema_stack_expected_install_roster "$2"',
    "bash",
    STACK_LIB,
    manifestPath,
  ], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trimEnd().split("\n")
}

describe("record-bound stack ruleset evidence", () => {
  it("emits one deterministic, complete-cut document from a successful replay", () => {
    const first = buildRulesetAuthorizationEvidence(successfulInput())
    const second = buildRulesetAuthorizationEvidence(successfulInput())
    expect(JSON.stringify(first)).toBe(JSON.stringify(second))
    expect(first).toMatchObject({
      environment: "production",
      recordCut: { genesisHash: hash("d"), head: { seq: 1, hash: hash("e") }, stateHashV: 2 },
      rulesetAuthorization: { active: { rulesetHash: hash("c"), source: "recorded-dial" } },
      verification: { verdict: "VERIFIED", eventCount: 2 },
    })
  })

  it("refuses failed, partial, and internally inconsistent replay claims", () => {
    const failed = successfulInput()
    ;(failed.verdict as { valid: boolean }).valid = false
    expect(() => buildRulesetAuthorizationEvidence(failed)).toThrow("successful retained replay")

    const partial = successfulInput()
    ;(partial.events as unknown as Array<{ seq: number }>)[1].seq = 2
    expect(() => buildRulesetAuthorizationEvidence(partial)).toThrow("complete zero-based record")

    const staleState = successfulInput()
    ;(staleState.foldedState as { seq: number }).seq = 0
    expect(() => buildRulesetAuthorizationEvidence(staleState)).toThrow("final folded state")

    const falseFallback = successfulInput()
    const policy = (falseFallback.verdict as unknown as { rulesetAuthorization: {
      firstPolicySeq: number | null; active: { rulesetHash: string; source: string }
    } }).rulesetAuthorization
    policy.firstPolicySeq = null
    policy.active.source = "legacy-fallback"
    expect(() => buildRulesetAuthorizationEvidence(falseFallback)).toThrow("internally inconsistent")
  })

  it("derives candidate and distribution identities from bound installed bytes", () => {
    const root = temp("systema-verifier-identity")
    const files = writeVerifierFixture(root)
    expect(installedVerifierIdentity(root, false)).toEqual({
      distributionManifestSha256: sha256(files),
      packagedCandidateSha256: JSON.parse(readFileSync(join(root, "SOURCES.json"), "utf8")).codeHash,
    })
    expect(() => installedVerifierIdentity(root)).toThrow("content-addressed installed verifier leaf")
    writeFileSync(join(root, "verify.ts"), "tampered\n")
    expect(() => installedVerifierIdentity(root, false)).toThrow("differs from FILES.sha256")
  })

  it("rejects non-canonical, non-exhaustive, mode-drifted, and false-provenance distributions", () => {
    const malformed = (label: string): string => {
      const root = temp(`systema-verifier-${label}`)
      writeVerifierFixture(root)
      return root
    }

    const noLf = malformed("no-lf")
    writeFileSync(join(noLf, "FILES.sha256"), readFileSync(join(noLf, "FILES.sha256"), "utf8").trimEnd())
    expect(() => installedVerifierIdentity(noLf, false)).toThrow("must end with LF")

    const unsorted = malformed("unsorted")
    const reversed = readFileSync(join(unsorted, "FILES.sha256"), "utf8").trimEnd().split("\n").reverse().join("\n") + "\n"
    writeFileSync(join(unsorted, "FILES.sha256"), reversed)
    expect(() => installedVerifierIdentity(unsorted, false)).toThrow("byte-sorted, unique")

    const duplicate = malformed("duplicate")
    const duplicateLines = readFileSync(join(duplicate, "FILES.sha256"), "utf8").trimEnd().split("\n")
    duplicateLines.splice(1, 0, duplicateLines[0])
    writeFileSync(join(duplicate, "FILES.sha256"), `${duplicateLines.join("\n")}\n`)
    expect(() => installedVerifierIdentity(duplicate, false)).toThrow("byte-sorted, unique")

    const selfListed = malformed("self-listed")
    const selfLine = `${sha256(readFileSync(join(selfListed, "FILES.sha256")))}  FILES.sha256\n`
    writeFileSync(join(selfListed, "FILES.sha256"), selfLine + readFileSync(join(selfListed, "FILES.sha256"), "utf8"))
    expect(() => installedVerifierIdentity(selfListed, false)).toThrow("exclude itself")

    const extra = malformed("extra")
    writeFileSync(join(extra, "unproven.txt"), "unproven\n")
    expect(() => installedVerifierIdentity(extra, false)).toThrow("not an exhaustive inventory")

    const falseRoster = malformed("false-roster")
    writeFileSync(join(falseRoster, "unproven.txt"), "unproven\n")
    const rosterProvenance = JSON.parse(readFileSync(join(falseRoster, "SOURCES.json"), "utf8"))
    rosterProvenance.generatedFileCount += 1
    writeFileSync(join(falseRoster, "SOURCES.json"), `${JSON.stringify(rosterProvenance, null, 2)}\n`)
    refreshVerifierFiles(falseRoster)
    expect(() => installedVerifierIdentity(falseRoster, false))
      .toThrow("provenance output roster differs")

    const mode = malformed("mode")
    chmodSync(join(mode, "verify.ts"), 0o600)
    expect(() => installedVerifierIdentity(mode, false)).toThrow("mode differs from provenance")

    const manifestMode = malformed("manifest-mode")
    chmodSync(join(manifestMode, "FILES.sha256"), 0o600)
    expect(() => installedVerifierIdentity(manifestMode, false)).toThrow("mode differs from provenance")

    const mutableInnerDirectory = malformed("mutable-inner-directory")
    const ownerUid = lstatSync(mutableInnerDirectory).uid
    expect(() => installedVerifierIdentity(mutableInnerDirectory, false, ownerUid)).not.toThrow()
    mkdirSync(join(mutableInnerDirectory, "mutable-empty-directory"), { mode: 0o777 })
    chmodSync(join(mutableInnerDirectory, "mutable-empty-directory"), 0o777)
    expect(() => installedVerifierIdentity(mutableInnerDirectory, false, ownerUid))
      .toThrow("non-writable by group/other: mutable-empty-directory")

    const mutableInnerFile = malformed("mutable-inner-file")
    chmodSync(join(mutableInnerFile, "verify.ts"), 0o666)
    expect(() => installedVerifierIdentity(mutableInnerFile, false, ownerUid))
      .toThrow("non-writable by group/other: verify.ts")

    const falseProvenance = malformed("false-provenance")
    const provenance = JSON.parse(readFileSync(join(falseProvenance, "SOURCES.json"), "utf8"))
    provenance.outputs["verify.ts"].sha256 = hash("f")
    writeFileSync(join(falseProvenance, "SOURCES.json"), `${JSON.stringify(provenance, null, 2)}\n`)
    refreshVerifierFiles(falseProvenance)
    expect(() => installedVerifierIdentity(falseProvenance, false)).toThrow("differs from provenance")

    const falseSentinel = malformed("false-sentinel")
    const sentinelProvenance = JSON.parse(readFileSync(join(falseSentinel, "SOURCES.json"), "utf8"))
    sentinelProvenance.sentinels["FILES.sha256"] = "SELF"
    writeFileSync(join(falseSentinel, "SOURCES.json"), `${JSON.stringify(sentinelProvenance, null, 2)}\n`)
    refreshVerifierFiles(falseSentinel)
    expect(() => installedVerifierIdentity(falseSentinel, false)).toThrow("wrong self-addressing sentinels")

    const falseInnerDigest = malformed("false-inner-digest")
    const digestProvenance = JSON.parse(readFileSync(join(falseInnerDigest, "SOURCES.json"), "utf8"))
    digestProvenance.distributionDigest = hash("9")
    writeFileSync(join(falseInnerDigest, "SOURCES.json"), `${JSON.stringify(digestProvenance, null, 2)}\n`)
    refreshVerifierFiles(falseInnerDigest)
    expect(() => installedVerifierIdentity(falseInnerDigest, false)).toThrow("does not reproduce")

    const legacy = malformed("legacy")
    const legacyProvenance = JSON.parse(readFileSync(join(legacy, "SOURCES.json"), "utf8"))
    legacyProvenance.schema = "systema.verify-package-sources.v2"
    writeFileSync(join(legacy, "SOURCES.json"), `${JSON.stringify(legacyProvenance, null, 2)}\n`)
    refreshVerifierFiles(legacy)
    expect(() => installedVerifierIdentity(legacy, false)).toThrow("wrong schema or generator")
  })

  it("accepts a complete both-scope release and rejects evidence or legacy-label drift", () => {
    const root = temp("systema-stack-evidence")
    const productionBytes = `${JSON.stringify(evidence("production", "recorded-dial"), null, 2)}\n`
    const stagingBytes = `${JSON.stringify(evidence("staging", "legacy-fallback"), null, 2)}\n`
    const manifestValue = manifest(productionBytes, stagingBytes)
    const manifestPath = join(root, "stack.json")
    const productionPath = join(root, "production.json")
    const stagingPath = join(root, "staging.json")
    writeFileSync(manifestPath, `${JSON.stringify(manifestValue, null, 2)}\n`)
    writeFileSync(productionPath, productionBytes)
    writeFileSync(stagingPath, stagingBytes)
    expect(() => validateWithShell(manifestPath)).not.toThrow()
    expect(() => validateConstructumReleaseWithShell(manifestPath)).not.toThrow()
    expect(() => validateWithShell(manifestPath, "production", productionPath)).not.toThrow()
    expect(() => validateWithShell(manifestPath, "staging", stagingPath)).not.toThrow()
    expect(expectedInstallRosterWithShell(manifestPath)).toEqual([
      "production-ruleset-authorization-evidence.json",
      "stack-release-manifest.json",
      "staging-ruleset-authorization-evidence.json",
    ])

    writeFileSync(productionPath, productionBytes.replace(hash("e"), hash("9")))
    expect(() => validateWithShell(manifestPath, "production", productionPath)).toThrow()

    const legacy = structuredClone(manifestValue) as Record<string, unknown>
    ;(legacy.tiers as { production: Record<string, unknown> }).production.ruleset = "active"
    writeFileSync(manifestPath, `${JSON.stringify(legacy)}\n`)
    expect(() => validateWithShell(manifestPath)).toThrow()
  })

  it("makes production a closed, independent release scope", () => {
    const root = temp("systema-stack-production")
    const productionBytes = `${JSON.stringify(evidence("production", "recorded-dial"), null, 2)}\n`
    const stagingBytes = `${JSON.stringify(evidence("staging", "legacy-fallback"), null, 2)}\n`
    const manifestValue = manifest(productionBytes, stagingBytes, "production")
    const manifestPath = join(root, "stack.json")
    const productionPath = join(root, "production.json")
    const stagingPath = join(root, "staging.json")
    writeFileSync(manifestPath, `${JSON.stringify(manifestValue, null, 2)}\n`)
    writeFileSync(productionPath, productionBytes)
    writeFileSync(stagingPath, stagingBytes)

    expect(() => validateWithShell(manifestPath)).not.toThrow()
    expect(() => validateWithShell(manifestPath, "production", productionPath)).not.toThrow()
    expect(() => validateWithShell(manifestPath, "staging", stagingPath)).toThrow()
    expect(expectedInstallRosterWithShell(manifestPath)).toEqual([
      "production-ruleset-authorization-evidence.json",
      "stack-release-manifest.json",
    ])

    const extraImage = structuredClone(manifestValue)
    extraImage.components.window.images.staging = extraImage.components.window.images.production
    writeFileSync(manifestPath, `${JSON.stringify(extraImage)}\n`)
    expect(() => validateWithShell(manifestPath)).toThrow()

    const missingPostgres = structuredClone(manifestValue)
    delete (missingPostgres.components as Partial<typeof missingPostgres.components>).postgres
    writeFileSync(manifestPath, `${JSON.stringify(missingPostgres)}\n`)
    expect(() => validateWithShell(manifestPath)).toThrow()

    const wrongPostgresCommit = structuredClone(manifestValue)
    wrongPostgresCommit.components.postgres.gitCommit = commit("9")
    writeFileSync(manifestPath, `${JSON.stringify(wrongPostgresCommit)}\n`)
    expect(() => validateWithShell(manifestPath)).toThrow()

    const extraTier = structuredClone(manifestValue)
    ;(extraTier as unknown as { tiers: Record<string, unknown> }).tiers.staging = { unused: true }
    writeFileSync(manifestPath, `${JSON.stringify(extraTier)}\n`)
    expect(() => validateWithShell(manifestPath)).toThrow()

    const extraOps = structuredClone(manifestValue)
    ;(extraOps.ops.fileHashes as Record<string, string>).composeSha256 = hash("3")
    writeFileSync(manifestPath, `${JSON.stringify(extraOps)}\n`)
    expect(() => validateWithShell(manifestPath)).toThrow()

    const legacySchema = structuredClone(manifestValue)
    legacySchema.schema = "systema.stack-release.v1"
    writeFileSync(manifestPath, `${JSON.stringify(legacySchema)}\n`)
    expect(() => validateWithShell(manifestPath)).toThrow()
  })

  it("requires all both-scope image, tier, and operations keys", () => {
    const root = temp("systema-stack-both-exact")
    const productionBytes = `${JSON.stringify(evidence("production", "recorded-dial"), null, 2)}\n`
    const stagingBytes = `${JSON.stringify(evidence("staging", "legacy-fallback"), null, 2)}\n`
    const manifestValue = manifest(productionBytes, stagingBytes)
    const manifestPath = join(root, "stack.json")

    const missingImage = structuredClone(manifestValue)
    delete (missingImage.components.mcp.images as Partial<typeof missingImage.components.mcp.images>).staging
    writeFileSync(manifestPath, `${JSON.stringify(missingImage)}\n`)
    expect(() => validateWithShell(manifestPath)).toThrow()

    const missingPostgresImage = structuredClone(manifestValue)
    delete (missingPostgresImage.components.postgres.images as
      Partial<typeof missingPostgresImage.components.postgres.images>).staging
    writeFileSync(manifestPath, `${JSON.stringify(missingPostgresImage)}\n`)
    expect(() => validateWithShell(manifestPath)).toThrow()

    const missingTier = structuredClone(manifestValue)
    delete (missingTier.tiers as Partial<typeof missingTier.tiers>).staging
    writeFileSync(manifestPath, `${JSON.stringify(missingTier)}\n`)
    expect(() => validateWithShell(manifestPath)).toThrow()

    const missingRunner = structuredClone(manifestValue)
    delete (missingRunner.ops.fileHashes as Partial<typeof missingRunner.ops.fileHashes>)
      .productionComposeRunnerSha256
    writeFileSync(manifestPath, `${JSON.stringify(missingRunner)}\n`)
    expect(() => validateWithShell(manifestPath)).toThrow()
  })

  it("rejects a fourth installer argument for production and requires it for both", () => {
    const root = temp("systema-stack-install-arguments")
    const source = join(root, "sealed")
    mkdirSync(source)
    const productionBytes = `${JSON.stringify(evidence("production", "recorded-dial"), null, 2)}\n`
    const stagingBytes = `${JSON.stringify(evidence("staging", "legacy-fallback"), null, 2)}\n`
    const productionPath = join(root, "production.json")
    const stagingPath = join(root, "staging.json")
    const productionManifestPath = join(root, "production-stack.json")
    const bothManifestPath = join(root, "both-stack.json")
    writeFileSync(productionPath, productionBytes)
    writeFileSync(stagingPath, stagingBytes)
    writeFileSync(productionManifestPath, `${JSON.stringify(manifest(productionBytes, stagingBytes, "production"))}\n`)
    writeFileSync(bothManifestPath, `${JSON.stringify(manifest(productionBytes, stagingBytes, "both"))}\n`)

    const extra = spawnSync("bash", [
      INSTALLER, source, productionManifestPath, productionPath, stagingPath,
    ], { encoding: "utf8" })
    expect(extra.status).toBe(64)
    expect(extra.stderr).toContain("production-scope stack manifest rejects staging evidence")

    const missing = spawnSync("bash", [
      INSTALLER, source, bothManifestPath, productionPath,
    ], { encoding: "utf8" })
    expect(missing.status).toBe(64)
    expect(missing.stderr).toContain("usage:")
  })

  it("requires the exact independently sealed Constructum release identity", () => {
    const root = temp("systema-stack-release-identity")
    const productionBytes = `${JSON.stringify(evidence("production", "recorded-dial"), null, 2)}\n`
    const stagingBytes = `${JSON.stringify(evidence("staging", "legacy-fallback"), null, 2)}\n`
    const manifestValue = manifest(productionBytes, stagingBytes)
    const manifestPath = join(root, "stack.json")
    writeFileSync(manifestPath, `${JSON.stringify(manifestValue, null, 2)}\n`)

    expect(() => validateConstructumReleaseWithShell(manifestPath)).not.toThrow()
    expect(() => validateConstructumReleaseWithShell(manifestPath, hash("8"))).toThrow()
    expect(() => validateConstructumReleaseWithShell(
      manifestPath, hash("6"), hash("8"),
    )).toThrow()
    expect(() => validateConstructumReleaseWithShell(
      manifestPath, hash("6"), hash("7"), commit("8"),
    )).toThrow()

    const missing = structuredClone(manifestValue)
    delete (missing.components.constructum as Partial<typeof missing.components.constructum>).release
    writeFileSync(manifestPath, `${JSON.stringify(missing)}\n`)
    expect(() => validateWithShell(manifestPath)).toThrow()

    const extra = structuredClone(manifestValue)
    ;(extra.components.constructum.release as Record<string, unknown>).operatorClaim = true
    writeFileSync(manifestPath, `${JSON.stringify(extra)}\n`)
    expect(() => validateWithShell(manifestPath)).toThrow()
  })

  it("makes the installer retain evidence and iterate record-required artifacts", () => {
    const installer = readFileSync(INSTALLER, "utf8")
    expect(installer).toContain("PRODUCTION_RULESET_EVIDENCE")
    expect(installer).toContain("systema_validate_stack_ruleset_evidence")
    expect(installer).toContain(".rulesets.requiredRetainedSha256[]")
    expect(installer).toContain("production-ruleset-authorization-evidence.json")
    expect(installer).toContain("staging-ruleset-authorization-evidence.json")
    expect(installer).toContain("systema_stack_expected_install_roster")
    expect(installer).toContain("a production-scope stack manifest rejects staging evidence")
    expect(installer).toContain('sha256sum "$SOURCE/RELEASE.image-source.sha256"')
    expect(installer).toContain("systema_validate_stack_constructum_release")
    expect(installer.indexOf("systema_validate_stack_constructum_release"))
      .toBeLessThan(installer.indexOf("systema_preflight_service_path_topology"))
    expect(installer).not.toContain("for field in activeSha256 candidateSha256")
  })
})
