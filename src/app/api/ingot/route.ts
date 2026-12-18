import { NextRequest, NextResponse } from "next/server"
import { commandId } from "@/command/http-idempotency"
import { prisma } from "@/lib/prisma"
import { verifySession } from "@/lib/worldSession"
import { resolveHouse } from "@/lib/house"
import { readForgeInventory } from "@/lib/forgeInventory"
import {
  queueStagingMeltRequest, queuedStagingMeltTokenIds,
  stagingMeltExecution, StagingMeltRequestError,
} from "@/lib/stagingMeltRequest"
import { flipped, foldState, submitCommand } from "../../../command/door"
import { assertExactProjection } from "@/lib/publicFold"
import { dialBool, forgeMinimumWhole } from "@/core/dials"
import { FORGE_PROOF_V3 } from "@/core/forge-receipts"
import { checkForgeRecipient } from "@/lib/forgeRecipient"

/**
 * The forge — POST { token, smelt:{ entityFp, coins, claimTo? } } | { token, melt:{ingotId} }
 * | { token } (record + live-chain inventory).
 *
 * Smelting is the one-way valve: internal coins BURN and the ingot is their story. Nothing
 * flows back in. Phase B mints the ERC-721 against the manifest; melting (later) sheds
 * provenance as an explicit recorded act.
 *
 * CONVERTED 2026-08-19. This route was written for the chain era and never moved at the flip:
 * it read balances from the chain, burned by writing SPEND blocks, and anchored the manifest as
 * a chain ATTESTATION — while the reducer had held `SMELT` (validate AND apply) since Phase 1
 * and EVENTS.md had mapped this very route to it. After the seal that code could only half
 * work: it would create a Postgres ingot row, then throw ChainClosed at the burn, leaving a row
 * for metal that never melted. It was inert only because a flag was unset.
 *
 * Three things the fold now owns that the route used to fake:
 *   - the BALANCE. Read from the chain, it froze at block 24,488 and knows nothing minted since.
 *   - ATOMICITY. Dross burned, then yield burned, then the row updated — three steps that could
 *     fail between, and one comment in the old code cheerfully called the forge "cruel" for it.
 *     One event either lands whole or does not land.
 *   - the DROSS. This rule lived here in JS and in the reducer separately; now only in the reducer.
 *
 * The gate is the FORGE_OPEN *dial*, checked by validate() where a stranger's replay can see it,
 * not an env var that would enforce at the door and vanish on re-fold.
 */

