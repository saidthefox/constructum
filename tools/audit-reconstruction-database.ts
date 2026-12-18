import { readFileSync } from "node:fs"
import { join } from "node:path"
import { PrismaClient } from "@prisma/client"
import { auditReconstructionBaselineDatabase } from "../src/projector/reconstruction-database"

const arg = (name: string): string | undefined => {
  const at = process.argv.indexOf(name)
  return at < 0 ? undefined : process.argv[at + 1]
}

async function main() {
  const databaseUrl = arg("--database-url")
  const shadowDir = arg("--shadow-dir")
  if (!databaseUrl || !shadowDir) {
    throw new Error("usage: audit-reconstruction-database --database-url URL --shadow-dir DIR")
  }
  const first = readFileSync(join(shadowDir, "events.jsonl"), "utf8").split("\n", 1)[0]
  const genesis = JSON.parse(first) as { seq?: number; ts?: string; hash?: string }
  if (genesis.seq !== 0 || typeof genesis.ts !== "string" || typeof genesis.hash !== "string") {
    throw new Error("record has no valid genesis envelope")
  }
  const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } })
  try {
    const audit = await auditReconstructionBaselineDatabase(prisma, genesis.ts)
    console.log(JSON.stringify({
      ...audit,
      genesis: { seq: 0, ts: genesis.ts, eventHash: genesis.hash },
      meaning: audit.clean
        ? "no event-era authoritative projection rows are present before replay"
        : "the baseline contains post-genesis projection state and could make replay falsely green",
    }, null, 2))
    if (!audit.clean) process.exitCode = 1
  } finally {
    await prisma.$disconnect()
  }
}

main().catch(error => {
  console.error(error)
  process.exit(2)
})
