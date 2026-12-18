import { readFileSync } from "node:fs"
import { PrismaClient } from "@prisma/client"
import type { ReconstructionReferenceManifest } from "../src/projector/reconstruction-reference"

const arg = (name: string): string | undefined => {
  const at = process.argv.indexOf(name)
  return at < 0 ? undefined : process.argv[at + 1]
}

async function main() {
  const databaseUrl = arg("--database-url")
  const manifestPath = arg("--manifest")
  if (!databaseUrl || !manifestPath) {
    throw new Error("usage: audit-reconstruction-reference-database --database-url URL --manifest FILE")
  }
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as ReconstructionReferenceManifest
  if (manifest.schema !== "systema.reconstruction-reference.v2") {
    throw new Error("reference database audit requires a threshold-reviewed v2 manifest")
  }
  const cut = manifest.record.cut

  const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } })
  try {
    const cursors = await prisma.projectionCursor.findMany()
    const canonical = cursors.find(cursor => cursor.name === "canonical")
    const errors: string[] = []
    if (cursors.length !== 1 || !canonical) errors.push("reference must contain exactly one canonical projection cursor")
    if (canonical && canonical.seq !== cut.seq) {
      errors.push(`reference cursor seq ${canonical.seq} does not match sealed cut ${cut.seq}`)
    }
    if (canonical && canonical.eventHash !== cut.eventHash) {
      errors.push("reference cursor hash does not match sealed record event hash")
    }
    const clean = errors.length === 0
    console.log(JSON.stringify({
      clean,
      code: clean ? "REFERENCE_DB_READY" : "REFERENCE_DB_INVALID",
      errors,
      sealedCut: cut,
      cursor: canonical ? { name: canonical.name, seq: canonical.seq, eventHash: canonical.eventHash } : null,
    }, null, 2))
    if (!clean) process.exitCode = 1
  } finally {
    await prisma.$disconnect()
  }
}

main().catch(error => {
  console.error(error)
  process.exit(2)
})
