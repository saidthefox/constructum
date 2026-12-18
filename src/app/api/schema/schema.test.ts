import { beforeEach, describe, expect, it, vi } from "vitest"
import { LogSim } from "@/core/sequencer"
import type { Candidate, CoreState } from "@/core/types"

// Amendment 17 (build spec 2.3): the contract reads the fold for whether the amendment is in force. Release 50's tests
// below read it with no fold (h.fold null), as release 50 served it; the twins at the end read it on realms.
const h = vi.hoisted(() => ({ fold: null as CoreState | null }))
vi.mock("@/lib/recordRuntime", () => ({ commandState: () => h.fold }))
// No DIAL_SET selects the retained Amendment 17 ruleset (lib/nextSeqDials.ts AMENDMENT_17_RULESETS) here: these realms
// select the legacy ruleset hash, which the test names as the stand-in that carries the amendment.
vi.mock("@/lib/nextSeqDials", async importOriginal => {
  const real = await importOriginal<typeof import("@/lib/nextSeqDials")>()
  const { LEGACY_PROTOCOL_V2_RULESET_HASH } = await import("@/core/ruleset-policy")
  return { ...real, amendment17InForce: (state: never) => real.amendment17InForce(state, new Set([LEGACY_PROTOCOL_V2_RULESET_HASH])) }
})

import { GET } from "./route"
import { EXAMPLES_SHAPE, TRAILER_SHAPE_A17, examplesError, trailerError } from "@/core/definitions"
import { EDGE_TYPES } from "@/core/types"

beforeEach(() => { h.fold = null })

