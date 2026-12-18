import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { PrismaClient } from "@prisma/client"
import type { AnyEventEnvelope } from "../src/core/types"
import { stateFromJson } from "../src/record/codec"
import { JsonlLog } from "../src/record/store"
import {
  deriveVerifiedHouseCredentialClaims,
  planHouseCredentialReconciliation,
  reconcileHouseCredentialProjection,
} from "../src/projector/house-credentials"

const arg = (name: string): string | undefined => {
  const at = process.argv.indexOf(name)
  return at < 0 ? undefined : process.argv[at + 1]
}

const canonicalSeq = (value: string | undefined): number => {
  if (!value || !/^(?:0|[1-9][0-9]*)$/.test(value)) throw new Error("--max-seq must be a canonical non-negative integer")
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed)) throw new Error("--max-seq exceeds the safe integer range")
  return parsed
}

async function main() {
  const databaseUrl = arg("--database-url")
  const expectedDatabase = arg("--expect-database-name")
  const shadowDir = arg("--shadow-dir")
  const maxSeq = canonicalSeq(arg("--max-seq"))
  const apply = process.argv.includes("--apply")
  if (!databaseUrl || !expectedDatabase || !shadowDir) {
    throw new Error(
      "usage: reconcile-house-credentials --database-url URL --expect-database-name NAME " +
      "--shadow-dir DIR --max-seq N [--apply --acknowledge-stopped-writes]",
    )
  }
  if (apply && !process.argv.includes("--acknowledge-stopped-writes")) {
    throw new Error("--apply requires --acknowledge-stopped-writes")
  }
  const events = new JsonlLog<AnyEventEnvelope>(join(shadowDir, "events.jsonl")).load()
  if (!events.length) throw new Error("record is empty")
  const snapshot = stateFromJson(readFileSync(join(shadowDir, "genesis-state.json"), "utf8"))
  const derived = await deriveVerifiedHouseCredentialClaims(events, snapshot, {
    maxSeq,
    rulesetRoot: resolve(__dirname, "..", "rulesets"),
  })
  const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } })
  try {
    const identity = await prisma.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`
    if (identity.length !== 1 || identity[0].name !== expectedDatabase) {
      throw new Error(`connected to ${identity[0]?.name ?? "unknown"}, expected ${expectedDatabase}`)
    }
    const stored = await prisma.houseCredential.findMany({ orderBy: { credentialHash: "asc" } })
    const preview = planHouseCredentialReconciliation(derived.claims, stored as never)
    if (preview.conflicts.length || preview.unexpected.length) {
      throw new Error(`house credential projection conflicts with canonical record: ${JSON.stringify(preview)}`)
    }
    const applied = apply
      ? await prisma.$transaction(tx => reconcileHouseCredentialProjection(tx, derived.claims))
      : preview
    const claimDigest = createHash("sha256").update(JSON.stringify(derived.claims.map(claim => ({
      ...claim,
      createdAt: claim.createdAt.toISOString(),
      revokedAt: claim.revokedAt?.toISOString() ?? null,
    })))).digest("hex")
    console.log(JSON.stringify({
      schema: "systema.house-credential-reconciliation.v1",
      mode: apply ? "applied" : "dry-run",
      database: expectedDatabase,
      record: { maxSeq, events: derived.events, rulesets: derived.rulesets },
      expectedClaims: derived.claims.length,
      claimDigest,
      counts: {
        create: applied.create.length,
        verified: applied.verified.length,
        conflicts: applied.conflicts.length,
        unexpected: applied.unexpected.length,
      },
    }, null, 2))
  } finally {
    await prisma.$disconnect()
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(2)
})
