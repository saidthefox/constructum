import { resolve } from "node:path"
import { verifyReconstructionBaseline } from "../src/projector/reconstruction-baseline"

interface Args {
  manifest?: string
  dump?: string
  shadowDir?: string
  releaseRoot?: string
  environment?: string
  reviewThreshold?: number
  trustedReviewerKeys: string[]
  singleKeeper?: boolean
}

function parseArgs(argv: string[]): Args {
  const args: Args = { trustedReviewerKeys: [] }
  const single = new Set<string>()
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index]
    if (flag === "--acknowledge-single-keeper-review") {
      if (args.singleKeeper) throw new Error(`${flag} may be specified only once`)
      args.singleKeeper = true
      continue
    }
    if (!["--manifest", "--dump", "--shadow-dir", "--release-root", "--environment", "--review-threshold", "--trusted-reviewer-key"].includes(flag)) {
      throw new Error(`unknown argument: ${flag}`)
    }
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
    else if (flag === "--release-root") args.releaseRoot = value
    else if (flag === "--environment") args.environment = value
    else if (flag === "--review-threshold") {
      const threshold = Number(value)
      if (!/^(?:0|[1-9][0-9]*)$/.test(value) || !Number.isSafeInteger(threshold)) {
        throw new Error("--review-threshold must be a canonical safe integer")
      }
      args.reviewThreshold = threshold
    }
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

if (!args.manifest || !args.dump || !args.shadowDir) {
  console.error("usage: verify-reconstruction-baseline --manifest FILE --dump FILE --shadow-dir DIR [--release-root DIR --environment NAME --review-threshold N --trusted-reviewer-key PUBLIC.pem --trusted-reviewer-key PUBLIC.pem ... | --review-threshold 1 --trusted-reviewer-key PUBLIC.pem --acknowledge-single-keeper-review]")
  process.exit(2)
}

const verdict = verifyReconstructionBaseline(
  resolve(args.manifest),
  resolve(args.dump),
  resolve(args.shadowDir),
  {
    releaseRoot: args.releaseRoot ? resolve(args.releaseRoot) : undefined,
    expectedEnvironment: args.environment,
    trustedReviewerKeyPaths: args.trustedReviewerKeys.map(path => resolve(path)),
    requiredReviewerThreshold: args.reviewThreshold,
    singleKeeperReviewAcknowledged: args.singleKeeper === true,
  },
)
console.log(JSON.stringify(verdict, null, 2))
if (!verdict.clean) process.exit(1)
