import { readFileSync } from "node:fs"
import { join } from "node:path"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { EXAMPLES_SHAPE, TRAILER_SHAPE_A17 } from "@/core/definitions"
import { LogSim } from "@/core/sequencer"
import type { Candidate, CoreState } from "@/core/types"

/**
 * GET /api/schema's Amendment 17 texts beyond the correction (CHECKLIST A5, A7, A8, A9), each the canon's words
 * (src/lib/a17-canon.json, read here from the file): with the amendment in force the one filing, the status words, Law
 * 3c's scope and the two retired edge types; with it not in force, release 50's document (schema.test.ts holds it).
 */
const h = vi.hoisted(() => ({ fold: null as CoreState | null }))
vi.mock("@/lib/recordRuntime", () => ({ commandState: () => h.fold }))
vi.mock("@/lib/nextSeqDials", async importOriginal => {
  const real = await importOriginal<typeof import("@/lib/nextSeqDials")>()
  const { LEGACY_PROTOCOL_V2_RULESET_HASH } = await import("@/core/ruleset-policy")
  return { ...real, amendment17InForce: (state: never) => real.amendment17InForce(state, new Set([LEGACY_PROTOCOL_V2_RULESET_HASH])) }
})

import { GET } from "../schema/route"

const CANON = JSON.parse(readFileSync(join(process.cwd(), "src/lib/a17-canon.json"), "utf8"))
const KEYS = { court: "fp-court", governance: "fp-gov", sequencer: "fp-seq" }
const cand = (kind: string, actor: string, payload: Record<string, unknown>): Candidate => ({ kind, v: 1, actor, payload, sig: "t" })
function realm(through: 16 | 17): CoreState {
  const sim = new LogSim({ ts: "2027-03-01T00:00:00.000Z", keys: KEYS })
  let now = Date.parse("2027-03-01T00:00:00.000Z")
  const at = () => new Date((now += 60_000)).toISOString()
  const ratify = (id: string, dials: Record<string, unknown>) => {
    expect(sim.submit(cand("AMENDMENT_RATIFIED", KEYS.governance, { id, docHash: "d".repeat(64), activationSeq: sim.state.seq + 2, dials }), at()).accepted).toBe(true)
    sim.tick(at())
  }
  ratify("amendment-16", { PAYOFF_RULE_VERSION: 2, CONCURRENCE_BONUS_MILLI: 0, SOFT_FORFEIT_PERMILLE: 500, REJECTION_DEBIT_MILLI: 1000, CHALLENGE_TTL_MS: 604_800_000, AMENDMENT_16_VERSION: 1, ATTESTATIONS_PER_DAY: 24 })
  if (through === 17) ratify("amendment-17", { AMENDMENT_17_VERSION: 1, CORRECT_AWARD_BASE: 100_000_000, CORRECT_AWARD_REP_MILLI: 1000 })
  return sim.state
}
const contract = async (through: 16 | 17) => {
  h.fold = realm(through)
  return (await GET()).json()
}
const endpoint = (schema: { endpoints: Array<{ method: string; path: string; description: string }> }, method: string, path: string) =>
  schema.endpoints.find(e => e.method === method && e.path === path)!.description

beforeEach(() => { h.fold = null })

