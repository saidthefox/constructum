import { readFileSync, readdirSync } from "node:fs"
import { createHash } from "node:crypto"
import { join } from "node:path"
import { JsonlLog } from "../src/record/store"
import { stateFromJson } from "../src/record/codec"
import { stateHashOf, STATE_HASH_V } from "../src/core/canonical"
import type { AnyEventEnvelope } from "../src/core/types"
import { replayMixedRecord } from "../src/verifier/mixed-record"

/**
 * THE PIN (DECOSTUME Phase 3's exit condition, and Phase 4's anchor).
 *
 * The daily checkpoint pinned the CHAIN's head. The chain froze at the flip, so from that
 * morning the anchor was pinning a number that would never move again — the strongest claim
 * this project makes to a stranger, quietly asleep. This computes what should be pinned now.
 *
 * Four things, one bytes32, because each answers a question the others leave open:
 *   stateHash     — what the kingdom IS at this seq (the fold's own hash)
 *   logHash       — the last event's hash, which by the prev-chain commits to EVERY event
 *   seq           — freshness, readable without downloading anything
 *   codeHash      — which current verifier distribution produced this receipt.
 *                   `retainedRulesets` names every exact v2 decision law,
 *                   `v1Execution` names the exact retained v1 reproduction commitment,
 *                   `rulesetAuthorization` names the prospective selector and legacy seam, and
 *                   `transitionCompatibilities` names any closed historical evolution seam.
 *                   These are RECORDED BESIDE the digest, never mixed
 *                   into it. v1 hashed codeHash in, which made a pin un-reproducible the moment any
 *                   file under src/core changed — including a comment — so the anchor could
 *                   never be re-derived by the later verifier it exists for. It still answers
 *                   "which rulebook computed this", which is what it was always for; it just
 *                   no longer makes the question unanswerable.
 *
 * v2 (2026-08-19), after both prod pins failed to reproduce while logHash was byte-identical:
 * stateHash is now stateHashOf() — stable against CoreState gaining fields — and the digest
 * drops codeHash. Receipts written before this carry no "v" and are v1: they were computed
 * under a recipe that cannot be re-derived, and verify-pins reports them as LEGACY rather than
 * as tampering, because calling an unreachable claim a failure teaches an operator to ignore
 * the instrument.
 *
 * Prints JSON and nothing else — the key lives in the shell script that calls this, so the
 * thing that can spend never sits in the same file as the thing that computes.
 */

const LOG_DIR = process.argv[2]
if (!LOG_DIR || LOG_DIR.startsWith("--")) {
  console.error("usage: checkpoint-digest <record-dir> [--at-seq <sequence>]")
  process.exit(64)
}
/** Recompute an OLD pin: fold only to that seq, exactly as the log stood when it was anchored.
 *  This is what makes a pin checkable rather than merely recorded — see tools/ops/verify-pins.sh. */
const AT_SEQ = (() => { const i = process.argv.indexOf("--at-seq"); return i > 0 ? Number(process.argv[i + 1]) : Infinity })()
/**
 * Re-derive MANY old pins in one fold (`--at-seqs 500,532,791`).
 *
 * One pin per process meant one complete replay per pin: verify-pins spent 41 minutes in
 * 2026-09-19 and 51 in 2026-09-22, growing on both axes as pins and record accumulate, until it
 * passed its 45-minute budget and the nightly check died without proving anything. A single fold
 * answers every cut it passes, which is how the record's own history index already reads cuts.
 */
const AT_SEQS = (() => {
  const i = process.argv.indexOf("--at-seqs")
  if (i < 0) return null
  const seqs = (process.argv[i + 1] ?? "").split(",").filter(Boolean).map(Number)
  if (!seqs.length || seqs.some(seq => !Number.isSafeInteger(seq) || seq < 0)) {
    console.error("--at-seqs takes a comma-separated list of record sequences")
    process.exit(64)
  }
  return [...new Set(seqs)].sort((left, right) => left - right)
})()
/** Heights below the base are archived-chain blocks; above it, log sequences. One rule to read. */
const LOG_ERA_BASE = 1_000_000
/** The Checkpoint contract on World Chain mainnet. Kept in step with `systema-checkpoint.sh`
 *  (which spends) and `systema-verify.ts` (which reads); this file only describes. */
