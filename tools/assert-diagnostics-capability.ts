import { PrismaClient } from "@prisma/client"
import { assertDiagnosticsCapability, DIAGNOSTICS_SELECT_COLUMNS } from "../src/record/diagnostics-capability"

async function main() {
  const url = process.env.SYSTEMA_DIAGNOSTICS_TEST_URL
  if (!url) throw new Error("SYSTEMA_DIAGNOSTICS_TEST_URL is required")
  const prisma = new PrismaClient({ datasources: { db: { url } } })
  try {
    await prisma.$transaction(async tx => {
      await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY")
      await tx.$executeRawUnsafe("SET LOCAL search_path = pg_catalog")
      await assertDiagnosticsCapability(tx)
    })
    console.log(`diagnostics capability: PASS (${DIAGNOSTICS_SELECT_COLUMNS.length} exact columns)`)
  } finally {
    await prisma.$disconnect()
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
