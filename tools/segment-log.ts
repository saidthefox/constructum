import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, unlinkSync } from "node:fs"
import { createHash } from "node:crypto"
import { basename, join } from "node:path"

/**
 * SEGMENTATION — cutting the record into pieces a stranger can fetch, cache and re-check.
 *
 * The log is one append-only file. That is right for writing and wrong for publishing: a file
 * that changes every few seconds can never be cached, a mirror must re-fetch all of it to learn
 * one new event, and nothing about it is content-addressed. Segments fix all three by splitting
 * the sequence at fixed boundaries.
 *
 * THE SEAL/TAIL SPLIT IS THE WHOLE DESIGN. A segment is emitted only when it is COMPLETE — every
 * seq in its range is present and no later event can land in it. A complete segment is immutable
 * forever, so it can be cached indefinitely, mirrored once, and its sha256 published as a promise.
 * Everything after the last complete boundary lives in `tail.jsonl`, which changes constantly and
 * must never be cached. Publishing a "segment" that can still grow would be a promise the record
 * cannot keep, and a mirror that cached it would silently serve a truncated kingdom.
 *
 * WHAT THE MANIFEST IS FOR. It is the single document that ties the pieces to the anchor: the
 * segment hashes say you fetched the right bytes, `head` says where the record ended when it was
 * cut, and `stateHash` is the same value the World Chain pin commits to — so a verifier can walk
 * manifest → segments → fold → pin without trusting this server about any of it.
 *
 * The genesis sidecar ships beside the segments and is hashed here too. On prod it is 8.9 MB
 * against a 628 KB log — the sidecar, not the log, is what a newcomer actually downloads, and a
 * manifest that did not commit to it would leave the largest artifact unverified.
 *
 * Usage:  npx tsx tools/segment-log.ts <logDir> <outDir> [--events N] [--bedrock file] [--research file]
 */

const SEGMENT_EVENTS_DEFAULT = 1000

const sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest("hex")
const pad = (n: number) => String(n).padStart(10, "0")
const segName = (from: number, to: number) => `seg-${pad(from)}-${pad(to)}.jsonl`

interface SegmentEntry { file: string; fromSeq: number; toSeq: number; events: number; bytes: number; sha256: string }
interface BedrockEntry { file: string; schema: string; bytes: number; sha256: string; archiveThroughBlock: number; eventGenesisHash: string }
interface ResearchEntry { file: string; schema: string; bytes: number; sha256: string; headSeq: number; stateHash: string }

