import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { PROTOCOL_V2_ACTIVE_RULESET } from "../core/ruleset-policy"
import type { CoreState } from "../core/types"
import {
  ONE_FILING_NOT_OPEN, ONE_FILING_RULESETS, carriesOneFiling, oneFilingClosedReason, oneFilingDefinition,
} from "./oneFiling"
import { foldedInflight } from "./publicFold"
import { orientPayoff } from "./orientPayoff"
import { GENESIS_DIALS } from "../core/dials"

const A17 = "a".repeat(64)
const ROSTER = new Set([A17])
const A16 = "5b95185d8c484b8d07e65c7376a9db757e6fa67867e3e433aef12758f40e7ff9"
const ROOT = join(__dirname, "..", "..")
const retained = (): string[] =>
  (JSON.parse(readFileSync(join(ROOT, "rulesets", "index.json"), "utf8")) as { artifacts: { rulesetHash: string }[] }).artifacts.map(a => a.rulesetHash)
const at = (dials: Record<string, number | string | boolean>, pending: CoreState["pendingActivations"] = []) =>
  ({ seq: 100, dials, pendingActivations: pending })

describe("the one filing's gate (Part K item 8; keeper's decision 43)", () => {
  it("is keyed on the retained rulesets that carry the one filing — open only where the record selects one and its dial", () => {
    expect([...ONE_FILING_RULESETS].filter(h => !retained().includes(h))).toEqual([]) // every roster entry is retained
    expect(ONE_FILING_RULESETS.size).toBeGreaterThan(0)
    for (const hash of ONE_FILING_RULESETS) {
      expect(oneFilingClosedReason(at({ [PROTOCOL_V2_ACTIVE_RULESET]: hash, AMENDMENT_17_VERSION: 1 }))).toBeNull()
      expect(oneFilingClosedReason(at({ [PROTOCOL_V2_ACTIVE_RULESET]: hash }))).toBe(ONE_FILING_NOT_OPEN)
    }
    expect(oneFilingClosedReason(at({ [PROTOCOL_V2_ACTIVE_RULESET]: A17, AMENDMENT_17_VERSION: 1 }))).toBe(ONE_FILING_NOT_OPEN)
  })
  it("TRIPWIRE: every retained ruleset that carries the one filing is in the roster (else no entry could be filed after activation)", () => {
    // ADD THE HASH AT RETENTION to lib/nextSeqDials.ts AMENDMENT_17_RULESETS (ONE_FILING_RULESETS): the core refuses an
    // entry without its definition, and a gate that did not know the selected ruleset would refuse the entry with one.
    const carrying = retained().filter(h => {
      const reducer = join(ROOT, "rulesets", h, "src", "core", "reducer.ts")
      return existsSync(reducer) && readFileSync(reducer, "utf8").includes("ONE_FILING_NEEDS_DEFINITION")
    })
    expect(carrying.filter(h => !ONE_FILING_RULESETS.has(h))).toEqual([])
    // the earlier Amendment 17 candidate carries no one filing, and must never be listed
    expect(ONE_FILING_RULESETS.has("0e6b54f3e092c9c1e77834a2f0c3c57952e46e13e5101b9db2b2e807923ccdae")).toBe(false)
  })
  it("refuses while the recorded selector names another ruleset, before the DIAL_SET and after a DIAL_SET back", () => {
    expect(oneFilingClosedReason(null, ROSTER)).toBe(ONE_FILING_NOT_OPEN)
    expect(oneFilingClosedReason(at({}), ROSTER)).toBe(ONE_FILING_NOT_OPEN) // the legacy fallback
    expect(oneFilingClosedReason(at({ [PROTOCOL_V2_ACTIVE_RULESET]: A16 }), ROSTER)).toBe(ONE_FILING_NOT_OPEN)
    expect(oneFilingClosedReason(at({ [PROTOCOL_V2_ACTIVE_RULESET]: A16, AMENDMENT_17_VERSION: 1 }), ROSTER)).toBe(ONE_FILING_NOT_OPEN)
    expect(oneFilingClosedReason(at({ [PROTOCOL_V2_ACTIVE_RULESET]: "not a hash" }), ROSTER)).toBe(ONE_FILING_NOT_OPEN)
  })
  it("refuses from the DIAL_SET until the amendment is in force at the next seq (the two-fact window this writer cannot append)", () => {
    expect(oneFilingClosedReason(at({ [PROTOCOL_V2_ACTIVE_RULESET]: A17 }), ROSTER)).toBe(ONE_FILING_NOT_OPEN)
    expect(oneFilingClosedReason(at({ [PROTOCOL_V2_ACTIVE_RULESET]: A17 }, [{ seq: 102, id: "amendment-17", dials: { AMENDMENT_17_VERSION: 1 } }]), ROSTER)).toBe(ONE_FILING_NOT_OPEN)
  })
  it("opens at the seq the amendment is in force: activating at the next seq, or already", () => {
    expect(oneFilingClosedReason(at({ [PROTOCOL_V2_ACTIVE_RULESET]: A17 }, [{ seq: 101, id: "amendment-17", dials: { AMENDMENT_17_VERSION: 1 } }]), ROSTER)).toBeNull()
    expect(oneFilingClosedReason(at({ [PROTOCOL_V2_ACTIVE_RULESET]: A17, AMENDMENT_17_VERSION: 1 }), ROSTER)).toBeNull()
  })
  it("says what to do instead, and that nothing was recorded or charged", () => {
    expect(ONE_FILING_NOT_OPEN).toContain("POST /api/entries (no definitionBody)")
    expect(ONE_FILING_NOT_OPEN).toContain("then its definition with POST /api/definitions")
    expect(ONE_FILING_NOT_OPEN).toContain("nothing was recorded or charged")
  })
  it("recognises the one call's shape only on an entry carrying a definition", () => {
    expect(carriesOneFiling({ command: "FileAct", payload: { actKind: "ENTRY", definition: {} } })).toBe(true)
    expect(carriesOneFiling({ command: "FileAct", payload: { actKind: "ENTRY" } })).toBe(false)
    expect(carriesOneFiling({ command: "FileAct", payload: { actKind: "DEFINITION", definition: {} } })).toBe(false)
    expect(carriesOneFiling({ command: "FileContest", payload: { actKind: "ENTRY", definition: {} } })).toBe(false)
  })
})

