import { readFileSync } from "node:fs"
import { join } from "node:path"
import { PrismaClient } from "@prisma/client"
import type { AnyEventEnvelope } from "../src/core/types"
import { JsonlLog } from "../src/record/store"
import { stateFromJson } from "../src/record/codec"
import { bootstrapProjectionCursor, projectionPosition } from "../src/projector/cursor"
import { replayMixedRecord } from "../src/verifier/mixed-record"

function value(flag: string): string | undefined {
  const i = process.argv.indexOf(flag)
  return i < 0 ? undefined : process.argv[i + 1]
}

function usage(): never {
  throw new Error(
    "usage: tsx tools/projection-cursor.ts status | " +
    "bootstrap --shadow-dir DIR --seq N --hash HASH --acknowledge-parity",
  )
}

async function main() {
  const command = process.argv[2]
  const prisma = new PrismaClient()
  try {
    if (command === "status") {
      console.log(JSON.stringify(await projectionPosition(prisma), null, 2))
      return
    }
    if (command !== "bootstrap") usage()
    if (!process.argv.includes("--acknowledge-parity")) {
      throw new Error("bootstrap requires --acknowledge-parity after an independent replay/diff at this stopped cut")
    }
    const shadowDir = value("--shadow-dir") ?? "/shadow"
    const seqText = value("--seq")
    const hash = value("--hash")
    const seq = seqText === undefined ? NaN : Number(seqText)
    if (!Number.isInteger(seq) || seq < 0 || !hash) usage()
    if (await projectionPosition(prisma)) throw new Error("projection cursor already exists; bootstrap is one-time only")

    const events = new JsonlLog<AnyEventEnvelope>(join(shadowDir, "events.jsonl")).load()
    if (!events.length) throw new Error("record is empty")
    const head = events[events.length - 1]
    if (head.seq !== seq || head.hash !== hash) {
      throw new Error(`stopped cut mismatch: requested ${seq}/${hash}, record head is ${head.seq}/${head.hash}`)
    }
    const snapshot = typeof events[0].payload.stateHash === "string"
      ? stateFromJson(readFileSync(join(shadowDir, "genesis-state.json"), "utf8"))
      : undefined
    const proved = (await replayMixedRecord(events, {
      snapshot,
      rulesetRoot: join(__dirname, "..", "rulesets"),
    })).state
    if (proved.seq !== head.seq) throw new Error(`fold stopped at ${proved.seq}, expected ${head.seq}`)

    const cursor = await bootstrapProjectionCursor(prisma, head)
    console.log(JSON.stringify({ bootstrapped: true, cursor }, null, 2))
  } finally {
    await prisma.$disconnect()
  }
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
