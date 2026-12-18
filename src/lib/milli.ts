/**
 * Reputation is integer milli — ratified by practice 2026-08-15, after the shadow diff caught
 * live and the core disagreeing by exactly ±1 milli on settled judges (twice, both kingdoms,
 * minutes after clean genesis cuts).
 *
 * The core (core/math.ts settleVotes / acceptanceRepMilli) is the REFERENCE implementation:
 * integer milli, floor at every division, remainders burn. Live's float arithmetic computed
 * the same economics in a different order ((stake/W)·L instead of floor(stake·L/W)) and with
 * IEEE rounding instead of floors — sub-milli ghosts that the genesis export's Math.round
 * crossing turned into visible drift.
 *
 * The cure is representational: every live site that MOVES reputation converts to integer
 * milli and computes with the core's exact expressions. Projection to the legacy Float column
 * is safe only inside the stricter injective boundary in `integerProjection.ts`; merely being a
 * JavaScript safe integer is not enough after division by 1,000.
 */
import {
  exactProjectionNumber,
  MAX_FLOAT_INJECTIVE_MILLI,
  projectionSignedAmountFromMilli,
} from "./integerProjection"

export const repToMilli = (raw: number): number => {
  if (!Number.isFinite(raw)) throw new Error("reputation Float must be finite")
  const milli = Math.round(raw * 1000)
  if (!Number.isSafeInteger(milli) || BigInt(Math.abs(milli)) > MAX_FLOAT_INJECTIVE_MILLI ||
      !exactProjectionNumber(projectionSignedAmountFromMilli(BigInt(milli)), raw)) {
    throw new Error("reputation Float is outside the exact integer-milli projection")
  }
  return milli
}

export const milliToRep = (milli: number): number => {
  if (!Number.isSafeInteger(milli)) throw new Error("reputation milli value must be a safe integer")
  return projectionSignedAmountFromMilli(BigInt(milli))
}
