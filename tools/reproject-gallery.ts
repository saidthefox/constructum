import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from "node:fs"
import { join, resolve } from "node:path"
import { Prisma, PrismaClient } from "@prisma/client"
import type { AnyEventEnvelope } from "../src/core/types"
import {
  galleryReprojectionPlanDigest,
  planGalleryReprojection,
  type StoredGalleryProjectionRow,
} from "../src/projector/gallery-reprojection"
import { stateFromJson } from "../src/record/codec"
import { replayMixedRecord } from "../src/verifier/mixed-record"

type Options = {
  databaseUrlFile: string
  expectedDatabase: string
  shadowDir: string
  rulesetRoot: string
  maxSeq: number
  apply: boolean
}

const valueFlags = new Set(["--database-url-file", "--expect-database-name", "--shadow-dir", "--ruleset-root", "--max-seq"])
const booleanFlags = new Set(["--apply", "--acknowledge-stopped-writes"])

function parseOptions(argv: string[]): Options {
  const values = new Map<string, string>()
  const booleans = new Set<string>()
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]
    if (valueFlags.has(token)) {
      if (values.has(token)) throw new Error(`duplicate ${token}`)
      const value = argv[++i]
      if (!value || value.startsWith("--")) throw new Error(`${token} requires a value`)
      values.set(token, value)
    } else if (booleanFlags.has(token)) {
      if (booleans.has(token)) throw new Error(`duplicate ${token}`)
      booleans.add(token)
    } else throw new Error(`unknown argument ${token}`)
  }
  const required = (name: string): string => {
    const value = values.get(name)
    if (!value) throw new Error(`${name} is required`)
    return value
  }
  const seqText = required("--max-seq")
  if (!/^(?:0|[1-9][0-9]*)$/.test(seqText) || !Number.isSafeInteger(Number(seqText))) {
    throw new Error("--max-seq must be a canonical non-negative safe integer")
  }
  const apply = booleans.has("--apply")
  if (apply && !booleans.has("--acknowledge-stopped-writes")) {
    throw new Error("--apply requires --acknowledge-stopped-writes")
  }
  const expectedDatabase = required("--expect-database-name")
  if (!/^[A-Za-z_][A-Za-z0-9_-]{0,62}$/.test(expectedDatabase)) {
    throw new Error("--expect-database-name is invalid")
  }
  return {
    databaseUrlFile: required("--database-url-file"),
    expectedDatabase,
    shadowDir: required("--shadow-dir"),
    rulesetRoot: values.get("--ruleset-root") ?? resolve(__dirname, "..", "rulesets"),
    maxSeq: Number(seqText),
    apply,
  }
}

function readPrivateDatabaseUrl(path: string): string {
  const named = lstatSync(path)
  if (!named.isFile() || named.isSymbolicLink()) throw new Error("database URL must be a private regular file, not a symlink")
  const descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const opened = fstatSync(descriptor)
    if (!opened.isFile() || named.dev !== opened.dev || named.ino !== opened.ino) {
      throw new Error("database URL file changed while it was opened")
    }
    if ((opened.mode & 0o077) !== 0) throw new Error("database URL file must have mode 0400 or 0600")
    const value = readFileSync(descriptor, "utf8").trim()
    if (!value || /[\r\n]/.test(value)) throw new Error("database URL file is empty or ambiguous")
    return value
  } finally {
    closeSync(descriptor)
  }
}

function readPinnedRegularFile(path: string, label: string): string {
  const named = lstatSync(path)
  if (!named.isFile() || named.isSymbolicLink()) throw new Error(`${label} must be a regular non-symlink file`)
  const descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const opened = fstatSync(descriptor)
    if (!opened.isFile() || named.dev !== opened.dev || named.ino !== opened.ino) {
      throw new Error(`${label} changed while it was opened`)
    }
    const value = readFileSync(descriptor, "utf8")
    const after = fstatSync(descriptor)
    if (opened.dev !== after.dev || opened.ino !== after.ino || opened.size !== after.size ||
        opened.mtimeMs !== after.mtimeMs || opened.ctimeMs !== after.ctimeMs) {
      throw new Error(`${label} changed while it was read`)
    }
    return value
  } finally {
    closeSync(descriptor)
  }
}

function loadRecord(path: string): AnyEventEnvelope[] {
  const raw = readPinnedRegularFile(path, "canonical event record")
  if (!raw || !raw.endsWith("\n")) throw new Error("canonical event record is empty or has a torn tail")
  return raw.slice(0, -1).split("\n").map((line, index) => {
    try {
      return JSON.parse(line) as AnyEventEnvelope
    } catch {
      throw new Error(`canonical event record line ${index + 1} is invalid JSON`)
    }
  })
}

function sameHead(a: AnyEventEnvelope, b: AnyEventEnvelope): boolean {
  return a.seq === b.seq && a.hash === b.hash && a.ts === b.ts
}

