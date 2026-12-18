#!/usr/bin/env tsx
/** Rebuild every current coin lot and prove the assay equals actor balances after every event. */
import { readFile, readdir } from "node:fs/promises"
import { join, resolve } from "node:path"
import { stateFromJson } from "../src/record/codec"
import { rebuildCoinAssayWithProof, writeCoinAssayCheckpoint } from "../src/projector/coin-assay"
import type { AnyEventEnvelope } from "../src/core/types"

interface Args {
  manifest: string
  snapshot?: string
  events?: string
  publishedDir?: string
  checkpointOutput?: string
  maxSeq?: number
}

function argsOf(argv: string[]): Args {
  const out: Args = {
    manifest: "records/systema-bedrock-provenance-v1.json",
  }
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i]
    const value = argv[++i]
    if (!value) throw new Error(`${key} requires a value`)
    if (key === "--manifest") out.manifest = value
    else if (key === "--snapshot") out.snapshot = value
    else if (key === "--events") { out.events = value; delete out.publishedDir }
    else if (key === "--published-dir") { out.publishedDir = value; delete out.events }
    else if (key === "--checkpoint-output") out.checkpointOutput = value
    else if (key === "--max-seq") {
      if (!/^(?:0|[1-9][0-9]*)$/.test(value)) throw new Error("--max-seq must be a canonical non-negative integer")
      const parsed = Number(value)
      if (!Number.isSafeInteger(parsed)) throw new Error("--max-seq exceeds the safe integer range")
      out.maxSeq = parsed
    }
    else throw new Error(`unknown argument ${key}`)
  }
  if (!out.snapshot || (!out.events && !out.publishedDir)) {
    throw new Error("usage: verify-coin-provenance --snapshot <genesis-state.json> (--events <events.jsonl> | --published-dir <record-dir>)")
  }
  return out
}

const parseLines = (text: string): AnyEventEnvelope[] => text.trim().split("\n").filter(Boolean).map(line => JSON.parse(line) as AnyEventEnvelope)

async function readEvents(args: Args): Promise<AnyEventEnvelope[]> {
  if (args.events) return parseLines(await readFile(args.events, "utf8"))
  const dir = args.publishedDir!
  const names = (await readdir(dir)).filter(name => /^seg-\d+-\d+\.jsonl$/.test(name)).sort()
  if (!names.length) throw new Error(`${dir}: no event segments`)
  const events: AnyEventEnvelope[] = []
  for (const name of names) events.push(...parseLines(await readFile(join(dir, name), "utf8")))
  const tail = join(dir, "tail.jsonl")
  try { events.push(...parseLines(await readFile(tail, "utf8"))) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
  }
  const bySeq = new Map(events.map(event => [event.seq, event]))
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq)
}

async function main() {
  const args = argsOf(process.argv.slice(2))
  const completeEvents = await readEvents(args)
  if (args.maxSeq !== undefined && completeEvents.length <= args.maxSeq) {
    throw new Error(`record ends before requested --max-seq ${args.maxSeq}`)
  }
  const events = args.maxSeq === undefined ? completeEvents : completeEvents.slice(0, args.maxSeq + 1)
  if (!events.length || events[0].seq !== 0 || events[0].kind !== "GENESIS") throw new Error("event record has no genesis")
  const snapshot = stateFromJson(await readFile(args.snapshot!, "utf8"))
  const priorManifest = process.env.BEDROCK_MANIFEST_PATH
  process.env.BEDROCK_MANIFEST_PATH = resolve(args.manifest)
  let rebuilt: Awaited<ReturnType<typeof rebuildCoinAssayWithProof>>
  try {
    rebuilt = await rebuildCoinAssayWithProof(events, snapshot, join(__dirname, "..", "rulesets"))
  } finally {
    if (priorManifest === undefined) delete process.env.BEDROCK_MANIFEST_PATH
    else process.env.BEDROCK_MANIFEST_PATH = priorManifest
  }
  if (!rebuilt) throw new Error("manifest commits to a different event genesis")
  const { assay, replay, bedrockCommitment, coinEffectCompatibilities } = rebuilt
  const lotCount = Object.values(assay.stacks).reduce((sum, stack) => sum + stack.length, 0)
  const balanceBase = Object.values(assay.stacks).flat().reduce((sum, lot) => sum + lot.remainingBase, 0n)
  if (args.checkpointOutput) writeCoinAssayCheckpoint(args.checkpointOutput, assay, events.at(-1)!)
  console.log(JSON.stringify({
    valid: true,
    commandAuthProfile: replay.verdict.commandAuthProfile,
    retainedRulesets: replay.verdict.rulesets,
    rulesetAuthorization: replay.verdict.rulesetAuthorization,
    transitionCompatibilities: replay.transitionCompatibilities,
    bedrockCommitment,
    coinEffectCompatibilities,
    throughSeq: assay.throughSeq,
    bedrockManifestHash: assay.bedrockManifestHash,
    survivingLots: lotCount,
    actorBalanceBase: balanceBase.toString(),
    smelts: Object.keys(assay.smelts).length,
    ...(args.checkpointOutput ? { checkpointOutput: args.checkpointOutput } : {}),
  }, null, 2))
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