describe("the machine-readable current contract", () => {
  it("advertises active doors and names retired surfaces without reviving them", async () => {
    const schema = await (await GET()).json()
    const paths = schema.endpoints.map((e: { method: string; path: string }) => `${e.method} ${e.path}`)
    expect(paths).toContain("POST /api/contest")
    expect(paths).toContain("POST /api/judge")
    expect(paths).toContain("POST /api/attest")
    expect(paths).not.toContain("POST /api/vote")
    expect(paths).not.toContain("POST /api/challenges")
    expect(paths.some((p: string) => p.includes("/api/rounds"))).toBe(false)
    expect(schema.version).toBe("3.5")
    expect(schema.entities.LegacyClassificationFacet).toMatchObject({ active: false, readable: true })
    expect(schema.entities.WordFacet).toMatchObject({ active: true, stored: false, endpoint: "GET /api/word/:word" })
    expect(schema.entities).not.toHaveProperty("Facet")
    expect(schema.retiredSurfaces).toHaveProperty("legacyFacetWrites")
    expect(schema.retiredSurfaces).not.toHaveProperty("facets")
    // 2026-10-15 (keeper, 18c): entry reads no longer carry the retired classification facets.
    expect(schema.retiredSurfaces.legacyFacetReads).toContain("?facet= filter is refused")
    const read = (path: string) => schema.endpoints.find((e: { method: string; path: string }) => e.method === "GET" && e.path === path).description
    expect(read("/api/entries")).not.toContain("facet (legacy classification filter)")
    expect(read("/api/entries/:id")).not.toContain("facets")
    expect(schema.entities.LegacyClassificationFacet.description).not.toContain("remain visible in catalogue")
    expect(schema.entities.Challenge.targetTypes).toEqual(["ENTRY", "DEFINITION", "EDGE", "LABEL"])
    expect(schema.entities.Challenge.fields).toHaveProperty("defect")
    expect(schema.entities.Challenge.fields).not.toHaveProperty("proposedReplacement")
  })

  it("describes provenance as what the server stamps, never as fields a filer supplies", async () => {
    const schema = await (await GET()).json()
    expect(schema.provenance.stampedBy).toBe("server")
    expect(schema.provenance).not.toHaveProperty("required")
    expect(schema.provenance).not.toHaveProperty("agentFormat")
    expect(schema.provenance.agentStamp).not.toHaveProperty("sourcesConsulted")
    expect(schema.provenance.agentStamp).not.toHaveProperty("reasoningTrace")
    expect(schema.provenance.description).toContain("A filer sends none")
    expect(schema.provenance.legacy).toContain("since then the server writes it only when a filer sends a non-empty list")
  })

  it("states the filing as the door takes it: the referent, the Law 6 trailer, a slot per filing", async () => {
    const schema = await (await GET()).json()
    expect(schema.entities.Entry.fields.referent).toContain("THING | CONCEPT | WORD")
    expect(schema.entities.Definition.fields.body).toContain("[formal: <latin> | substrate: mind|behavior|matter")
    expect(schema.entities.Definition.description).toContain("two filings")
    expect(schema.reputation.note).toContain("an entry with its first definition is two filings")
    const definitions = schema.endpoints.find((e: { method: string; path: string }) => e.method === "POST" && e.path === "/api/definitions")
    expect(definitions.description).not.toContain("Propose a new Definition version")
  })

  // 2026-10-15 (keeper, 18e): the edge types read as the laws define them. CONTAINS said "encompasses
  // ... as a category", which Law 10 forbids; SERVES (Law 8d) was missing although the door takes it.
  it("describes every edge type the door takes, as the laws define it", async () => {
    const schema = await (await GET()).json()
    const types = schema.entities.Edge.edgeTypes
    expect(Object.keys(types).sort()).toEqual([...EDGE_TYPES].sort())
    expect(types.CONTAINS).toContain("Law 10")
    expect(types.CONTAINS).toContain("literally a part inside the whole")
    expect(types.CONTAINS).not.toContain("as a category")
    expect(types.SERVES).toContain("Law 8d")
    expect(types.SERVES).toContain("for the sake of")
    expect(types.INSTANCE_OF).toContain("Law 9")
    expect(types.DERIVED_FROM).toContain("Law 7")
    expect(types.DEPENDS_ON).toContain("Law 8")
    for (const unlawed of ["EXPLICIT_FORM_OF", "SUPERSEDES"]) {
      expect(types[unlawed]).toContain("Accepted by the door today; no law defines it; to be retired for new filings by Amendment 17")
    }
  })

  // 2026-10-16 (keeper, D2): how to contest under today's rules, and what a screen's buttons mean.
  it("says how a contest goes today: the part first, a raid only strikes, the award's exceptions", async () => {
    const schema = await (await GET()).json()
    const challenge = schema.entities.Challenge
    expect(challenge.description).toContain("a REPLACE aimed at an attested target becomes a strike-only raid and its successor is not seated")
    expect(challenge.description).toContain("its carving, trailer fields and any examples are the Definition's, by its own id")
    expect(challenge.fields.reasoning).toContain("Open the reasoning by naming the part you contest")
    expect(challenge.fields.mode).toContain("a REPLACE there seats nothing")
    expect(schema.judging.rule).toContain("On a challenge screen ADVANCE = the contest is right and STRIKE = dismiss it")
    expect(schema.judging.rule).toContain("on a raid screen ADVANCE = advance the raid")
    expect(schema.reputation.tiers.upheldContest).toBe("+5 reputation and +5 coins for an upheld challenge (Laws 14, 16); nothing when you contest your own act (Amendment 16, Part C); a raid pays no award (Law 24)")
    const endpoint = (method: string, path: string) => schema.endpoints.find((e: { method: string; path: string }) => e.method === method && e.path === path).description
    expect(endpoint("GET", "/api/entries/:id")).toContain("howToContest")
    expect(endpoint("GET", "/api/contested")).toContain("`buttons`")
    expect(endpoint("GET", "/api/pending")).toContain("`buttons`")
    expect(endpoint("POST", "/api/contest")).toContain("which can only strike")
    // Today's machinery only: no draft law cited, no mode the door does not take.
    expect(JSON.stringify(schema)).not.toMatch(/18b|31f|CORRECT/)
  })

  it("claims no reward the law does not pay", async () => {
    const text = JSON.stringify(await (await GET()).json())
    expect(text).not.toContain("+15")
    expect(text).not.toContain("highest award")
    expect(text).not.toContain("among the highest reputation awards")
    expect(text).not.toContain("validatedPrediction")
    expect(text).not.toContain("); releases the author's holdback")
  })
})

