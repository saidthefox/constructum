import { describe, expect, it } from "vitest"
import { projectEvent } from "@/projector/projector"
import { LogSim } from "@/core/sequencer"
import { partHash } from "@/core/corrections"
import type { CoreState, EventEnvelope, Outcome } from "@/core/types"
import { AMENDMENT_16, AMENDMENT_17, GOOD, GOOD_A17, KEYS, cand, world } from "@/core/__tests__/a17world"
import { memoryDb } from "@/projector/__tests__/memory-db"
import { correctability, correctable, definitionParts, definitionShown, entryShown, filedUnderAmendment17, shownActText, upheldCorrections } from "./shownText"

/**
 * Amendment 17 Part O item 2.5 — the shown text, read from the fold: an act with no correction reads exactly as filed
 * (the reader's release 50 path); a corrected one reads with its corrections applied, its text as filed beside it and
 * each correction in its history, oldest first. A definition's shown body is the projector's `correction.shown` for the
 * same world, by construction (the same core call), which this proves by projecting the world.
 */

type Fact = { event: EventEnvelope; outcome: Outcome; state: CoreState }
function recordedWorld() {
  const facts: Fact[] = []
  const w = world({}, g => {
    const sim = new LogSim(g)
    const submit = sim.submit.bind(sim)
    sim.submit = (c, ts) => {
      const r = submit(c, ts)
      if (r.accepted) facts.push({ event: r.event!, outcome: r.outcome!, state: structuredClone(sim.state) })
      return r
    }
    return sim
  })
  return { w, facts }
}
async function project(facts: Fact[]) {
  const last = facts[facts.length - 1].state
  const { db, tables } = memoryDb({
    user: new Map(Object.keys(last.actors).filter(fp => fp.startsWith("fp-u")).map(fp => [fp, { id: fp }])),
    agent: new Map(Object.keys(last.actors).filter(fp => fp.startsWith("fp-a")).map(fp => [fp, { id: fp }])),
  })
  const ids = new Map<string, { type: string; id: string }>([
    ...Object.keys(last.actors).map(fp => [fp, { type: fp.startsWith("fp-u") ? "user" : "agent", id: fp }] as [string, { type: string; id: string }]),
    [KEYS.court, { type: "system", id: "court" }],
  ])
  const identityKinds = new Set(["HOUSE_FOUNDED", "AGENT_MINTED", "ENTITY_REGISTERED"])
  for (const f of facts) {
    if (identityKinds.has(f.event.kind)) continue
    await projectEvent(f.event, f.outcome, f.state, db as never, ids as never, { events: 0, rows: {}, exclusions: [], skipped: [] })
  }
  return tables
}

const NEW_CLAUSE = "e.g.: the Linux kernel; the seL4 microkernel | not: a hypervisor's guest"

/** A world with an entry filed before Amendment 17 and one filing after it, each corrected and projected. */
async function correctedWorld() {
  const { w, facts } = recordedWorld()
  w.activate("amendment-16", AMENDMENT_16)
  const author = w.spawnAgent()
  const corrector = w.spawnUser()
  const old = w.accept(author) // filed before activation: no part hashes
  const oldDefFiled = w.define(author, old, GOOD)
  const oldDef = (oldDefFiled.event!.payload as { actId: string }).actId
  w.courtRule(oldDef, "ACCEPTED")
  w.activate("amendment-17", AMENDMENT_17)
  for (let i = 0; i < 4; i++) w.accept(corrector)
  const entry = w.accept(author) // the one filing: the entry and `${entry}-def`
  const def = `${entry}-def`
  const correct = (targetType: string, targetId: string, part: string, value: string, ruling: "ACCEPTED" | "REJECTED" = "ACCEPTED") => {
    w.must(cand("CONTEST_FILED", corrector, { targetType, targetId, mode: "CORRECT", correction: { part, value }, reasoning: `[${part}] wrong` }))
    const c = Object.values(w.sim.state.challenges).find(x => x.targetId === targetId && x.status === "PENDING")!
    w.courtRule(c.id, ruling, "CHALLENGE")
    return c.id
  }
  const ids = {
    oldScope: correct("ENTRY", old, "scope", "made: a kernel people keep releasing"),
    referent: correct("ENTRY", entry, "referent", "CONCEPT"),
    scope: correct("ENTRY", entry, "scope", "made: the program people write and maintain"),
    dismissed: correct("DEFINITION", def, "formal", "nucleus alter", "REJECTED"),
    horizon: correct("DEFINITION", def, "horizon", "centuries"),
    examples: correct("DEFINITION", def, "examples", NEW_CLAUSE),
  }
  const tables = await project(facts)
  return { w, state: w.sim.state, tables, author, corrector, old, oldDef, entry, def, ids }
}

