#!/usr/bin/env tsx
/**
 * Reconstruct the exact old-chain lots imported by event genesis.
 *
 * Fail-closed: the artifact is written only when every archive entity's Amendment 9 lot sum
 * equals its imported genesis balance and the global delta is exactly zero.
 */
import { createHash } from "node:crypto"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"
import { canonical, hashOf } from "../src/core/canonical"
import {
  BEDROCK_SCHEMA,
  LEGACY_BASE_UNIT_HEIGHT,
  replayArchiveLots,
  sumBedrockLots,
  type ArchiveBlock,
  type BedrockEntity,
  type BedrockManifest,
} from "../src/core/coin-lots"
import { stateFromJson } from "../src/record/codec"
import type { EventEnvelope } from "../src/core/types"

interface ArchiveEntity {
  fingerprint: string
  label: string
  entity_type: string
}

interface EntityChain {
  entity: string
  fingerprint: string
  valid: boolean
  failedAt: number | null
  length: number
  blocks: ArchiveBlock[]
}

interface Args {
  chainUrl: string
  snapshot: string
  genesisEvent: string
  cacheDir?: string
  output?: string
  check?: string
}

const hex64 = /^[0-9a-f]{64}$/
const sha256Bytes = (data: string | Buffer): string => createHash("sha256").update(data).digest("hex")

function parseArgs(argv: string[]): Args {
  const out: Args = {
    chainUrl: "https://systema.quartermachines.website/chain",
    snapshot: "",
    genesisEvent: "",
  }
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i]
    const value = argv[++i]
    if (!value) throw new Error(`${key} requires a value`)
    if (key === "--chain-url") out.chainUrl = value.replace(/\/$/, "")
    else if (key === "--snapshot") out.snapshot = value
    else if (key === "--genesis-event") out.genesisEvent = value
    else if (key === "--cache-dir") out.cacheDir = value
    else if (key === "--output") out.output = value
    else if (key === "--check") out.check = value
    else throw new Error(`unknown argument ${key}`)
  }
  if (out.output && out.check) throw new Error("choose --output or --check, not both")
  if (!out.snapshot || !out.genesisEvent) {
    throw new Error("usage: build-bedrock-provenance --snapshot <genesis-state.json> --genesis-event <events.jsonl> [--check <manifest> | --output <manifest>]")
  }
  return out
}

