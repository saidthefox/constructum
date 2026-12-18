import { createHash } from "node:crypto"
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
} from "node:fs"
import { join } from "node:path"
import { english as BIP39_ENGLISH } from "viem/accounts"

/**
 * THE PRIVACY GATE — run before anything is published, and in CI forever after.
 *
 * A public log is PERMANENT and UNRETRACTABLE. The record is append-only and hash-chained, so a
 * value that lands in it cannot be redacted later without breaking the very verification that
 * makes publishing worth doing. There is no cleanup path. That asymmetry is the whole reason
 * this file exists: the only workable control is refusing to let the value in.
 *
 * Scope is BOTH artifacts a stranger receives — `events.jsonl` and `genesis-state.json`. The
 * sidecar is the one people forget: it carries every imported actor, house and credential, and
 * a snapshot-genesis log cannot be folded without it.
 *
 * ── WHY THERE IS A SELF-TEST ──────────────────────────────────────────────────────────────
 * A scanner that reports "clean" is indistinguishable from a scanner that has quietly stopped
 * working. Every run therefore proves it can still catch known-bad values BEFORE it trusts its
 * own silence, and exits non-zero if that proof fails. A guard that cannot fail is not a guard.
 *
 * Usage:  npx tsx tools/privacy-scan.ts [--json] <record-dir> [record-dir ...]
 * Exit:   0 clean · 1 findings · 2 the scanner itself is broken
 */

interface Rule {
  name: string
  /** The shape. With `confirm`, a cheap superset that `confirm` then narrows. Never g or y. */
  re: RegExp
  why: string
  /** A synthetic known-bad sample the rule must keep catching. */
  selfTest: string
  /** Synthetic look-alikes of PUBLIC material the rule must keep ignoring. A hit is permanent
   *  (the record cannot drop the event), so a false positive halts publication until the keeper
   *  ships an answer; these samples pin the precision the rule was measured at. */
  benign?: string[]
  confirm?: (s: string) => boolean
  /** Also read the property name: a value is tested as `<name>=<value>`, so `{ apiKey: "…" }` is
   *  labelled exactly as `apiKey=…` is in prose. */
  labelled?: true
}

// Credential samples are assembled from parts so this file never carries a contiguous
// token-shaped literal that another secret scanner would have to be taught to ignore.
const ALNUM = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"
const HEX64 = "0123456789abcdef".repeat(4)

// The canonical BIP-39 English list (sha256 of the newline-joined file). The self-test refuses a
// substituted or truncated list, because a wrong list would make the mnemonic rule silently blind.
const BIP39_ENGLISH_SHA256 = "2f5eed53a4727b4bf8880d8f3f199efc90e58503646d9ff8eff3a2ed3b24dbda"
const BIP39_WORDS = new Set<string>(BIP39_ENGLISH)

/** The longest run of consecutive BIP-39 words, reading any non-letter (space, comma, digit,
 *  numbering, newline) as a separator. On the 2026-10-11 public record (23,116 events) the
 *  longest run anywhere in prose was 8; a recovery phrase is at least 12. */
function longestBip39Run(s: string): number {
  let best = 0
  let run = 0
  for (const word of s.split(/[^A-Za-z]+/)) {
    if (!word) continue
    run = BIP39_WORDS.has(word.toLowerCase()) ? run + 1 : 0
    if (run > best) best = run
  }
  return best
}

// Words that make an adjacent bare hex string a credential. Deliberately NOT here: `key` alone
// (idempotencyKey, keyFp), `seed` (published draw seeds), `salt` (revealed vote salts), and
// anything ending in Hash/Fp/fingerprint — every one of those labels public 64-hex in the record.
const SECRET_LABEL = String.raw`(?:api[_ -]?key|raw[_ -]?key|secret(?:[_ -]?key)?|token|passw(?:or)?d|passphrase|authorization|credential)s?`

