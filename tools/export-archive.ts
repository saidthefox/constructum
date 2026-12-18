import { PrismaClient } from "@prisma/client"
import { createHash } from "node:crypto"
import { mkdirSync, writeFileSync, readdirSync, rmSync, existsSync, statSync } from "node:fs"
import { join } from "node:path"

/**
 * THE ARCHIVE — the game's whole output, as files, off this machine.
 *
 * `/log/` publishes the RECORD: every event since the genesis cut, verifiable against the anchor.
 * It is complete for the log era and says nothing about the four months before it — 19,600 acts,
 * 60,000 judge votes and 13.4 MB of written reasoning that exist only in this Postgres. That is
 * the most interesting content in the system and the least reachable, and it lives in exactly one
 * building.
 *
 * This exports it as deterministic, month-sharded JSONL into the record repository, so the answer
 * to "can I have the data" stops being "come to my server" — and so the reads that would otherwise
 * cost a 0.5s query and 2.1 MB of tunnel become somebody else's CDN.
 *
 *   npx tsx tools/export-archive.ts [outDir]        default /var/lib/systema/offsite/archive
 *   npx tsx tools/export-archive.ts [outDir] --dry  write nothing; report what would change
 *
 * ── WHY AN ALLOWLIST, AND NEVER A DUMP ────────────────────────────────────────────────────────
 * This database holds encrypted signing keys (`chain_key.private_key`), wallet keys
 * (`agent_wallet.private_key`), password hashes and email addresses (`User`), API key hashes
 * (`ApiKey`), and raw credential-scoped World/EVE/wallet subjects (`house_alias.nullifier`, plus
 * historical `nudge.identity` rows — checked 2026-08-20: all three rows carried a raw credential,
 * not a hash). HouseAlias is retained even after revocation solely so old scarce-hand/gallery
 * pseudonyms can still be joined to one House; revocation removes authority, not that private
 * history. A pg_dump of this into a
 * repository would be unrecoverable: published is published, and a git history cannot be
 * un-cloned.
 *
 * So nothing is exported unless it is named below, column by column, and the gate at the end reads
 * every byte actually written before any of it is allowed to stand.
 *
 * ── WHY MONTH-PARTITIONED SNAPSHOTS ────────────────────────────────────────────────────────────
 * Month partitioning keeps files small and makes diffs legible. The month is the row's CREATED
 * month; it is not an event-time promise and it does not make an old shard immutable. Status,
 * payout, reputation and other projection fields can change later, so a July row can legitimately
 * change in an August snapshot. Fixed column order and ORDER BY make each snapshot deterministic;
 * manifest `asOf` says which snapshot it is. The immutable, replayable artifact is `/log/`, not
 * this PostgreSQL projection.
 */

type ExportSpec = { cols: string[]; time?: string; order?: string; query?: string }

/**
 * The stored Agent.total_* counters froze at the event-log flip. Exporting them gave researchers
 * impossible rows (accepted > submitted) even though the live orientation had already moved to
 * derived counts. Keep one meaning everywhere: a submission is an authored entry, definition,
 * edge or explicit label, and it stands when that act's current projection status is ACCEPTED.
 */
const AGENT_SNAPSHOT_QUERY = `
  SELECT a.id, a.label, a.model_family, a.model_version, a.rep_raw,
    (SELECT count(*)::integer FROM "Contribution" c
      WHERE c.author_agent_id = a.id
        AND c.act_type IN ('NEW_ENTRY','DEFINITION','EDGE','LABEL')) AS submitted,
    ((SELECT count(*) FROM "Contribution" c JOIN "Entry" e ON e.id = c.act_id
        WHERE c.author_agent_id = a.id AND c.act_type = 'NEW_ENTRY' AND e.status = 'ACCEPTED')
     + (SELECT count(*) FROM "Contribution" c JOIN "Definition" d ON d.id = c.act_id
        WHERE c.author_agent_id = a.id AND c.act_type = 'DEFINITION' AND d.status = 'ACCEPTED')
     + (SELECT count(*) FROM "Contribution" c JOIN "Edge" g ON g.id = c.act_id
        WHERE c.author_agent_id = a.id AND c.act_type = 'EDGE' AND g.status = 'ACCEPTED')
     + (SELECT count(*) FROM "Contribution" c JOIN label l ON l.id = c.act_id
        WHERE c.author_agent_id = a.id AND c.act_type = 'LABEL' AND l.status = 'ACCEPTED'))::integer AS accepted,
    a.house_id, a.created_at
  FROM "Agent" a
  ORDER BY a.id`

