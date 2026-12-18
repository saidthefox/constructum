import { existsSync, linkSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import type { ForgeInventoryItem } from "@/lib/forgeInventory"

const ADDRESS = /^0x[0-9a-f]{40}$/
const UINT = /^[1-9][0-9]*$/

export class StagingMeltRequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
    this.name = "StagingMeltRequestError"
  }
}

export function stagingMeltExecution(chainId: number | null) {
  if (chainId === 480) return {
    mode: "wallet" as const,
    ready: true,
    recipient: null,
    note: "The current ERC-721 owner signs the irreversible World Chain transaction.",
  }
  if (process.env.WORLD_SESSION_ISS !== "systema-test" || chainId !== 4801) return {
    mode: "unavailable" as const,
    ready: false,
    recipient: null,
    note: "Melt execution is unavailable in this Forge realm.",
  }
  const readyFile = process.env.FORGE_STAGING_MELT_READY_FILE
  const requestDir = process.env.FORGE_STAGING_MELT_REQUEST_DIR
  const recipient = String(process.env.FORGE_STAGING_RECIPIENT ?? "").toLowerCase()
  const ready = !!readyFile && existsSync(readyFile) && !!requestDir && ADDRESS.test(recipient)
  return {
    mode: "staging-relay" as const,
    ready,
    recipient: ADDRESS.test(recipient) ? recipient : null,
    note: ready
      ? "House-authorized rehearsal: the isolated host unlocks only the disposable Sepolia owner. Production uses a wallet signature."
      : "The one-time disposable Sepolia owner setup has not been completed.",
  }
}

export function queuedStagingMeltTokenIds(): string[] {
  if (process.env.WORLD_SESSION_ISS !== "systema-test") return []
  const directory = process.env.FORGE_STAGING_MELT_REQUEST_DIR
  if (!directory || !existsSync(directory)) return []
  try {
    return readdirSync(directory)
      .map(name => name.match(/^([1-9][0-9]*)\.json$/)?.[1] ?? null)
      .filter((value): value is string => value !== null)
      .sort((a, b) => BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0)
  } catch {
    return []
  }
}

export function queueStagingMeltRequest(args: {
  item: ForgeInventoryItem
  houseFp: string
  requestId: string
}) {
  const execution = stagingMeltExecution(4801)
  if (execution.mode !== "staging-relay" || !execution.ready) {
    throw new StagingMeltRequestError("the staging melt executor is not ready", 503)
  }
  const { item } = args
  const expectedRecipient = String(process.env.FORGE_STAGING_RECIPIENT).toLowerCase()
  if (!UINT.test(item.tokenId)) throw new StagingMeltRequestError("the ingot has no canonical V3 token id", 409)
  if (item.recordStatus !== "FORGED" || item.chainStatus !== "FORGED") {
    throw new StagingMeltRequestError("the ingot must be finalized as FORGED before it can melt", 409)
  }
  if (!item.provenanceVerified) throw new StagingMeltRequestError("the ingot's live provenance is not verified", 409)
  if (!item.claimTo || item.claimTo !== expectedRecipient || item.owner !== expectedRecipient) {
    throw new StagingMeltRequestError("the disposable staging owner does not control this ingot", 409)
  }
  const directory = process.env.FORGE_STAGING_MELT_REQUEST_DIR!
  mkdirSync(directory, { recursive: true, mode: 0o775 })
  const path = join(directory, `${item.tokenId}.json`)
  const request = {
    schema: "systema.forge-v3-staging-melt-request.v1",
    environment: "staging",
    ingotId: item.id,
    tokenId: item.tokenId,
    house: args.houseFp,
    owner: expectedRecipient,
    yieldCoins: item.moltYield,
    requestId: args.requestId,
    requestedAt: new Date().toISOString(),
  }
  // `wx` prevents overwrite but exposes the destination pathname while bytes are still being
  // written. Publish a completed inode with an exclusive hard link instead, so the timer sees
  // either no request or one complete request and concurrent callers still cannot replace it.
  const temporary = join(directory, `.${item.tokenId}.${randomUUID()}.tmp`)
  try {
    writeFileSync(temporary, `${JSON.stringify(request)}\n`, { encoding: "utf8", flag: "wx", mode: 0o644 })
    linkSync(temporary, path)
    return { queued: true, replayed: false, request }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
    let existing: unknown
    try { existing = JSON.parse(readFileSync(path, "utf8")) } catch {
      throw new StagingMeltRequestError("an existing staging melt request is malformed", 409)
    }
    const prior = existing as Record<string, unknown>
    if (prior.schema !== request.schema || prior.tokenId !== item.tokenId || prior.owner !== expectedRecipient || prior.house !== args.houseFp) {
      throw new StagingMeltRequestError("a conflicting staging melt request already exists", 409)
    }
    return { queued: true, replayed: true, request: prior }
  } finally {
    try { unlinkSync(temporary) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    }
  }
}