const RULES: Rule[] = [
  { name: "worldid_nullifier_raw", re: /\b0x[0-9a-fA-F]{64}\b/,
    why: "a raw World ID nullifier identifies a person across every action of this app",
    selfTest: "0x" + "0123456789abcdef".repeat(4) },
  { name: "evm_address", re: /\b0x[0-9a-fA-F]{40}\b/,
    why: "a wallet address is a durable public-chain identity, linkable to real funds",
    selfTest: "0x" + "0123456789abcdef".repeat(2) + "01234567" },
  { name: "email", re: /\b[\w.+-]+@[\w-]+\.[\w.]{2,}\b/, why: "direct personal contact",
    selfTest: "someone@example.com" },
  { name: "session_subject", re: /\bsession_[0-9a-f]{16,}\b/,
    why: "a session subject is a bearer credential shape and a stable per-human handle",
    selfTest: "session_" + "0123456789abcdef".repeat(2) },
  { name: "wallet_prefixed", re: /\bwallet:0x[0-9a-fA-F]{6,}\b/, why: "identity prefix + address",
    selfTest: "wallet:0xabcdef012345" },
  { name: "jwt", re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./,
    why: "a token that may still authenticate", selfTest: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.sig" },
  { name: "bearer_or_apikey", re: /\b(?:sk_|sc_|Bearer\s+)[A-Za-z0-9_-]{12,}/,
    why: "a live credential", selfTest: "Bearer sk_live_abcdefghijklmnop" },
  { name: "private_key", re: /BEGIN [A-Z ]*PRIVATE KEY|["']?private[_-]?key["']?/i,
    why: "signing material", selfTest: "privateKey" },
  { name: "private_ipv4", re: /\b(?:192\.168|10\.(?:\d{1,3})|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/,
    why: "internal network topology", selfTest: "192.168.0.1" },
  // ── 2026-10-11 audit (F88): the credential shapes an operator's tooling actually holds ──
  { name: "llm_api_key",
    re: /\bsk-(?:proj|ant|svcacct|admin)-[A-Za-z0-9_-]{20,}|\bsk-[A-Za-z0-9]{32,}(?![A-Za-z0-9_-])/,
    why: "an OpenAI or Anthropic API key spends real money for whoever reads it",
    selfTest: "sk-" + "ant-" + "api03-" + ALNUM.slice(0, 40),
    benign: ["a risk-proj-alpha-bravo-charlie-delta plan", "sk-ant-colony"] },
  { name: "github_token", re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})/,
    why: "a GitHub token pushes to, or reads, private repositories",
    selfTest: "gh" + "p_" + ALNUM.slice(0, 36) },
  { name: "slack_token", re: /\bxox(?:[abprs]|e\.xox[bp])-\d+-[A-Za-z0-9-]{10,}/,
    why: "a Slack token reads and posts as a workspace member",
    selfTest: "xo" + "xb-" + "1234567890-" + ALNUM.slice(0, 24),
    benign: ["xoxo-from-the-whole-guild-2026"] },
  { name: "aws_access_key_id", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
    why: "an AWS access key id is half a cloud credential and names the account it opens",
    selfTest: "AK" + "IA" + "0123456789ABCDEF" },
  { name: "telegram_bot_token", re: /\b\d{6,12}:AA[A-Za-z0-9_-]{30,40}(?![A-Za-z0-9_-])/,
    why: "a Telegram bot token reads and sends as the bot",
    selfTest: "123456789" + ":AA" + ALNUM.slice(0, 33) },
  { name: "discord_token",
    re: /\b[MNO][A-Za-z0-9_-]{23,27}\.[A-Za-z0-9_-]{6,7}\.[A-Za-z0-9_-]{27,40}(?![A-Za-z0-9_-])/,
    why: "a Discord bot or user token logs in as that account",
    selfTest: "M" + ALNUM.slice(10, 33) + "." + ALNUM.slice(0, 6) + "." + ALNUM.slice(20, 47) },
  { name: "bip39_mnemonic", re: /(?:[A-Za-z]{3,8}[^A-Za-z]+){11}[A-Za-z]{3,8}/,
    confirm: s => longestBip39Run(s) >= 12,
    why: "a wallet recovery phrase is the wallet: whoever reads it owns the funds",
    selfTest: "1. " + Array(11).fill("abandon").join(" ") + " about",
    benign: ["the court ruled that the act about the window was filed with good faith and stands"] },
  { name: "labelled_hex_key", labelled: true,
    re: new RegExp(SECRET_LABEL + String.raw`["'\s]*(?:[:=]|\bis\b)?["'\s]*(?:bearer\s+)?(?:0x)?[0-9a-fA-F]{64,}(?![0-9a-fA-F])`, "i"),
    why: "Systema mints API keys as bare 64-hex; one beside a key-like word is presumed live",
    selfTest: "SYSTEMA_API_KEY=" + HEX64,
    benign: ["contentHash=" + HEX64, "authorFp=" + HEX64, "seed=" + HEX64, "salt=" + HEX64,
      "keyFp=" + HEX64, "idempotencyKey=" + HEX64, "credentialHashes=" + HEX64, "tokenHash=" + HEX64,
      `{"seed":"${HEX64}","dart":13771}`] },
]

function ruleMatches(rule: Rule, s: string): boolean {
  return rule.re.test(s) && (!rule.confirm || rule.confirm(s))
}

const HEX_RULES = new Set(["worldid_nullifier_raw", "evm_address"])
const PUBLIC_CHAIN_HASH_KEYS = new Set([
  "txHash", "blockHash", "sourceEventHash", "rulesetHash", "pinDigest", "sourceId", "manifestHash",
])
const PUBLIC_CHAIN_ADDRESS_KEYS = new Set(["contract", "moltContract", "to", "by"])
const PUBLIC_CHAIN_RECEIPTS = new Set(["INGOT_FORGED", "INGOT_MELTED"])
const PUBLIC_CHAIN_DIALS = new Set(["FORGE_INGOT_CONTRACT", "FORGE_MOLT_CONTRACT"])

/** The scanner must prove it still bites before its silence means anything. */
export function privacyScannerSelfTest(): string[] {
  // Every sample is synthetic. Keeping the sample on the rule makes it impossible to add a rule
  // while accidentally leaving the scanner's own proof one rule behind.
  const broken: string[] = []
  const names = new Set<string>()
  for (const rule of RULES) {
    if (names.has(rule.name)) broken.push(`${rule.name}: duplicate rule name`)
    names.add(rule.name)
    if (rule.re.global || rule.re.sticky) {
      broken.push(`${rule.name}: a stateful (g/y) pattern skips matches between values`)
    }
    if (!rule.selfTest || !ruleMatches(rule, rule.selfTest)) {
      broken.push(`${rule.name}: no longer matches its own known-bad sample`)
    }
    for (const sample of rule.benign ?? []) {
      if (ruleMatches(rule, sample)) broken.push(`${rule.name}: now fires on a public look-alike it must ignore`)
    }
  }
  if (BIP39_ENGLISH.length !== 2048 || BIP39_WORDS.size !== 2048 ||
      createHash("sha256").update(BIP39_ENGLISH.join("\n") + "\n").digest("hex") !== BIP39_ENGLISH_SHA256) {
    broken.push("bip39_mnemonic: the wordlist is no longer the canonical BIP-39 English list")
  }
  return broken
}

interface Finding { where: string; rule: string; path: string; why: string }

function walk(v: unknown, path: string, onLeaf: (path: string, s: string, isKey: boolean) => void): void {
  if (typeof v === "string") return onLeaf(path, v, false)
  if (Array.isArray(v)) return v.forEach(x => walk(x, `${path}[]`, onLeaf))
  if (v && typeof v === "object") {
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      const child = path ? `${path}.${k}` : k
      onLeaf(child, k, true)
      walk(val, child, onLeaf)
    }
  }
}