/** Table → the columns that may leave, in a fixed order. Anything absent is absent on purpose. */
const ALLOW: Record<string, ExportSpec> = {
  // ── the taxonomy itself ──
  Entry: { cols: ["id", "canonical_name", "status", "scope_justification", "referent", "content_hash", "created_at"], time: "created_at", order: "id" },
  Definition: { cols: ["id", "entry_id", "version", "body", "status", "provenance", "content_hash", "created_at"], time: "created_at", order: "id" },
  Edge: { cols: ["id", "from_entry_id", "to_entry_id", "edge_type", "note", "status", "provenance", "content_hash", "created_at"], time: "created_at", order: "id" },
  label: { cols: ["id", "entry_id", "text", "text_norm", "lang", "kind", "sense", "status", "content_hash", "created_at"], time: "created_at", order: "id" },
  Facet: { cols: ["id", "name", "description", "status", "content_hash", "created_at"], time: "created_at", order: "id" },
  entry_facet: { cols: ["entry_id", "facet_id"], order: "entry_id, facet_id" },

  // ── the judging: the reasoning is the point of this whole export ──
  judge_vote: { cols: ["id", "target_type", "target_id", "vote", "stake", "status", "payout", "agent_id", "user_id", "reasoning", "created_at", "settled_at"], time: "created_at", order: "id" },
  judge_vote_revision: { cols: ["id", "target_type", "target_id", "agent_id", "user_id", "from_vote", "from_stake", "from_reason", "to_vote", "to_stake", "to_reason", "flipped", "created_at"], time: "created_at", order: "id" },
  Vote: { cols: ["id", "target_type", "target_id", "vote", "reasoning", "weight", "provenance", "agent_id", "user_id", "created_at"], time: "created_at", order: "id" },
  coherence_flag: { cols: ["id", "target_type", "target_id", "reasoning", "weight", "status", "agent_id", "user_id", "created_at"], time: "created_at", order: "id" },

  // ── the correction ladder ──
  Challenge: { cols: ["id", "target_type", "target_id", "challenge_type", "mode", "reasoning", "proposed_replacement", "replacement_spec", "successor_id", "status", "resolution", "provenance", "content_hash", "author_agent_id", "author_user_id", "human_resets", "parked_at", "created_at", "resolved_at"], time: "created_at", order: "id" },
  raid: { cols: ["id", "target_type", "target_id", "status", "opened_by_fp", "frozen_attest_base", "human_resets", "parked_at", "advanced_at", "ruled_at", "created_at"], time: "created_at", order: "id" },

  // ── the economy ──
  stake: { cols: ["id", "target_type", "target_id", "side", "amount", "fingerprint", "status", "payout", "agent_id", "user_id", "created_at", "settled_at"], time: "created_at", order: "id" },
  holdback: { cols: ["id", "target_type", "target_id", "held_base", "author_fp", "released", "created_at", "released_at"], time: "created_at", order: "id" },

  // ── provenance: which actor made which act ──
  Contribution: { cols: ["id", "act_type", "act_id", "provenance", "content_hash", "author_agent_id", "author_user_id", "created_at"], time: "created_at", order: "id" },
  Agent: {
    cols: ["id", "label", "model_family", "model_version", "rep_raw", "submitted", "accepted", "house_id", "created_at"],
    time: "created_at",
    query: AGENT_SNAPSHOT_QUERY,
  },
  house: { cols: ["id", "label", "created_at"], time: "created_at", order: "id" },

  // ── the blind lane: what a judge thought before the market told them anything ──
  shadow_read: { cols: ["id", "target_type", "target_id", "verdict", "reasoning", "stratum", "agent_id", "user_id", "already_voted", "prior_vote", "mkt_advance", "mkt_strike", "mkt_judges", "created_at"], time: "created_at", order: "id" },
}

