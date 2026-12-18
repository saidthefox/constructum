#!/usr/bin/env node

import { createHash } from "node:crypto"
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { basename, dirname, join, relative, resolve, sep } from "node:path"

const LICENSE_NAME = /^(?:licen[cs]e|copying|notice)(?:[._-].*)?$/i
const LEGAL_ARTIFACT_NAME = /licen[cs]e|copying|notice|copyright/i
const SHA256 = /^[0-9a-f]{64}$/
const REVIEWED_NODE_MODULES_METADATA = new Set([".bin", ".package-lock.json"])

function fail(message) {
  throw new Error(`runtime compliance: ${message}`)
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex")
}

function byteCompare(left, right) {
  return Buffer.compare(Buffer.from(left), Buffer.from(right))
}

function readJson(path, label) {
  try {
    return JSON.parse(readFileSync(path, "utf8"))
  } catch (error) {
    fail(`${label} is not valid JSON: ${error.message}`)
  }
}

function assertInside(root, path, label) {
  const rel = relative(root, path)
  if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || resolve(root, rel) !== path) {
    fail(`${label} escapes the application root`)
  }
}

function parseArgs(argv) {
  const values = new Map()
  let includeBase = false
  let verifyPrunedFeatures = false
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === "--include-base-notices") {
      includeBase = true
      continue
    }
    if (arg === "--verify-pruned-features") {
      verifyPrunedFeatures = true
      continue
    }
    if (!["--root", "--output"].includes(arg) || index + 1 >= argv.length) {
      fail("usage: build-runtime-compliance.mjs --root PATH --output PATH [--include-base-notices]")
    }
    values.set(arg, argv[index + 1])
    index += 1
  }
  if (!values.has("--root") || (!verifyPrunedFeatures && !values.has("--output"))) {
    fail("--root and --output are required unless --verify-pruned-features is selected")
  }
  if (verifyPrunedFeatures && (values.has("--output") || includeBase)) {
    fail("--verify-pruned-features does not accept --output or --include-base-notices")
  }
  return {
    root: resolve(values.get("--root")),
    output: values.has("--output") ? resolve(values.get("--output")) : null,
    includeBase,
    verifyPrunedFeatures,
  }
}

function packageDirectories(nodeModules, allowGeneratedPrisma = false) {
  if (!existsSync(nodeModules)) return []
  const found = []
  for (const entry of readdirSync(nodeModules, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) {
      if (entry.name === ".prisma" && allowGeneratedPrisma) continue
      if (!REVIEWED_NODE_MODULES_METADATA.has(entry.name)) {
        fail(`unexpected hidden node_modules entry: ${join(nodeModules, entry.name)}`)
      }
      continue
    }
    const entryPath = join(nodeModules, entry.name)
    if (!entry.isDirectory() || entry.isSymbolicLink()) fail(`unexpected node_modules entry: ${entryPath}`)
    if (entry.name.startsWith("@")) {
      for (const child of readdirSync(entryPath, { withFileTypes: true })) {
        if (!child.isDirectory() || child.isSymbolicLink()) fail(`unexpected scoped package entry: ${join(entryPath, child.name)}`)
        found.push(join(entryPath, child.name))
      }
    } else {
      found.push(entryPath)
    }
  }
  return found
}

