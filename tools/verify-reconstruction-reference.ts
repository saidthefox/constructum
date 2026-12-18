import { resolve } from "node:path"
import { verifyReconstructionReference } from "../src/projector/reconstruction-reference"

interface Args {
  manifest?: string
  dump?: string
  shadowDir?: string
  maxSeq?: number
  environment?: string
  releaseRoot?: string
  reviewThreshold?: number
  trustedReviewerKeys: string[]
  singleKeeper?: boolean
}

function canonicalInteger(value: string, flag: string, minimum: number): number {
  if (!/^(?:0|[1-9][0-9]*)$/.test(value)) throw new Error(`${flag} must be a canonical integer`)
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < minimum) throw new Error(`${flag} must be at least ${minimum}`)
  return parsed
}

function parseArgs(argv: string[]): Args {
  const args: Args = { trustedReviewerKeys: [] }
  const single = new Set<string>()
  const allowed = new Set([
    "--manifest", "--dump", "--shadow-dir", "--max-seq", "--environment", "--release-root",
    "--review-threshold", "--trusted-reviewer-key",
  ])
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]
    if (flag === "--acknowledge-single-keeper-review") {
      if (args.singleKeeper) throw new Error(`${flag} may be specified only once`)
      args.singleKeeper = true
      continue
    }
    if (!allowed.has(flag)) throw new Error(`unknown argument: ${flag}`)
    const value = argv[index + 1]
    if (!value || value.startsWith("--")) throw new Error(`${flag} needs a value`)
    index += 1
    if (flag === "--trusted-reviewer-key") {
      args.trustedReviewerKeys.push(value)
      continue
    }
    if (single.has(flag)) throw new Error(`${flag} may be specified only once`)
    single.add(flag)
    if (flag === "--manifest") args.manifest = value
    else if (flag === "--dump") args.dump = value
    else if (flag === "--shadow-dir") args.shadowDir = value
    else if (flag === "--environment") args.environment = value
    else if (flag === "--release-root") args.releaseRoot = value
    else if (flag === "--max-seq") args.maxSeq = canonicalInteger(value, flag, 0)
    else if (flag === "--review-threshold") args.reviewThreshold = canonicalInteger(value, flag, 1)
  }
  // Two reviewers unless the one keeper's review is acknowledged, and then exactly one.
  if (args.reviewThreshold !== undefined && !args.singleKeeper && args.reviewThreshold < 2) {
    throw new Error("--review-threshold must be at least 2 (or exactly 1 with --acknowledge-single-keeper-review)")
  }
  if (args.singleKeeper && args.reviewThreshold !== 1) {
    throw new Error("--acknowledge-single-keeper-review requires --review-threshold 1")
  }
  return args
}

let args: Args
try {
  args = parseArgs(process.argv.slice(2))
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(2)
}
if (!args.manifest || !args.dump || !args.shadowDir || args.maxSeq === undefined || !args.environment ||
  !args.releaseRoot || args.reviewThreshold === undefined || args.trustedReviewerKeys.length < args.reviewThreshold) {
  console.error("usage: verify-reconstruction-reference --manifest FILE --dump FILE --shadow-dir DIR --max-seq N --environment NAME --release-root DIR --review-threshold N --trusted-reviewer-key PUBLIC.pem --trusted-reviewer-key PUBLIC.pem [more keys...] | --review-threshold 1 --trusted-reviewer-key PUBLIC.pem --acknowledge-single-keeper-review")
  process.exit(2)
}

const verdict = verifyReconstructionReference(resolve(args.manifest), resolve(args.dump), resolve(args.shadowDir), {
  expectedSeq: args.maxSeq,
  expectedEnvironment: args.environment,
  releaseRoot: resolve(args.releaseRoot),
  trustedReviewerKeyPaths: args.trustedReviewerKeys.map(path => resolve(path)),
  requiredReviewerThreshold: args.reviewThreshold,
  singleKeeperReviewAcknowledged: args.singleKeeper === true,
})
console.log(JSON.stringify(verdict, null, 2))
if (!verdict.clean) process.exit(1)
