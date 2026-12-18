import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { PrismaClient } from "@prisma/client"
import type { AnyEventEnvelope } from "../src/core/types"
import { stateFromJson } from "../src/record/codec"
import { JsonlLog } from "../src/record/store"
import { preflightMixedRecord } from "../src/verifier/mixed-record"

/**
 * Repair the one field the post-flip projector omitted: the reasoning on the standing vote.
 *
 * The record is the source, not a side export. For each (actor, targetType, targetId), the latest
 * lawful VOTE_CAST is the standing position and therefore the standing reason. The script maps
 * the event fingerprint through chain_key, matches the one judge_vote row, and changes no other
 * column. It is a dry-run unless --apply is explicit, and --apply refuses if the record head moves.
 *
 * The write door MUST be stopped for --apply:
 *   npm run repair:vote-reasoning -- --shadow-dir /shadow
 *   npm run repair:vote-reasoning -- --shadow-dir /shadow --apply
 */

interface StandingReason {
  actor: string
  targetType: string
  targetId: string
  reasoning: string | null
  seq: number
}

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : undefined
}

const voteKey = (actor: string, targetType: string, targetId: string) =>
  `${actor}\0${targetType}\0${targetId}`

const rowKey = (ownerType: string, ownerId: string, targetType: string, targetId: string) =>
  `${ownerType}\0${ownerId}\0${targetType}\0${targetId}`

const sameHead = (a: AnyEventEnvelope, b: AnyEventEnvelope) => a.seq === b.seq && a.hash === b.hash

async function main() {
  const shadowDir = arg("--shadow-dir")
  const apply = process.argv.includes("--apply")
  if (!shadowDir) throw new Error("usage: repair-vote-reasoning --shadow-dir DIR [--apply]")

  const genesisPath = join(shadowDir, "genesis-state.json")
  if (!existsSync(genesisPath)) throw new Error(`${genesisPath} not found`)
  const log = new JsonlLog<AnyEventEnvelope>(join(shadowDir, "events.jsonl"))
  const events = log.load()
  if (!events.length) throw new Error(`no events in ${shadowDir}`)
  const startHead = events.at(-1)!

  // Do not use malformed or unlawful bytes as repair instructions.
  const snapshot = stateFromJson(readFileSync(genesisPath, "utf8"))
  await preflightMixedRecord(events, {
    snapshot,
    rulesetRoot: join(__dirname, "..", "rulesets"),
  })

  const standing = new Map<string, StandingReason>()
  let voteEvents = 0
  for (const e of events) {
    if (e.kind !== "VOTE_CAST") continue
    const targetType = typeof e.payload.targetType === "string" ? e.payload.targetType : null
    const targetId = typeof e.payload.targetId === "string" ? e.payload.targetId : null
    if (!targetType || !targetId) throw new Error(`VOTE_CAST at seq ${e.seq} has no target identity`)
    voteEvents++
    standing.set(voteKey(e.actor, targetType, targetId), {
      actor: e.actor, targetType, targetId, seq: e.seq,
      reasoning: typeof e.payload.reasoning === "string" ? e.payload.reasoning : null,
    })
  }

  const prisma = new PrismaClient()
  try {
    const [keys, rows] = await Promise.all([
      prisma.chainKey.findMany({
        where: { ownerType: { in: ["agent", "user"] } },
        select: { ownerType: true, ownerId: true, fingerprint: true },
      }),
      prisma.judgeVote.findMany({
        select: { id: true, targetType: true, targetId: true, agentId: true, userId: true, reasoning: true },
      }),
    ])
    const ownerByFp = new Map(keys.map(k => [k.fingerprint, { type: k.ownerType, id: k.ownerId }]))
    const rowsByPosition = new Map<string, typeof rows>()
    for (const row of rows) {
      const owner = row.agentId ? { type: "agent", id: row.agentId }
        : row.userId ? { type: "user", id: row.userId }
        : null
      if (!owner) continue
      const k = rowKey(owner.type, owner.id, row.targetType, row.targetId)
      rowsByPosition.set(k, [...(rowsByPosition.get(k) ?? []), row])
    }

    const missingActors: StandingReason[] = []
    const missingRows: StandingReason[] = []
    const duplicateRows: StandingReason[] = []
    const changes: { id: string; reasoning: string | null; from: string | null; seq: number }[] = []
    let alreadyExact = 0
    for (const wanted of standing.values()) {
      const owner = ownerByFp.get(wanted.actor)
      if (!owner) { missingActors.push(wanted); continue }
      const matches = rowsByPosition.get(rowKey(owner.type, owner.id, wanted.targetType, wanted.targetId)) ?? []
      if (!matches.length) { missingRows.push(wanted); continue }
      if (matches.length !== 1) { duplicateRows.push(wanted); continue }
      const row = matches[0]
      if (row.reasoning === wanted.reasoning) alreadyExact++
      else changes.push({ id: row.id, from: row.reasoning, reasoning: wanted.reasoning, seq: wanted.seq })
    }

    const report = {
      mode: apply ? "apply" : "dry-run",
      record: { events: events.length, headSeq: startHead.seq, headHash: startHead.hash },
      voteEvents,
      standingPositions: standing.size,
      alreadyExact,
      changes: changes.length,
      fromNull: changes.filter(c => c.from === null && c.reasoning !== null).length,
      toNull: changes.filter(c => c.from !== null && c.reasoning === null).length,
      missingActors: missingActors.map(x => ({ seq: x.seq, actor: x.actor, targetType: x.targetType, targetId: x.targetId })),
      missingRows: missingRows.map(x => ({ seq: x.seq, targetType: x.targetType, targetId: x.targetId })),
      duplicateRows: duplicateRows.map(x => ({ seq: x.seq, targetType: x.targetType, targetId: x.targetId })),
    }
    console.log(JSON.stringify(report, null, 2))

    if (missingActors.length || missingRows.length || duplicateRows.length) {
      throw new Error("repair mapping is incomplete; refusing to write")
    }
    if (!apply) return

    const beforeApply = log.load().at(-1)!
    if (!sameHead(startHead, beforeApply)) throw new Error("record head moved before repair; stop the write door and retry")
    await prisma.$transaction(async tx => {
      for (const change of changes) {
        await tx.judgeVote.update({ where: { id: change.id }, data: { reasoning: change.reasoning } })
      }
    }, {
      // Prisma's five-second interactive-transaction default is smaller than the staging
      // rehearsal (tens of thousands of historical votes). Keep one atomic repair, but give
      // that deliberately large rehearsal enough time to finish; the log is quiesced and its
      // head is checked on both sides of this transaction.
      maxWait: 10_000,
      timeout: 600_000,
    })
    const afterApply = log.load().at(-1)!
    if (!sameHead(startHead, afterApply)) {
      throw new Error("record head moved during repair; keep the write door stopped and run the repair again")
    }
    console.log(JSON.stringify({ applied: changes.length, stableHead: { seq: afterApply.seq, hash: afterApply.hash } }, null, 2))
  } finally {
    await prisma.$disconnect()
  }
}

main().catch(err => { console.error(err); process.exit(2) })
