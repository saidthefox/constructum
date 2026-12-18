import { lstatSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { PrismaClient } from "@prisma/client"
import { canonical } from "../src/core/canonical"
import type { AnyEventEnvelope } from "../src/core/types"
import {
  applyAuthoritativeRepair,
  planAuthoritativeRepair,
  type AuthoritativeRepairOptions,
  type AuthoritativeRepairPlan,
} from "../src/record/authoritative-repair"
import { acquireWriterLease } from "../src/record/lease"
import { withProjectionCommitmentSources } from "../src/record/projection-commitment"
import { buildAuthoritativeParity, captureDiagnosticsProjectionSnapshot } from "../src/record/run-diff"

/**
 * Stopped-cut repair of record-owned projection columns (see src/record/authoritative-repair.ts).
 *
 *   tsx tools/repair-authoritative-projection.ts --shadow-dir DIR \
 *     --diagnostics-database-url-file FILE --repair-database-url-file FILE \
 *     --expect-head-seq N --expect-head-hash HASH \
 *     [--delete-unbacked-vote-contributions]
 *     ( --plan-out FILE | --apply --acknowledge-stopped-writes --plan-in FILE )
 *
 * Both modes take the canonical writer lease, so they refuse while an application holds it, and
 * require the projection cursor to equal the named record head. A dry run writes the complete plan
 * (it contains prose restored from the record, so it is written mode 0600) and exits 1 when any row
 * is blocked. Apply recomputes the plan, refuses unless its digest equals the reviewed plan, applies
 * it in one serializable transaction, and then proves a fresh plan has no remaining updates or
 * inserts. Blocked rows are never changed.
 */

function option(name: string): string | undefined {
  const index = process.argv.indexOf(name)
  return index < 0 ? undefined : process.argv[index + 1]
}

function required(name: string): string {
  const value = option(name)
  if (!value) throw new Error(`${name} is required`)
  return value
}

function privateUrl(path: string): string {
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0) {
    throw new Error(`${path} must be a private regular file`)
  }
  const value = readFileSync(path, "utf8").trim()
  if (!value || value.includes("\n")) throw new Error(`${path} must contain exactly one database URL`)
  return value
}

async function computePlan(
  shadowDir: string, diagnosticsUrl: string, expectSeq: number, expectHash: string, options: AuthoritativeRepairOptions,
) {
  const diagnostics = new PrismaClient({ datasources: { db: { url: diagnosticsUrl } }, log: ["error"] })
  try {
    const snapshot = await captureDiagnosticsProjectionSnapshot(diagnostics)
    if (!snapshot.cursor || snapshot.cursor.seq !== expectSeq || snapshot.cursor.eventHash !== expectHash) {
      throw new Error(`projection cursor ${snapshot.cursor?.seq}/${snapshot.cursor?.eventHash} is not the named stopped cut`)
    }
    const { result: parity, sources } = await withProjectionCommitmentSources(() => buildAuthoritativeParity(snapshot, {
      eventsPath: join(shadowDir, "events.jsonl"),
      sidecar: join(shadowDir, "genesis-state.json"),
      rulesetRoot: join(process.cwd(), "rulesets"),
    }))
    return {
      databaseInstance: snapshot.instance,
      plan: planAuthoritativeRepair(parity.liveAuthoritative, parity.expectedAuthoritative, sources, parity.genesisTs, options),
    }
  } finally {
    await diagnostics.$disconnect()
  }
}

function summary(plan: AuthoritativeRepairPlan) {
  return {
    digest: plan.digest,
    updates: plan.updates.length,
    inserts: plan.inserts.length,
    deletes: plan.deletes.length,
    blocked: plan.blocked.length,
    deferred: plan.deferred,
    counts: plan.counts,
  }
}

