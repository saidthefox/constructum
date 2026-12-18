import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from "node:fs"
import { isAbsolute, join } from "node:path"
import { PrismaClient } from "@prisma/client"
import { catchUpProjection, projectionPosition } from "../src/projector/cursor"
import { JsonlLog } from "../src/record/store"

const usage = "usage: catch-up-restored-projection.ts --environment production|staging --record-dir <absolute-dir> --from-seq <n> --from-hash <sha256> --to-seq <n> --to-hash <sha256>"
const HASH = /^[0-9a-f]{64}$/

type Arguments = {
  environment: "production" | "staging"
  recordDir: string
  fromSeq: number
  fromHash: string
  toSeq: number
  toHash: string
}

function argumentsOf(argv: string[]): Arguments {
  type Flag = "--environment" | "--record-dir" | "--from-seq" | "--from-hash" | "--to-seq" | "--to-hash"
  const names = new Map([
    ["--environment", "environment"],
    ["--record-dir", "recordDir"],
    ["--from-seq", "fromSeq"],
    ["--from-hash", "fromHash"],
    ["--to-seq", "toSeq"],
    ["--to-hash", "toHash"],
  ] as const)
  const values = new Map<string, string>()
  if (argv.length !== names.size * 2) throw new Error(usage)
  for (let index = 0; index < argv.length; index += 2) {
    const name = names.get(argv[index] as Flag)
    const value = argv[index + 1]
    if (!name || !value || value.startsWith("--") || values.has(name)) throw new Error(usage)
    values.set(name, value)
  }
  const environment = values.get("environment")
  const fromSeq = values.get("fromSeq")
  const toSeq = values.get("toSeq")
  const fromHash = values.get("fromHash")
  const toHash = values.get("toHash")
  const recordDir = values.get("recordDir")
  if ((environment !== "production" && environment !== "staging") ||
      !fromSeq || !/^(?:0|[1-9][0-9]*)$/.test(fromSeq) ||
      !toSeq || !/^(?:0|[1-9][0-9]*)$/.test(toSeq) ||
      !fromHash || !HASH.test(fromHash) || !toHash || !HASH.test(toHash) || !recordDir) {
    throw new Error(usage)
  }
  const parsedFrom = Number(fromSeq)
  const parsedTo = Number(toSeq)
  if (!Number.isSafeInteger(parsedFrom) || !Number.isSafeInteger(parsedTo) || parsedTo < parsedFrom) {
    throw new Error(usage)
  }
  return { environment, recordDir, fromSeq: parsedFrom, fromHash, toSeq: parsedTo, toHash }
}

function safeDirectory(path: string): string {
  if (!isAbsolute(path) || !existsSync(path) || lstatSync(path).isSymbolicLink() || !statSync(path).isDirectory()) {
    throw new Error("record directory must be an existing absolute non-symlink directory")
  }
  const resolved = realpathSync(path)
  if (resolved !== path) throw new Error("record directory must use its canonical path")
  for (const name of ["events.jsonl", "genesis-state.json"]) {
    const child = join(resolved, name)
    if (name === "genesis-state.json" && !existsSync(child)) continue
    if (!existsSync(child) || lstatSync(child).isSymbolicLink() || !statSync(child).isFile()) {
      throw new Error(`record ${name} must be a regular non-symlink file`)
    }
  }
  return resolved
}

function databaseUrl(): string {
  const raw = process.env.DATABASE_URL
  if (!raw) throw new Error("DATABASE_URL is required")
  const url = new URL(raw)
  const parameters = [...url.searchParams.entries()].sort(([left], [right]) => left.localeCompare(right))
  if (url.protocol !== "postgresql:" || url.hostname !== "127.0.0.1" || url.port !== "5432" ||
      decodeURIComponent(url.username) !== "systema" || decodeURIComponent(url.pathname) !== "/drill" ||
      !url.password || JSON.stringify(parameters) !== JSON.stringify([
        ["connection_limit", "1"], ["schema", "public"],
      ])) {
    throw new Error("DATABASE_URL must name only the isolated loopback drill database")
  }
  return raw
}

async function main(): Promise<void> {
  const args = argumentsOf(process.argv.slice(2))
  const recordDir = safeDirectory(args.recordDir)
  const releaseId = process.env.SYSTEMA_RELEASE_ID
  if (!releaseId || !HASH.test(releaseId) || readFileSync("/app/.release-id", "utf8") !== `${releaseId}\n`) {
    throw new Error("catch-up image does not bind its selected immutable release id")
  }
  const events = new JsonlLog(join(recordDir, "events.jsonl")).load()
  const head = events.at(-1)
  if (!head || head.seq !== args.toSeq || head.hash !== args.toHash ||
      events[args.fromSeq]?.hash !== args.fromHash) {
    throw new Error("restored record does not match the exact recovery cursor and head")
  }
  const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl() } } })
  try {
    const before = await projectionPosition(prisma)
    if (!before || before.seq !== args.fromSeq || before.eventHash !== args.fromHash) {
      throw new Error("restored database cursor changed before catch-up")
    }
    const result = await catchUpProjection(events, recordDir, prisma)
    const after = await projectionPosition(prisma)
    if (!after || after.seq !== args.toSeq || after.eventHash !== args.toHash ||
        result.fromSeq !== args.fromSeq || result.toSeq !== args.toSeq ||
        result.applied !== args.toSeq - args.fromSeq) {
      throw new Error("sealed projector did not catch the restored database up to the exact recovery head")
    }
    process.stdout.write(`${JSON.stringify({
      schema: "systema.restored-projection-catchup.v1",
      releaseId,
      environment: args.environment,
      from: { seq: args.fromSeq, eventHash: args.fromHash },
      to: { seq: args.toSeq, eventHash: args.toHash },
      applied: result.applied,
    })}\n`)
  } finally {
    await prisma.$disconnect()
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