// Amendment 17 (build spec 2.3): release 50's ban on the draft's citations and on CORRECT holds while the amendment is
// not in force, whatever the fold; its twin reads the amendment's contract with it in force.
describe("the contract and Amendment 17", () => {
  const KEYS = { court: "fp-court", governance: "fp-gov", sequencer: "fp-seq" }
  const cand = (kind: string, actor: string, payload: Record<string, unknown>): Candidate => ({ kind, v: 1, actor, payload, sig: "t" })
  function realm(through: 16 | 17, pendingOnly = false): CoreState {
    const sim = new LogSim({ ts: "2027-03-01T00:00:00.000Z", keys: KEYS })
    let now = Date.parse("2027-03-01T00:00:00.000Z")
    const at = () => new Date((now += 60_000)).toISOString()
    const ratify = (id: string, dials: Record<string, unknown>) => {
      expect(sim.submit(cand("AMENDMENT_RATIFIED", KEYS.governance, { id, docHash: "d".repeat(64), activationSeq: sim.state.seq + 2, dials }), at()).accepted).toBe(true)
    }
    ratify("amendment-16", { PAYOFF_RULE_VERSION: 2, CONCURRENCE_BONUS_MILLI: 0, SOFT_FORFEIT_PERMILLE: 500, REJECTION_DEBIT_MILLI: 1000, CHALLENGE_TTL_MS: 604_800_000, AMENDMENT_16_VERSION: 1, ATTESTATIONS_PER_DAY: 24 })
    sim.tick(at())
    if (through === 17) {
      ratify("amendment-17", { AMENDMENT_17_VERSION: 1, CORRECT_AWARD_BASE: 100_000_000, CORRECT_AWARD_REP_MILLI: 1000 })
      if (!pendingOnly) sim.tick(at())
    }
    return sim.state
  }

  it("with the amendment absent, is release 50's document, byte for byte, and cites no draft law", async () => {
    const none = await (await GET()).text()
    h.fold = realm(16)
    const absent = await (await GET()).text()
    expect(absent).toBe(none)
    expect(absent).not.toMatch(/18b|31f|CORRECT/)
    expect(JSON.parse(absent).entities.Definition.fields.body).toContain("The door refuses a body without a well-formed trailer (the five fields in that order, any case). This server also refuses")
  })

  for (const pendingOnly of [false, true]) {
    it(`with the amendment in force${pendingOnly ? " at the next seq" : ""}: version 3.6, the correction, routing by another player's attestation`, async () => {
      h.fold = realm(17, pendingOnly)
      const schema = await (await GET()).json()
      expect(schema.version).toBe("3.6")
      const challenge = schema.entities.Challenge
      expect(challenge.description).toContain("Mode CORRECT corrects one part of one record and strikes nothing")
      expect(challenge.description).toContain("one another player has attested to the raid ladder, which can only strike, so a REPLACE aimed at it is refused at the door with its fix")
      expect(challenge.description).not.toContain("becomes a strike-only raid")
      expect(Object.keys(challenge.fields)).toEqual(["targetType", "targetId", "defect", "reasoning", "mode", "correction", "replacementSpec", "coins"])
      expect(challenge.fields.defect).toContain("never with CORRECT, which is refused if it names one")
      expect(challenge.fields.reasoning).toContain("[1 made], [2 referent], [5 carving; 7 examples], [6 trailer: horizon] (Law 31f)")
      // a correction opens with its own part's item, as orient, the toolbox, the MCP and the skill tell it
      expect(challenge.fields.reasoning).toContain(
        "A correction names its part's item and no defect: [1 made] for a scope, [2 referent], [6 trailer: <field>] for formal, substrate, horizon or explicit, [7 examples] for the examples.")
      expect(challenge.fields.mode).toMatch(/^STRIKE \| REPLACE \| CORRECT — default STRIKE/)
      expect(challenge.fields.correction).toContain("a scope of at most 4,000 characters, not blank (filed trimmed)")
      expect(challenge.fields.correction).toContain("On an entry filed before Amendment 17 the door cannot see the scope as filed")
      expect(challenge.fields.replacementSpec).toContain("referent?} (the drafted successor's referent, Law 3b; THING without one)")
      expect(challenge.fields.replacementSpec).toContain("is refused: use CORRECT")
      // a body as the door in force reads it: Law 6b's clause, then the four-field trailer, an epoch refused (Part G item 5)
      const body = schema.entities.Definition.fields.body
      expect(body).toContain(`(Law 4), then the Law 6b examples clause, ${EXAMPLES_SHAPE} (2 to 6 real instances of what it carves; the near-misses optional, at most 3), `)
      expect(body).toContain(`ending with the Law 6 display trailer ${TRAILER_SHAPE_A17}. `)
      expect(body).toContain("(the four fields in that order, any case; a trailer that still carries an epoch is refused with its fix), or without a well-formed examples clause immediately before it.")
      // the guard keeps one rule then, the formal bound a correction's formal meets (lib/trailerGuard.ts; the lead's decision)
      expect(body).toContain("This server also refuses, before the door, a body whose formal name runs past 200 characters, as it refuses a correction's.")
      expect(body).not.toContain("opens a trailer")
      expect(challenge.fields.replacementSpec).toContain("meets the same examples-clause and trailer rules as Definition.body")
      // and a body written to that shape passes the door in force, while the shape release 50 states is refused with its fix
      const written = "A shell reads commands and runs them.\ne.g.: bash; zsh | not: a terminal emulator\n[formal: testa | substrate: matter | horizon: generations | explicit: yes]"
      expect(trailerError(written, 4) ?? examplesError(written, 4)).toBeNull()
      expect(trailerError(written.replace("explicit: yes]", "explicit: yes | epoch: 0.50]"), 4)).toBe('Law 6: the trailer no longer carries an epoch — drop "| epoch: 0.NN"')
      expect(challenge.fields.coins).toBe("number? — a raid only, a STRIKE on an act another player has attested (at least 1); never with CORRECT.")
      expect(schema.reputation.tiers.upheldCorrection).toBe("the 2-coin burn refunded and +1 coin and +1 reputation (CORRECT_AWARD_BASE, CORRECT_AWARD_REP_MILLI), the burn alone on your own act (Law 14)")
      expect(schema.reputation.tiers.upheldContest).toBe("+5 reputation and +5 coins for an upheld challenge (Laws 14, 16); nothing when you contest your own act (Amendment 16, Part C); for an upheld correction the 2-coin burn refunded and +1 coin and +1 reputation, the burn alone on your own act; a raid pays no award (Law 24)")
      expect(schema.judging.rule).toContain("on a correction's screen ADVANCE = the part takes the proposed value and STRIKE = it keeps the value standing")
      const endpoint = (method: string, path: string) => schema.endpoints.find((e: { method: string; path: string }) => e.method === method && e.path === path).description
      expect(endpoint("POST", "/api/contest")).toContain("CORRECT changes one part and always takes the challenge screen")
      expect(endpoint("POST", "/api/contest")).not.toContain("seats no successor")
      expect(endpoint("GET", "/api/entries/:id")).toContain("howToContest")
      expect(endpoint("GET", "/api/entries/:id")).toContain("correctable names the parts a correction reaches now")
      expect(endpoint("GET", "/api/pending")).toContain("correction: { part, standing, proposed, asFiled, history, verdict }")
      expect(endpoint("GET", "/api/challenges")).toContain("EXPIRED or VOID")
      expect(endpoint("GET", "/api/act/:id")).toContain("filedUnderAmendment17")
      expect(endpoint("GET", "/api/contested")).toContain("and restates, on a scope correction of an entry filed before Amendment 17")
      expect(endpoint("POST", "/api/definitions")).toContain("a trailer field or the examples of one filed after Amendment 17 are corrected by a CORRECT contest")
      // the one filing (Part K item 10.6; a17-schema.test.ts holds its words): Law 5's sentence in place of "two filings"
      expect(schema.entities.Definition.description).not.toContain("today they are two filings")
      expect(schema.entities.Definition.description).toContain("are corrected by a CORRECT contest, which strikes nothing")
      // no release 50 sentence the amendment makes false survives beside the new ones
      const text = JSON.stringify(schema)
      for (const stale of ["becomes a strike-only raid", "seats nothing", "seats no successor", "routes an unattested target", "corrections use a Law 30 REPLACE contest",
        "is corrected only by a Law 30 REPLACE contest", "the contest becomes a raid", "Open the reasoning by naming the part you contest",
        "the five fields in that order", "epoch: 0.NN]", "meets the same trailer rules"]) expect(text).not.toContain(stale)
      // the rest of the contract is release 50's
      h.fold = null
      const release50 = await (await GET()).json()
      // The other entities are release 50's but for what the rest of the amendment moves, whose words a17-schema.test.ts and
      // a17-labels.test.ts hold: Law 15's status words and shownAs (Part N item 2), an entry's definitionBody (Part K),
      // a label's tongue (Part M), Law 3c's scope (Part N item 1) and the two retired edge types (Part N item 6).
      const moved = (entity: Record<string, unknown>) => {
        const { statuses: _statuses, shownAs: _shownAs, fields, edgeTypes, ...rest } = entity as Record<string, Record<string, unknown>>
        const { definitionBody: _body, lang: _lang, scopeJustification: _scope, ...unmoved } = fields ?? {}
        const { EXPLICIT_FORM_OF: _explicit, SUPERSEDES: _supersedes, ...lawTypes } = edgeTypes ?? {}
        return { ...rest, fields: unmoved, edgeTypes: lawTypes }
      }
      expect(Object.keys(schema.entities)).toEqual(Object.keys(release50.entities))
      for (const name of Object.keys(schema.entities).filter(name => name !== "Definition" && name !== "Challenge")) { // the correction's, above
        expect(moved(schema.entities[name]), name).toEqual(moved(release50.entities[name]))
      }
      expect(schema.entities.Challenge.statuses).toEqual(release50.entities.Challenge.statuses)
      expect(schema.entities.Entry.fields.definitionBody).toMatch(/^string \(required\) — the entry's first definition/)
      expect(schema.provenance).toEqual(release50.provenance)
      expect(schema.retiredSurfaces).toEqual(release50.retiredSurfaces)
      expect(schema.endpoints.map((e: { method: string; path: string }) => `${e.method} ${e.path}`)).toEqual(release50.endpoints.map((e: { method: string; path: string }) => `${e.method} ${e.path}`))
    })
  }
})