function scanPackagePayload(root, packagePath, allowedEmbeddedLicenses) {
  const legalFiles = []
  const embeddedManifests = []
  const visit = directory => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => byteCompare(a.name, b.name))) {
      if (entry.name === "node_modules" && entry.isDirectory()) continue
      const path = join(directory, entry.name)
      if (entry.isSymbolicLink()) fail(`package payload contains a symlink: ${relative(root, path)}`)
      if (entry.isDirectory()) {
        visit(path)
        continue
      }
      if (!entry.isFile()) fail(`package payload contains a special file: ${relative(root, path)}`)
      const bytes = readFileSync(path)
      const appPath = relative(root, path).split(sep).join("/")
      const packageRelativePath = relative(packagePath, path).split(sep).join("/")
      const digest = sha256(bytes)
      if (LEGAL_ARTIFACT_NAME.test(entry.name)) {
        if (bytes.length === 0 || bytes.length > 1024 * 1024 || bytes.includes(0)) {
          fail(`publisher legal artifact has an unsafe size or encoding: ${appPath}`)
        }
        legalFiles.push({ path: appPath, relativePath: packageRelativePath, sha256: digest })
      }
      if (entry.name === "package.json" && path !== join(packagePath, "package.json")) {
        const manifest = readJson(path, appPath)
        for (const field of ["name", "version", "license"]) {
          if (manifest[field] !== undefined && typeof manifest[field] !== "string") {
            fail(`embedded package manifest has non-string ${field}: ${appPath}`)
          }
        }
        const license = manifest.license ?? null
        if (license !== null && !allowedEmbeddedLicenses.has(license)) {
          fail(`unreviewed embedded license ${JSON.stringify(license)} at ${appPath}`)
        }
        embeddedManifests.push({
          path: appPath,
          sha256: digest,
          name: manifest.name ?? null,
          version: manifest.version ?? null,
          license,
        })
      }
    }
  }
  visit(packagePath)
  legalFiles.sort((a, b) => byteCompare(a.path, b.path))
  embeddedManifests.sort((a, b) => byteCompare(a.path, b.path))
  return { legalFiles, embeddedManifests }
}

function scanPackages(root, lock, allowedLicenses, allowedEmbeddedLicenses) {
  const packages = []
  const legalFiles = []
  const embeddedManifests = []
  const visit = (nodeModules, rootLevel = false) => {
    for (const packagePath of packageDirectories(nodeModules, rootLevel)) {
      const manifestPath = join(packagePath, "package.json")
      if (!existsSync(manifestPath)) fail(`package directory has no package.json: ${relative(root, packagePath)}`)
      const manifest = readJson(manifestPath, `${relative(root, manifestPath)}`)
      const path = relative(root, packagePath).split(sep).join("/")
      const locked = lock.packages?.[path]
      if (!locked) fail(`installed package is absent from package-lock.json: ${path}`)
      if (typeof manifest.name !== "string" || typeof manifest.version !== "string") {
        fail(`installed package has no exact name/version: ${path}`)
      }
      if (locked.version !== manifest.version) fail(`installed version differs from lock: ${path}`)
      if (typeof manifest.license !== "string" || !allowedLicenses.has(manifest.license)) {
        fail(`unreviewed license ${JSON.stringify(manifest.license)} at ${path}`)
      }
      if (typeof locked.integrity !== "string" || !locked.integrity.startsWith("sha512-")) {
        fail(`installed package lacks lockfile integrity: ${path}`)
      }
      const payload = scanPackagePayload(root, packagePath, allowedEmbeddedLicenses)
      const rootLicenseFiles = payload.legalFiles
        .filter(item => !item.relativePath.includes("/") && LICENSE_NAME.test(item.relativePath))
        .map(item => item.relativePath)
      legalFiles.push(...payload.legalFiles.map(item => ({ ...item, ownerPackagePath: path })))
      embeddedManifests.push(...payload.embeddedManifests.map(item => ({ ...item, ownerPackagePath: path })))
      packages.push({
        path,
        name: manifest.name,
        version: manifest.version,
        license: manifest.license,
        integrity: locked.integrity,
        resolved: typeof locked.resolved === "string" ? locked.resolved : null,
        repository: typeof manifest.repository === "string"
          ? manifest.repository
          : typeof manifest.repository?.url === "string" ? manifest.repository.url : null,
        rootLicenseFiles,
        legalFiles: payload.legalFiles.map(item => item.relativePath),
      })
      visit(join(packagePath, "node_modules"))
    }
  }
  visit(join(root, "node_modules"), true)
  return {
    packages: packages.sort((a, b) => byteCompare(a.path, b.path)),
    legalFiles: legalFiles.sort((a, b) => byteCompare(a.path, b.path)),
    embeddedManifests: embeddedManifests.sort((a, b) => byteCompare(a.path, b.path)),
  }
}