function scanValue(where: string, path: string, s: string, out: Finding[], publicChainHex = false): void {
  const field = path.slice(path.lastIndexOf(".") + 1).replace(/\[\]/g, "")
  for (const r of RULES) {
    if (HEX_RULES.has(r.name) && publicChainHex) continue
    if (ruleMatches(r, r.labelled ? `${field}=${s}` : s)) out.push({ where, rule: r.name, path, why: r.why })
  }
}

type PublicationArtifact = { file?: unknown; sha256?: unknown; bytes?: unknown }
type PublicationManifest = {
  v?: unknown
  head?: { seq?: unknown; hash?: unknown }
  firstSeq?: unknown
  segmentEvents?: unknown
  totalEvents?: unknown
  genesis?: PublicationArtifact | null
  bedrock?: PublicationArtifact | null
  research?: PublicationArtifact | null
  segments?: Array<PublicationArtifact & { fromSeq?: unknown; toSeq?: unknown; events?: unknown }>
  tail?: PublicationArtifact & { fromSeq?: unknown; toSeq?: unknown; events?: unknown }
  pin?: unknown
}

export interface PrivacyScanResult {
  root: string
  shape: "raw" | "publication"
  findings: Finding[]
  events: number
  sidecar: true
  artifacts: string[]
}

const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex")
const digestPattern = /^[0-9a-f]{64}$/
const segmentPattern = /^seg-([0-9]{10})-([0-9]{10})\.jsonl$/