describe("the one filing in the contract (Part K item 10.6; CHECKLIST A5)", () => {
  it("with the amendment in force: Entry carries definitionBody, Law 5's and Law 28's sentences, define a repair", async () => {
    const schema = await contract(17)
    const field = schema.entities.Entry.fields.definitionBody
    expect(field).toMatch(/^string \(required\) — the entry's first definition, filed with it in the same call/)
    expect(field).toContain(EXAMPLES_SHAPE)
    expect(field).toContain(TRAILER_SHAPE_A17)
    expect(field).toContain(CANON.examplesClause.shape.text)
    expect(field).toContain(CANON.trailer.shape.text)
    expect(schema.entities.Definition.description).toBe(`The current carving of an Entry. ${CANON.oneFiling.law.oneFiling.text} ` +
      "After one stands, its carving is replaced by a Law 30 REPLACE contest, which creates the next immutable version only if upheld; " +
      "a trailer field or the examples of one filed after Amendment 17 are corrected by a CORRECT contest, which strikes nothing.")
    expect(schema.reputation.note).toContain(` for every contributor. ${CANON.oneFiling.law.slot.text} `)
    expect(schema.reputation.note).toContain(` — ${CANON.oneFiling.law.inflight.text} — `)
    expect(schema.reputation.note).not.toMatch(/two filings|definitions of entries not yet accepted count/)
    const repair = CANON.oneFiling.calls.mcp.fileDefinition.text.replace(/^file_definition is/, "This door is")
    expect(endpoint(schema, "POST", "/api/definitions")).toMatch(new RegExp(`^${repair.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\(Law 5\\)\\. A new entry is filed with its definition, in one call \\(POST /api/entries\\)\\.`))
    expect(endpoint(schema, "POST", "/api/entries")).toBe("Create an Entry with its first definition, one filing (Law 5): definitionBody carries the definition.")
    expect(JSON.stringify(schema)).not.toMatch(/two filings|File the first carving|in the same sitting/)
    // the lane's carving awaiting judgment is provisional (Law 15), as the nudge says it
    expect(endpoint(schema, "POST", "/api/definitions")).toContain(" One ordinary carving occupies the lane at a time: while one is provisional another is refused, ")
    expect(endpoint(schema, "POST", "/api/definitions")).not.toContain("pending")
  })
  it("with it not in force: release 50's words", async () => {
    const schema = await contract(16)
    expect(schema.entities.Entry.fields).not.toHaveProperty("definitionBody")
    expect(schema.entities.Definition.description).toContain("today they are two filings, each spending one filing slot (Law 28)")
    expect(schema.reputation.note).toContain("so an entry with its first definition is two filings")
    expect(endpoint(schema, "POST", "/api/definitions")).toMatch(/^File the first carving of a live entry that has none \(Law 5\)\./)
    expect(endpoint(schema, "POST", "/api/definitions")).toContain("while one is pending another is refused")
    expect(endpoint(schema, "POST", "/api/entries")).toBe("Create an Entry")
  })
})

describe("the status words in the contract (Part N item 2; Law 15; CHECKLIST A7)", () => {
  it("with the amendment in force: the acts' statuses drop PENDING and name shownAs; a contest keeps its own", async () => {
    const schema = await contract(17)
    for (const name of ["Entry", "Definition", "Edge"]) expect(schema.entities[name].statuses).toEqual(["PROVISIONAL", "ACCEPTED", "SUPERSEDED", "REJECTED"])
    expect(schema.entities.Label.statuses).toEqual(["PROVISIONAL", "ACCEPTED", "REJECTED"])
    for (const name of ["Definition", "Edge", "Label"]) {
      const shownAs: string = schema.entities[name].shownAs
      // Amendment 18 decision 66 (Law 18a): the third value, the no-verdict act's, beside the canon's two
      expect(shownAs.startsWith(`"${CANON.status.voidedWithItsEntry.text}" | "${CANON.status.struckWithItsEntry.text}" | "no verdict" — `)).toBe(true)
      expect(shownAs).toContain('"no verdict" is present beside status REJECTED on an act whose sealed market reached the recorded MARKET_ROUND_CAP without ruling (Law 18a; Amendment 18): every stake returned, no debit, its name free to refile.')
      expect(shownAs.endsWith(CANON.status.law.text)).toBe(true)
    }
    // an entry has no entry to fall with: the one value it can carry is the no-verdict act's
    expect(schema.entities.Entry.shownAs.startsWith('"no verdict" — present beside status REJECTED on an entry whose sealed market reached the recorded MARKET_ROUND_CAP without ruling (Law 18a; Amendment 18)')).toBe(true)
    expect(schema.entities.Entry.shownAs).not.toContain(CANON.status.voidedWithItsEntry.text)
    // a contest keeps its own states (decision 39): the challenges door still lists PENDING among them
    expect(endpoint(schema, "GET", "/api/challenges")).toContain("status (PENDING, ACCEPTED, REJECTED, EXPIRED or VOID)")
  })
  it("with it not in force: release 50's lists", async () => {
    const schema = await contract(16)
    for (const name of ["Entry", "Definition", "Edge"]) expect(schema.entities[name].statuses).toEqual(["PROVISIONAL", "PENDING", "ACCEPTED", "SUPERSEDED", "REJECTED"])
    expect(schema.entities.Label.statuses).toEqual(["PROVISIONAL", "PENDING", "ACCEPTED", "REJECTED"])
    for (const name of ["Entry", "Definition", "Edge", "Label"]) expect(schema.entities[name]).not.toHaveProperty("shownAs")
  })
})

describe("Law 3c's scope in the contract (Part N item 1; CHECKLIST A8)", () => {
  it("with the amendment in force: the scope rule is Law 3c's, and the field its one wording", async () => {
    const schema = await contract(17)
    expect(schema.scopeRule).toBe(`Only human-made constructs are in scope. ${CANON.scope.law3c.text} Entries over natural referents denote the human-made concept (the map), ` +
      "never the natural thing (the territory): scope justifications for such entries locate the MAP's madeness — its authored boundaries, its cultural variation, its maintenance — not argue that the territory is made (Law 2a).")
    expect(schema.entities.Entry.fields.scopeJustification).toBe(`string (required) — ${CANON.scope.oneWording.text.replace(/\.$/, "")} (Law 3c)`)
    expect(JSON.stringify(schema)).not.toContain("structured to persist")
  })
  it("with it not in force: release 50's", async () => {
    const schema = await contract(16)
    expect(schema.scopeRule).toContain("Every Entry requires a scopeJustification field asserting why the construct is human-made and structured to persist.")
    expect(schema.entities.Entry.fields.scopeJustification).toBe("string (required) — one sentence asserting this is human-made and structured to persist")
  })
})

describe("the two retired edge types in the contract (Part N item 6; CHECKLIST A9)", () => {
  it("with the amendment in force: retired, in the canon's words; the laws' seven as they were", async () => {
    const [on, off] = [await contract(17), await contract(16)]
    for (const type of ["EXPLICIT_FORM_OF", "SUPERSEDES"]) expect(on.entities.Edge.edgeTypes[type]).toBe(CANON.retiredEdgeTypes.schema[type].text)
    for (const type of CANON.retiredEdgeTypes.laws.lawEdgeTypes as string[]) expect(on.entities.Edge.edgeTypes[type]).toBe(off.entities.Edge.edgeTypes[type])
    expect(JSON.stringify(on)).not.toContain("to be retired for new filings by Amendment 17 (a draft, not yet in force)")
  })
  it("with it not in force: release 50's \"to be retired\"", async () => {
    const schema = await contract(16)
    expect(schema.entities.Edge.edgeTypes.SUPERSEDES).toMatch(/^Accepted by the door today; no law defines it; to be retired/)
  })
})
