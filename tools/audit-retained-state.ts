import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { PrismaClient } from "@prisma/client"
import type { ReconstructionBaselineManifestV2 } from "../src/projector/reconstruction-baseline"
import { auditRetainedState } from "../src/projector/retained-state"

const arg = (name: string): string | undefined => {
  const at = process.argv.indexOf(name)
  return at < 0 ? undefined : process.argv[at + 1]
}

async function main() {
  const databaseUrlEnv = arg("--database-url-env")
  const manifestPath = arg("--baseline-manifest")
  const phase = arg("--phase")
  if (!databaseUrlEnv || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(databaseUrlEnv) || !manifestPath ||
    (phase !== "before-migrations" && phase !== "after-migrations")) {
    console.error("usage: audit-retained-state --database-url-env VARIABLE --baseline-manifest FILE --phase before-migrations|after-migrations")
    process.exit(2)
  }
  const databaseUrl = process.env[databaseUrlEnv]
  if (!databaseUrl) throw new Error(`${databaseUrlEnv} is empty`)
  const parsed: unknown = JSON.parse(readFileSync(resolve(manifestPath), "utf8"))
  if (!parsed || typeof parsed !== "object" || (parsed as { schema?: unknown }).schema !== "systema.reconstruction-baseline.v2") {
    throw new Error("retained-state audit requires a v2 baseline manifest")
  }
  const manifest = parsed as ReconstructionBaselineManifestV2
  const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } })
  try {
    const verdict = await auditRetainedState(prisma, manifest.retainedState, phase)
    console.log(JSON.stringify(verdict, null, 2))
    if (!verdict.clean) process.exit(1)
  } finally {
    await prisma.$disconnect()
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(2)
})