const CHECKPOINT_CONTRACT = "0x0EFa83693F6c64683B6E4a601BfB6dcfb6BCc720"

/** The law as code: every core source, sorted, hashed as one. */
function codeHash(): string {
  const dir = join(__dirname, "..", "src", "core")
  const files = readdirSync(dir).filter(f => f.endsWith(".ts") && !f.startsWith("._")).sort()
  const h = createHash("sha256")
  for (const f of files) h.update(f).update("\0").update(readFileSync(join(dir, f)))
  return h.digest("hex")
}

/** The pin itself: the one recipe, used by every mode below so they cannot drift apart. */
function pinOf(stateHash: string, logHash: string, seq: number) {
  const digest = createHash("sha256")
    .update(stateHash).update("|").update(logHash).update("|").update(String(seq))
    .digest("hex")
  return { v: 2, stateHashV: STATE_HASH_V, seq, height: LOG_ERA_BASE + seq, stateHash, logHash, digest }
}

async function manySeqs(targets: number[]) {
  const events = new JsonlLog<AnyEventEnvelope>(join(LOG_DIR, "events.jsonl")).load()
  if (!events.length) throw new Error(`no events in ${LOG_DIR}`)
  const snapshot = stateFromJson(readFileSync(join(LOG_DIR, "genesis-state.json"), "utf8"))
  const wanted = new Set(targets)
  const pins: Record<string, unknown> = {}
  await replayMixedRecord(events, {
    snapshot,
    maxSeq: targets[targets.length - 1],
    rulesetRoot: join(__dirname, "..", "rulesets"),
    onFact: ({ event, state }) => {
      if (!wanted.has(event.seq)) return
      // Exactly what a fold bounded at this seq would hash: the state as it stands with this event
      // applied, and this event's own hash, which by the prev-chain commits to every event before.
      pins[String(event.seq)] = { ...pinOf(stateHashOf(state), event.hash, event.seq), ts: event.ts }
    },
  })
  const missing = targets.filter(seq => !(String(seq) in pins))
  console.log(JSON.stringify({
    schema: "systema.checkpoint-digests.v1",
    recipe: "sha256(stateHash|logHash|seq)",
    // Named so a caller cannot mistake silence for proof: a pin whose seq the record does not
    // contain is reported, never omitted.
    pins, missing,
    anchor: { chain: "World Chain", chainId: 480, contract: CHECKPOINT_CONTRACT, method: "headAt(uint256)" },
  }, null, 2))
}

async function main() {
  if (AT_SEQS) return manySeqs(AT_SEQS)
  const events = new JsonlLog<AnyEventEnvelope>(join(LOG_DIR, "events.jsonl")).load()
  if (!events.length) throw new Error(`no events in ${LOG_DIR}`)
  const snapshot = stateFromJson(readFileSync(join(LOG_DIR, "genesis-state.json"), "utf8"))
  const replay = await replayMixedRecord(events, {
    snapshot,
    maxSeq: AT_SEQ,
    rulesetRoot: join(__dirname, "..", "rulesets"),
  })

  const head = replay.events.at(-1)!
  const stateHash = stateHashOf(replay.state)
  const logHash = head.hash
  const seq = head.seq
  const code = codeHash()
  const digest = createHash("sha256")
    .update(stateHash).update("|").update(logHash).update("|").update(String(seq))
    .digest("hex")

  console.log(JSON.stringify({
    v: 2, stateHashV: STATE_HASH_V,
    seq, height: LOG_ERA_BASE + seq, stateHash, logHash, codeHash: code, digest,
    events: replay.events.length, ts: head.ts,
    commandAuthProfile: replay.verdict.commandAuthProfile,
    retainedRulesets: replay.verdict.rulesets,
    v1Execution: replay.verdict.v1Execution,
    rulesetAuthorization: replay.verdict.rulesetAuthorization,
    transitionCompatibilities: replay.transitionCompatibilities,
    recipe: "sha256(stateHash|logHash|seq)",
    // WHERE this digest gets witnessed. Recorded in the receipt so the published manifest can
    // carry it and a stranger can find the anchor without being told out of band — but a
    // verifier must hold its OWN copy and refuse a record that names a different contract,
    // or the check degenerates into the publisher marking their own homework.
    anchor: { chain: "World Chain", chainId: 480, contract: CHECKPOINT_CONTRACT, method: "headAt(uint256)" },
  }, null, 2))
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