async function main() {
  const shadowDir = required("--shadow-dir")
  const diagnosticsUrl = privateUrl(required("--diagnostics-database-url-file"))
  const expectSeq = Number(required("--expect-head-seq"))
  const expectHash = required("--expect-head-hash")
  if (!Number.isSafeInteger(expectSeq) || expectSeq < 0 || !/^[0-9a-f]{64}$/.test(expectHash)) {
    throw new Error("--expect-head-seq and --expect-head-hash must name one exact record head")
  }
  const events = readFileSync(join(shadowDir, "events.jsonl"), "utf8").trim().split("\n")
  const head = JSON.parse(events[events.length - 1]) as AnyEventEnvelope
  if (head.seq !== expectSeq || head.hash !== expectHash) {
    throw new Error(`record head ${head.seq}/${head.hash} is not the named stopped cut`)
  }

  const planOptions: AuthoritativeRepairOptions = {
    deleteUnbackedVoteContributions: process.argv.includes("--delete-unbacked-vote-contributions"),
  }
  const lease = await acquireWriterLease(shadowDir, err => { throw err })
  try {
    const apply = process.argv.includes("--apply")
    if (!apply) {
      const { databaseInstance, plan } = await computePlan(shadowDir, diagnosticsUrl, expectSeq, expectHash, planOptions)
      const out = required("--plan-out")
      writeFileSync(out, JSON.stringify({ cut: { seq: expectSeq, hash: expectHash }, databaseInstance, plan }, null, 2) + "\n", { mode: 0o600, flag: "wx" })
      console.log(JSON.stringify({ mode: "dry-run", databaseInstance, ...summary(plan), planFile: out }, null, 2))
      process.exitCode = plan.blocked.length ? 1 : 0
      return
    }

    if (!process.argv.includes("--acknowledge-stopped-writes")) {
      throw new Error("--apply requires --acknowledge-stopped-writes")
    }
    const reviewed = JSON.parse(readFileSync(required("--plan-in"), "utf8")) as {
      cut: { seq: number; hash: string }
      databaseInstance: string
      plan: AuthoritativeRepairPlan
    }
    if (reviewed.cut.seq !== expectSeq || reviewed.cut.hash !== expectHash) throw new Error("reviewed plan names another cut")
    const { databaseInstance, plan } = await computePlan(shadowDir, diagnosticsUrl, expectSeq, expectHash, planOptions)
    if (databaseInstance !== reviewed.databaseInstance) throw new Error("reviewed plan names another database instance")
    if (plan.digest !== reviewed.plan.digest || canonical(plan) !== canonical(reviewed.plan)) {
      throw new Error("the recomputed plan differs from the reviewed plan; review a new dry run")
    }

    const repair = new PrismaClient({ datasources: { db: { url: privateUrl(required("--repair-database-url-file")) } }, log: ["error"] })
    try {
      await repair.$transaction(async tx => {
        const cursor = await tx.$queryRawUnsafe<Array<{ seq: number; event_hash: string }>>(
          `SELECT seq, event_hash FROM public.projection_cursor WHERE name = 'canonical' FOR UPDATE`)
        if (cursor.length !== 1 || Number(cursor[0].seq) !== expectSeq || cursor[0].event_hash !== expectHash) {
          throw new Error("projection cursor moved before the repair transaction")
        }
        lease.assertHeld()
        await applyAuthoritativeRepair(tx, plan)
        lease.assertHeld()
      }, { isolationLevel: "Serializable", maxWait: 10_000, timeout: 600_000 })
    } finally {
      await repair.$disconnect()
    }

    const after = await computePlan(shadowDir, diagnosticsUrl, expectSeq, expectHash, planOptions)
    const remaining = after.plan.updates.length + after.plan.inserts.length + after.plan.deletes.length
    console.log(JSON.stringify({ mode: "apply", applied: summary(plan), after: summary(after.plan) }, null, 2))
    if (remaining) throw new Error(`postcondition failed: ${remaining} repair action(s) remain after apply`)
  } finally {
    await lease.release()
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 2
})