function main() {
  const [logDir, outDir] = process.argv.slice(2).filter(a => !a.startsWith("--"))
  if (!logDir || !outDir) {
    console.error("usage: segment-log.ts <logDir> <outDir> [--events N]")
    process.exit(2)
  }
  const i = process.argv.indexOf("--events")
  const SEG = i > 0 ? Number(process.argv[i + 1]) : SEGMENT_EVENTS_DEFAULT
  if (!Number.isInteger(SEG) || SEG < 1) { console.error("--events must be a positive integer"); process.exit(2) }
  const bedrockArg = process.argv.indexOf("--bedrock")
  const bedrockPath = bedrockArg > 0 ? process.argv[bedrockArg + 1] : null
  if (bedrockArg > 0 && !bedrockPath) { console.error("--bedrock requires a file"); process.exit(2) }
  const researchArg = process.argv.indexOf("--research")
  const researchPath = researchArg > 0 ? process.argv[researchArg + 1] : null
  if (researchArg > 0 && !researchPath) { console.error("--research requires a file"); process.exit(2) }

  const lines = readFileSync(join(logDir, "events.jsonl"), "utf8").split("\n").filter(l => l.trim())
  if (!lines.length) { console.error("empty log"); process.exit(2) }
  const seqOf = (l: string) => (JSON.parse(l) as { seq: number }).seq

  // The log is written in seq order by a single writer, but a publisher must not TAKE that on
  // trust — a gap would silently produce a segment that folds to a different kingdom.
  let expect = seqOf(lines[0])
  for (const l of lines) {
    const s = seqOf(l)
    if (s !== expect) { console.error(`log is not contiguous: expected seq ${expect}, found ${s}`); process.exit(2) }
    expect++
  }
  const firstSeq = seqOf(lines[0])
  const headLine = lines[lines.length - 1]
  const head = JSON.parse(headLine) as { seq: number; hash: string; ts: string }

  mkdirSync(outDir, { recursive: true })

  // Only COMPLETE ranges are sealed. A boundary is complete when the log holds every seq up to
  // its end — anything else belongs in the tail.
  const segments: SegmentEntry[] = []
  let cut = 0
  for (let from = firstSeq; ; from += SEG) {
    const to = from + SEG - 1
    if (to > head.seq) break // incomplete — it is the tail's, not a segment's
    const slice = lines.slice(from - firstSeq, to - firstSeq + 1)
    const body = Buffer.from(slice.join("\n") + "\n")
    const file = segName(from, to)
    writeFileSync(join(outDir, file), body)
    segments.push({ file, fromSeq: from, toSeq: to, events: slice.length, bytes: body.length, sha256: sha256(body) })
    cut = to
  }

  const tailLines = lines.slice(cut ? cut - firstSeq + 1 : 0)
  const tailBody = Buffer.from(tailLines.length ? tailLines.join("\n") + "\n" : "")
  writeFileSync(join(outDir, "tail.jsonl"), tailBody)

  // The sidecar: required to fold at all, and the biggest thing a newcomer fetches.
  const sidecarPath = join(logDir, "genesis-state.json")
  let genesis: { file: string; bytes: number; sha256: string } | null = null
  if (existsSync(sidecarPath)) {
    const b = readFileSync(sidecarPath)
    writeFileSync(join(outDir, "genesis-state.json"), b)
    genesis = { file: "genesis-state.json", bytes: b.length, sha256: sha256(b) }
  }

  let bedrock: BedrockEntry | null = null
  if (bedrockPath) {
    const b = readFileSync(bedrockPath)
    const parsed = JSON.parse(b.toString()) as {
      schema?: string
      seam?: { archiveThrough?: { block?: number } }
      source?: { eventGenesis?: { hash?: string } }
      reconciliation?: { deltaBase?: string }
    }
    if (parsed.schema !== "systema.bedrock-provenance.v1" || parsed.reconciliation?.deltaBase !== "0") {
      console.error("bedrock artifact is not the exact reconciled v1 manifest"); process.exit(2)
    }
    if (parsed.source?.eventGenesis?.hash !== (JSON.parse(lines[0]) as { hash: string }).hash) {
      console.error("bedrock artifact belongs to a different event genesis"); process.exit(2)
    }
    const file = basename(bedrockPath)
    writeFileSync(join(outDir, file), b)
    bedrock = {
      file,
      schema: parsed.schema,
      bytes: b.length,
      sha256: sha256(b),
      archiveThroughBlock: parsed.seam?.archiveThrough?.block ?? 0,
      eventGenesisHash: parsed.source.eventGenesis.hash,
    }
  }

  // A research snapshot is a projection of THIS exact cut, never an adjacent head copied in by
  // accident. Its bytes are named by the same manifest as the record so a stranger can verify the
  // projection before using it; the snapshot's folded state hash then gives them the replay check.
  let research: ResearchEntry | null = null
  if (researchPath) {
    const b = readFileSync(researchPath)
    const parsed = JSON.parse(b.toString()) as {
      schema?: string
      source?: { record?: { head?: { seq?: number; hash?: string } }; foldedState?: { seq?: number; stateHash?: string } }
    }
    // Each supported schema has one published name; the verifier holds the same table.
    const file = parsed.schema === "systema.research-snapshot.v2" ? "research-v2.json"
      : parsed.schema === "systema.research-snapshot.v1" ? "research-v1.json" : null
    if (!parsed.schema || !file) {
      console.error("research artifact is not a supported schema (v1 or v2)"); process.exit(2)
    }
    if (parsed.source?.record?.head?.seq !== head.seq || parsed.source.record.head.hash !== head.hash ||
        parsed.source?.foldedState?.seq !== head.seq || typeof parsed.source.foldedState.stateHash !== "string") {
      console.error("research artifact belongs to a different record head"); process.exit(2)
    }
    writeFileSync(join(outDir, file), b)
    research = { file, schema: parsed.schema, bytes: b.length, sha256: sha256(b), headSeq: head.seq, stateHash: parsed.source.foldedState.stateHash }
  }

  // The newest checkpoint, so a verifier can reach the World Chain anchor from here.
  let pin: Record<string, unknown> | null = null
  const ckDir = join(logDir, "checkpoints")
  if (existsSync(ckDir)) {
    const receipts = readdirSync(ckDir).filter(f => f.endsWith(".json")).sort()
    if (receipts.length) {
      const r = JSON.parse(readFileSync(join(ckDir, receipts[receipts.length - 1]), "utf8"))
      pin = {
        height: r.height, seq: r.seq, digest: r.digest, stateHash: r.stateHash, logHash: r.logHash,
        v: r.v ?? 1, recipe: r.recipe,
        // WHICH RULEBOOK computed this. The receipt has always carried it and the manifest never
        // did, so a verifier holding a stale `src/core/` had no way to discover that about itself
        // — it just reported the record INVALID. Carrying it here lets the tool say "my copy of
        // the law is old" instead of blaming the kingdom for the instrument.
        codeHash: r.codeHash,
        // Where the anchor lives, as a CLAIM. A verifier must keep its own copy of this and
        // refuse a record that points somewhere else — otherwise a dishonest publisher simply
        // names a contract they control and the anchor check verifies their own writing.
        anchor: r.anchor ?? null,
        txHash: r.txHash ?? null,
      }
      writeFileSync(join(outDir, "checkpoint.json"), JSON.stringify(r, null, 2))
    }
  }

  const manifest = {
    v: 1,
    // "cut at" is deliberately not a wall-clock claim about freshness — head.ts is the record's
    // own clock, and it is the only time a verifier should trust.
    head: { seq: head.seq, hash: head.hash, ts: head.ts },
    firstSeq,
    segmentEvents: SEG,
    totalEvents: lines.length,
    genesis,
    bedrock,
    ...(research ? { research } : {}),
    segments,
    tail: { file: "tail.jsonl", fromSeq: cut ? cut + 1 : firstSeq, toSeq: head.seq, events: tailLines.length, bytes: tailBody.length, sha256: sha256(tailBody) },
    pin,
    // The instructions have to WORK. This said `npx systema-verify <url>`, which resolves to
    // nothing: the package is not on npm and its bin pointed at a raw .ts file. A record that
    // tells a stranger to run a command that does not exist has published a dead end and called
    // it verifiability.
    note:
      "Segments are COMPLETE and IMMUTABLE — cache them forever. tail.jsonl is the live end of the " +
      "record and changes constantly; never cache it. Concatenate genesis-state.json + every segment " +
      "in order + tail.jsonl to hold exactly what the sequencer wrote — then do not take our word " +
      "for any of it: git clone https://github.com/saidthefox/systema-verify && cd systema-verify " +
      "&& npm ci && ./bin/systema-verify <this url>. It folds the record with the published " +
      "law and reads the anchor back off World Chain, which is the only claim here that does not " +
      "depend on trusting this server.",
  }
  writeFileSync(join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2))

  // Remove segments from a previous run that this one did not produce (a shrunk log means the
  // publisher is pointing somewhere new; leaving strangers is how a mirror serves two kingdoms).
  const keep = new Set([...segments.map(s => s.file), "tail.jsonl", "manifest.json", "genesis-state.json", "checkpoint.json", ...(bedrock ? [bedrock.file] : []), ...(research ? [research.file] : [])])
  for (const f of readdirSync(outDir)) if (!keep.has(f)) unlinkSync(join(outDir, f))

  console.log(JSON.stringify({
    outDir, segments: segments.length, sealedThrough: cut || null,
    tailEvents: tailLines.length, head: head.seq, totalEvents: lines.length,
    genesisBytes: genesis?.bytes ?? null, pinnedAtSeq: pin?.seq ?? null,
    bedrockHash: bedrock?.sha256 ?? null,
    researchHash: research?.sha256 ?? null,
  }, null, 2))
}

main()
