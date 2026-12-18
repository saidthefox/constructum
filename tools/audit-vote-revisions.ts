import { existsSync, readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { PrismaClient } from "@prisma/client"
import type { AnyEventEnvelope } from "../src/core/types"
import {
  assessVoteRevisionAudit,
  expectedVoteRevision,
  planVoteRevisionRepair,
  type ExpectedVoteRevision,
  type StoredVoteRevision,
} from "../src/projector/revision-audit"
import { VoteRevisionHistory } from "../src/projector/vote-revisions"
import { stateFromJson } from "../src/record/codec"
import { JsonlLog } from "../src/record/store"
import { replayMixedRecord } from "../src/verifier/mixed-record"
import { loadFpMap, loadSnapshotVoteReasons } from "../src/projector/projector"
import { auditReconstructionBaselineDatabase } from "../src/projector/reconstruction-database"

/**
 * Read-only, record-derived audit for JudgeVoteRevision.
 *
 * This command intentionally has no apply mode. It proves the complete mixed record first,
 * derives each event-era revision from prior folded context, and reports the exact survivor,
 * duplicate, insertion, ambiguity, and orphan sets. Applying the plan is a separate stopped-door
 * production decision.
 */

const arg = (name: string): string | undefined => {
  const at = process.argv.indexOf(name)
  return at < 0 ? undefined : process.argv[at + 1]
}

const repeatedArgs = (name: string): string[] => {
  const values: string[] = []
  for (let index = 0; index < process.argv.length; index += 1) {
    if (process.argv[index] !== name) continue
    const value = process.argv[index + 1]
    if (!value || value.startsWith("--")) throw new Error(`${name} requires a row id`)
    values.push(value)
    index += 1
  }
  return values
}

const sample = <T>(items: readonly T[], full: boolean): readonly T[] => full ? items : items.slice(0, 20)

async function main() {
  if (process.argv.includes("--apply")) {
    throw new Error("this audit is dry-run only; no production repair operation is implemented")
  }
  const shadowDir = arg("--shadow-dir")
  if (!shadowDir) {
    throw new Error(
      "usage: audit-vote-revisions --shadow-dir DIR [--database-url URL] " +
      "[--baseline-database-url URL] [--allow-baseline-row ID ...] [--full]",
    )
  }
  const allowedBaselineRows = repeatedArgs("--allow-baseline-row")
  const genesisPath = join(shadowDir, "genesis-state.json")
  if (!existsSync(genesisPath)) throw new Error(`${genesisPath} not found`)
  const events = new JsonlLog<AnyEventEnvelope>(join(shadowDir, "events.jsonl")).load()
  if (!events.length) throw new Error(`no events in ${shadowDir}`)
  const snapshot = stateFromJson(readFileSync(genesisPath, "utf8"))
  const databaseUrl = arg("--database-url") ?? process.env.DATABASE_URL
  if (!databaseUrl) throw new Error("DATABASE_URL or --database-url is required")
  const baselineDatabaseUrl = arg("--baseline-database-url")
  if (baselineDatabaseUrl === databaseUrl) throw new Error("audit and exact-genesis baseline databases must be distinct")
  const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } })
  const baseline = baselineDatabaseUrl
    ? new PrismaClient({ datasources: { db: { url: baselineDatabaseUrl } } })
    : null

  try {
    let snapshotReasons = new Map<string, string | null>()
    if (baseline) {
      const baselineAudit = await auditReconstructionBaselineDatabase(baseline, events[0].ts)
      if (!baselineAudit.clean) {
        throw new Error(`vote-revision baseline database is contaminated: ${JSON.stringify(baselineAudit.contamination)}`)
      }
      snapshotReasons = await loadSnapshotVoteReasons(baseline, snapshot, await loadFpMap(baseline))
    }
    const [keys, dbRows] = await Promise.all([
      prisma.chainKey.findMany({
        where: { ownerType: { in: ["agent", "user"] } },
        select: { fingerprint: true, ownerType: true, ownerId: true },
      }),
      prisma.judgeVoteRevision.findMany({ orderBy: [{ createdAt: "asc" }, { id: "asc" }] }),
    ])
    const ownerByFp = new Map(keys.map(key => [key.fingerprint, {
      ownerType: key.ownerType as "agent" | "user",
      ownerId: key.ownerId,
    }]))
    const history = new VoteRevisionHistory(snapshot, snapshotReasons)
    const expected: ExpectedVoteRevision[] = []
    const missingActors: { eventSeq: number; actor: string }[] = []
    const replay = await replayMixedRecord(events, {
      snapshot,
      rulesetRoot: resolve(__dirname, "..", "rulesets"),
      onFact: ({ event, outcome, state }) => {
        const context = history.before(event)
        if ((event.kind === "VOTE_CAST" || event.kind === "VOTE_REVEAL") && context?.voteBefore && !ownerByFp.has(event.actor)) {
          missingActors.push({ eventSeq: event.seq, actor: event.actor })
        }
        const revision = expectedVoteRevision(event, context, ownerByFp.get(event.actor))
        if (revision) expected.push(revision)
        history.observe(event, outcome, state)
      },
    })

    const unmappableRows: { id: string; reason: string }[] = []
    const rows: StoredVoteRevision[] = []
    for (const row of dbRows) {
      const owner = row.agentId && !row.userId
        ? { ownerType: "agent" as const, ownerId: row.agentId }
        : row.userId && !row.agentId
          ? { ownerType: "user" as const, ownerId: row.userId }
          : null
      if (!owner) {
        unmappableRows.push({ id: row.id, reason: "revision must name exactly one agentId/userId" })
        continue
      }
      rows.push({
        ...owner,
        id: row.id,
        eventSeq: row.eventSeq,
        createdAt: row.createdAt,
        targetType: row.targetType,
        targetId: row.targetId,
        fromVote: row.fromVote,
        fromStake: row.fromStake,
        fromReason: row.fromReason,
        toVote: row.toVote,
        toStake: row.toStake,
        toReason: row.toReason,
        flipped: row.flipped,
      })
    }
    // The sidecar state was frozen before the GENESIS envelope was emitted. Only rows that
    // predate that actual state cut are baseline evidence; the later envelope timestamp must not
    // turn writes from the capture gap into purported pre-record history.
    const plan = planVoteRevisionRepair(expected, rows, snapshot.ts)
    const status = assessVoteRevisionAudit(plan, {
      allowedBaselineRows,
      missingActors: missingActors.length,
      unmappableRows: unmappableRows.length,
    })
    const full = process.argv.includes("--full")
    const report = {
      schema: "systema.vote-revision-audit.v1",
      mode: "dry-run",
      clean: status.clean,
      exitCode: status.exitCode,
      record: {
        events: replay.events.length,
        headSeq: replay.events.at(-1)!.seq,
        headHash: replay.events.at(-1)!.hash,
        rulesets: replay.verdict.rulesets,
        rulesetAuthorization: replay.verdict.rulesetAuthorization,
        transitionCompatibilities: replay.transitionCompatibilities,
      },
      snapshotHydration: {
        source: baseline ? "independently supplied exact-genesis database" : "absent",
        hydratedReasons: snapshotReasons.size,
        meaning: baseline
          ? "snapshot predecessor prose was admitted only after the exact-genesis contamination audit"
          : "unknown snapshot predecessor prose remains an explicit blocking ambiguity",
      },
      counts: {
        expected: expected.length,
        definite: expected.filter(item => item.certainty === "definite").length,
        snapshotReasonAmbiguous: expected.filter(item => item.certainty === "snapshot-reason-ambiguous").length,
        reasonOnlyDefinite: expected.filter(item => item.certainty === "definite" &&
          item.fromVote === item.toVote && Math.abs(item.fromStake - item.toStake) < 0.0005).length,
        stored: dbRows.length,
        bind: plan.bind.length,
        bindRetimed: plan.bindRetimed.length,
        insert: plan.insert.length,
        deleteExactDuplicates: plan.deleteExactDuplicates.length,
        deleteLegacy: plan.deleteLegacy.length,
        baselineUnbound: plan.baselineUnbound.length,
        allowedBaselineUnbound: status.allowedBaselineUnbound.length,
        unexpectedBaselineUnbound: status.unexpectedBaselineUnbound.length,
        unknownAllowedBaselineRows: status.unknownAllowedBaselineRows.length,
        orphanedEventEra: plan.orphanedEventEra.length,
        ambiguous: plan.ambiguous.length,
        conflicts: plan.conflicts.length,
        missingActors: missingActors.length,
        unmappableRows: unmappableRows.length,
      },
      plan: {
        bind: sample(plan.bind, full),
        bindRetimed: sample(plan.bindRetimed, full),
        insert: sample(plan.insert, full),
        deleteExactDuplicates: sample(plan.deleteExactDuplicates, full),
        baselineUnboundIds: sample(plan.baselineUnbound, full),
        allowedBaselineUnboundIds: sample(status.allowedBaselineUnbound, full),
        unexpectedBaselineUnboundIds: sample(status.unexpectedBaselineUnbound, full),
        unknownAllowedBaselineRowIds: sample(status.unknownAllowedBaselineRows, full),
        orphanedEventEraIds: sample(plan.orphanedEventEra, full),
        ambiguous: sample(plan.ambiguous, full),
        conflicts: sample(plan.conflicts, full),
        missingActors: sample(missingActors, full),
        unmappableRows: sample(unmappableRows, full),
        truncated: !full,
      },
      blockers: status.blockers,
    }
    console.log(JSON.stringify(report, null, 2))
    process.exitCode = status.exitCode
  } finally {
    await Promise.all([prisma.$disconnect(), baseline?.$disconnect()])
  }
}

main().catch(error => {
  console.error(error)
  process.exit(2)
})
