import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { PrismaClient } from "@prisma/client"
import { JsonlLog } from "../record/store"
import { stateFromJson } from "../record/codec"
import { projectLog, type ProjectorReport } from "./projector"
import { compareDbs } from "./compare"
import { projectionPosition } from "./cursor"
import { namedRecordCut, parseNamedSequence, sameRecordHead } from "./replay-proof"
import { assertDatabaseMode, databaseIdentityDigest, readDatabaseIdentity } from "./database-identity"
import { verifyReconstructionBaseline } from "./reconstruction-baseline"
import { verifyReconstructionReference } from "./reconstruction-reference"
import { auditReconstructionBaselineDatabase } from "./reconstruction-database"

/**
 * The replay test (DECOSTUME Phase 3's proving instrument):
 *
 *   1. (outside this file) restore an independently reviewed exact-genesis baseline into the
 *      projection TARGET and an independently sealed exact-cut dump into the frozen REFERENCE
 *   2. prove the target contained no event-era projection rows and both databases are distinct,
 *      fixed, unprivileged disposable databases
 *   3. project the retained log up to the named CUT (--max-seq) over the target
 *   4. compare the target with the reference under the executable all-model coverage contract
 *
 * The target and reference MUST NOT come from the same final-state dump. That historical design
 * preserved every omitted projector write on both sides and could report a false green. The only
 * supported parity entrypoint is tools/clean-reconstruction-test.sh, which verifies the two
 * independent evidence manifests, audits the baseline before this process starts, and freezes the
 * fold at the exact reference cursor. A red result is not waived merely because a field predates
 * events: retained baseline state is compared for preservation too.
 *
 * Parity invocation is internal to tools/clean-reconstruction-test.sh after its evidence gates.
 *
 * In-place whole-log recovery is deliberately unsupported: final rows are not a genesis
 * baseline, and treating them as one hides missing immutable writes and breaks audit history.
 * Recover by reconstructing a new database through the reviewed harness, restoring separately
 * verified control-plane capabilities, then promoting it at a stopped cut.
 */

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : undefined
}

const args = (name: string): string[] => process.argv.flatMap((value, index) =>
  value === name && process.argv[index + 1] ? [process.argv[index + 1]] : [])

const canonicalInteger = (value: string | undefined, label: string, minimum: number): number => {
  if (!value || !/^(?:0|[1-9][0-9]*)$/.test(value)) throw new Error(`${label} must be a canonical integer`)
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < minimum) throw new Error(`${label} must be at least ${minimum}`)
  return parsed
}