describe("the one filing outside the core: readers count it once", () => {
  const acts: CoreState["acts"] = {
    e1: { id: "e1", kind: "ENTRY", authorFp: "a", status: "PROVISIONAL", filedSeq: 1, contentHash: "e", filingDefinitionId: "d1" },
    d1: { id: "d1", kind: "DEFINITION", authorFp: "a", status: "PROVISIONAL", filedSeq: 1, contentHash: "d", entryId: "e1", version: 1, filingParentId: "e1" },
    e2: { id: "e2", kind: "ENTRY", authorFp: "a", status: "PROVISIONAL", filedSeq: 2, contentHash: "e" },
    d2: { id: "d2", kind: "DEFINITION", authorFp: "a", status: "PROVISIONAL", filedSeq: 3, contentHash: "d", entryId: "e2", version: 1 },
  }
  it("holds one in-flight place for a one filing and two for today's pair, as the reducer counts them", () => {
    expect(foldedInflight({ acts } as CoreState, "a")).toBe(3)
  })
  it("reads the carried definition from the fact only when the fold seated it", () => {
    const p = { definition: { actId: "d1", contentHash: "d", body: "b" } }
    expect(oneFilingDefinition({ acts }, "e1", p)).toEqual({ id: "d1", body: "b", contentHash: "d" })
    expect(oneFilingDefinition({ acts }, "e2", p)).toBeNull()
    expect(() => oneFilingDefinition({ acts }, "e1", { definition: { actId: "d1", contentHash: "d" } })).toThrow("disagrees")
  })
  it("tells a filer what the filing pays, both records, from the recorded dials", () => {
    const dials = { ...GENESIS_DIALS, PAYOFF_RULE_VERSION: 2, REJECTION_DEBIT_MILLI: 1000 }
    expect(orientPayoff(dials).fileOneFilingEarns).toBe(
      "accepted, the filing becomes two records, each paid on its own (Laws 14, 16): the entry 0.5 coin at acceptance and 1.5 held, " +
      "its definition 1 coin at acceptance and 3 held; each record's held part releases on the first attestation of ≥1 coin by someone other than you — an attestation of one releases nothing of the other (Laws 21–22); " +
      "reputation +2 and +2 in full; if the quorum or the court rejects the filing, you lose 1 reputation, once (Law 25a)",
    )
  })
})
