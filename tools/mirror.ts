import { writeFileSync, mkdirSync, readFileSync } from "node:fs"
import { createHash } from "node:crypto"
import { join } from "node:path"
import { stateFromJson } from "../src/record/codec"
import type { AnyEventEnvelope } from "../src/core/types"
import { preflightMixedRecord } from "../src/verifier/mixed-record"

/**
 * MIRROR — stand up your own copy of the kingdom from the published record.
 *
 * Reads scale sideways; the sequencer stays one honest process. A mirror serves the same story
 * to readers without asking anyone's permission and without being able to append to the canonical
 * writer: it holds the record, proves v2 admissions with their retained rulesets, evolves the
 * factual fold, and projects the result. A mirror operator can alter its own copy; prior hashes and
 * external checkpoints make that alteration detectable to a verifier that knows the commitment.
 *
 * THE RULE THIS TOOL ENFORCES: it will not project bytes it has not verified. A mirror that
 * projects an unchecked download is not a mirror of the kingdom — it is a mirror of whatever
 * that server felt like sending, wearing the kingdom's face. Verification is not a nicety here;
 * it is the only thing separating those two.
 *
 * What you get in <destDir> is shaped exactly like an operator's shadow directory —
 * `events.jsonl` + `genesis-state.json` — so every instrument in this repo works against it
 * unchanged: verify-pins, the replay CLI, the privacy gate, systema-verify.
 *
 * Usage:
 *   npx tsx tools/mirror.ts <url> <destDir>
 *   npx tsx tools/mirror.ts https://systema.quartermachines.website/log ./my-mirror
 *
 * The record alone is sufficient for constitutional folding, but not for a complete SQL mirror:
 * pre-genesis prose and the private control plane require an independently supplied baseline.
 * Operators prove that combined reconstruction with tools/clean-reconstruction-test.sh.
 */

const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex")

async function get(base: string, file: string): Promise<Buffer> {
  if (/^https?:\/\//.test(base)) {
    const r = await fetch(`${base.replace(/\/$/, "")}/${file}`)
    if (!r.ok) throw new Error(`${file}: HTTP ${r.status}`)
    return Buffer.from(await r.arrayBuffer())
  }
  return readFileSync(join(base, file))
}

interface Manifest {
  head: { seq: number; hash: string; ts: string }
  totalEvents: number
  genesis: { file: string; sha256: string } | null
  bedrock?: { file: string; sha256: string } | null
  segments: { file: string; fromSeq: number; toSeq: number; sha256: string }[]
  tail: { file: string; sha256: string }
  pin: { seq: number; height?: number; digest: string } | null
}

async function main() {
  const [base, dest] = process.argv.slice(2)
  if (!base || !dest) { console.error("usage: mirror.ts <url-or-dir> <destDir>"); process.exit(2) }

  console.log(`mirroring ${base} → ${dest}\n`)
  const manifest = JSON.parse((await get(base, "manifest.json")).toString()) as Manifest

  // ── fetch, checking each piece against the hash the publisher committed to ──
  const parts: Buffer[] = []
  for (const s of manifest.segments) {
    const b = await get(base, s.file)
    if (sha256(b) !== s.sha256) throw new Error(`${s.file}: hash does not match the manifest — refusing`)
    parts.push(b)
    process.stdout.write(`\r  fetched ${s.file}`)
  }
  const tail = await get(base, manifest.tail.file)
  if (sha256(tail) !== manifest.tail.sha256) throw new Error("tail.jsonl: hash does not match the manifest — refusing")
  parts.push(tail)
  console.log(`\r  fetched ${manifest.segments.length} segment(s) + tail — every hash matched`)

  if (!manifest.genesis) throw new Error("no genesis sidecar published; a snapshot-genesis log cannot be folded without it")
  const sidecar = await get(base, manifest.genesis.file)
  if (sha256(sidecar) !== manifest.genesis.sha256) throw new Error("genesis-state.json: hash does not match the manifest — refusing")
  console.log(`  fetched genesis sidecar (${(sidecar.length / 1e6).toFixed(1)} MB) — hash matched`)

  // ── VERIFY BEFORE WRITING ANYTHING. A mirror is only a mirror if it checked. ──
  const body = Buffer.concat(parts)
  const events = body.toString().split("\n").filter(l => l.trim()).map(l => JSON.parse(l) as AnyEventEnvelope)
  if (events.length !== manifest.totalEvents) throw new Error(`assembled ${events.length} events, manifest promised ${manifest.totalEvents}`)
  const head = events[events.length - 1]
  if (head.seq !== manifest.head.seq || head.hash !== manifest.head.hash) throw new Error("assembled head does not match the manifest head")

  const verified = await preflightMixedRecord(events, {
    snapshot: stateFromJson(sidecar.toString()),
    rulesetRoot: join(__dirname, "..", "rulesets"),
  })
  console.log(
    `  verified ${verified.verdict.events} events across ${verified.verdict.rulesets.length} retained v2 ruleset(s): ` +
    `hash chain, puddles, decisions, factual evolution, signatures (${verified.verdict.commandAuthProfile})`,
  )
  for (const profile of verified.transitionCompatibilities) {
    console.log(`  applied closed historical transition compatibility: ${JSON.stringify(profile)}`)
  }
  console.log(`  ruleset authorization: ${JSON.stringify(verified.verdict.rulesetAuthorization)}`)

  mkdirSync(dest, { recursive: true })
  writeFileSync(join(dest, "events.jsonl"), body)
  writeFileSync(join(dest, "genesis-state.json"), sidecar)
  if (manifest.bedrock) {
    const bedrock = await get(base, manifest.bedrock.file)
    if (sha256(bedrock) !== manifest.bedrock.sha256) throw new Error("bedrock provenance hash changed before mirror write")
    writeFileSync(join(dest, manifest.bedrock.file), bedrock)
  }
  if (manifest.pin) {
    mkdirSync(join(dest, "checkpoints"), { recursive: true })
    const ck = await get(base, "checkpoint.json").catch(() => null)
    if (ck) writeFileSync(join(dest, "checkpoints", `${manifest.pin.height ?? manifest.pin.seq}.json`), ck)
  }

  console.log(`\n  ${dest} now holds the record, shaped like an operator's shadow dir.`)
  console.log(`  head seq ${head.seq} @ ${head.ts}`)
  if (manifest.pin) console.log(`  anchored at seq ${manifest.pin.seq} (World Chain height ${manifest.pin.height ?? "?"})`)
  console.log(`\n  every instrument in this repo now works against it, e.g.:`)
  console.log(`    npx tsx tools/systema-verify.ts ${dest}`)
  console.log(`    npx tsx tools/checkpoint-digest.ts ${dest}      # re-derives the current digest`)
  console.log(`    npx tsx tools/privacy-scan.ts ${dest}`)
  console.log(`\n  constitutional folding needs only this bundle. A complete SQL read mirror additionally`)
  console.log(`  needs the separately published, cut-bound public projection baseline; private operator`)
  console.log(`  recovery instead uses its encrypted control-plane baseline and clean-reconstruction gate.`)
  console.log(`  Do not compare a database with itself: that cannot prove a projection.`)
}

main().catch(e => { console.error(`\nrefused: ${e instanceof Error ? e.message : e}`); process.exit(1) })
