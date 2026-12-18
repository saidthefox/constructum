import { timingSafeEqual } from "node:crypto"

/** Bearer capabilities are independent secrets, not human passwords. Refuse absent, short, or
 * non-string configuration and compare exact bytes without an early content-dependent exit. */
export function matchesCapability(supplied: unknown, expected: string | undefined): boolean {
  if (typeof supplied !== "string" || typeof expected !== "string") return false
  if (Buffer.byteLength(expected, "utf8") < 32) return false
  const actualBytes = Buffer.from(supplied, "utf8")
  const expectedBytes = Buffer.from(expected, "utf8")
  return actualBytes.length === expectedBytes.length && timingSafeEqual(actualBytes, expectedBytes)
}
