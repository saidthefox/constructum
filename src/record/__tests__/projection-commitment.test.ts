import { describe, expect, it } from "vitest"
import {
  canonicalDecimalString,
  canonicalProjectionJsonWire,
  milliDecimalString,
  projectionFieldCommitment,
} from "../projection-commitment"

const commitment = (
  model = "Entry",
  key: readonly (readonly [string, string | null])[] = [["id", "entry:1"]],
  field = "scopeJustification",
  type: "text" | "json" = "text",
  value: string | null = "why",
) => projectionFieldCommitment(model, key, field, type, value)

describe("diagnostics projection commitments", () => {
  it("binds model, ordered natural key, field, type, nullness, and UTF-8 bytes", () => {
    const base = commitment()
    expect(base).toMatch(/^[0-9a-f]{64}$/)
    for (const changed of [
      commitment("Definition"),
      commitment("Entry", [["id", "entry:2"]]),
      commitment("Entry", [["entryId", "entry:1"]]),
      commitment("Entry", [["id", "entry:1"], ["version", "1"]]),
      commitment("Entry", [["id", "entry:1"]], "canonicalName"),
      commitment("Entry", [["id", "entry:1"]], "scopeJustification", "json"),
      commitment("Entry", [["id", "entry:1"]], "scopeJustification", "text", null),
      commitment("Entry", [["id", "entry:1"]], "scopeJustification", "text", ""),
      commitment("Entry", [["id", "entry:1"]], "scopeJustification", "text", "why\u0000"),
      commitment("Entry", [["id", "entry:1"]], "scopeJustification", "text", "why🙂"),
    ]) expect(changed).not.toBe(base)
  })

  it("cannot collide by moving delimiters between a key, field, or value", () => {
    expect(commitment("A:B", [["c", "d"]], "e", "text", "f"))
      .not.toBe(commitment("A", [["B:c", "d:e"]], "f", "text", ""))
    expect(commitment("A", [["x", "a:b"]], "c", "text", "d"))
      .not.toBe(commitment("A", [["x", "a"]], "b:c", "text", "d"))
  })

  it("normalizes decimal strings exactly without Number coercion", () => {
    expect(canonicalDecimalString("1.2300")).toBe("1.23")
    expect(canonicalDecimalString("1e-3")).toBe("0.001")
    expect(canonicalDecimalString("100e2")).toBe("10000")
    expect(canonicalDecimalString("900719925474099100000000000000000000000000000000000000"))
      .toBe("900719925474099100000000000000000000000000000000000000")
    expect(milliDecimalString(9_007_199_254_740_991n)).toBe("9007199254740.991")
    expect(() => canonicalDecimalString("-0")).toThrow(/negative zero/)
    expect(() => canonicalDecimalString("NaN")).toThrow(/finite canonical decimal/)
    expect(() => canonicalDecimalString("01")).toThrow(/finite canonical decimal/)
  })

  it("canonicalizes JSON key order and rejects lossy JSON numbers", () => {
    expect(canonicalProjectionJsonWire({ b: [true, null], a: "x" }))
      .toBe(canonicalProjectionJsonWire({ a: "x", b: [true, null] }))
    expect(() => canonicalProjectionJsonWire(-0)).toThrow(/unsafe JSON number/)
    expect(() => canonicalProjectionJsonWire(Number.MAX_SAFE_INTEGER + 1)).toThrow(/unsafe JSON number/)
    expect(() => canonicalProjectionJsonWire(Number.NaN)).toThrow(/unsafe JSON number/)
  })
})
