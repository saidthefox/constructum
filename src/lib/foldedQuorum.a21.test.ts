import { describe, expect, it } from "vitest"
import { publicQuorum, type FoldedQuorumBar } from "./foldedQuorum"

const bar = (headCount: boolean): FoldedQuorumBar => ({
  source: "canonical-fold", ruleVersion: 1, seq: 1, lineageOnlyExcluded: true, headCount, asOf: "2026-12-17T00:00:00.000Z",
  active: 12, minJudges: 4, minWeight: 4, floor: 3, ceiling: 9, windowMs: 1,
})

describe("the public quorum says how a market rules (Amendment 21)", () => {
  it("before the amendment: two-thirds of staked reputation, as it always said", () => {
    const q = publicQuorum(bar(false))
    expect(q.rule).toMatch(/^2\/3 supermajority of staked reputation from at least 4 distinct positive-stake judges;/)
    expect(q).not.toHaveProperty("countedBy")
  })
  it("in force: two-thirds of the judges, each counted once, the stakes deciding only the pay", () => {
    const q = publicQuorum(bar(true))
    expect(q.rule).toMatch(/^two-thirds of the judges who staked, at least 4 of them and at least two on the winning side;/)
    expect(q.rule).toContain("the stakes decide only the pay (Amendment 21)")
    expect(q).toMatchObject({ countedBy: "judges", supermajority: "2/3" })
  })
})
