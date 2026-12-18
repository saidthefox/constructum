import { describe, expect, it } from "vitest"
import { staleLaw } from "../systema-verify"

/**
 * THE ABSTENTION MUST STAY NARROW.
 *
 * `staleLaw` decides whether a fold failure is reported as INCONCLUSIVE (a statement about the
 * tool) instead of FAILED (an accusation against the record). That distinction protects the
 * kingdom from being libelled by an out-of-date clone — and the same mechanism, widened, would
 * turn the verifier into something that never reports a real problem. This is a same-repository
 * invariant, so it always runs in the portable unit suite.
 */
describe("staleLaw — which failures are the tool's fault", () => {
  it("abstains only when this verifier lacks the needed fact or decision rulebook", () => {
    expect(staleLaw("reducer refused: invalid event in log at seq 23145: unknown event kind: ALIAS_REVOKED")).toBe(true)
    expect(staleLaw("ruleset artifact unavailable: " + "a".repeat(64))).toBe(true)
  })

  it("abstains when an accepted policy fact names a ruleset this copy does not carry", () => {
    // The exact verdict the published verifier gave on the production record on 2026-10-05:
    // Amendment 15's ruleset became active at seq 16,802 and the verifier predates it.
    expect(staleLaw(
      "recorded active ruleset 5c529ff6cdc2cfd656fc3b9d70939f975146a5d248e06fa11285ba25797e10b6 is unavailable",
    )).toBe(true)
  })

  it("does NOT abstain on any real finding", () => {
    for (const real of [
      "hash mismatch at seq 400",
      "reducer refused: you cannot judge your own act (Law 15)",
      "signature verification failed",
      "entityPrev does not link to this actor's previous event",
      "seq gap: expected 12, got 14",
      "reducer refused: no filing slots (A7 7C)",
      "ruleset " + "b".repeat(64) + " refused its decision proof: state hash mismatch",
      "recorded active ruleset not-a-hash is unavailable",
      undefined,
    ]) {
      expect(staleLaw(real), `must remain a FINDING: ${real}`).toBe(false)
    }
  })
})