function removeExcluded(root, lock, policy) {
  for (const expected of policy.excludedRuntimePackages ?? []) {
    if (typeof expected.path !== "string" || !expected.path.startsWith("node_modules/")) {
      fail("excluded runtime package has an unsafe path")
    }
    const packagePath = resolve(root, expected.path)
    assertInside(root, packagePath, "excluded package")
    const manifestPath = join(packagePath, "package.json")
    if (!existsSync(manifestPath)) fail(`expected excluded package is absent: ${expected.path}`)
    const manifest = readJson(manifestPath, expected.path)
    const locked = lock.packages?.[expected.path]
    if (manifest.name !== expected.name || manifest.version !== expected.version || manifest.license !== expected.license) {
      fail(`excluded package identity changed at ${expected.path}`)
    }
    if (!locked || locked.version !== expected.version || locked.integrity !== expected.integrity) {
      fail(`excluded package lock provenance changed at ${expected.path}`)
    }
    if (!lstatSync(packagePath).isDirectory() || lstatSync(packagePath).isSymbolicLink()) {
      fail(`excluded package is not a real directory: ${expected.path}`)
    }
    rmSync(packagePath, { recursive: true, force: false })
  }
  const forbidden = scanPackageNames(root).filter(item => item.name === "sharp" || item.name.startsWith("@img/sharp"))
  if (forbidden.length > 0) fail(`Sharp/libvips payload remains: ${forbidden.map(item => item.path).join(", ")}`)

  for (const expected of policy.excludedEmbeddedPayloads ?? []) {
    if (typeof expected.path !== "string" || !expected.path.startsWith("node_modules/") ||
        typeof expected.ownerPackagePath !== "string" || !expected.ownerPackagePath.startsWith("node_modules/") ||
        typeof expected.ownerIntegrity !== "string" || !expected.ownerIntegrity.startsWith("sha512-") ||
        !SHA256.test(expected.manifestSha256) ||
        !SHA256.test(expected.treeSha256) || !Number.isSafeInteger(expected.fileCount) || expected.fileCount < 1) {
      fail("excluded embedded payload policy is malformed")
    }
    const payloadPath = resolve(root, expected.path)
    const ownerPath = resolve(root, expected.ownerPackagePath)
    assertInside(root, payloadPath, "excluded embedded payload")
    assertInside(root, ownerPath, "embedded payload owner")
    const ownerRelative = relative(ownerPath, payloadPath)
    if (ownerRelative === "" || ownerRelative === ".." || ownerRelative.startsWith(`..${sep}`)) {
      fail("excluded embedded payload is outside its reviewed owner")
    }
    const ownerManifest = readJson(join(ownerPath, "package.json"), expected.ownerPackagePath)
    const ownerLock = lock.packages?.[expected.ownerPackagePath]
    if (ownerManifest.name !== expected.ownerName || ownerManifest.version !== expected.ownerVersion ||
        !ownerLock || ownerLock.version !== expected.ownerVersion || ownerLock.integrity !== expected.ownerIntegrity) {
      fail(`embedded payload owner provenance changed at ${expected.ownerPackagePath}`)
    }
    if (!existsSync(payloadPath) || !lstatSync(payloadPath).isDirectory() || lstatSync(payloadPath).isSymbolicLink()) {
      fail(`expected excluded embedded payload is absent or unsafe: ${expected.path}`)
    }
    const manifestPath = join(payloadPath, "package.json")
    const manifest = readJson(manifestPath, `${expected.path}/package.json`)
    if (manifest.name !== expected.name || manifest.version !== expected.version || manifest.license !== expected.license ||
        sha256(readFileSync(manifestPath)) !== expected.manifestSha256) {
      fail(`excluded embedded payload identity changed at ${expected.path}`)
    }
    const files = []
    const walk = directory => {
      for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => byteCompare(a.name, b.name))) {
        const path = join(directory, entry.name)
        if (entry.isSymbolicLink()) fail(`excluded embedded payload contains a symlink: ${expected.path}`)
        if (entry.isDirectory()) walk(path)
        else if (entry.isFile()) files.push({
          path: relative(payloadPath, path).split(sep).join("/"),
          sha256: sha256(readFileSync(path)),
        })
        else fail(`excluded embedded payload contains a special file: ${expected.path}`)
      }
    }
    walk(payloadPath)
    files.sort((a, b) => byteCompare(a.path, b.path))
    const tree = files.map(item => `${item.sha256}\0${item.path}\n`).join("")
    if (files.length !== expected.fileCount || sha256(tree) !== expected.treeSha256) {
      fail(`excluded embedded payload bytes changed at ${expected.path}`)
    }
    rmSync(payloadPath, { recursive: true, force: false })
  }
}