function recordRoot(dir: string): string {
  if (!existsSync(dir)) throw new Error(`privacy target is absent: ${dir}`)
  const info = lstatSync(dir)
  if (!info.isDirectory() || info.isSymbolicLink()) {
    throw new Error(`privacy target must be a real directory, not a symlink: ${dir}`)
  }
  return realpathSync(dir)
}

function readRegular(root: string, file: string): Buffer {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(file)) {
    throw new Error(`privacy artifact name is not a simple relative file: ${JSON.stringify(file)}`)
  }
  const path = join(root, file)
  const before = lstatSync(path)
  if (!before.isFile() || before.isSymbolicLink()) {
    throw new Error(`privacy artifact is not a regular file: ${path}`)
  }
  const descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const opened = fstatSync(descriptor)
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino) {
      throw new Error(`privacy artifact changed while it was opened: ${path}`)
    }
    return readFileSync(descriptor)
  } finally {
    closeSync(descriptor)
  }
}

function artifactName(value: PublicationArtifact | null | undefined, expected?: string): string | null {
  if (value === null || value === undefined) return null
  if (!value || typeof value !== "object" || typeof value.file !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value.file) ||
      (expected !== undefined && value.file !== expected) ||
      typeof value.sha256 !== "string" || !digestPattern.test(value.sha256) ||
      !Number.isSafeInteger(value.bytes) || Number(value.bytes) < 0) {
    throw new Error(`publication manifest has a malformed artifact entry${expected ? ` for ${expected}` : ""}`)
  }
  return value.file
}

function scanJson(
  bytes: Buffer,
  where: string,
  out: Finding[],
  allowPublicHex: (path: string) => boolean = () => false,
): void {
  const parsed = JSON.parse(bytes.toString("utf8"))
  walk(parsed, "", (path, value, isKey) => {
    scanValue(where, path, value, out, !isKey && allowPublicHex(path))
  })
}

