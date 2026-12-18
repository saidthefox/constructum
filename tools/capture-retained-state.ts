import { PrismaClient } from "@prisma/client"
import { captureRetainedState } from "../src/projector/retained-state"

const arg = (name: string): string | undefined => {
  const at = process.argv.indexOf(name)
  return at < 0 ? undefined : process.argv[at + 1]
}

async function main() {
  const databaseUrlEnv = arg("--database-url-env")
  if (!databaseUrlEnv || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(databaseUrlEnv)) {
    console.error("usage: capture-retained-state --database-url-env VARIABLE")
    process.exit(2)
  }
  const databaseUrl = process.env[databaseUrlEnv]
  if (!databaseUrl) throw new Error(`${databaseUrlEnv} is empty`)
  const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } })
  try {
    // The output contains only schema names, row counts folded into a digest, and sequence state;
    // it never emits retained row values or custodial key material.
    console.log(JSON.stringify(await captureRetainedState(prisma), null, 2))
  } finally {
    await prisma.$disconnect()
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(2)
})
