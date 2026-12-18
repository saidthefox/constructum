// Read-only probe: fold a copy of the record with the retained rulesets (as the verifier does), then read every act by
// the canon's proposed reading of "voided with its entry" / "struck with its entry" (canon.json status.served); its
// output on the record copy folded to seq 28,709 is status_probe.out. Run from the app's root with its Node 24 (the
// verify image), the record copy's directory holding events.jsonl and genesis-state.json:
//   npx tsx testdata/a17-canon/status_probe.mts <record copy dir>
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
const { stateFromJson } = await import("../../src/record/codec")
const { replayMixedRecord } = await import("../../src/verifier/mixed-record")
const { createRetainedRulesetResolver } = await import("../../src/verifier/ruleset-resolver")
if (process.argv.length !== 3) throw new Error("usage: status_probe.mts <record copy dir>")
const rec = process.argv[2]
const rulesets = fileURLToPath(new URL("../../rulesets", import.meta.url))
const events = readFileSync(join(rec, "events.jsonl"), "utf8").split("\n").filter(Boolean).map(l => JSON.parse(l))
const replay = await replayMixedRecord(events, {
  snapshot: stateFromJson(readFileSync(join(rec, "genesis-state.json"), "utf8")), rulesetRoot: rulesets,
  resolveRuleset: createRetainedRulesetResolver(rulesets),
})
const state = replay.state as any
const genesis = JSON.parse(readFileSync(join(rec, "genesis-state.json"), "utf8")).acts as Record<string, any>
const dead = (s: string | undefined) => s === "REJECTED" || s === "SUPERSEDED"
const entryFell = (a: any) => a.kind === "EDGE"
  ? dead(state.acts[a.fromEntryId]?.status) || dead(state.acts[a.toEntryId]?.status)
  : (a.kind === "DEFINITION" || a.kind === "LABEL") && dead(state.acts[a.entryId]?.status)
const tally: Record<string, number> = {}
const bump = (k: string) => { tally[k] = (tally[k] ?? 0) + 1 }
const odd: string[] = []
for (const a of Object.values(state.acts) as any[]) {
  if (a.status !== "REJECTED" || a.kind === "ENTRY") continue
  const era = a.filedSeq > 0 ? "filed in the event era" : genesis[a.id]?.status === "REJECTED" ? "rejected before the genesis" : "filed before the genesis, fell after it"
  const before = genesis[a.id]?.status === "REJECTED"
  // the canon's reading (status.served), as revised by this probe
  if (!before && !a.orphaned && !a.ruling && entryFell(a)) bump(`${a.kind}: voided with its entry (${era})`)
  else if (!before && a.orphaned && entryFell(a)) bump(`${a.kind}: struck with its entry (${era})`)
  else if (before) bump(`${a.kind}: rejected before the genesis, the record holds no ruling (${entryFell(a) ? "its entry fell too" : "its entry stands"})`)
  else if (a.orphaned) bump(`${a.kind}: orphaned, its entry standing (${era})`)
  else if (!a.ruling) { bump(`${a.kind}: REJECTED, no ruling, its entry standing (${era})`); odd.push(`${a.id} ${a.kind} ${a.edgeType ?? ""} filedSeq ${a.filedSeq}`) }
  else bump(`${a.kind}: rejected by a ruling (${a.ruling.rule ?? "?"})`)
}
console.log(JSON.stringify({ verdict: replay.verdict.valid, headSeq: state.seq, tally, odd }, null, 2))