describe("the shown text (Amendment 17 Part O item 2.5)", () => {
  it("reads an act with no correction exactly as filed, and adds nothing", () => {
    const state = { acts: { e: { id: "e", kind: "ENTRY", status: "ACCEPTED", referent: "WORD" }, d: { id: "d", kind: "DEFINITION", status: "ACCEPTED" } }, challenges: {} } as unknown as CoreState
    expect(entryShown(state, { id: "e", scopeJustification: "made" })).toEqual({ scopeJustification: "made", referent: "WORD" })
    expect(definitionShown(state, { id: "d", body: GOOD_A17 })).toEqual({ body: GOOD_A17 }) // no prose hash: no parts
    expect(shownActText(state, "DEFINITION", "d", GOOD_A17)).toEqual({ text: GOOD_A17, corrected: 0 })
    expect(shownActText(null, "ENTRY", "e", "made")).toEqual({ text: "made", corrected: 0 })
    expect(upheldCorrections(state, state.acts.e)).toEqual([])
  })

  it("shows an entry's scope and referent corrected, the parts as filed beside them, each correction in order", async () => {
    const { state, tables, entry, ids } = await correctedWorld()
    const row = tables.entry.get(entry) as { id: string; scopeJustification: string }
    expect(row.scopeJustification).toBe("s") // the projector never rewrites it
    const shown = entryShown(state, row)
    expect(shown).toEqual({
      scopeJustification: "made: the program people write and maintain",
      referent: "CONCEPT",
      asFiled: { scopeJustification: "s", referent: "THING" },
      corrections: [
        { id: ids.referent, part: "referent", value: "CONCEPT", valueHash: partHash("referent", "CONCEPT"), replacedHash: partHash("referent", "THING"), upheldSeq: state.acts[entry].corrections![0].atSeq },
        { id: ids.scope, part: "scope", value: "made: the program people write and maintain", valueHash: partHash("scope", "made: the program people write and maintain"), replacedHash: partHash("scope", "s"), upheldSeq: state.acts[entry].corrections![1].atSeq },
      ],
    })
    // the projection's own row for each correction says the same
    expect(tables.correction.get(ids.scope)).toMatchObject({ status: "ACCEPTED", shown: shown.scopeJustification, proposed: shown.scopeJustification })
    expect(tables.correction.get(ids.referent)).toMatchObject({ status: "ACCEPTED", replacedHash: partHash("referent", "THING") })
  })

  it("shows an entry filed before Amendment 17 with its scope corrected: the first correction replaced no hash", async () => {
    const { state, tables, old, ids } = await correctedWorld()
    const shown = entryShown(state, tables.entry.get(old) as { id: string; scopeJustification: string })
    expect(shown.scopeJustification).toBe("made: a kernel people keep releasing")
    expect(shown.asFiled).toEqual({ scopeJustification: "s" })
    expect(shown.corrections).toEqual([expect.objectContaining({ id: ids.oldScope, part: "scope", replacedHash: null })])
  })

  it("shows a definition with its corrections applied: the body the projector shows, its parts, the body as filed", async () => {
    const { state, tables, def, ids } = await correctedWorld()
    const row = tables.definition.get(def) as { id: string; body: string }
    expect(row.body).toBe(GOOD_A17)
    const shown = definitionShown(state, row)
    // the same text as the projection's correction table, for the last correction upheld
    expect(shown.body).toBe(tables.correction.get(ids.examples)!.shown)
    expect(shown.body).toContain(NEW_CLAUSE)
    expect(shown.body).toContain("horizon: centuries")
    expect(shown.parts).toEqual({ formal: "nucleus systematis", substrate: "matter", horizon: "centuries", explicit: "yes", examples: NEW_CLAUSE })
    expect(shown.asFiled).toEqual({ body: GOOD_A17, parts: definitionParts(GOOD_A17) })
    expect(shown.asFiled!.parts!.horizon).toBe("generations")
    // the dismissed correction is not in the history; the upheld two are, oldest first
    expect(shown.corrections!.map(c => [c.id, c.part])).toEqual([[ids.horizon, "horizon"], [ids.examples, "examples"]])
    expect(shownActText(state, "DEFINITION", def, row.body)).toEqual({ text: shown.body, corrected: 2 })
  })

  it("serves a definition's parts only when it was filed after activation", async () => {
    const { state, tables, oldDef, def } = await correctedWorld()
    expect(definitionShown(state, tables.definition.get(oldDef) as { id: string; body: string })).toEqual({ body: GOOD })
    const fresh = structuredClone(state)
    fresh.acts[def].corrections = []
    expect(definitionShown(fresh, { id: def, body: GOOD_A17 })).toEqual({ body: GOOD_A17, parts: definitionParts(GOOD_A17) })
  })
})

describe("what a correction reaches now (Amendment 17 Part O item 2.1; build spec 2.4)", () => {
  it("is absent while the predicate is off, for every act", async () => {
    const { state, entry, def, old } = await correctedWorld()
    for (const id of [entry, def, old]) expect(correctability(state, state.acts[id], false)).toEqual({})
  })

  it("follows the head, the status and the filing era with the predicate on", async () => {
    const { state, entry, def, old, oldDef, author } = await correctedWorld()
    expect(correctability(state, state.acts[entry], true)).toEqual({ correctable: ["scope", "referent"], filedUnderAmendment17: true })
    expect(correctability(state, state.acts[old], true)).toEqual({ correctable: ["scope", "referent"], filedUnderAmendment17: false })
    expect(correctability(state, state.acts[def], true)).toEqual({ correctable: ["formal", "substrate", "horizon", "explicit", "examples"], filedUnderAmendment17: true })
    expect(correctability(state, state.acts[oldDef], true)).toEqual({ correctable: [], filedUnderAmendment17: false })
    // not the head: a later accepted version heads the entry
    const later = structuredClone(state)
    later.acts["def-later"] = { ...later.acts[def], id: "def-later", version: (later.acts[def].version ?? 1) + 1, filedSeq: later.seq, corrections: undefined }
    expect(correctable(later, later.acts[def])).toEqual([])
    expect(filedUnderAmendment17(later.acts[def])).toBe(true) // rider 2 still reaches it
    // not accepted
    const provisional = structuredClone(state)
    provisional.acts[entry].status = "PROVISIONAL"
    provisional.acts[def].status = "PROVISIONAL"
    expect(correctable(provisional, provisional.acts[entry])).toEqual([])
    expect(correctable(provisional, provisional.acts[def])).toEqual([])
    // an edge or a label has no correctable part, and is served neither field
    expect(correctability(state, { id: "x", kind: "EDGE", authorFp: author, status: "ACCEPTED", filedSeq: 1, contentHash: "x" }, true)).toEqual({})
  })
})
