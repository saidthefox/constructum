import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import {
  migrationsTreeSha256,
  type HashedFile,
  type ReconstructionDatabaseBinding,
  type ReconstructionReleaseBinding,
} from "../reconstruction-baseline"

export const fixtureSha256 = (value: string | Buffer) => createHash("sha256").update(value).digest("hex")
const fixtureReleasePathSha256 = (path: string) => fixtureSha256(Buffer.concat([
  Buffer.from("systema.release.symlink.v1"), Buffer.from([0]), Buffer.from(readlinkSync(path)),
]))

export function fixtureWrite(path: string, value: string | Buffer): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, value)
}

export function sealedReleaseFixture(dir: string): {
  release: string
  releaseBinding: ReconstructionReleaseBinding
  databaseBinding: ReconstructionDatabaseBinding
} {
  const release = join(dir, "release")
  mkdirSync(release)
  const runtimeFiles: Record<string, string> = {
    "package.json": "{\"name\":\"fixture\"}\n",
    "package-lock.json": "{\"lockfileVersion\":3}\n",
    "prisma/schema.prisma": "datasource db { provider = \"postgresql\" url = env(\"DATABASE_URL\") }\n",
    "prisma/migrations/migration_lock.toml": "provider = \"postgresql\"\n",
    "prisma/migrations/001_exact/migration.sql": "CREATE TABLE fixture (id text primary key);\n",
    "src/projector/replay-cli.ts": "export {}\n",
    "src/projector/reconstruction-baseline.ts": "export {}\n",
    "src/projector/reconstruction-reference.ts": "export {}\n",
    "src/projector/retained-state.ts": "export {}\n",
    "tools/clean-reconstruction-test.sh": "#!/bin/sh\nexit 0\n",
    "tools/audit-retained-state.ts": "export {}\n",
    "tools/verify-reconstruction-baseline.ts": "export {}\n",
    "tools/verify-reconstruction-reference.ts": "export {}\n",
    "rulesets/index.json": "{\"format\":1,\"artifacts\":[]}\n",
    "records/README.md": "fixture record evidence\n",
    ".next/server/app.js": "export {}\n",
    ".next/BUILD_ID": "fixture-build\n",
    "node_modules/prisma/build/index.js": "export {}\n",
    "node_modules/tsx/dist/cli.mjs": "export {}\n",
  }
  for (const [path, contents] of Object.entries(runtimeFiles)) fixtureWrite(join(release, path), contents)
  mkdirSync(join(release, "node_modules", ".bin"), { recursive: true })
  symlinkSync("../prisma/build/index.js", join(release, "node_modules", ".bin", "prisma"))
  symlinkSync("../tsx/dist/cli.mjs", join(release, "node_modules", ".bin", "tsx"))

  const packageLockSha256 = fixtureSha256(runtimeFiles["package-lock.json"])
  const metadata = {
    schema: "systema.release.v2",
    gitCommit: "1".repeat(40),
    gitTree: "2".repeat(40),
    packageLockSha256,
    sourceDateEpoch: 0,
  }
  fixtureWrite(join(release, "RELEASE.json"), `${JSON.stringify(metadata)}\n`)
  const runtimePaths = [
    ...Object.keys(runtimeFiles), "RELEASE.json", "node_modules/.bin/prisma", "node_modules/.bin/tsx",
  ].sort()
  const runtimeManifest = runtimePaths
    .map(path => {
      const link = path.startsWith("node_modules/.bin/")
      const digest = link
        ? fixtureReleasePathSha256(join(release, path))
        : fixtureSha256(readFileSync(join(release, path)))
      return `${digest}${link ? " *" : "  "}${path}\n`
    })
    .join("")
  fixtureWrite(join(release, "RELEASE.runtime.sha256"), runtimeManifest)
  const imageSourceManifest = `${fixtureSha256(runtimeFiles["package-lock.json"])}  package-lock.json\n`
  fixtureWrite(join(release, "RELEASE.image-source.sha256"), imageSourceManifest)
  const fullManifest = ["RELEASE.json", "RELEASE.runtime.sha256", "RELEASE.image-source.sha256"]
    .map(path => `${fixtureSha256(readFileSync(join(release, path)))}  ${path}\n`)
    .join("")
  fixtureWrite(join(release, "RELEASE.sha256"), fullManifest)
  const releaseId = fixtureSha256(fullManifest)
  fixtureWrite(join(release, ".release-id"), `${releaseId}\n`)

  const migrationFiles: HashedFile[] = [
    { path: "001_exact/migration.sql", sha256: fixtureSha256(runtimeFiles["prisma/migrations/001_exact/migration.sql"]) },
    { path: "migration_lock.toml", sha256: fixtureSha256(runtimeFiles["prisma/migrations/migration_lock.toml"]) },
  ]
  return {
    release,
    releaseBinding: {
      releaseId,
      gitCommit: metadata.gitCommit,
      gitTree: metadata.gitTree,
      packageLockSha256,
      runtimeManifestSha256: fixtureSha256(runtimeManifest),
    },
    databaseBinding: {
      prismaSchemaPath: "prisma/schema.prisma",
      prismaSchemaSha256: fixtureSha256(runtimeFiles["prisma/schema.prisma"]),
      migrationsPath: "prisma/migrations",
      migrationsTreeSha256: migrationsTreeSha256(migrationFiles),
      migrationFiles,
    },
  }
}