function scanPackageNames(root) {
  const names = []
  const visit = (nodeModules, rootLevel = false) => {
    for (const packagePath of packageDirectories(nodeModules, rootLevel)) {
      const manifest = readJson(join(packagePath, "package.json"), relative(root, packagePath))
      names.push({ name: manifest.name, path: relative(root, packagePath).split(sep).join("/") })
      visit(join(packagePath, "node_modules"))
    }
  }
  visit(join(root, "node_modules"), true)
  return names
}

function scanTree(root, treePath, label) {
  if (!existsSync(treePath) || !lstatSync(treePath).isDirectory() || lstatSync(treePath).isSymbolicLink()) {
    fail(`${label} is absent or is not a real directory`)
  }
  const files = []
  const visit = directory => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => byteCompare(a.name, b.name))) {
      const path = join(directory, entry.name)
      if (entry.isSymbolicLink()) fail(`${label} contains a symlink: ${relative(root, path)}`)
      if (entry.isDirectory()) visit(path)
      else if (entry.isFile()) files.push({
        path: relative(treePath, path).split(sep).join("/"),
        applicationPath: relative(root, path).split(sep).join("/"),
        sha256: sha256(readFileSync(path)),
      })
      else fail(`${label} contains a special file: ${relative(root, path)}`)
    }
  }
  visit(treePath)
  files.sort((a, b) => byteCompare(a.path, b.path))
  return {
    files,
    treeSha256: sha256(files.map(item => `${item.sha256}\0${item.path}\n`).join("")),
  }
}

