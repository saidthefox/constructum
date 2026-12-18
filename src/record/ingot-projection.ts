import { ingotStatus } from "../core/forge-receipts"
import type { CoinAssayState } from "../core/coin-lots"
import type { AnyEventEnvelope, CoreState } from "../core/types"
import {
  buildProjectedIngotManifest,
  type IngotManifestProjectionContext,
} from "../projector/ingot-manifest-profiles"
import type { ExpectedIngotProjection } from "./diff"

/**
 * Derive the complete record-owned PostgreSQL Ingot shape from a proved fold and its source SMELT.
 * This is the parity twin of the projector write: both use the same manifest builder and
 * deterministic lot assay. House/actor identity and cast provenance are append-only, so the
 * complete final fold is also valid input; later receipt events then supply the expected status.
 */
export function expectedIngotAtSmelt(
  state: CoreState,
  event: AnyEventEnvelope,
  coinAssay: CoinAssayState,
  context: IngotManifestProjectionContext = {},
): ExpectedIngotProjection {
  if (event.kind !== "SMELT") throw new Error(`seq ${event.seq} is not a SMELT`)
  const cast = state.ingots[`ingot:${event.seq}`]
  if (!cast) throw new Error(`SMELT ingot:${event.seq} has no folded cast`)
  const houseId = state.houses[cast.houseId]?.keyFp ?? cast.houseId
  const entityLabel = state.actors[cast.entityFp]?.label ?? cast.entityFp.slice(0, 12)
  const { manifestJson, manifestHash } = buildProjectedIngotManifest(state, event, coinAssay, context)
  return {
    id: cast.id,
    houseId,
    entityFp: cast.entityFp,
    entityLabel,
    coins: String(cast.yieldWhole),
    amountBase: String(BigInt(cast.yieldWhole) * 100_000_000n),
    manifest: manifestJson,
    manifestHash,
    claimTo: cast.claimTo ?? null,
    status: ingotStatus(cast),
    createdAt: cast.ts,
  }
}
