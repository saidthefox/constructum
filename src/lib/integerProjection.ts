/**
 * Exact boundary between canonical integer-milli state and legacy PostgreSQL/JSON Float views.
 *
 * A bigint can be a safe JavaScript integer and still lose identity after division by 1,000.
 * Below magnitude 2^43, binary64 spacing is at most 2^-10, which is smaller than one milli.
 * The inclusive boundary is distinct from its in-range neighbour; immediately above it,
 * adjacent milli integers begin collapsing to the same Float.
 */
export const MAX_FLOAT_INJECTIVE_MILLI = (1n << 43n) * 1000n

export function projectionStakeFromMilli(value: bigint | string, label = "vote stake"): number {
  const milli = typeof value === "bigint"
    ? value
    : /^[0-9]+$/.test(value) ? BigInt(value) : null
  if (milli === null || milli < 0n || milli > MAX_FLOAT_INJECTIVE_MILLI) {
    throw new Error(`${label} is not a canonical non-negative Float-injective integer-milli amount`)
  }
  return Number(milli) / 1000
}

export function projectionSignedAmountFromMilli(value: bigint, label = "signed amount"): number {
  if (value < -MAX_FLOAT_INJECTIVE_MILLI || value > MAX_FLOAT_INJECTIVE_MILLI) {
    throw new Error(`${label} is outside PostgreSQL Float's injective integer-milli range`)
  }
  return Number(value) / 1000
}

export const exactProjectionNumber = (left: number, right: number): boolean =>
  Number.isFinite(left) && Number.isFinite(right) && Object.is(left, right)