function scanGeneratedArtifacts(root, lock, policy, allowedEmbeddedLicenses) {
  if (!Array.isArray(policy.generatedArtifactTrees) || policy.generatedArtifactTrees.length === 0) {
    fail("generated artifact policy is absent")
  }
  const generatedArtifacts = []
  const legalFiles = []
  const embeddedManifests = []
  for (const expected of policy.generatedArtifactTrees) {
    if (typeof expected.path !== "string" || !expected.path.startsWith("node_modules/.") ||
        typeof expected.producerPackagePath !== "string" || !expected.producerPackagePath.startsWith("node_modules/") ||
        typeof expected.producerIntegrity !== "string" || !expected.producerIntegrity.startsWith("sha512-") ||
        !Number.isSafeInteger(expected.expectedFileCount) || expected.expectedFileCount < 1 ||
        !SHA256.test(expected.expectedTreeSha256) || !Array.isArray(expected.expectedPackageManifests) ||
        !Array.isArray(expected.exactCopies)) {
      fail("generated artifact policy is malformed")
    }
    const treePath = resolve(root, expected.path)
    const producerPath = resolve(root, expected.producerPackagePath)
    assertInside(root, treePath, "generated artifact")
    assertInside(root, producerPath, "generated artifact producer")
    const producerManifest = readJson(join(producerPath, "package.json"), expected.producerPackagePath)
    const producerLock = lock.packages?.[expected.producerPackagePath]
    if (producerManifest.name !== expected.producerName || producerManifest.version !== expected.producerVersion ||
        !producerLock || producerLock.version !== expected.producerVersion || producerLock.integrity !== expected.producerIntegrity) {
      fail(`generated artifact producer provenance changed at ${expected.producerPackagePath}`)
    }

    const scanned = scanTree(root, treePath, `generated artifact ${expected.path}`)
    if (scanned.files.length !== expected.expectedFileCount || scanned.treeSha256 !== expected.expectedTreeSha256) {
      fail(`generated artifact tree changed at ${expected.path} (count ${scanned.files.length}, sha256 ${scanned.treeSha256})`)
    }

    const manifestFiles = scanned.files.filter(item => basename(item.path) === "package.json")
    const expectedManifestPaths = expected.expectedPackageManifests.map(item => item.path).sort(byteCompare)
    const actualManifestPaths = manifestFiles.map(item => item.path).sort(byteCompare)
    if (JSON.stringify(actualManifestPaths) !== JSON.stringify(expectedManifestPaths)) {
      fail(`generated package-manifest roster changed at ${expected.path}`)
    }
    const generatedManifests = manifestFiles.map(file => {
      const expectedManifest = expected.expectedPackageManifests.find(item => item.path === file.path)
      if (!expectedManifest || !SHA256.test(expectedManifest.sha256) ||
          !(expectedManifest.name === null || typeof expectedManifest.name === "string") ||
          !(expectedManifest.version === null || typeof expectedManifest.version === "string") ||
          !(expectedManifest.license === null || typeof expectedManifest.license === "string")) {
        fail("generated package-manifest policy is malformed")
      }
      const manifest = readJson(join(treePath, file.path), file.applicationPath)
      for (const field of ["name", "version", "license"]) {
        if (manifest[field] !== undefined && typeof manifest[field] !== "string") {
          fail(`generated package manifest has non-string ${field}: ${file.applicationPath}`)
        }
      }
      const identity = {
        name: manifest.name ?? null,
        version: manifest.version ?? null,
        license: manifest.license ?? null,
      }
      if (file.sha256 !== expectedManifest.sha256 || identity.name !== expectedManifest.name ||
          identity.version !== expectedManifest.version || identity.license !== expectedManifest.license) {
        fail(`generated package-manifest identity changed at ${file.applicationPath}`)
      }
      if (identity.license !== null && !allowedEmbeddedLicenses.has(identity.license)) {
        fail(`unreviewed generated license ${JSON.stringify(identity.license)} at ${file.applicationPath}`)
      }
      const inventory = {
        ownerPackagePath: expected.producerPackagePath,
        path: file.applicationPath,
        sha256: file.sha256,
        ...identity,
      }
      embeddedManifests.push(inventory)
      return inventory
    })

    for (const copy of expected.exactCopies) {
      if (typeof copy.path !== "string" || copy.path.startsWith("/") || copy.path.includes("..") ||
          typeof copy.sourcePath !== "string" || !copy.sourcePath.startsWith("node_modules/") ||
          !SHA256.test(copy.sha256)) {
        fail("generated exact-copy policy is malformed")
      }
      const destination = resolve(treePath, copy.path)
      const source = resolve(root, copy.sourcePath)
      assertInside(treePath, destination, "generated exact-copy destination")
      assertInside(root, source, "generated exact-copy source")
      if (!existsSync(destination) || !statSync(destination).isFile() ||
          !existsSync(source) || !statSync(source).isFile() ||
          sha256(readFileSync(destination)) !== copy.sha256 || sha256(readFileSync(source)) !== copy.sha256) {
        fail(`generated artifact is not an exact reviewed copy: ${expected.path}/${copy.path}`)
      }
    }

    for (const file of scanned.files.filter(item => LEGAL_ARTIFACT_NAME.test(basename(item.path)))) {
      const bytes = readFileSync(join(root, file.applicationPath))
      if (bytes.length === 0 || bytes.length > 1024 * 1024 || bytes.includes(0)) {
        fail(`generated legal artifact has an unsafe size or encoding: ${file.applicationPath}`)
      }
      legalFiles.push({
        ownerPackagePath: expected.producerPackagePath,
        path: file.applicationPath,
        relativePath: file.path,
        sha256: file.sha256,
      })
    }
    generatedArtifacts.push({
      path: expected.path,
      producerPackagePath: expected.producerPackagePath,
      producerName: expected.producerName,
      producerVersion: expected.producerVersion,
      producerIntegrity: expected.producerIntegrity,
      fileCount: scanned.files.length,
      treeSha256: scanned.treeSha256,
      files: scanned.files.map(({ path, sha256 }) => ({ path, sha256 })),
      packageManifests: generatedManifests,
      exactCopies: expected.exactCopies,
    })
  }
  generatedArtifacts.sort((a, b) => byteCompare(a.path, b.path))
  legalFiles.sort((a, b) => byteCompare(a.path, b.path))
  embeddedManifests.sort((a, b) => byteCompare(a.path, b.path))
  return { generatedArtifacts, legalFiles, embeddedManifests }
}

