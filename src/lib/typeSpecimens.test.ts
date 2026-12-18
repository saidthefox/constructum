import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { EXAMPLES_CLAUSE, EXAMPLES_SHAPE, examplesError } from "@/core/definitions"
import {
  examplesClauseForBody, examplesClauseForContests, examplesClauseForFilers, examplesClauseForJudges, typeSpecimensInForce,
} from "./typeSpecimens"

const PRODUCTION_BEFORE = { PAYOFF_RULE_VERSION: 2, AMENDMENT_16_VERSION: 1, ATTESTATIONS_PER_DAY: 24 }
const AMENDED = { ...PRODUCTION_BEFORE, AMENDMENT_17_VERSION: 1 }
const all = [examplesClauseForFilers, examplesClauseForJudges, examplesClauseForContests, examplesClauseForBody]
/** A text of the Amendment 17 canon (src/lib/a17-canon.json), read from the file, never retyped. */
const canonText = (path: string): string => (path.split(".").reduce<unknown>(
  (node, key) => (node as Record<string, unknown>)[key], JSON.parse(readFileSync(join(process.cwd(), "src/lib/a17-canon.json"), "utf8"))) as { text: string }).text

describe("the app's description of the Law 6b examples clause (Amendment 17)", () => {
  it("says nothing while the dial is absent, so every surface reads as before", () => {
    expect(typeSpecimensInForce(PRODUCTION_BEFORE)).toBe(false)
    for (const text of all) expect(text(PRODUCTION_BEFORE)).toBe("")
    expect(typeSpecimensInForce({})).toBe(false)
  })
  it("describes the clause once it is in force, with the door's own shape and limits", () => {
    expect(typeSpecimensInForce(AMENDED)).toBe(true)
    for (const text of all) expect(text(AMENDED)).toMatch(/Law 6b|\(6b-iii\)/)
    const filers = examplesClauseForFilers(AMENDED)
    expect(filers).toContain(EXAMPLES_SHAPE)
    // the canon's one rule and Law 6b-iv's limits open it, word for word (CHECKLIST A4), their figures the core's
    expect(filers.startsWith(` Law 6b (Amendment 17): ${canonText("examplesClause.rule")} ${canonText("examplesClause.limits")} `)).toBe(true)
    const { MIN_EXAMPLES, MAX_EXAMPLES, MAX_NEAR_MISSES, ITEM_CHARS } = EXAMPLES_CLAUSE
    expect([MIN_EXAMPLES, MAX_EXAMPLES, MAX_NEAR_MISSES, ITEM_CHARS]).toEqual([2, 6, 3, 120])
    expect(filers).toContain("It names two to six examples")
    expect(filers).toContain("a filer may name one to three things")
    expect(filers).toContain("at most 120 characters")
    expect(examplesClauseForBody(AMENDED)).toContain(EXAMPLES_SHAPE)
    // The keeper's decisions of 2026-10-14: "; not:" is refused with its fix; a pre-amendment definition without a
    // clause is not defective for that alone (stated where judges and contesters read it).
    expect(filers).toContain("instead of `| not:` is refused with the fix")
    // the judge move shows item 7 in its list (Part I item 8.1); what stays is Law 6b-iii and Law 6b-v, the canon's words
    expect(examplesClauseForJudges(AMENDED)).toBe(` ${canonText("examplesClause.judges")} ${canonText("examplesClause.standing")}`)
    expect(examplesClauseForJudges(AMENDED)).toContain("lacking the clause is not by itself a defect")
    expect(examplesClauseForContests(AMENDED)).toContain("not a defect for that alone")
  })
  it("names the same shape the door names when it refuses", () => {
    expect(examplesError("carves [formal: x | substrate: mind | horizon: hours | explicit: yes | epoch: 0.01]", 5)).toContain(EXAMPLES_SHAPE)
  })
  it("halts on a version the core does not implement, as the fold does", () => {
    expect(() => typeSpecimensInForce({ ...AMENDED, AMENDMENT_17_VERSION: 2 })).toThrow("not implemented")
  })
})