export function scanPrivacyDir(dir: string): PrivacyScanResult {
  const root = recordRoot(dir)
  const names = readdirSync(root).sort()
  const hasRaw = names.includes("events.jsonl")
  const hasPublication = names.includes("manifest.json") || names.includes("tail.jsonl") ||
    names.some(file => segmentPattern.test(file))
  if (hasRaw === hasPublication) {
    throw new Error(hasRaw
      ? `privacy target mixes raw and publication record layouts: ${root}`
      : `privacy target contains neither a raw nor a published record: ${root}`)
  }

  const out: Finding[] = []
  let events = 0
  let firstSeq: number | null = null
  let lastSeq: number | null = null
  let lastHash: string | null = null
  const scanEvents = (file: string, bytes = readRegular(root, file)): number => {
    let inFile = 0
    for (const line of bytes.toString("utf8").split("\n")) {
      if (!line.trim()) continue
      const e = JSON.parse(line) as { seq?: unknown; hash?: unknown; kind?: unknown; payload?: unknown }
      if (!Number.isSafeInteger(e.seq) || Number(e.seq) < 0 || typeof e.hash !== "string") {
        throw new Error(`${file} contains a malformed event envelope`)
      }
      const seq = Number(e.seq)
      if (lastSeq !== null && seq !== lastSeq + 1) {
        throw new Error(`privacy record is not contiguous: expected ${lastSeq + 1}, found ${seq}`)
      }
      if (firstSeq === null) firstSeq = seq
      lastSeq = seq
      lastHash = e.hash
      events++
      inFile++
      const payload = e.payload
      walk(payload, "", (path, value, isKey) => {
        const leaf = path.split(".").pop()!.replace("[]", "")
        // These exemptions are event-kind + exact-field boundaries. A generic key such as `id`
        // or `hash` is never enough to hide a raw identifier.
        const receiptHex = !isKey && PUBLIC_CHAIN_RECEIPTS.has(String(e.kind ?? "")) &&
          (PUBLIC_CHAIN_ADDRESS_KEYS.has(leaf) || PUBLIC_CHAIN_HASH_KEYS.has(leaf))
        const smeltRecipient = !isKey && e.kind === "SMELT" && path === "claimTo"
        const contractDial = !isKey && e.kind === "DIAL_SET" &&
          PUBLIC_CHAIN_DIALS.has(String((payload as Record<string, unknown> | null)?.key)) && path === "value"
        scanValue(`${root}/${file}#seq${seq}`, path, value, out,
          receiptHex || smeltRecipient || contractDial)
      })
    }
    return inFile
  }

  let artifacts: string[]
  let sidecarBytes: Buffer
  if (hasRaw) {
    const rawBytes = readRegular(root, "events.jsonl")
    if (rawBytes.length === 0) throw new Error(`privacy target has an empty events.jsonl: ${root}`)
    scanEvents("events.jsonl", rawBytes)
    sidecarBytes = readRegular(root, "genesis-state.json")
    if (sidecarBytes.length === 0) throw new Error(`privacy target has an empty genesis sidecar: ${root}`)
    artifacts = ["events.jsonl", "genesis-state.json"]
  } else {
    const manifestBytes = readRegular(root, "manifest.json")
    const manifest = JSON.parse(manifestBytes.toString("utf8")) as PublicationManifest
    if (manifest.v !== 1 || !Number.isSafeInteger(manifest.firstSeq) || Number(manifest.firstSeq) < 0 ||
        !Number.isSafeInteger(manifest.segmentEvents) || Number(manifest.segmentEvents) < 1 ||
        !Number.isSafeInteger(manifest.totalEvents) || Number(manifest.totalEvents) < 1 ||
        !Number.isSafeInteger(manifest.head?.seq) || Number(manifest.head?.seq) < 0 ||
        typeof manifest.head?.hash !== "string" || !Array.isArray(manifest.segments) ||
        !manifest.tail || typeof manifest.tail !== "object") {
      throw new Error("publication manifest has an unsupported or malformed record shape")
    }

    const expected = new Set<string>(["manifest.json"])
    let expectedSeq = Number(manifest.firstSeq)
    for (const segment of manifest.segments) {
      const file = artifactName(segment)
      if (!file || !segmentPattern.test(file) || expected.has(file) ||
          !Number.isSafeInteger(segment.fromSeq) || !Number.isSafeInteger(segment.toSeq) ||
          !Number.isSafeInteger(segment.events) || Number(segment.fromSeq) !== expectedSeq ||
          Number(segment.toSeq) < Number(segment.fromSeq) ||
          Number(segment.events) !== Number(segment.toSeq) - Number(segment.fromSeq) + 1) {
        throw new Error("publication manifest has a malformed or non-contiguous segment roster")
      }
      const match = segmentPattern.exec(file)!
      if (Number(match[1]) !== Number(segment.fromSeq) || Number(match[2]) !== Number(segment.toSeq)) {
        throw new Error(`publication segment filename disagrees with its range: ${file}`)
      }
      const bytes = readRegular(root, file)
      if (bytes.length !== segment.bytes || sha256(bytes) !== segment.sha256 ||
          scanEvents(file, bytes) !== segment.events) {
        throw new Error(`publication segment disagrees with its manifest entry: ${file}`)
      }
      expected.add(file)
      expectedSeq = Number(segment.toSeq) + 1
    }

    const tailFile = artifactName(manifest.tail, "tail.jsonl")
    if (!tailFile || !Number.isSafeInteger(manifest.tail.fromSeq) ||
        !Number.isSafeInteger(manifest.tail.toSeq) || !Number.isSafeInteger(manifest.tail.events) ||
        Number(manifest.tail.fromSeq) !== expectedSeq || Number(manifest.tail.toSeq) !== Number(manifest.head.seq) ||
        Number(manifest.tail.events) !== Math.max(0, Number(manifest.tail.toSeq) - expectedSeq + 1)) {
      throw new Error("publication manifest has a malformed tail entry")
    }
    const tailBytes = readRegular(root, tailFile)
    if (tailBytes.length !== manifest.tail.bytes || sha256(tailBytes) !== manifest.tail.sha256 ||
        scanEvents(tailFile, tailBytes) !== manifest.tail.events) {
      throw new Error("publication tail disagrees with its manifest entry")
    }
    expected.add(tailFile)

    const sidecarFile = artifactName(manifest.genesis, "genesis-state.json")
    if (!sidecarFile) throw new Error("publication manifest omits the required genesis sidecar")
    sidecarBytes = readRegular(root, sidecarFile)
    if (sidecarBytes.length === 0 || sidecarBytes.length !== manifest.genesis!.bytes ||
        sha256(sidecarBytes) !== manifest.genesis!.sha256) {
      throw new Error("publication genesis sidecar disagrees with its manifest entry")
    }
    expected.add(sidecarFile)

    for (const optional of [manifest.bedrock, manifest.research]) {
      const file = artifactName(optional)
      if (!file) continue
      if (expected.has(file)) throw new Error(`publication manifest names an artifact twice: ${file}`)
      const bytes = readRegular(root, file)
      if (bytes.length !== optional!.bytes || sha256(bytes) !== optional!.sha256) {
        throw new Error(`publication artifact disagrees with its manifest entry: ${file}`)
      }
      scanJson(bytes, `${root}#${file}`, out)
      expected.add(file)
    }
    if (manifest.pin !== null && manifest.pin !== undefined) {
      const checkpoint = readRegular(root, "checkpoint.json")
      scanJson(checkpoint, `${root}#checkpoint.json`, out,
        path => path === "anchor.contract" || path === "txHash")
      expected.add("checkpoint.json")
    }
    if (names.includes("FILES.sha256")) expected.add("FILES.sha256")
    for (const name of names) {
      const info = lstatSync(join(root, name))
      if (!info.isFile() || info.isSymbolicLink() || !expected.has(name)) {
        throw new Error(`publication contains an undeclared or unsafe artifact: ${name}`)
      }
    }
    if ([...expected].some(name => !names.includes(name))) {
      throw new Error("publication manifest names an artifact that is absent")
    }
    if (events !== manifest.totalEvents || firstSeq !== manifest.firstSeq ||
        lastSeq !== manifest.head.seq || lastHash !== manifest.head.hash) {
      throw new Error("publication event corpus disagrees with its manifest cut")
    }
    scanJson(manifestBytes, `${root}#manifest.json`, out,
      path => path === "pin.anchor.contract" || path === "pin.txHash")
    artifacts = [...expected].sort()
  }

  scanJson(sidecarBytes, `${root}#genesis-state`, out, path => {
    const leaf = path.split(".").pop()!.replace("[]", "")
    return (/^ingots\..+\.(forge|melt)\./.test(path) &&
      (PUBLIC_CHAIN_ADDRESS_KEYS.has(leaf) || PUBLIC_CHAIN_HASH_KEYS.has(leaf))) ||
      /^ingots\..+\.claimTo$/.test(path)
  })
  if (events === 0) throw new Error(`privacy target contains zero events: ${root}`)
  return { root, shape: hasRaw ? "raw" : "publication", findings: out, events, sidecar: true, artifacts }
}