function verifyPrunedFeatureUse(root, policy) {
  const audit = policy.prunedFeatureAudit
  if (!audit || !Array.isArray(audit.requiredText) || !Array.isArray(audit.forbiddenSourceStrings) ||
      !Array.isArray(audit.forbiddenSourcePathFragments)) {
    fail("pruned feature audit policy is malformed")
  }
  for (const expected of audit.requiredText) {
    if (typeof expected?.path !== "string" || expected.path.includes("..") || expected.path.startsWith("/") ||
        typeof expected.includes !== "string" || expected.includes.length === 0) {
      fail("required pruned-feature text policy is malformed")
    }
    const path = resolve(root, expected.path)
    assertInside(root, path, "required feature-audit source")
    if (!readFileSync(path, "utf8").includes(expected.includes)) {
      fail(`required feature boundary is absent from ${expected.path}`)
    }
  }
  if (audit.forbiddenSourceStrings.some(value => typeof value !== "string" || value.length === 0) ||
      audit.forbiddenSourcePathFragments.some(value => typeof value !== "string" || value.length === 0)) {
    fail("forbidden pruned-feature policy is malformed")
  }
  const sourceRoot = join(root, "src")
  if (!existsSync(sourceRoot) || !statSync(sourceRoot).isDirectory()) fail("feature audit source root is absent")
  const visit = directory => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => byteCompare(a.name, b.name))) {
      const path = join(directory, entry.name)
      if (entry.isSymbolicLink()) fail(`feature audit source contains a symlink: ${relative(root, path)}`)
      const sourcePath = relative(root, path).split(sep).join("/")
      if (audit.forbiddenSourcePathFragments.some(value => sourcePath.includes(value))) {
        fail(`source path requires a pruned runtime feature: ${sourcePath}`)
      }
      if (entry.isDirectory()) visit(path)
      else if (entry.isFile() && /\.[cm]?[jt]sx?$/.test(entry.name)) {
        const source = readFileSync(path, "utf8")
        const forbidden = audit.forbiddenSourceStrings.find(value => source.includes(value))
        if (forbidden) fail(`source requires a pruned runtime feature: ${sourcePath}`)
      } else if (!entry.isFile()) fail(`feature audit source contains a special file: ${sourcePath}`)
    }
  }
  visit(sourceRoot)
  console.log("runtime compliance: pruned runtime features are unused by application source")
}

function sourceForFallback(root, fallback) {
  if (typeof fallback?.staticFile === "string") {
    if (!fallback.staticFile.startsWith("third_party/application-image/licenses/")) {
      fail("fallback static file is outside the reviewed license directory")
    }
    const path = resolve(root, fallback.staticFile)
    assertInside(resolve(root, "third_party/application-image/licenses"), path, "fallback static file")
    return { path, label: fallback.staticFile }
  }
  if (typeof fallback?.packagePath === "string" && typeof fallback?.file === "string") {
    if (!fallback.packagePath.startsWith("node_modules/") || !LICENSE_NAME.test(fallback.file) || basename(fallback.file) !== fallback.file) {
      fail("fallback package license path is unsafe")
    }
    const packagePath = resolve(root, fallback.packagePath)
    assertInside(root, packagePath, "fallback package")
    const path = resolve(packagePath, fallback.file)
    assertInside(packagePath, path, "fallback package license")
    return {
      path,
      label: `${fallback.packagePath}/${fallback.file}`,
    }
  }
  fail("license fallback is malformed")
}

function retainLicense(output, source, label, written) {
  if (!existsSync(source) || !lstatSync(source).isFile() || lstatSync(source).isSymbolicLink()) {
    fail(`license source is not a real regular file: ${label}`)
  }
  const bytes = readFileSync(source)
  if (bytes.length === 0 || bytes.length > 1024 * 1024 || bytes.includes(0)) {
    fail(`license source has an unsafe size or encoding: ${label}`)
  }
  const digest = sha256(bytes)
  const destination = join(output, "npm-license-texts", `${digest}.txt`)
  if (!written.has(digest)) {
    writeFileSync(destination, bytes, { mode: 0o644, flag: "wx" })
    written.add(digest)
  }
  return { source: label, sha256: digest, retainedAs: `npm-license-texts/${digest}.txt` }
}