const cors = (d: unknown, s = 200) => { const r = NextResponse.json(d as object, { status: s }); r.headers.set("Access-Control-Allow-Origin", "*"); return r }
export async function OPTIONS() { return new NextResponse(null, { status: 204, headers: { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST" } }) }

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}))
  const sub = verifySession(body.token)
  if (!sub) return cors({ error: "session invalid or expired — sign in again" }, 401)
  const h = await resolveHouse(sub)
  if (!h) return cors({ error: "no house — the forge smelts only for housed humans" }, 409)
  const houseAnchor = h.fingerprint ?? h.id
  if (!houseAnchor) return cors({ error: "house anchor is incomplete" }, 409)
  const houseFp: string = houseAnchor
  let state: ReturnType<typeof foldState>
  try {
    state = foldState()
  } catch (error) {
    return cors({
      error: `canonical fold state is unavailable: ${error instanceof Error ? error.message : String(error)}`,
      source: "canonical-fold",
    }, 503)
  }
  if (!state || state.houses[h.id]?.keyFp !== houseFp) {
    return cors({ error: "canonical fold state is unavailable or disagrees with this House", source: "canonical-fold" }, 503)
  }
  let forgePolicy: { source: "canonical-fold"; recordSeq: number; open: boolean; minimumWhole: number }
  try {
    forgePolicy = {
      source: "canonical-fold",
      recordSeq: state.seq,
      open: dialBool(state.dials, "FORGE_OPEN"),
      minimumWhole: forgeMinimumWhole(state.dials),
    }
  } catch (error) {
    return cors({
      error: `canonical Forge policy is unavailable: ${error instanceof Error ? error.message : String(error)}`,
      source: "canonical-fold", recordSeq: state.seq,
    }, 503)
  }
  const ingotIds = Object.values(state.ingots).filter(ingot => ingot.houseId === h.id).map(ingot => ingot.id)

  const inventory = async () => {
    const rows = await prisma.ingot.findMany({ where: { houseId: houseFp }, orderBy: { serial: "desc" } })
    assertExactProjection(ingotIds, rows.map(row => row.id), "House ingot")
    const result = await readForgeInventory(rows, state)
    return {
      ...result,
      // Lower-level chain inventory can never replace authenticated/canonical identity or policy.
      house: houseFp,
      forgePolicy,
      execution: stagingMeltExecution(result.chain.chainId),
      queuedMeltTokenIds: queuedStagingMeltTokenIds(),
    }
  }

  if (body.melt) {
    // Do not destroy the external asset while this instance cannot admit the eventual finalized
    // receipt. This is an availability guard, not owner authority; the contract still decides
    // who may melt.
    if (!flipped()) return cors({ error: "the record door is closed; no melt was queued" }, 503)
    const ingotId = typeof body.melt.ingotId === "string" ? body.melt.ingotId : ""
    let current: Awaited<ReturnType<typeof inventory>>
    try {
      current = await inventory()
    } catch (error) {
      return cors({
        error: `Forge inventory projection is unavailable: ${error instanceof Error ? error.message : String(error)}`,
        source: "canonical-fold", recordSeq: state.seq,
      }, 503)
    }
    const item = current.ingots.find(ingot => ingot.id === ingotId)
    if (!item) return cors({ error: "that ingot does not belong to this House" }, 404)
    try {
      const queued = queueStagingMeltRequest({ item, houseFp, requestId: commandId(request) ?? crypto.randomUUID() })
      return cors({
        ok: true,
        tokenId: item.tokenId,
        moltYield: item.moltYield,
        queued: true,
        replayed: queued.replayed,
        note: "staging owner action queued; the isolated Sepolia executor will melt the NFT and finalized receipt admission will close the record",
      }, 202)
    } catch (error) {
      if (error instanceof StagingMeltRequestError) return cors({ error: error.message }, error.status)
      throw error
    }
  }

  if (body.checkClaimTo !== undefined) {
    // Read-only: the Window asks before it shows the confirm tap. Nothing is submitted.
    const checked = await checkForgeRecipient(state.dials, body.checkClaimTo)
    if (!checked.ok) return cors({ error: checked.error, recipient: { address: body.checkClaimTo, accepts: false } }, checked.status)
    return cors({ ok: true, recipient: { address: checked.address, accepts: true, kind: checked.kind } })
  }

  if (!(body.smelt || body.cast)) {
    try {
      return cors(await inventory())
    } catch (error) {
      return cors({
        error: `Forge inventory projection is unavailable: ${error instanceof Error ? error.message : String(error)}`,
        source: "canonical-fold", recordSeq: state.seq,
      }, 503)
    }
  }

  if (!flipped()) return cors({ error: "the command door is closed on this instance" }, 503)

  const { entityFp, coins, claimTo } = body.smelt || body.cast
  const wholeText = typeof coins === "number"
    ? (Number.isSafeInteger(coins) ? String(coins) : null)
    : (typeof coins === "string" && /^[1-9][0-9]*$/.test(coins) && BigInt(coins) <= BigInt(Number.MAX_SAFE_INTEGER) ? coins : null)
  // A smelt is irreversible. Never make the caller's amount valid by rounding it: doing so would
  // let a request for 2.9 coins silently burn 2. Canonical text validation also refuses coercions
  // such as true, "02", or "2e0" before anything reaches the command door.
  if (typeof entityFp !== "string" || !entityFp || !wholeText) return cors({ error: "smelt needs entityFp and a whole number of coins" }, 400)

  if (claimTo !== undefined && claimTo !== null && claimTo !== "" && dialBool(state.dials, FORGE_PROOF_V3)) {
    const checked = await checkForgeRecipient(state.dials, claimTo)
    if (!checked.ok) return cors({ error: checked.error }, checked.status)
  }

  // Everything else — the dials, house ownership of the entity, the recorded floor, sufficient
  // balance, the dross split, the burn — is the reducer's. The door only asks.
  const r = await submitCommand("SMELT", houseFp, {
    entityFp, coinsWhole: wholeText, ...(claimTo ? { claimTo: String(claimTo) } : {}),
  }, commandId(request))
  if (!r.accepted) return cors({ error: `the kingdom refused the cast: ${r.reason}` }, 409)
  if (typeof r.seq !== "number" || !Number.isSafeInteger(r.seq) || r.seq <= 0) {
    // The irreversible record action succeeded. Never return a failure that invites a second burn.
    return cors({
      ok: true, ingot: null, projectionPending: true,
      note: "the SMELT entered the record; its inventory projection is catching up — do not resubmit it",
    }, 202)
  }

  // The accepted record sequence is the ingot identity. Looking up "latest for this agent" could
  // return a different concurrent cast even though the writer itself is perfectly serialized.
  const cast = await prisma.ingot.findUnique({ where: { id: `ingot:${r.seq}` } })
  if (!cast || cast.houseId !== houseFp || cast.entityFp !== entityFp) {
    return cors({
      ok: true, sourceSequence: r.seq, ingot: null, projectionPending: true,
      note: "the SMELT entered the record; its inventory projection is catching up — do not resubmit it",
    }, 202)
  }
  const manifest = cast ? JSON.parse(cast.manifest) : null
  return cors({
    ok: true,
    ingot: cast ? {
      serial: cast.serial,
      sourceSequence: manifest?.logAtSmelt?.seq ?? null,
      coins: Number(cast.coins),
      entity: cast.entityLabel,
      status: cast.status,
      claimTo: cast.claimTo,
      manifestHash: cast.manifestHash,
      manifest,
    } : null,
    note: "smelted — the coins are burned in the fold and the ingot IS their story (recorded dross paid)",
  }, 201)
}
