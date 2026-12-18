/**
 * Is a candidate ruleset, with its new dials absent, a drop-in replacement for the ruleset(s) it
 * follows? The gate every reducer change passes before it is selected (CLAUDE.md: "Any change under
 * src/core/ is a new ruleset").
 *
 *   tsx tools/candidate-fold-equivalence.ts <record dir> <candidate hash> <replaced hash>[,<replaced hash>...]
 *
 * History can only be folded by the rules that made it: older rulebooks decided and evolved
 * differently, which is why every protocol-v2 event names its ruleset (a later ruleset replayed over
 * the whole record diverges long before today). So the claim is exact and local. Two replays of the
 * same record, both through `replayMixedRecord` and so both under the full constitutional preflight:
 *
 *   OFFICIAL   every event decided and evolved by the ruleset it names
 *   CANDIDATE  the same, except every event naming a REPLACED ruleset is re-decided by the
 *              candidate (it must produce exactly the recorded facts) and evolved by the candidate
 *
 * Equivalent = both verify, every event's outcome (notes and effects trace) is identical, and the
 * head state hash is the same. Exit 0 = equivalent; exit 1 = the first differences are listed.
 */
import { readFileSync } from "node:fs"
import { createHash } from "node:crypto"
import { join } from "node:path"
import type { AnyEventEnvelope, Outcome } from "../src/core/types"
import type { RulesetResolverV2 } from "../src/core/verify"
import { stateHashOf } from "../src/core/canonical"
import { stateFromJson } from "../src/record/codec"
import { replayMixedRecord } from "../src/verifier/mixed-record"
import { createRetainedRulesetResolver } from "../src/verifier/ruleset-resolver"

const HASH = /^[0-9a-f]{64}$/

async function main() {
  const [dir, candidate, replacedList] = process.argv.slice(2)
  const replaced = new Set((replacedList ?? "").split(",").filter(Boolean))
  if (!dir || !HASH.test(candidate ?? "") || !replaced.size || [...replaced].some(h => !HASH.test(h))) {
    console.error("usage: tsx tools/candidate-fold-equivalence.ts <record dir> <candidate hash> <replaced hash>[,<replaced hash>...]")
    process.exit(2)
  }
  const root = join(process.cwd(), "rulesets")
  const events = readFileSync(join(dir, "events.jsonl"), "utf8").split("\n").filter(Boolean)
    .map(line => JSON.parse(line) as AnyEventEnvelope)
  const snapshotText = readFileSync(join(dir, "genesis-state.json"), "utf8")
  const retained = createRetainedRulesetResolver(root)
  const digest = (outcome: Outcome) => createHash("sha256")
    .update(JSON.stringify(outcome, (_, v) => (typeof v === "bigint" ? `${v}n` : v))).digest("hex")
  const covered = events.filter(e => "protocol" in e && e.protocol === 2 && replaced.has(e.cause.rulesetHash))
  if (!covered.length) { console.error("no recorded event names a replaced ruleset"); process.exit(2) }

  const run = async (label: string, resolveRuleset: RulesetResolverV2) => {
    const started = Date.now()
    const outcomes: string[] = []
    const replay = await replayMixedRecord(events, {
      snapshot: stateFromJson(snapshotText), rulesetRoot: root, resolveRuleset,
      onFact: ({ outcome }) => { outcomes.push(digest(outcome)) },
    })
    const head = stateHashOf(replay.state)
    console.log(`${label}: ${replay.verdict.valid ? "VERIFIED" : `INVALID (${replay.verdict.reason})`}, head seq ${replay.state.seq}, state hash ${head}, ${Math.round((Date.now() - started) / 1000)} s`)
    return { replay, head, outcomes }
  }

  console.log(`record: ${events.length} events; ${covered.length} name a replaced ruleset (seq ${covered[0].seq}–${covered[covered.length - 1].seq})`)
  const official = await run("official ", retained)
  const swapped = await run(`candidate (${candidate.slice(0, 12)}… for ${[...replaced].map(h => `${h.slice(0, 12)}…`).join(", ")})`,
    async hash => (replaced.has(hash) ? retained(candidate) : retained(hash)))

  const differences = swapped.outcomes.flatMap((d, i) => (d === official.outcomes[i] ? [] : [events[i + 1]?.seq]))
  console.log(`events whose outcome differs: ${differences.length}${differences.length ? ` (first: ${differences.slice(0, 20).join(", ")})` : ""}`)
  const ok = official.replay.verdict.valid && swapped.replay.verdict.valid && official.head === swapped.head &&
    !differences.length && swapped.outcomes.length === official.outcomes.length
  console.log(ok
    ? `EQUIVALENT: ruleset ${candidate} re-decides and folds all ${covered.length} events of the replaced ruleset(s) exactly as recorded`
    : "NOT EQUIVALENT")
  process.exit(ok ? 0 : 1)
}

main().catch(error => { console.error(error); process.exit(1) })
