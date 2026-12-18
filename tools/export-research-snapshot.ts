import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import type { AnyEventEnvelope } from "../src/core/types"
import { stateFromJson } from "../src/record/codec"
import { replayMixedRecord } from "../src/verifier/mixed-record"
import { buildResearchSnapshot, researchSnapshotHash, serializeResearchSnapshot, validateResearchSnapshot } from "../src/research/snapshot"

function usage(): never {
  console.error("usage: export-research-snapshot.ts <log-dir> <out-file> --realm <name>")
  process.exit(2)
}

async function main() {
  const args = process.argv.slice(2)
  const realmAt = args.indexOf("--realm")
  const realm = realmAt >= 0 ? args[realmAt + 1] : null
  const positional = args.filter((arg, index) => !arg.startsWith("--") && index !== realmAt + 1)
  if (args.includes("--defer-verification")) {
    throw new Error("--defer-verification was retired: exported state must be derived by retained-law replay")
  }
  const [logDir, outFile] = positional
  if (!logDir || !outFile || !realm) usage()

  const eventPath = join(logDir, "events.jsonl")
  if (!existsSync(eventPath)) throw new Error(`record not found: ${eventPath}`)
  const events = readFileSync(eventPath, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line) as AnyEventEnvelope)
  const sidecarPath = join(logDir, "genesis-state.json")
  const freshSnapshot = () => existsSync(sidecarPath) ? stateFromJson(readFileSync(sidecarPath, "utf8")) : undefined
  const rulesetRoot = resolve(dirname(__dirname), "rulesets")
  const replay = await replayMixedRecord(events, { snapshot: freshSnapshot(), rulesetRoot })
  const { state } = replay
  const rulesets = replay.verdict.rulesets
  const snapshot = buildResearchSnapshot(events, state, { realm, rulesets })
  const errors = validateResearchSnapshot(snapshot)
  if (errors.length) throw new Error(`research snapshot invalid: ${errors.join("; ")}`)
  writeFileSync(outFile, serializeResearchSnapshot(snapshot))
  console.log(JSON.stringify({
    schema: snapshot.schema, realm, head: snapshot.source.record.head.seq, acts: snapshot.counts.acts,
    contests: snapshot.counts.contests, cohorts: snapshot.cohorts.length, sha256: researchSnapshotHash(snapshot),
    verification: "VERIFIED_RETAINED_TRANSITIONS",
    rulesetAuthorization: replay.verdict.rulesetAuthorization,
    transitionCompatibilities: replay.transitionCompatibilities,
    outFile,
  }, null, 2))
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
