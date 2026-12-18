import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs"
import { join, relative } from "node:path"

/**
 * Retain the exact TypeScript rulebook addressed by the same codeHash used in checkpoint
 * receipts and the standalone verifier. Artifacts are append-only: an existing directory is
 * verified byte-for-byte and is never rewritten.
 *
 *   npm run ruleset:build   create/register the current bundle if absent
 *   npm run ruleset:check   refuse if the current bundle is not already retained and exact
 */

const REPO = join(__dirname, "..")
const CORE = join(REPO, "src", "core")
const ROOT = join(REPO, "rulesets")
const INDEX = join(ROOT, "index.json")
const CHECK = process.argv.includes("--check")

const sha256 = (v: string | Buffer): string => createHash("sha256").update(v).digest("hex")
// SMB/macOS may materialize AppleDouble `._name.ts` metadata beside a source file. It is neither
// TypeScript nor shipped in Docker (`**/._*` is ignored), so admitting it into the constitutional
// file roster makes the host-built hash impossible to resolve in the release image.
const files = readdirSync(CORE).filter(f => f.endsWith(".ts") && !f.startsWith("._")).sort()

const aggregate = createHash("sha256")
for (const file of files) aggregate.update(file).update("\0").update(readFileSync(join(CORE, file)))
const rulesetHash = aggregate.digest("hex")
const artifactDir = join(ROOT, rulesetHash)
const artifactCore = join(artifactDir, "src", "core")

const fileHashes = Object.fromEntries(files.map(file => [join("src", "core", file), sha256(readFileSync(join(CORE, file)))]))
const supportsV2Decision = existsSync(join(CORE, "protocol-v2.ts"))
const manifest = {
  format: 1,
  rulesetHash,
  hashAlgorithm: "sha256 over sorted core filename + NUL + exact file bytes",
  protocols: supportsV2Decision ? [1, 2] : [1],
  activation: null,
  status: supportsV2Decision ? "candidate" : "compatibility-baseline",
  files: fileHashes,
  limitations: [
    "Protocol-v1 events do not carry a rulesetHash, so this artifact is not retroactive evidence of which source admitted them.",
    "The baseline is retained for forward comparison and for a future recorded protocol activation.",
  ],
}
const manifestText = JSON.stringify(manifest, null, 2) + "\n"

interface Registry {
  format: 1
  artifacts: { rulesetHash: string; path: string; status: string; protocols: number[] }[]
}

function registry(): Registry {
  if (!existsSync(INDEX)) return { format: 1, artifacts: [] }
  return JSON.parse(readFileSync(INDEX, "utf8")) as Registry
}

function verifyArtifact(): string[] {
  const drift: string[] = []
  if (!existsSync(artifactDir)) return [`missing artifact ${relative(REPO, artifactDir)}`]
  for (const file of files) {
    const source = readFileSync(join(CORE, file))
    const retained = join(artifactCore, file)
    if (!existsSync(retained)) drift.push(`missing ${relative(REPO, retained)}`)
    else if (!readFileSync(retained).equals(source)) drift.push(`changed ${relative(REPO, retained)}`)
  }
  const retainedManifest = join(artifactDir, "manifest.json")
  if (!existsSync(retainedManifest)) drift.push(`missing ${relative(REPO, retainedManifest)}`)
  else if (readFileSync(retainedManifest, "utf8") !== manifestText) drift.push(`changed ${relative(REPO, retainedManifest)}`)
  const entry = registry().artifacts.find(a => a.rulesetHash === rulesetHash)
  if (!entry) drift.push(`rulesets/index.json does not register ${rulesetHash}`)
  return drift
}

if (existsSync(artifactDir)) {
  const drift = verifyArtifact()
  if (drift.length) {
    console.error(`ruleset artifact ${rulesetHash} is not immutable:\n  ${drift.join("\n  ")}`)
    process.exit(1)
  }
  console.log(`ruleset ${rulesetHash} is retained and exact`)
  process.exit(0)
}

if (CHECK) {
  console.error(`current ruleset ${rulesetHash} is not retained; run npm run ruleset:build`)
  process.exit(1)
}

mkdirSync(artifactCore, { recursive: true })
for (const file of files) writeFileSync(join(artifactCore, file), readFileSync(join(CORE, file)))
writeFileSync(join(artifactDir, "manifest.json"), manifestText)

mkdirSync(ROOT, { recursive: true })
const idx = registry()
idx.artifacts.push({
  rulesetHash,
  path: `rulesets/${rulesetHash}`,
  status: manifest.status,
  protocols: manifest.protocols,
})
idx.artifacts.sort((a, b) => a.rulesetHash.localeCompare(b.rulesetHash))
writeFileSync(INDEX, JSON.stringify(idx, null, 2) + "\n")
console.log(`retained ruleset ${rulesetHash} (${files.length} files)`)