function copyBaseNotices(output, policy) {
  const required = policy.requiredBaseNotices ?? []
  const inventory = []
  for (const expected of required) {
    if (typeof expected.path !== "string" || !expected.path.startsWith("/") || !SHA256.test(expected.sha256)) {
      fail("required base notice policy is malformed")
    }
    if (!existsSync(expected.path) || !lstatSync(expected.path).isFile() || lstatSync(expected.path).isSymbolicLink()) {
      fail(`base notice is not a real regular file: ${expected.path}`)
    }
    const bytes = readFileSync(expected.path)
    if (sha256(bytes) !== expected.sha256) fail(`base notice changed: ${expected.path}`)
    const retainedAs = `base-image/${basename(dirname(expected.path))}-${basename(expected.path)}`
    writeFileSync(join(output, retainedAs), bytes, { mode: 0o644, flag: "wx" })
    inventory.push({ source: expected.path, sha256: expected.sha256, retainedAs })
  }
  return inventory
}

function emitFileManifest(output) {
  const entries = []
  const walk = directory => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(directory, entry.name)
      if (entry.isSymbolicLink()) fail(`compliance output contains a symlink: ${path}`)
      if (entry.isDirectory()) walk(path)
      else if (entry.isFile() && entry.name !== "FILES.sha256") {
        entries.push(`${sha256(readFileSync(path))}  ${relative(output, path).split(sep).join("/")}`)
      } else if (!entry.isFile()) fail(`compliance output contains a special file: ${path}`)
    }
  }
  walk(output)
  writeFileSync(join(output, "FILES.sha256"), `${entries.join("\n")}\n`, { mode: 0o644, flag: "wx" })
}