async function fetchJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { headers: { accept: "application/json" } })
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`)
  return await response.json() as T
}

async function readGenesisEvent(path: string): Promise<EventEnvelope> {
  const text = await readFile(path, "utf8")
  const first = text.split("\n", 1)[0]
  const event = JSON.parse(first) as EventEnvelope
  if (event.seq !== 0 || event.kind !== "GENESIS") throw new Error(`${path}: first record is not GENESIS seq 0`)
  return event
}

async function loadArchive(args: Args): Promise<{ entities: ArchiveEntity[]; chains: EntityChain[] }> {
  if (args.cacheDir) {
    const entities = JSON.parse(await readFile(join(args.cacheDir, "entities.json"), "utf8")) as ArchiveEntity[]
    const chains = await Promise.all(entities.map(async entity =>
      JSON.parse(await readFile(join(args.cacheDir!, "chains", `${entity.fingerprint}.json`), "utf8")) as EntityChain,
    ))
    return { entities, chains }
  }
  const entities = await fetchJson<ArchiveEntity[]>(`${args.chainUrl}/entities`)
  const chains: EntityChain[] = []
  // Intentionally modest concurrency: this is an audit tool, not a load test of the archive.
  for (let i = 0; i < entities.length; i += 4) {
    chains.push(...await Promise.all(entities.slice(i, i + 4).map(entity =>
      fetchJson<EntityChain>(`${args.chainUrl}/entities/${entity.fingerprint}/chain`),
    )))
  }
  return { entities, chains }
}

function validateBlock(block: ArchiveBlock, expectedFp: string) {
  if (!Number.isSafeInteger(block.idx) || block.idx < 1) throw new Error(`invalid archive block index ${block.idx}`)
  if (block.fingerprint !== expectedFp) throw new Error(`block ${block.idx} belongs to ${block.fingerprint}, not ${expectedFp}`)
  if (!hex64.test(block.hash) || !hex64.test(block.prev_hash)) throw new Error(`block ${block.idx} has an invalid hash`)
  if (block.entity_prev_hash !== null && !hex64.test(block.entity_prev_hash)) throw new Error(`block ${block.idx} has an invalid entity head`)
  if (!Number.isFinite(Date.parse(block.ts))) throw new Error(`block ${block.idx} has an invalid timestamp`)
}

export async function buildBedrockManifest(args: Args): Promise<BedrockManifest> {
  const snapshotBytes = await readFile(args.snapshot)
  const snapshot = stateFromJson(snapshotBytes.toString("utf8"))
  const genesis = await readGenesisEvent(args.genesisEvent)
  const expectedStateHash = String(genesis.payload.stateHash)
  // Snapshot GENESIS predates versioned checkpoint hashes and commits to the exact cut shape.
  // Match initState: verify with hashOf before any reducer upcast adds later empty/default fields.
  const actualStateHash = hashOf(snapshot)
  if (actualStateHash !== expectedStateHash) {
    throw new Error(`genesis sidecar state hash mismatch: event ${expectedStateHash}, computed ${actualStateHash}`)
  }

  const verify = await fetchJson<{ valid: boolean; height: number; entities: number }>(`${args.chainUrl}/verify`)
  if (!verify.valid) throw new Error("sealed archive verification failed")
  const terminus = await fetchJson<ArchiveBlock>(`${args.chainUrl}/head`)
  if (terminus.idx !== verify.height) throw new Error(`archive head ${terminus.idx} != verified height ${verify.height}`)

  const { entities: archiveEntities, chains } = await loadArchive(args)
  if (chains.length !== archiveEntities.length) {
    throw new Error(`archive exported ${archiveEntities.length} entities but ${chains.length} mini-chains`)
  }
  const entityByFp = new Map(archiveEntities.map(entity => [entity.fingerprint, entity]))
  const allBlocks = new Map<number, ArchiveBlock>()
  for (const chain of chains) {
    if (!chain.valid || chain.failedAt !== null) throw new Error(`entity mini-chain ${chain.fingerprint} is invalid at ${chain.failedAt}`)
    if (chain.length !== chain.blocks.length) throw new Error(`entity mini-chain ${chain.fingerprint} length mismatch`)
    if (!entityByFp.has(chain.fingerprint)) throw new Error(`mini-chain for unknown entity ${chain.fingerprint}`)
    let prior = 0
    for (const block of chain.blocks) {
      validateBlock(block, chain.fingerprint)
      if (block.idx <= prior) throw new Error(`entity mini-chain ${chain.fingerprint} is not strictly ordered`)
      prior = block.idx
      if (allBlocks.has(block.idx)) throw new Error(`archive block ${block.idx} appears in more than one mini-chain`)
      allBlocks.set(block.idx, block)
    }
  }
  if (allBlocks.size !== verify.height) throw new Error(`mini-chain union has ${allBlocks.size} blocks, expected ${verify.height}`)
  const entitiesWithBlocks = chains.filter(chain => chain.blocks.length > 0).length
  if (entitiesWithBlocks !== verify.entities) {
    throw new Error(`archive verifier replayed ${verify.entities} entities but mini-chains contain ${entitiesWithBlocks}`)
  }
  for (let idx = 1; idx <= verify.height; idx++) {
    if (!allBlocks.has(idx)) throw new Error(`archive block ${idx} is missing from the mini-chain union`)
  }

  const snapshotTime = Date.parse(snapshot.ts)
  if (!Number.isFinite(snapshotTime)) throw new Error("genesis snapshot has an invalid timestamp")
  const ordered = [...allBlocks.values()].sort((a, b) => a.idx - b.idx)
  const before = ordered.filter(block => Date.parse(block.ts) <= snapshotTime)
  if (!before.length) throw new Error("no archive block predates the genesis snapshot")
  const seamBlock = before.at(-1)!
  const nextBlock = ordered[seamBlock.idx] ?? null
  if (nextBlock && Date.parse(nextBlock.ts) <= snapshotTime) throw new Error("archive/genesis seam is not strict")

  const entities: BedrockEntity[] = []
  const archiveEntitiesAtSeam = new Set<string>()
  let lotsTotal = 0n
  let importedTotal = 0n
  for (const chain of [...chains].sort((a, b) => a.fingerprint.localeCompare(b.fingerprint))) {
    const meta = entityByFp.get(chain.fingerprint)!
    const seamBlocks = chain.blocks.filter(block => block.idx <= seamBlock.idx)
    // The archive endpoint describes its terminal state. An earlier event genesis can
    // legitimately predate entities which were added to the old chain later.
    if (!seamBlocks.length) {
      if (snapshot.actors[chain.fingerprint]) {
        throw new Error(`archive entity ${chain.fingerprint} appears in genesis before its first archive block`)
      }
      continue
    }
    archiveEntitiesAtSeam.add(chain.fingerprint)
    const lots = replayArchiveLots(seamBlocks, seamBlock.idx)
    const lotBalance = sumBedrockLots(lots)
    const actor = snapshot.actors[chain.fingerprint]
    const importedBalance = actor?.balanceBase ?? 0n
    // Some archive-only identities (notably houses) have a mini-chain but no actor row.
    // They may be absent from genesis only when their reconstructed spendable balance is zero.
    if (!actor && lotBalance !== 0n) {
      throw new Error(`archive entity ${chain.fingerprint} has ${lotBalance} unexplained base units but is absent from genesis`)
    }
    if (lotBalance !== importedBalance) {
      throw new Error(`${chain.fingerprint}: archive lots ${lotBalance} != imported genesis ${importedBalance}`)
    }
    const miniHead = seamBlocks.at(-1)!
    entities.push({
      fingerprint: chain.fingerprint,
      label: meta.label,
      entityType: meta.entity_type,
      importedGenesisBalanceBase: importedBalance.toString(),
      terminalMiniChainHead: { block: miniHead.idx, hash: miniHead.hash, ts: miniHead.ts },
      lots,
    })
    lotsTotal += lotBalance
    importedTotal += importedBalance
  }
  if (lotsTotal !== importedTotal) throw new Error(`global reconciliation failed: ${lotsTotal} != ${importedTotal}`)
  for (const actor of Object.values(snapshot.actors)) {
    if (!archiveEntitiesAtSeam.has(actor.fp) && actor.balanceBase !== 0n) {
      throw new Error(`non-archive genesis actor ${actor.fp} has an unexplained balance ${actor.balanceBase}`)
    }
  }

  return {
    schema: BEDROCK_SCHEMA,
    rule: {
      lotCreation: "every positive archive block prints one lot",
      consumption: "LIFO",
      legacyAmountScale: { beforeBlock: LEGACY_BASE_UNIT_HEIGHT, multiplier: "100000000" },
    },
    source: {
      archive: {
        verify: { valid: true, height: verify.height, entities: verify.entities },
        terminus: { block: terminus.idx, hash: terminus.hash, ts: terminus.ts },
      },
      genesisSnapshot: {
        ts: snapshot.ts,
        bytes: snapshotBytes.length,
        sha256: sha256Bytes(snapshotBytes),
        stateHash: actualStateHash,
      },
      eventGenesis: { seq: 0, hash: genesis.hash, ts: genesis.ts },
    },
    seam: {
      archiveThrough: { block: seamBlock.idx, hash: seamBlock.hash, ts: seamBlock.ts },
      nextArchiveBlock: nextBlock ? { block: nextBlock.idx, hash: nextBlock.hash, ts: nextBlock.ts } : null,
      statement: `event genesis imports the exact Amendment 9 lot projection through archive block ${seamBlock.idx}; later archive blocks are dual-written event-era effects`,
    },
    entities,
    reconciliation: {
      entityCount: entities.length,
      lotCount: entities.reduce((sum, entity) => sum + entity.lots.length, 0),
      archiveLotsBalanceBase: lotsTotal.toString(),
      importedGenesisBalanceBase: importedTotal.toString(),
      deltaBase: "0",
    },
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const manifest = await buildBedrockManifest(args)
  // `canonical` sorts every object key recursively; the newline makes the stored artifact text-friendly.
  const bytes = `${canonical(manifest)}\n`
  const digest = sha256Bytes(bytes)
  if (args.check) {
    const existing = await readFile(args.check, "utf8")
    if (existing !== bytes) throw new Error(`${args.check} is not the canonical reconstruction`)
  } else if (args.output) {
    await mkdir(dirname(args.output), { recursive: true })
    await writeFile(args.output, bytes)
  }
  console.log(JSON.stringify({
    schema: manifest.schema,
    seamBlock: manifest.seam.archiveThrough.block,
    entities: manifest.reconciliation.entityCount,
    lots: manifest.reconciliation.lotCount,
    balanceBase: manifest.reconciliation.archiveLotsBalanceBase,
    deltaBase: manifest.reconciliation.deltaBase,
    sha256: digest,
    ...(args.output ? { output: args.output } : {}),
    ...(args.check ? { checked: args.check } : {}),
  }, null, 2))
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
}