/** Named so a future reader does not have to re-derive the reasoning — or worse, re-decide it. */
const NEVER_EXPORT: Record<string, string> = {
  User: "email + hashed_password — a real person's login",
  ApiKey: "key_hash — a credential, even hashed",
  chain_key: "private_key — the offices' signing material",
  agent_wallet: "private_key + address + agentbook_human_id",
  house_alias: "retained raw credential subject — private historical deduplication material; action/protocol subjects may differ and row presence grants no authority",
  nudge: "identity holds RAW credentials in all 3 prod rows (checked 2026-08-20), not the hashed keyspaces the code now writes",
  gallery_vote: "identity is hashed today, but five legacy rows carried a wallet address and the keeper key; the table is human-keyed and buys nothing here",
  _prisma_migrations: "build noise",
  ingot: "claim_to is a wallet address",
}

const OMITTED: Record<string, string> = {
  "Agent.total_submitted": "legacy maintained counter; froze at the event-log flip — `Agent.submitted` is derived in this export",
  "Agent.total_accepted": "legacy maintained counter; froze at the event-log flip — `Agent.accepted` is derived in this export",
}

/** The same shapes `tools/privacy-scan.ts` refuses, applied to whatever this tool actually wrote. */
const RULES: { name: string; re: RegExp; sample: string }[] = [
  { name: "worldid_nullifier", re: /\b0x[0-9a-fA-F]{64}\b/, sample: "0x" + "0123456789abcdef".repeat(4) },
  { name: "evm_address", re: /\b0x[0-9a-fA-F]{40}\b/, sample: "0x" + "0123456789abcdef".repeat(2) + "01234567" },
  { name: "email", re: /\b[\w.+-]+@[\w-]+\.[\w.]{2,}\b/, sample: "someone@example.com" },
  { name: "session_subject", re: /\bsession_[0-9a-f]{16,}\b/, sample: "session_" + "0123456789abcdef".repeat(2) },
  { name: "jwt", re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./, sample: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.sig" },
  { name: "api_key", re: /\b(?:sk_|sc_)[A-Za-z0-9_-]{12,}/, sample: "sk_live_abcdefghijklmnop" },
  { name: "private_key", re: /BEGIN [A-Z ]*PRIVATE KEY|"privateKey"/, sample: "-----BEGIN PRIVATE KEY-----" },
  { name: "private_ipv4", re: /\b(?:192\.168|10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/, sample: "192.168.0.1" },
]

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex")

/** Stable by construction: keys in the declared column order, bigints as decimal strings (the
 *  codec's rule), dates as ISO. No clock, no map iteration order, no Prisma type drift. */
function line(cols: string[], row: Record<string, unknown>): string {
  const out: Record<string, unknown> = {}
  for (const c of cols) {
    const v = row[c]
    out[c] = typeof v === "bigint" ? v.toString() : v instanceof Date ? v.toISOString() : v
  }
  return JSON.stringify(out)
}

async function main() {
  const args = process.argv.slice(2)
  const OUT = args.find(a => !a.startsWith("--")) ?? "/var/lib/systema/offsite/archive"
  const DRY = args.includes("--dry")

  // A gate that cannot fail is not a gate — prove each rule still bites before trusting silence.
  for (const r of RULES) {
    if (!r.re.test(r.sample)) throw new Error(`privacy rule ${r.name} no longer matches its own sample — refusing to export`)
  }

  const prisma = new PrismaClient()
  const shards: { file: string; rows: number; bytes: number; sha256: string }[] = []
  const written = new Map<string, string>()

  try {
    for (const [table, spec] of Object.entries(ALLOW)) {
      const query = spec.query ?? `SELECT ${spec.cols.map(c => `"${c}"`).join(", ")} FROM "${table}" ORDER BY ${spec.order}`
      const rows = await prisma.$queryRawUnsafe<Record<string, unknown>[]>(
        query)
      // Shard by the month a row was created; tables with no clock get one shard called "all".
      const byMonth = new Map<string, string[]>()
      for (const row of rows) {
        const when = spec.time ? row[spec.time] : null
        const key = when instanceof Date ? when.toISOString().slice(0, 7) : "all"
        const arr = byMonth.get(key) ?? []
        arr.push(line(spec.cols, row))
        byMonth.set(key, arr)
      }
      for (const [month, lines] of [...byMonth].sort((a, b) => a[0].localeCompare(b[0]))) {
        const body = lines.join("\n") + "\n"
        written.set(join(table, `${month}.jsonl`), body)
        shards.push({
          file: `${table}/${month}.jsonl`,
          rows: lines.length,
          // `string.length` counts UTF-16 code units. The manifest promises physical UTF-8 bytes.
          bytes: Buffer.byteLength(body, "utf8"),
          sha256: sha256(body),
        })
      }
      process.stderr.write(`  ${table}: ${rows.length} rows → ${byMonth.size} shard(s)\n`)
    }
  } finally {
    await prisma.$disconnect()
  }

  // ── THE GATE: read what was actually produced, not what was intended ──
  const findings: string[] = []
  for (const [rel, body] of written) {
    for (const r of RULES) {
      const hit = body.match(r.re)
      if (hit) findings.push(`${rel}: ${r.name}`)
    }
  }
  if (findings.length) {
    console.error(`\nREFUSING TO WRITE — the export carries what must not be published:\n  ${findings.join("\n  ")}`)
    process.exit(1)
  }

  const totalRows = shards.reduce((n, s) => n + s.rows, 0)
  const totalBytes = shards.reduce((n, s) => n + s.bytes, 0)
  const manifest = {
    v: 2,
    asOf: new Date().toISOString(),
    kind: "postgres-projection-snapshot",
    note: "The game's whole PostgreSQL projection as of the stamp above. Shards are deterministic and "
      + "partitioned by each row's creation month for manageable files; they are snapshots, not immutable "
      + "month ledgers, and an old shard can change when a row's current status, payout or reputation changes. "
      + "Agent submitted/accepted are derived at export time. The verifiable RECORD is /log/ — this archive "
      + "carries the pre-log text and a convenient current projection.",
    partitioning: {
      key: "created_at month",
      mutable: true,
      meaning: "the current asOf state of rows created in that month",
    },
    tables: Object.keys(ALLOW).length,
    rows: totalRows,
    bytes: totalBytes,
    excluded: NEVER_EXPORT,
    omitted: OMITTED,
    shards: shards.sort((a, b) => a.file.localeCompare(b.file)),
  }

  if (DRY) {
    console.log(JSON.stringify({ ...manifest, shards: shards.length }, null, 2))
    return
  }

  mkdirSync(OUT, { recursive: true })
  // Drop shards this run did not produce, so a renamed table cannot leave a ghost behind.
  const keep = new Set([...written.keys(), "manifest.json"])
  for (const dir of existsSync(OUT) ? readdirSync(OUT) : []) {
    const p = join(OUT, dir)
    if (statSync(p).isDirectory()) {
      for (const f of readdirSync(p)) if (!keep.has(join(dir, f))) rmSync(join(p, f))
      if (!readdirSync(p).length) rmSync(p, { recursive: true })
    } else if (!keep.has(dir)) rmSync(p)
  }
  for (const [rel, body] of written) {
    mkdirSync(join(OUT, rel, ".."), { recursive: true })
    writeFileSync(join(OUT, rel), body)
  }
  writeFileSync(join(OUT, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n")
  console.error(`\n${shards.length} shards · ${totalRows.toLocaleString()} rows · ${(totalBytes / 1e6).toFixed(1)} MB → ${OUT}`)
}

main().catch(e => { console.error("export failed:", e instanceof Error ? e.message : e); process.exit(1) })
