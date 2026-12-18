import { createHash } from "node:crypto"
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { privacyScannerSelfTest, scanPrivacyDir } from "../privacy-scan"

const ROOT = join(__dirname, "..", "..")
const dirs: string[] = []
const fresh = () => {
  const dir = mkdtempSync(join(tmpdir(), "systema-privacy-"))
  dirs.push(dir)
  return dir
}

const hash = (value: string) => createHash("sha256").update(value).digest("hex")

function writeRaw(dir: string, rows: Array<Record<string, unknown>>, genesis: unknown = {}): void {
  const events = rows.map((row, index) => JSON.stringify({
    seq: index,
    hash: hash(`event-${index}`),
    kind: "ACT_FILED",
    payload: {},
    ...row,
  })).join("\n") + "\n"
  writeFileSync(join(dir, "events.jsonl"), events)
  writeFileSync(join(dir, "genesis-state.json"), JSON.stringify(genesis))
}

function writePublication(
  dir: string,
  rows: Array<Record<string, unknown>>,
  extra: { research?: unknown; pin?: unknown; checkpoint?: unknown } = {},
): void {
  const normalized = rows.map((row, index) => ({
    seq: index,
    hash: hash(`published-event-${index}`),
    kind: "ACT_FILED",
    payload: {},
    ...row,
  }))
  const tail = normalized.map(row => JSON.stringify(row)).join("\n") + "\n"
  const genesis = "{}"
  writeFileSync(join(dir, "tail.jsonl"), tail)
  writeFileSync(join(dir, "genesis-state.json"), genesis)
  const manifest: Record<string, unknown> = {
    v: 1,
    head: { seq: normalized.at(-1)!.seq, hash: normalized.at(-1)!.hash, ts: "2026-09-13T00:00:00.000Z" },
    firstSeq: normalized[0].seq,
    segmentEvents: 1000,
    totalEvents: normalized.length,
    genesis: { file: "genesis-state.json", bytes: Buffer.byteLength(genesis), sha256: hash(genesis) },
    bedrock: null,
    segments: [],
    tail: {
      file: "tail.jsonl", fromSeq: normalized[0].seq, toSeq: normalized.at(-1)!.seq,
      events: normalized.length, bytes: Buffer.byteLength(tail), sha256: hash(tail),
    },
    pin: extra.pin ?? null,
  }
  if (extra.research !== undefined) {
    const research = JSON.stringify(extra.research)
    writeFileSync(join(dir, "research-v1.json"), research)
    manifest.research = {
      file: "research-v1.json", schema: "systema.research-snapshot.v1",
      bytes: Buffer.byteLength(research), sha256: hash(research),
    }
  }
  if (extra.pin !== undefined && extra.pin !== null) {
    writeFileSync(join(dir, "checkpoint.json"), JSON.stringify(extra.checkpoint ?? extra.pin))
  }
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest))
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe("publication privacy gate", () => {
  it("proves its own rules still bite", () => {
    expect(privacyScannerSelfTest()).toEqual([])
  })

  it("scans segmented publication bytes when events.jsonl is absent", () => {
    const dir = fresh()
    writePublication(dir, [{ payload: { note: "contact leaked-person@example.com" } }])
    const result = scanPrivacyDir(dir)
    expect(result.events).toBe(1)
    expect(result.findings).toMatchObject([{ rule: "email" }])
  })

  it("scans the complete research projection and still exempts declared hash fields", () => {
    const dir = fresh()
    writePublication(dir, [{}], { research: {
        source: { record: { head: { hash: "a".repeat(64) } } },
        acts: [{ authorFp: "b".repeat(64), content: { note: "Bearer sk_live_abcdefghijklmnop" } }],
      } })
    const result = scanPrivacyDir(dir)
    expect(result.findings).toHaveLength(1)
    expect(result.findings[0]).toMatchObject({ rule: "bearer_or_apikey", where: expect.stringContaining("research-v1") })
  })

  it("allows typed public-chain receipt and SMELT fields without exempting addresses elsewhere", () => {
    const dir = fresh()
    const address = "0x" + "0123456789abcdef".repeat(2) + "01234567"
    const txHash = "0x" + "abcdef0123456789".repeat(4)
    writeRaw(dir, [
      { kind: "DIAL_SET", payload: { key: "FORGE_INGOT_CONTRACT", value: address } },
      { kind: "INGOT_FORGED", payload: { contract: address, to: address, txHash } },
      { kind: "ACT_FILED", payload: { note: `send it to ${address}` } },
      { kind: "ACT_FILED", payload: { provenance: { txHash } } },
      { kind: "SMELT", payload: { claimTo: address } },
      { kind: "ACT_FILED", payload: { claimTo: address } },
    ])
    const result = scanPrivacyDir(dir)
    expect(result.findings).toHaveLength(3)
    expect(result.findings[0]).toMatchObject({ rule: "evm_address", where: expect.stringContaining("seq2") })
    expect(result.findings[1]).toMatchObject({ rule: "worldid_nullifier_raw", where: expect.stringContaining("seq3") })
    expect(result.findings[2]).toMatchObject({ rule: "evm_address", where: expect.stringContaining("seq5") })
  })

  it("allows the canonical V3 claim recipient in snapshot genesis only", () => {
    const dir = fresh()
    const address = "0x" + "0123456789abcdef".repeat(2) + "01234567"
    writeRaw(dir, [{}], {
      ingots: { "ingot:7": { claimTo: address, manifest: { note: `not exempt ${address}` } } },
    })
    const result = scanPrivacyDir(dir)
    expect(result.findings).toHaveLength(1)
    expect(result.findings[0]).toMatchObject({
      rule: "evm_address", path: "ingots.ingot:7.manifest.note",
    })
  })

  it("rejects absent, empty, incomplete, ambiguous, and undeclared target corpora", () => {
    const absent = join(fresh(), "absent")
    expect(() => scanPrivacyDir(absent)).toThrow(/absent/)

    const empty = fresh()
    expect(() => scanPrivacyDir(empty)).toThrow(/neither/)

    const noSidecar = fresh()
    writeFileSync(join(noSidecar, "events.jsonl"), JSON.stringify({ seq: 0, hash: hash("only"), payload: {} }) + "\n")
    expect(() => scanPrivacyDir(noSidecar)).toThrow(/genesis-state/)

    const noEvents = fresh()
    writeFileSync(join(noEvents, "events.jsonl"), "")
    writeFileSync(join(noEvents, "genesis-state.json"), "{}")
    expect(() => scanPrivacyDir(noEvents)).toThrow(/empty events/)

    const ambiguous = fresh()
    writeRaw(ambiguous, [{}])
    writeFileSync(join(ambiguous, "tail.jsonl"), "")
    expect(() => scanPrivacyDir(ambiguous)).toThrow(/mixes raw and publication/)

    const undeclared = fresh()
    writePublication(undeclared, [{}])
    writeFileSync(join(undeclared, "shadow-events.jsonl"), "someone@example.com\n")
    expect(() => scanPrivacyDir(undeclared)).toThrow(/undeclared/)
  })

  it("binds publication bytes and rejects linked artifacts", () => {
    const changed = fresh()
    writePublication(changed, [{}, {}])
    const tailPath = join(changed, "tail.jsonl")
    const changedTail = JSON.stringify({
      seq: 0, hash: hash("published-event-0"), kind: "ACT_FILED", payload: { note: "changed" },
    }) + "\n" + JSON.stringify({
      seq: 1, hash: hash("published-event-1"), kind: "ACT_FILED", payload: {},
    }) + "\n"
    writeFileSync(tailPath, changedTail)
    expect(() => scanPrivacyDir(changed)).toThrow(/tail disagrees/)

    const linked = fresh()
    writePublication(linked, [{}])
    const outside = join(fresh(), "outside.json")
    writeFileSync(outside, "{}")
    unlinkSync(join(linked, "genesis-state.json"))
    symlinkSync(outside, join(linked, "genesis-state.json"))
    expect(() => scanPrivacyDir(linked)).toThrow(/regular file/)
  })

  it("scans sensitive property names and never exempts a generic id field", () => {
    const dir = fresh()
    const nullifier = "0x" + "0123456789abcdef".repeat(4)
    writeRaw(dir, [{ payload: { privateKey: "deadbeef", id: nullifier } }])
    const result = scanPrivacyDir(dir)
    expect(result.findings.map(finding => finding.rule)).toEqual([
      "private_key",
      "worldid_nullifier_raw",
    ])
  })

  // Assembled from parts, like the scanner's own samples, so no contiguous token sits in source.
  const alnum = "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"
  const hex64 = "fedcba9876543210".repeat(4)

  it("catches the credential shapes the 2026-10-10 audit found it missing", () => {
    const dir = fresh()
    const notes = [
      `ops key ${"sk-" + "proj-" + alnum.slice(5, 50)}`,
      `legacy ${"sk-" + alnum.slice(0, 48)}`,
      `anthropic ${"sk-" + "ant-" + "api03-" + alnum.slice(3, 60)}`,
      `push with ${"gh" + "p_" + alnum.slice(10, 46)}`,
      `fine-grained ${"github" + "_pat_" + alnum.slice(0, 22) + "_" + alnum.slice(30, 59)}`,
      `slack ${"xo" + "xp-" + "2210987654-" + alnum.slice(0, 30)}`,
      `aws ${"AS" + "IA" + "ABCDEFGHIJ012345"}`,
      `bot ${"7012345678" + ":AA" + alnum.slice(20, 53)}`,
      `discord ${"N" + alnum.slice(0, 25) + "." + alnum.slice(30, 36) + "." + alnum.slice(10, 48)}`,
    ]
    writeRaw(dir, notes.map(note => ({ payload: { note } })))
    const result = scanPrivacyDir(dir)
    expect(result.findings.map(finding => [finding.rule, finding.where.replace(/.*#/, "")])).toEqual([
      ["llm_api_key", "seq0"],
      ["llm_api_key", "seq1"],
      ["llm_api_key", "seq2"],
      ["github_token", "seq3"],
      ["github_token", "seq4"],
      ["slack_token", "seq5"],
      ["aws_access_key_id", "seq6"],
      ["telegram_bot_token", "seq7"],
      ["discord_token", "seq8"],
    ])
  })

  it("names a bare 64-hex key by its property or a nearby word, never a public hash", () => {
    const dir = fresh()
    writeRaw(dir, [
      { payload: { apiKey: hex64 } },
      { payload: { note: `my Systema API key is ${hex64}, please keep it` } },
      { payload: { record: JSON.stringify({ token: hex64 }) } },
      { payload: { headers: { Authorization: `Bearer ${hex64}` } } },
      // The public 64-hex the record carries today, under the labels it carries them with.
      { kind: "VOTE_REVEAL", payload: { salt: hex64, commitHash: hex64 } },
      { payload: { contentHash: hex64, authorFp: hex64, keyFp: hex64, idempotencyKey: hex64 } },
      { kind: "ATTESTATION", payload: { record: JSON.stringify({ seed: hex64, winner: "someone" }) } },
      { payload: { note: `sha256 ${hex64} matches the docHash` } },
    ], { credentialHashes: [hex64], tokenHash: hex64 })
    const result = scanPrivacyDir(dir)
    expect(result.findings.map(finding => [finding.rule, finding.where.replace(/.*#/, "")])).toEqual([
      ["labelled_hex_key", "seq0"],
      ["labelled_hex_key", "seq1"],
      ["labelled_hex_key", "seq2"],
      ["bearer_or_apikey", "seq3"],
      ["labelled_hex_key", "seq3"],
    ])
  })

  it("catches a recovery phrase however it is laid out, but not prose or a tag list", () => {
    const dir = fresh()
    const phrase = ["legal", "winner", "thank", "year", "wave", "sausage", "worth", "useful", "legal",
      "winner", "thank", "yellow"]
    writeRaw(dir, [
      { payload: { note: `backup: ${phrase.join(" ")}` } },
      { payload: { note: phrase.map((word, index) => `${index + 1}. ${word}`).join("\n") } },
      { payload: { note: phrase.join(",") } },
      { payload: { note: phrase.slice(0, 11).join(" ") + " and more" } },
      { payload: { tags: phrase } },
      { payload: { note: "the court ruled that the act about the window was filed with good faith and stands" } },
    ])
    const result = scanPrivacyDir(dir)
    expect(result.findings.map(finding => [finding.rule, finding.where.replace(/.*#/, "")])).toEqual([
      ["bip39_mnemonic", "seq0"],
      ["bip39_mnemonic", "seq1"],
      ["bip39_mnemonic", "seq2"],
    ])
  })

  it("cannot be disabled by inherited test-control environment variables", () => {
    const dir = fresh()
    writeRaw(dir, [{ payload: { email: "leaked-person@example.com" } }])
    const run = spawnSync(join(ROOT, "node_modules", ".bin", "tsx"), [
      join(ROOT, "tools", "privacy-scan.ts"), dir,
    ], {
      encoding: "utf8",
      env: { ...process.env, VITEST: "1", SYSTEMA_VERIFY_NO_AUTORUN: "1" },
    })
    expect(run.status).toBe(1)
    expect(run.stdout + run.stderr).toContain("REFUSING TO CERTIFY")
    expect(run.stdout + run.stderr).not.toContain("leaked-person@example.com")
  })

  it("emits a target-bound machine receipt", () => {
    const dir = fresh()
    writeRaw(dir, [{}])
    const run = spawnSync(join(ROOT, "node_modules", ".bin", "tsx"), [
      join(ROOT, "tools", "privacy-scan.ts"), "--json", dir,
    ], { encoding: "utf8", env: { ...process.env, VITEST: "1" } })
    expect(run.status).toBe(0)
    expect(JSON.parse(run.stdout)).toMatchObject({
      schema: "systema.privacy-scan.v1",
      clean: true,
      findings: 0,
      targets: [{ root: dir, shape: "raw", events: 1, sidecar: true }],
    })
  })
})