async function main() {
  const shadowDir = arg("--shadow-dir")!
  const scratchUrl = arg("--scratch-url")!
  const liveUrl = arg("--live-url")!
  if (!shadowDir || !scratchUrl || !liveUrl) throw new Error("need --shadow-dir, --scratch-url, --live-url")
  if (process.argv.includes("--recovery")) {
    throw new Error(
      "--recovery is retired: reconstruct a new database from the reviewed exact-genesis baseline and promote it at a stopped cut",
    )
  }
  if (process.argv.includes("--compare-only")) {
    throw new Error("--compare-only is retired: a replay verdict must verify and project the named record cut in this invocation")
  }

  const maxSeqArg = arg("--max-seq")
  const maxSeq = parseNamedSequence(maxSeqArg)

  const baselineManifest = arg("--baseline-manifest")
  const baselineDump = arg("--baseline-dump")
  const referenceManifest = arg("--reference-manifest")
  const referenceDump = arg("--reference-dump")
  const releaseRoot = arg("--release-root")
  const environment = arg("--environment")
  const trustedReviewerKeys = args("--trusted-reviewer-key")
  // Two independent reviewers, unless the realm's one keeper reviewed alone and that is acknowledged here as
  // well as declared in both signed manifests (keeper's decision 2026-10-06); then exactly one.
  const singleKeeper = process.argv.includes("--acknowledge-single-keeper-review")
  const reviewThreshold = canonicalInteger(arg("--review-threshold"), "--review-threshold", singleKeeper ? 1 : 2)
  if (singleKeeper && reviewThreshold !== 1) throw new Error("--acknowledge-single-keeper-review requires --review-threshold 1")
  if (!baselineManifest || !baselineDump || !referenceManifest || !referenceDump || !releaseRoot ||
    !environment || trustedReviewerKeys.length < reviewThreshold) {
    throw new Error(
      "parity replay requires baseline/reference manifests and dumps, release root, environment, " +
      "review threshold, and enough out-of-band trusted reviewer keys; use tools/clean-reconstruction-test.sh",
    )
  }
  const baseline = verifyReconstructionBaseline(
    resolve(baselineManifest), resolve(baselineDump), resolve(shadowDir), {
      releaseRoot: resolve(releaseRoot), expectedEnvironment: environment,
      trustedReviewerKeyPaths: trustedReviewerKeys.map(path => resolve(path)),
      requiredReviewerThreshold: reviewThreshold,
      singleKeeperReviewAcknowledged: singleKeeper,
    },
  )
  if (!baseline.clean) throw new Error(`reconstruction baseline is not ready: ${baseline.errors.join("; ")}`)
  const referenceVerdict = verifyReconstructionReference(
    resolve(referenceManifest), resolve(referenceDump), resolve(shadowDir), {
      expectedSeq: maxSeq,
      expectedEnvironment: environment,
      releaseRoot: resolve(releaseRoot),
      trustedReviewerKeyPaths: trustedReviewerKeys.map(path => resolve(path)),
      requiredReviewerThreshold: reviewThreshold,
      singleKeeperReviewAcknowledged: singleKeeper,
    },
  )
  if (!referenceVerdict.clean) {
    throw new Error(`reconstruction reference is not ready: ${referenceVerdict.errors.join("; ")}`)
  }
  const parityEvidence = {
    baselineStatementSha256: baseline.evidence.statementSha256,
    referenceStatementSha256: referenceVerdict.evidence.statementSha256,
    releaseId: baseline.evidence.releaseId,
    referenceDumpSha256: referenceVerdict.evidence.dumpSha256,
    reviewMode: baseline.evidence.reviewMode,
  }

  const log = new JsonlLog(join(shadowDir, "events.jsonl"))
  const events = log.load()
  if (!events.length) throw new Error(`no events in ${shadowDir}`)
  const cut = namedRecordCut(events, maxSeq)
  const snapshot = stateFromJson(readFileSync(join(shadowDir, "genesis-state.json"), "utf8"))

  const prisma = new PrismaClient({ datasources: { db: { url: scratchUrl } } })
  const reference = new PrismaClient({ datasources: { db: { url: liveUrl } } })
  let scratchIdentityDigest = ""
  let projectionVerification: ProjectorReport["verification"]
  try {
    const [scratchIdentity, referenceIdentity] = await Promise.all([
      readDatabaseIdentity(prisma), readDatabaseIdentity(reference),
    ])
    assertDatabaseMode("parity", scratchIdentity, referenceIdentity)
    scratchIdentityDigest = databaseIdentityDigest(scratchIdentity)

    // Prove the immutable reference names the requested cut before touching the target. This
    // prevents an expensive projection from lending credibility to a mis-cut reference dump.
    const baselineAudit = await auditReconstructionBaselineDatabase(prisma, events[0].ts)
    if (!baselineAudit.clean) {
      throw new Error(
        `projection target is not an exact pre-event baseline: ${JSON.stringify(baselineAudit.contamination)}`,
      )
    }
    const position = await projectionPosition(reference)
    if (!position || position.seq !== cut.seq || position.eventHash !== cut.hash) {
      throw new Error(
        `reference projection cursor does not name cut ${cut.seq}/${cut.hash}; ` +
        "restore the sealed reference dump for that exact record event",
      )
    }

    console.error(`projecting ${events.length - 1} events over the scratch DB (cut at seq ${cut.seq})...`)
    const report = await projectLog(events, snapshot, prisma, maxSeq)
    projectionVerification = report.verification
    console.error(
      `preflight verified ${report.verification?.events ?? 0} events across ` +
      `${report.verification?.rulesets.length ?? 0} retained v2 ruleset(s)`,
    )
    for (const profile of report.verification?.transitionCompatibilities ?? []) {
      console.error(`closed historical transition compatibility: ${JSON.stringify(profile)}`)
    }
    if (report.verification?.rulesetAuthorization) {
      console.error(`protocol-v2 ruleset authorization: ${JSON.stringify(report.verification.rulesetAuthorization)}`)
    }
    for (const profile of report.verification?.ingotManifestProfiles ?? []) {
      console.error(`retained ingot manifest profile: ${profile}`)
    }
    console.error(`projected ${report.events} events: ${JSON.stringify(report.rows)}; skipped: ${report.skipped.length}`)
    for (const s of report.skipped.slice(0, 10)) console.error("  skip:", JSON.stringify(s))
  } finally {
    await Promise.all([prisma.$disconnect(), reference.$disconnect()])
  }

  const endEvents = log.load()
  const stable = sameRecordHead(events, endEvents)
  if (!stable) throw new Error("the record advanced or changed during replay; use a frozen copy and repeat")

  console.error("comparing projected vs reference...")
  const cmp = await compareDbs(liveUrl, scratchUrl)
  console.log(JSON.stringify({
    ...cmp,
    cut: { ...cut, stable: true },
    verification: projectionVerification,
    evidence: { ...parityEvidence, scratchDatabaseIdentity: scratchIdentityDigest },
  }, null, 2))
  process.exit(cmp.clean ? 0 : 1)
}

main().catch(err => { console.error(err); process.exit(2) })
