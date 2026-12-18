import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { describe, expect, it } from "vitest"
import { assertPostgresCustomDump, parseVoteRevisionRepairOptions } from "../repair-vote-revisions"

const head = "a".repeat(64)
const common = [
  "--release-root", "/opt/systema/releases/constructum/example",
  "--release-id", "f".repeat(64),
  "--database-url-file", "/run/private/db-url",
  "--expect-database-name", "systema_test",
  "--expect-database-instance", "9".repeat(64),
  "--shadow-dir", "/var/lib/systema/records/staging",
  "--max-seq", "120",
  "--expect-head-hash", head,
  "--backup-receipt", "/var/tmp/evidence/BACKUP.json",
  "--backup-artifact", "/var/tmp/evidence/database.sql.gz",
]
const restoreDry = [
  "--restored-database-url-file", "/run/private/restored-db-url",
  "--expect-restored-database-name", "systema_restore",
  "--expect-restored-database-instance", "8".repeat(64),
  "--restore-receipt-out", "/var/tmp/evidence/restore-receipt.json",
]

describe("vote-revision repair command boundary", () => {
  it("defaults to evidence-producing dry-run and rejects accidental apply shapes", () => {
    expect(parseVoteRevisionRepairOptions([...common, ...restoreDry, "--evidence-out", "/var/tmp/evidence/revisions.json"]))
      .toMatchObject({ apply: false, maxSeq: 120, expectedHeadHash: head })
    expect(() => parseVoteRevisionRepairOptions([...common])).toThrow(/dry-run requires --evidence-out/)
    expect(() => parseVoteRevisionRepairOptions([
      ...common,
      "--apply",
      "--evidence-in", "/var/tmp/evidence/revisions.json",
      "--restore-receipt-in", "/var/tmp/evidence/restore-receipt.json",
    ])).toThrow(/acknowledge-stopped-writes/)
    expect(() => parseVoteRevisionRepairOptions([
      ...common,
      "--apply", "--acknowledge-stopped-writes",
      "--evidence-out", "/var/tmp/evidence/revisions.json",
      "--restore-receipt-in", "/var/tmp/evidence/restore-receipt.json",
    ])).toThrow(/requires --evidence-in/)
  })

  it("requires apply to consume the prior evidence bundle and retains repeated baseline ids exactly once", () => {
    expect(parseVoteRevisionRepairOptions([
      ...common,
      "--apply", "--acknowledge-stopped-writes",
      "--evidence-in", "/var/tmp/evidence/revisions.json",
      "--restore-receipt-in", "/var/tmp/evidence/restore-receipt.json",
      "--allow-baseline-row", "old-row",
      "--allow-baseline-row", "old-row",
      "--allow-baseline-current-vote-row", "old-current-row",
    ])).toMatchObject({
      apply: true,
      allowedBaselineRows: ["old-row"],
      allowedBaselineCurrentVoteRows: ["old-current-row"],
    })
    expect(() => parseVoteRevisionRepairOptions([
      ...common,
      "--apply", "--acknowledge-stopped-writes",
      "--evidence-in", "/var/tmp/evidence/revisions.json",
    ])).toThrow(/requires --restore-receipt-in/)
    expect(() => parseVoteRevisionRepairOptions([
      ...common,
      "--evidence-out", "/var/tmp/evidence/revisions.json",
    ])).toThrow(/requires the disposable restored database/)
  })

  it("keeps all writes inside one serializable, locked, post-proved transaction", () => {
    const source = readFileSync(resolve(__dirname, "..", "repair-vote-revisions.ts"), "utf8")
    expect(source).toContain("Prisma.TransactionIsolationLevel.Serializable")
    expect(source).toContain("acquireWriterLease(initial.root")
    expect(source).toContain('public.\"judge_vote_revision\", public.\"_prisma_migrations\" IN SHARE ROW EXCLUSIVE MODE')
    expect(source).toContain("assertVoteRevisionRepairEvidence(suppliedEvidence, before.binding)")
    expect(source).toContain("assertVoteRevisionRestoreVerificationReceipt(restoreReceipt")
    expect(source).toContain("voteRevisionAuthoritativeScopeDigest")
    expect(source).toContain("SET TRANSACTION READ ONLY")
    expect(source).toContain("assertVoteRevisionRepairPostcondition")
    expect(source).toContain("assertRecordUnchanged(record, options)")
    expect(source).not.toMatch(/\.deleteMany\(\{\s*where:\s*\{\s*eventSeq:\s*null\s*\}/)
  })

  it("refuses an empty or mislabeled backup artifact before trusting its receipt hash", () => {
    const root = mkdtempSync(join(tmpdir(), "systema-revision-backup-"))
    try {
      const invalid = join(root, "invalid.dump")
      const valid = join(root, "valid.dump")
      writeFileSync(invalid, Buffer.from("not a database backup"))
      writeFileSync(valid, Buffer.concat([Buffer.from("PGDMP"), Buffer.alloc(2048)]))
      expect(() => assertPostgresCustomDump(invalid)).toThrow(/not a non-empty custom-format archive/)
      expect(() => assertPostgresCustomDump(valid)).not.toThrow()
    } finally {
      rmSync(root, { recursive: true })
    }
  })
})