function main() {
  const { root, output, includeBase, verifyPrunedFeatures } = parseArgs(process.argv.slice(2))
  if (!existsSync(root) || realpathSync(root) !== root) fail("--root must be an existing canonical directory")
  const policyPath = join(root, "third_party", "application-image", "runtime-policy.json")
  const policy = readJson(policyPath, "runtime policy")
  if (policy.schema !== "systema.runtime-compliance-policy.v2") fail("unsupported runtime policy schema")
  if (verifyPrunedFeatures) {
    verifyPrunedFeatureUse(root, policy)
    return
  }
  if (output === null) fail("--output is required")
  assertInside(root, output, "output")
  if (existsSync(output)) fail("output already exists")

  if (!Array.isArray(policy.allowedLicenseExpressions) || !Array.isArray(policy.allowedEmbeddedLicenseExpressions) ||
      policy.allowedLicenseExpressions.some(value => typeof value !== "string" || value.length === 0) ||
      policy.allowedEmbeddedLicenseExpressions.some(value => typeof value !== "string" || value.length === 0)) {
    fail("allowed license policy is malformed")
  }
  const allowedLicenses = new Set(policy.allowedLicenseExpressions)
  const allowedEmbeddedLicenses = new Set(policy.allowedEmbeddedLicenseExpressions)
  const lock = readJson(join(root, "package-lock.json"), "package lock")

  removeExcluded(root, lock, policy)
  const scanned = scanPackages(root, lock, allowedLicenses, allowedEmbeddedLicenses)
  const generated = scanGeneratedArtifacts(root, lock, policy, allowedEmbeddedLicenses)
  const packages = scanned.packages
  const legalFiles = [...scanned.legalFiles, ...generated.legalFiles]
    .sort((a, b) => byteCompare(a.path, b.path))
  const embeddedManifests = [...scanned.embeddedManifests, ...generated.embeddedManifests]
    .sort((a, b) => byteCompare(a.path, b.path))
  const generatedArtifacts = generated.generatedArtifacts
  const canonicalRoster = `${packages.map(item => [item.path, item.name, item.version, item.license, item.integrity].join("\0")).join("\n")}\n`
  const rosterSha256 = sha256(canonicalRoster)
  if (packages.length !== policy.expectedPackageCount || rosterSha256 !== policy.expectedRosterSha256) {
    fail(`runtime package roster changed (count ${packages.length}, sha256 ${rosterSha256})`)
  }
  const canonicalLegalRoster = legalFiles
    .map(item => [item.ownerPackagePath, item.path, item.sha256].join("\0") + "\n")
    .join("")
  const legalFileRosterSha256 = sha256(canonicalLegalRoster)
  if (legalFiles.length !== policy.expectedLegalFileCount ||
      legalFileRosterSha256 !== policy.expectedLegalFileRosterSha256) {
    fail(`publisher legal-file roster changed (count ${legalFiles.length}, sha256 ${legalFileRosterSha256})`)
  }
  const canonicalEmbeddedManifestRoster = embeddedManifests
    .map(item => `${JSON.stringify([
      item.ownerPackagePath,
      item.path,
      item.sha256,
      item.name,
      item.version,
      item.license,
    ])}\n`)
    .join("")
  const embeddedManifestRosterSha256 = sha256(canonicalEmbeddedManifestRoster)
  if (embeddedManifests.length !== policy.expectedEmbeddedManifestCount ||
      embeddedManifestRosterSha256 !== policy.expectedEmbeddedManifestRosterSha256) {
    fail(`embedded package-manifest roster changed (count ${embeddedManifests.length}, sha256 ${embeddedManifestRosterSha256})`)
  }
  const canonicalGeneratedArtifactRoster = generatedArtifacts
    .map(item => [item.path, String(item.fileCount), item.treeSha256].join("\0") + "\n")
    .join("")
  const generatedArtifactRosterSha256 = sha256(canonicalGeneratedArtifactRoster)
  if (generatedArtifacts.length !== policy.expectedGeneratedArtifactCount ||
      generatedArtifactRosterSha256 !== policy.expectedGeneratedArtifactRosterSha256) {
    fail(`generated artifact roster changed (count ${generatedArtifacts.length}, sha256 ${generatedArtifactRosterSha256})`)
  }

  const temporary = resolve(dirname(output), `.${basename(output)}.tmp`)
  assertInside(root, temporary, "temporary output")
  if (existsSync(temporary)) fail("temporary output already exists")
  mkdirSync(join(temporary, "npm-license-texts"), { recursive: true, mode: 0o755 })
  if (includeBase) mkdirSync(join(temporary, "base-image"), { recursive: true, mode: 0o755 })

  try {
    const written = new Set()
    const usedFallbacks = new Set()
    const inventory = packages.map(item => {
      const sources = item.legalFiles.map(file => ({
        path: join(root, item.path, file),
        label: `${item.path}/${file}`,
      }))
      for (const legal of generated.legalFiles.filter(file => file.ownerPackagePath === item.path)) {
        sources.push({ path: join(root, legal.path), label: legal.path })
      }
      if (item.rootLicenseFiles.length === 0) {
        const fallback = policy.licenseFallbacks?.[item.path]
        if (!fallback) fail(`package has no retained license and no reviewed fallback: ${item.path}`)
        usedFallbacks.add(item.path)
        sources.push(sourceForFallback(root, fallback))
      }
      return {
        path: item.path,
        name: item.name,
        version: item.version,
        license: item.license,
        integrity: item.integrity,
        resolved: item.resolved,
        repository: item.repository,
        licenseEvidence: sources.map(source => retainLicense(temporary, source.path, source.label, written)),
      }
    })
    const configuredFallbacks = Object.keys(policy.licenseFallbacks ?? {}).sort()
    const actualFallbacks = [...usedFallbacks].sort()
    if (JSON.stringify(configuredFallbacks) !== JSON.stringify(actualFallbacks)) {
      fail("reviewed license fallback roster no longer matches packages that omit license files")
    }

    const baseNotices = includeBase ? copyBaseNotices(temporary, policy) : []
    const document = {
      schema: "systema.runtime-compliance.v2",
      target: policy.target,
      packageCount: inventory.length,
      rosterSha256,
      legalFileCount: legalFiles.length,
      legalFileRosterSha256,
      embeddedManifestCount: embeddedManifests.length,
      embeddedManifestRosterSha256,
      generatedArtifactCount: generatedArtifacts.length,
      generatedArtifactRosterSha256,
      packages: inventory,
      excludedRuntimePackages: policy.excludedRuntimePackages,
      excludedEmbeddedPayloads: policy.excludedEmbeddedPayloads,
      embeddedPackageManifests: embeddedManifests,
      generatedArtifacts,
      baseNotices,
    }
    writeFileSync(join(temporary, "npm-packages.json"), `${JSON.stringify(document, null, 2)}\n`, { mode: 0o644, flag: "wx" })
    copyFileSync(join(root, "third_party", "application-image", "README.md"), join(temporary, "README.md"))
    emitFileManifest(temporary)
    renameSync(temporary, output)
  } catch (error) {
    if (existsSync(temporary)) rmSync(temporary, { recursive: true, force: false })
    throw error
  }
  console.log(`runtime compliance: retained ${packages.length} exact packages (${rosterSha256})`)
}

main()