export function main(args = process.argv.slice(2)): void {
  const json = args.includes("--json")
  const targets = args.filter(arg => arg !== "--json")
  if (targets.length === 0 || targets.some(target => target.startsWith("--"))) {
    throw new Error("usage: privacy-scan.ts [--json] <record-dir> [record-dir ...]")
  }
  const broken = privacyScannerSelfTest()
  if (broken.length) throw new Error(`scanner self-test failed: ${broken.join("; ")}`)

  const results = targets.map(scanPrivacyDir)
  const total = results.reduce((sum, result) => sum + result.findings.length, 0)
  if (json) {
    console.log(JSON.stringify({
      schema: "systema.privacy-scan.v1",
      clean: total === 0,
      findings: total,
      targets: results.map(({ root, shape, events, sidecar, artifacts }) => ({
        root, shape, events, sidecar, artifacts,
      })),
    }))
  } else {
    console.log(`self-test: ${RULES.length} rules, all still matching their synthetic samples and ignoring their public look-alikes`)
    for (const result of results) {
      console.log(`\n${result.root}: ${result.events} events + genesis-state.json (${result.shape})`)
      if (!result.findings.length) { console.log("  clean"); continue }
      for (const finding of result.findings) {
        console.log(`  ${finding.rule}  at ${finding.path}`)
        console.log(`     ${finding.where}\n     why it matters: ${finding.why}`)
      }
    }
    if (total) {
      console.error(`\nREFUSING TO CERTIFY: ${total} finding(s). A published log cannot be un-published.`)
    } else console.log("\nclean — safe to publish on the patterns this gate knows about")
  }
  if (total) process.exitCode = 1
}

// Executability is structural, never controlled by an inherited environment variable. When this
// module is imported by tests its `require.main` is the test runner; when invoked with tsx it is
// this file. VITEST and SYSTEMA_VERIFY_NO_AUTORUN therefore cannot turn the gate into a no-op.
if (require.main === module) {
  try { main() }
  catch (error) {
    console.error(`SCANNER ERROR: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(2)
  }
}
