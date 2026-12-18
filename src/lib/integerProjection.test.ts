import { describe, expect, it } from "vitest"
import {
  exactProjectionNumber,
  MAX_FLOAT_INJECTIVE_MILLI,
  projectionSignedAmountFromMilli,
  projectionStakeFromMilli,
} from "./integerProjection"

describe("canonical integer-milli Float projection", () => {
  it("accepts the complete injective boundary and rejects the first collapsing pair", () => {
    const boundary = projectionSignedAmountFromMilli(MAX_FLOAT_INJECTIVE_MILLI)
    const previous = projectionSignedAmountFromMilli(MAX_FLOAT_INJECTIVE_MILLI - 1n)
    expect(exactProjectionNumber(boundary, previous)).toBe(false)

    const firstLossy = Number(MAX_FLOAT_INJECTIVE_MILLI + 1n) / 1000
    const secondLossy = Number(MAX_FLOAT_INJECTIVE_MILLI + 2n) / 1000
    expect(Object.is(firstLossy, secondLossy)).toBe(true)
    expect(() => projectionSignedAmountFromMilli(MAX_FLOAT_INJECTIVE_MILLI + 1n))
      .toThrow(/injective integer-milli range/)
    expect(() => projectionSignedAmountFromMilli(-MAX_FLOAT_INJECTIVE_MILLI - 1n))
      .toThrow(/injective integer-milli range/)
  })

  it("keeps signed standing separate from non-negative stake parsing", () => {
    expect(projectionSignedAmountFromMilli(-1250n)).toBe(-1.25)
    expect(projectionStakeFromMilli("1250")).toBe(1.25)
    expect(() => projectionStakeFromMilli(-1n)).toThrow(/non-negative/)
    expect(() => projectionStakeFromMilli("1e3")).toThrow(/canonical/)
  })

  it("rejects non-finite or merely close projection values", () => {
    expect(exactProjectionNumber(1, 1)).toBe(true)
    expect(exactProjectionNumber(1, 1 + Number.EPSILON)).toBe(false)
    expect(exactProjectionNumber(Number.NaN, Number.NaN)).toBe(false)
    expect(exactProjectionNumber(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY)).toBe(false)
  })
})