async function main(): Promise<void> {
  const options = parseOptions(process.argv.slice(2))
  const databaseUrl = readPrivateDatabaseUrl(options.databaseUrlFile)
  const namedShadow = lstatSync(options.shadowDir)
  if (!namedShadow.isDirectory() || namedShadow.isSymbolicLink()) {
    throw new Error("--shadow-dir must be an existing non-symlink directory")
  }
  const shadowRoot = realpathSync(options.shadowDir)
  const eventsPath = join(shadowRoot, "events.jsonl")
  const sidecarPath = join(shadowRoot, "genesis-state.json")
  const events = loadRecord(eventsPath)
  const head = events.at(-1)
  if (!head || head.seq !== options.maxSeq || events.length !== options.maxSeq + 1) {
    throw new Error("--max-seq must name the complete stopped record head")
  }
  const snapshot = stateFromJson(readPinnedRegularFile(sidecarPath, "canonical genesis sidecar"))
  const replay = await replayMixedRecord(events, {
    snapshot, rulesetRoot: options.rulesetRoot, maxSeq: options.maxSeq,
  })
  const beforeDatabase = loadRecord(eventsPath).at(-1)
  if (!beforeDatabase || !sameHead(head, beforeDatabase)) {
    throw new Error("record head moved before Gallery reprojection; stop writes and retry")
  }

  const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } }, log: ["error"] })
  try {
    const result = await prisma.$transaction(async tx => {
      if (options.apply) {
        await tx.$executeRawUnsafe('LOCK TABLE public."projection_cursor" IN SHARE ROW EXCLUSIVE MODE')
        await tx.$executeRawUnsafe('LOCK TABLE public."gallery_vote" IN SHARE ROW EXCLUSIVE MODE')
      } else {
        await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY")
      }
      await tx.$executeRawUnsafe("SET LOCAL search_path = pg_catalog")
      const [database, cursors, rows] = await Promise.all([
        tx.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`,
        tx.$queryRaw<Array<{ seq: number; eventHash: string }>>`
          SELECT "seq", "event_hash" AS "eventHash"
            FROM public."projection_cursor"
           WHERE "name" = 'canonical'
        `,
        tx.galleryVote.findMany({
          select: {
            id: true, targetType: true, targetId: true, verdict: true, reasoning: true,
            identity: true, identityHash: true, createdAt: true, updatedAt: true,
          },
        }),
      ])
      if (database.length !== 1 || database[0].name !== options.expectedDatabase) {
        throw new Error(`connected database does not match --expect-database-name`)
      }
      if (cursors.length !== 1 || cursors[0].seq !== head.seq || cursors[0].eventHash !== head.hash) {
        throw new Error("projection cursor does not match the stopped canonical record head")
      }
      const plan = planGalleryReprojection(
        events, rows as StoredGalleryProjectionRow[], events[0].hash, replay.state,
      )
      if (plan.issues.length) throw new Error(`Gallery reprojection has ${plan.issues.length} unresolved mapping issue(s)`)
      if (options.apply) {
        for (const update of plan.updates) {
          const changed = await tx.galleryVote.updateMany({
            where: { id: update.id },
            data: {
              identityHash: update.identityHash,
              targetType: update.targetType,
              verdict: update.verdict,
              reasoning: update.reasoning,
              createdAt: update.createdAt,
              updatedAt: update.updatedAt,
            },
          })
          if (changed.count !== 1) throw new Error(`Gallery row ${update.id} changed during reprojection`)
        }
      }
      // Keep the database locks (and therefore the ability to roll back) while confirming the
      // filesystem record still names the stopped cut. The post-commit check below catches a later
      // operator violation too, but this check prevents publishing a repair when movement was
      // already observable before commit.
      const beforeCommit = loadRecord(eventsPath).at(-1)
      if (!beforeCommit || !sameHead(head, beforeCommit)) {
        throw new Error("record head moved before Gallery reprojection commit; keep writes stopped and retry")
      }
      return plan
    }, {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      maxWait: 10_000,
      timeout: 600_000,
    })

    const afterDatabase = loadRecord(eventsPath).at(-1)
    if (!afterDatabase || !sameHead(head, afterDatabase)) {
      throw new Error("record head moved during Gallery reprojection; keep writes stopped and audit the cut")
    }
    console.log(JSON.stringify({
      schema: "systema.gallery-reprojection.v1",
      mode: options.apply ? "applied" : "dry-run",
      database: options.expectedDatabase,
      record: { seq: head.seq, hash: head.hash, events: events.length },
      galleryEvents: result.galleryEvents,
      canonicalPositions: result.canonicalPositions,
      retainedBaselineRows: result.retainedBaselineRows,
      alreadyExact: result.alreadyExact,
      changes: result.updates.map(update => ({
        rowId: update.id, latestSeq: update.latestSeq, fields: update.changedFields,
      })),
      planDigest: galleryReprojectionPlanDigest(result),
    }, null, 2))
  } finally {
    await prisma.$disconnect()
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(2)
  })
}
