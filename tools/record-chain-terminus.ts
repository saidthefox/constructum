import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { CHAIN_TERMINUS_ACT_HASH as ACT_HASH, CHAIN_TERMINUS_ACT_ID as ACT_ID } from "../src/core/canonical"

const RECORD_PATH = resolve(process.cwd(), "records/systema-chain-terminus-v1.json")

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : undefined
}

type TerminusRecord = {
  subject: { genesisHeight: number; genesisHash: string }
  terminus: { height: number; hash: string }
}

async function main() {
  const chainUrl = arg("--chain-url")?.replace(/\/$/, "")
  if (!chainUrl) throw new Error("pass --chain-url for the production systema-chain archive")

  const record = readFileSync(RECORD_PATH, "utf8")
  const parsed = JSON.parse(record) as TerminusRecord
  const actHash = createHash("sha256").update(record).digest("hex")
  if (actHash !== ACT_HASH) throw new Error(`terminus record changed: reducer reserves ${ACT_HASH}, file hashes to ${actHash}`)

  // `/verify` replays the SQLite chain synchronously in the archive's one Node process. Ask it
  // first; concurrent short reads otherwise wait behind it and time out despite a healthy chain.
  const verifyResponse = await fetch(`${chainUrl}/verify`, { signal: AbortSignal.timeout(120_000) })
  const headResponse = await fetch(`${chainUrl}/head`, { signal: AbortSignal.timeout(20_000) })
  const genesisResponse = await fetch(`${chainUrl}/blocks/${parsed.subject.genesisHeight}`, { signal: AbortSignal.timeout(20_000) })
  if (!verifyResponse.ok || !headResponse.ok || !genesisResponse.ok) {
    throw new Error(`archive reads failed: verify=${verifyResponse.status}, head=${headResponse.status}, genesis=${genesisResponse.status}`)
  }
  const verdict = await verifyResponse.json() as { valid?: boolean; height?: number }
  const head = await headResponse.json() as { idx?: number; hash?: string }
  const genesis = await genesisResponse.json() as { idx?: number; hash?: string }
  if (!verdict.valid || verdict.height !== parsed.terminus.height) throw new Error(`archive verification does not end at ${parsed.terminus.height}`)
  if (head.idx !== parsed.terminus.height || head.hash !== parsed.terminus.hash) throw new Error("archive head differs from the terminus record")
  if (genesis.idx !== parsed.subject.genesisHeight || genesis.hash !== parsed.subject.genesisHash) throw new Error("archive genesis differs from the chain identity in the terminus record")

  // A harmless POST to a GET-only path proves the deployment-wide seal. Under an unsealed
  // service it reaches write authentication and returns 401; under the seal every POST is 410.
  const closed = await fetch(`${chainUrl}/head`, { method: "POST", signal: AbortSignal.timeout(20_000) })
  if (closed.status !== 410) throw new Error(`archive POST door is not sealed (expected 410, got ${closed.status})`)

  console.log(JSON.stringify({ actId: ACT_ID, actHash, bytes: Buffer.byteLength(record), archive: { valid: true, height: head.idx, hash: head.hash, writes: 410 } }, null, 2))
  if (!process.argv.includes("--emit")) {
    console.log("dry run only; emission requires --emit and --confirm-governance-fp <current fold fingerprint>")
    return
  }

  const confirmedFp = arg("--confirm-governance-fp")
  if (!confirmedFp) throw new Error("--emit requires --confirm-governance-fp")
  const [{ foldState, submitCommand }, { prisma }] = await Promise.all([
    import("../src/command/door"),
    import("../src/lib/prisma"),
  ])
  try {
    const state = foldState()
    if (!state) throw new Error("the flipped command door is not open in this process")
    if (state.keys.governance !== confirmedFp) throw new Error(`current governance fingerprint is ${state.keys.governance}, not the confirmed value`)
    const key = await prisma.chainKey.findFirst({ where: { fingerprint: confirmedFp }, select: { publicKey: true } })
    if (!key?.publicKey) throw new Error("the current governance office has no local signing key")
    const result = await submitCommand("ATTESTATION", confirmedFp, { actId: ACT_ID, actHash, publicKey: key.publicKey, record })
    if (!result.accepted) throw new Error(`terminus attestation refused: ${result.reason}`)
    console.log(JSON.stringify({ emitted: true, seq: result.seq, actId: ACT_ID, actHash }, null, 2))
  } finally {
    await prisma.$disconnect()
  }
}

main().catch(err => { console.error(err instanceof Error ? err.message : err); process.exit(2) })
