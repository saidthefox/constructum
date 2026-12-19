import { existsSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import {
  AMENDMENT_17_RULESETS, AMENDMENT_18_RULESETS, AMENDMENT_19_RULESETS, amendment17AtNextSeq, amendment17InForce, amendment18AtNextSeq,
  amendment18InForce, amendment19AtNextSeq, amendment19InForce, dialsAtNextSeq, type NextSeqState,
  AMENDMENT_21_RULESETS, amendment21InForce,
} from "./nextSeqDials"
import { LEGACY_PROTOCOL_V2_RULESET_HASH, PROTOCOL_V2_ACTIVE_RULESET } from "../core/ruleset-policy"

const A17 = { AMENDMENT_17_VERSION: 1, CORRECT_AWARD_BASE: 100_000_000, CORRECT_AWARD_REP_MILLI: 1000 }
const A18 = { ...A17, AMENDMENT_18_VERSION: 1, MARKET_ROUND_CAP: 3 }
const RETAINED_A17 = "4482e35e9efcd9ed2f6462108ae83138c0b5c82c8049a605937de7b9e8afbaaf"
const RETAINED_A18 = "db8c6f501402fbb3ae14a63f9632331a3b2cf9021516a5452cd980541cfd57b2"
const A19 = { ...A18, AMENDMENT_19_VERSION: 1 }
const RETAINED_A19 = "48c5702b860c799196945d6b1ba186154a27404afd44273facf5bc4183246c8b"
const RETAINED_A21 = "ac5d1943041015a373178aceca6d7f19c2be88df576bffcd25a515ee5a6f6691" // Amendment 21 (draft): carries 17-19

describe("dialsAtNextSeq — the dials the core judges the next command under", () => {
  it("applies every activation due by seq + 1, in order, and none after; the state is untouched", () => {
    const state: NextSeqState = {
      seq: 10,
      dials: { A: 1, B: 1 },
      pendingActivations: [
        { seq: 9, id: "x", dials: { A: 2 } },
        { seq: 11, id: "y", dials: { A: 3, C: true } },
        { seq: 12, id: "z", dials: { B: 9 } },
      ],
    }
    const before = JSON.stringify(state)
    expect(dialsAtNextSeq(state)).toEqual({ A: 3, B: 1, C: true })
    expect(JSON.stringify(state)).toBe(before)
  })
  it("reads Amendment 17 in force, activating at the next seq, or not yet", () => {
    expect(amendment17AtNextSeq({ seq: 5, dials: A17, pendingActivations: [] })).toBe(true)
    expect(amendment17AtNextSeq({ seq: 5, dials: {}, pendingActivations: [{ seq: 6, id: "a17", dials: A17 }] })).toBe(true)
    expect(amendment17AtNextSeq({ seq: 5, dials: {}, pendingActivations: [{ seq: 7, id: "a17", dials: A17 }] })).toBe(false)
    expect(amendment17AtNextSeq({ seq: 5, dials: {}, pendingActivations: [] })).toBe(false)
    expect(amendment17AtNextSeq(null)).toBe(false)
  })
})

describe("amendment17InForce — the one predicate the trailer guard, orient and the one filing's gate read", () => {
  const A17_HASH = "a".repeat(64)
  const ROSTER = new Set([A17_HASH])
  const selecting = (hash: string | undefined, dials: Record<string, unknown>, pending: NextSeqState["pendingActivations"] = []): NextSeqState =>
    ({ seq: 5, dials: { ...(hash ? { [PROTOCOL_V2_ACTIVE_RULESET]: hash } : {}), ...dials }, pendingActivations: pending })
  it("is in force only when the selected ruleset carries the amendment AND its dial is in force at the next seq", () => {
    expect(amendment17InForce(selecting(A17_HASH, A17), ROSTER)).toBe(true)
    expect(amendment17InForce(selecting(A17_HASH, {}, [{ seq: 6, id: "a17", dials: A17 }]), ROSTER)).toBe(true)
    expect(amendment17InForce(selecting(A17_HASH, {}, [{ seq: 7, id: "a17", dials: A17 }]), ROSTER)).toBe(false) // the DIAL_SET window
    expect(amendment17InForce(selecting(A17_HASH, {}), ROSTER)).toBe(false)
    // the dial recorded, the selector set back to the Amendment 16 ruleset (the rollback): not in force
    expect(amendment17InForce(selecting("5b95185d8c484b8d07e65c7376a9db757e6fa67867e3e433aef12758f40e7ff9", A17), ROSTER)).toBe(false)
    expect(amendment17InForce(selecting(undefined, A17), ROSTER)).toBe(false) // the legacy fallback
    expect(amendment17InForce(selecting(undefined, A17), new Set([LEGACY_PROTOCOL_V2_RULESET_HASH]))).toBe(true)
    expect(amendment17InForce(selecting("not a hash", A17), ROSTER)).toBe(false)
    expect(amendment17InForce(null, ROSTER)).toBe(false)
  })
  it("reads the roster as built: the retained Amendment 17 ruleset and the Amendment 18 and 19 ones that carry it, in force only where the record selects one and its dial", () => {
    expect([...AMENDMENT_17_RULESETS]).toEqual([RETAINED_A17, RETAINED_A18, RETAINED_A19, RETAINED_A21])
    for (const retained of AMENDMENT_17_RULESETS) {
      expect(existsSync(join(__dirname, "..", "..", "rulesets", retained, "manifest.json")), retained).toBe(true)
      expect(amendment17InForce(selecting(retained, A17)), retained).toBe(true)
      expect(amendment17InForce(selecting(retained, {})), retained).toBe(false)
    }
    // the Amendment 18 ruleset selected with Amendment 17's dial alone: Amendment 17 in force, as before its own activation
    expect(amendment17InForce(selecting(RETAINED_A18, A17))).toBe(true)
    expect(amendment17InForce(selecting(A17_HASH, A17))).toBe(false)
    expect(amendment17InForce(selecting(undefined, A17))).toBe(false) // the legacy fallback carries no Amendment 17
  })
})

describe("amendment18InForce — for the readers that will serve Amendment 18's words", () => {
  const A18_HASH = "b".repeat(64)
  const ROSTER = new Set([A18_HASH])
  const selecting = (hash: string | undefined, dials: Record<string, unknown>, pending: NextSeqState["pendingActivations"] = []): NextSeqState =>
    ({ seq: 5, dials: { ...(hash ? { [PROTOCOL_V2_ACTIVE_RULESET]: hash } : {}), ...dials }, pendingActivations: pending })
  it("reads Amendment 18 in force at the next seq, as amendment17AtNextSeq reads Amendment 17", () => {
    expect(amendment18AtNextSeq({ seq: 5, dials: A18, pendingActivations: [] })).toBe(true)
    expect(amendment18AtNextSeq({ seq: 5, dials: A17, pendingActivations: [{ seq: 6, id: "a18", dials: A18 }] })).toBe(true)
    expect(amendment18AtNextSeq({ seq: 5, dials: A17, pendingActivations: [{ seq: 7, id: "a18", dials: A18 }] })).toBe(false)
    expect(amendment18AtNextSeq({ seq: 5, dials: A17, pendingActivations: [] })).toBe(false)
    expect(amendment18AtNextSeq(null)).toBe(false)
  })
  it("is in force only with both: the selected ruleset carries the amendment AND its dial is in force at the next seq", () => {
    expect(amendment18InForce(selecting(A18_HASH, A18), ROSTER)).toBe(true)
    expect(amendment18InForce(selecting(A18_HASH, A17, [{ seq: 6, id: "a18", dials: A18 }]), ROSTER)).toBe(true)
    expect(amendment18InForce(selecting(A18_HASH, A17, [{ seq: 7, id: "a18", dials: A18 }]), ROSTER)).toBe(false) // the DIAL_SET window
    expect(amendment18InForce(selecting(A18_HASH, A17), ROSTER)).toBe(false) // the ruleset selected, the dial not yet set
    expect(amendment18InForce(selecting(A18_HASH, {}), ROSTER)).toBe(false)
    // the dial recorded, the selector set back to the Amendment 17 ruleset (the rollback): not in force
    expect(amendment18InForce(selecting(RETAINED_A17, A18), ROSTER)).toBe(false)
    expect(amendment18InForce(selecting(undefined, A18), ROSTER)).toBe(false) // the legacy fallback
    expect(amendment18InForce(selecting(undefined, A18), new Set([LEGACY_PROTOCOL_V2_RULESET_HASH]))).toBe(true)
    expect(amendment18InForce(selecting("not a hash", A18), ROSTER)).toBe(false)
    expect(amendment18InForce(null, ROSTER)).toBe(false)
  })
  it("reads the roster as built: the retained Amendment 18 ruleset and the Amendment 19 one that carries it, both carrying Amendment 17 too", () => {
    expect([...AMENDMENT_18_RULESETS]).toEqual([RETAINED_A18, RETAINED_A19, RETAINED_A21])
    for (const retained of AMENDMENT_18_RULESETS) {
      expect(existsSync(join(__dirname, "..", "..", "rulesets", retained, "manifest.json")), retained).toBe(true)
      expect(amendment18InForce(selecting(retained, A18)), retained).toBe(true)
      expect(amendment17InForce(selecting(retained, A18)), retained).toBe(true)
      expect(amendment18InForce(selecting(retained, A17)), retained).toBe(false)
    }
    expect(amendment18InForce(selecting(RETAINED_A18, A18))).toBe(true)
    expect(amendment17InForce(selecting(RETAINED_A18, A18))).toBe(true)
    expect(amendment18InForce(selecting(RETAINED_A18, A17))).toBe(false) // selected, Amendment 18's dial not set: Amendment 17's rules
    expect(amendment18InForce(selecting(RETAINED_A17, A18))).toBe(false) // the Amendment 17 ruleset cannot carry it
    expect(amendment18InForce(selecting(undefined, A18))).toBe(false)
  })
})

describe("amendment19InForce — for the readers that say what a raid opened now risks", () => {
  const A19_HASH = "c".repeat(64)
  const ROSTER = new Set([A19_HASH])
  const selecting = (hash: string | undefined, dials: Record<string, unknown>, pending: NextSeqState["pendingActivations"] = []): NextSeqState =>
    ({ seq: 5, dials: { ...(hash ? { [PROTOCOL_V2_ACTIVE_RULESET]: hash } : {}), ...dials }, pendingActivations: pending })
  it("reads Amendment 19 in force at the next seq, as amendment18AtNextSeq reads Amendment 18", () => {
    expect(amendment19AtNextSeq({ seq: 5, dials: A19, pendingActivations: [] })).toBe(true)
    expect(amendment19AtNextSeq({ seq: 5, dials: A18, pendingActivations: [{ seq: 6, id: "a19", dials: A19 }] })).toBe(true)
    expect(amendment19AtNextSeq({ seq: 5, dials: A18, pendingActivations: [{ seq: 7, id: "a19", dials: A19 }] })).toBe(false)
    expect(amendment19AtNextSeq({ seq: 5, dials: A18, pendingActivations: [] })).toBe(false)
    expect(amendment19AtNextSeq(null)).toBe(false)
  })
  it("is in force only with both: the selected ruleset carries the amendment AND its dial is in force at the next seq", () => {
    expect(amendment19InForce(selecting(A19_HASH, A19), ROSTER)).toBe(true)
    expect(amendment19InForce(selecting(A19_HASH, A18, [{ seq: 6, id: "a19", dials: A19 }]), ROSTER)).toBe(true)
    expect(amendment19InForce(selecting(A19_HASH, A18, [{ seq: 7, id: "a19", dials: A19 }]), ROSTER)).toBe(false) // the DIAL_SET window
    expect(amendment19InForce(selecting(A19_HASH, A18), ROSTER)).toBe(false) // the ruleset selected, the dial not yet set
    expect(amendment19InForce(selecting(A19_HASH, {}), ROSTER)).toBe(false)
    // the dial recorded, the selector set back to the Amendment 18 ruleset (the rollback): not in force
    expect(amendment19InForce(selecting(RETAINED_A18, A19), ROSTER)).toBe(false)
    expect(amendment19InForce(selecting(undefined, A19), ROSTER)).toBe(false) // the legacy fallback
    expect(amendment19InForce(selecting(undefined, A19), new Set([LEGACY_PROTOCOL_V2_RULESET_HASH]))).toBe(true)
    expect(amendment19InForce(selecting("not a hash", A19), ROSTER)).toBe(false)
    expect(amendment19InForce(null, ROSTER)).toBe(false)
  })
  it("reads the roster as built: the retained Amendment 19 ruleset alone, which carries Amendments 17 and 18 too", () => {
    expect([...AMENDMENT_19_RULESETS]).toEqual([RETAINED_A19, RETAINED_A21])
    expect(existsSync(join(__dirname, "..", "..", "rulesets", RETAINED_A19, "manifest.json"))).toBe(true)
    expect(amendment19InForce(selecting(RETAINED_A19, A19))).toBe(true)
    expect(amendment18InForce(selecting(RETAINED_A19, A19))).toBe(true)
    expect(amendment17InForce(selecting(RETAINED_A19, A19))).toBe(true)
    expect(amendment19InForce(selecting(RETAINED_A19, A18))).toBe(false) // selected, Amendment 19's dial not set: Amendment 18's rules
    expect(amendment18InForce(selecting(RETAINED_A19, A18))).toBe(true) // …which stay in force under it
    expect(amendment19InForce(selecting(RETAINED_A18, A19))).toBe(false) // the Amendment 18 ruleset cannot carry it
    expect(amendment19InForce(selecting(undefined, A19))).toBe(false)
  })
})

describe("amendment21InForce — for the readers that say how a market rules and how a screen filed now is judged", () => {
  const A21 = { ...A19, AMENDMENT_21_VERSION: 1 }
  const selecting = (hash: string | undefined, dials: Record<string, unknown>, pending: NextSeqState["pendingActivations"] = []): NextSeqState =>
    ({ seq: 5, dials: { ...(hash ? { [PROTOCOL_V2_ACTIVE_RULESET]: hash } : {}), ...dials }, pendingActivations: pending })
  it("reads the roster as built: the retained Amendment 21 ruleset alone, in force only where it is selected and its dial is", () => {
    expect([...AMENDMENT_21_RULESETS]).toEqual([RETAINED_A21])
    expect(existsSync(join(__dirname, "..", "..", "rulesets", RETAINED_A21, "manifest.json"))).toBe(true)
    expect(amendment21InForce(selecting(RETAINED_A21, A21))).toBe(true)
    expect(amendment21InForce(selecting(RETAINED_A21, A19, [{ seq: 6, id: "a21", dials: { AMENDMENT_21_VERSION: 1 } }]))).toBe(true)
    expect(amendment21InForce(selecting(RETAINED_A21, A19))).toBe(false) // selected, the dial not set: the rules before it
    expect(amendment21InForce(selecting(RETAINED_A19, A21))).toBe(false) // the dial without the ruleset that reads it
    expect(amendment21InForce(null)).toBe(false)
  })
})
