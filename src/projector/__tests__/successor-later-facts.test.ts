import { describe, expect, it } from "vitest"
import { projectEvent } from "../projector"
import { LogSim } from "../../core/sequencer"
import type { CoreState, EventEnvelope, Outcome } from "../../core/types"
import { GOOD_A17, KEYS, cand, inForce, world } from "../../core/__tests__/a17world"
import { memoryDb } from "./memory-db"

/**
 * A REPLACE successor's rows are created (or verified) by the fact that seats it, and by no later one. Every later fact
 * on a successor — an upheld CORRECT (Amendment 17 Part O item 2), an upheld STRIKE, its entry's cascade, a second
 * REPLACE's teardown — is a status or field write like any act's. Before, the projector rebuilt the seat on each of
 * them with the later event's timestamp and the folded current fields, and threw "disagrees with its REPLACE ruling",
 * which halts the writer (latent in release 49 for an upheld STRIKE or a cascade; certain under Amendment 17 for every
 * upheld correction of a successor).
 *
 * Each world is projected event by event, from its first fact (identity facts aside), into a stateful in-memory database,
 * with the state the fold reached at each event — as the durable writer and the batch replay do.
 */
type Fact = { event: EventEnvelope; outcome: Outcome; state: CoreState }

function recordedWorld(dials?: Record<string, number | string | boolean>) {
  const facts: Fact[] = []
  const w = world(dials, g => {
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
  // the identity facts' rows need real keys (the identity projection checks fingerprints); the fpMap stands in for them
  const identityKinds = new Set(["HOUSE_FOUNDED", "AGENT_MINTED", "ENTITY_REGISTERED"])
  for (const f of facts) {
    if (identityKinds.has(f.event.kind)) continue
    try {
      await projectEvent(f.event, f.outcome, f.state, db as never, ids as never, { events: 0, rows: {}, exclusions: [], skipped: [] })
    } catch (err) {
      throw new Error(`projection failed at seq ${f.event.seq} (${f.event.kind}): ${(err as Error).message}`)
    }
  }
  return tables
}

const pending = (w: ReturnType<typeof world>, targetId: string) =>
  Object.values(w.sim.state.challenges).find(c => c.targetId === targetId && c.status === "PENDING")!

/** An accepted entry, REPLACEd by a drafted successor (`succ:` entry + `succdef:` definition), seated by the court. */
function seatEntrySuccessor(w: ReturnType<typeof world>, author: string, challenger: string, referent?: string) {
  const target = w.accept(author)
  w.must(cand("CONTEST_FILED", challenger, {
    targetType: "ENTRY", targetId: target, mode: "REPLACE", reasoning: "a better carving",
    replacementSpec: { canonicalName: "better-kernel", scopeJustification: "made", definitionBody: GOOD_A17, ...(referent ? { referent } : {}) },
  }))
  const swap = pending(w, target)
  const seat = w.courtRule(swap.id, "ACCEPTED", "CHALLENGE")
  return { target, swap, seat, succ: `succ:${swap.id}`, succdef: `succdef:${swap.id}` }
}

/** An accepted entry's definition, REPLACEd by a successor definition (`succ:` definition), seated by the court. */
function seatDefinitionSuccessor(w: ReturnType<typeof world>, author: string, challenger: string) {
  const entry = w.accept(author)
  const def = `${entry}-def`
  const body = GOOD_A17.replace("privileged program", "privileged, always-resident program")
  w.must(cand("CONTEST_FILED", challenger, { targetType: "DEFINITION", targetId: def, mode: "REPLACE", reasoning: "r", replacementSpec: { body } }))
  const swap = pending(w, def)
  w.courtRule(swap.id, "ACCEPTED", "CHALLENGE")
  return { entry, def, succ: `succ:${swap.id}` }
}

function players(w: ReturnType<typeof world>) {
  inForce(w, 17)
  const author = w.spawnAgent()
  const challenger = w.spawnUser()
  for (let i = 0; i < 10; i++) w.accept(challenger)
  return { author, challenger }
}

describe("projector — a REPLACE successor's rows are made by its seating fact only", () => {
  it("an upheld referent CORRECT of a seated successor entry repaints its referent, and the seat's row stays as seated", async () => {
    const { w, facts } = recordedWorld()
    const { author, challenger } = players(w)
    const { succ, seat } = seatEntrySuccessor(w, author, challenger)
    w.must(cand("CONTEST_FILED", challenger, { targetType: "ENTRY", targetId: succ, mode: "CORRECT", correction: { part: "referent", value: "CONCEPT" }, reasoning: "[2 referent]" }))
    const c = pending(w, succ)
    w.courtRule(c.id, "ACCEPTED", "CHALLENGE")
    expect(w.sim.state.acts[succ].referent).toBe("CONCEPT")

    const tables = await project(facts)
    expect(tables.entry.get(succ)).toMatchObject({
      referent: "CONCEPT", status: "ACCEPTED", scopeJustification: "made", createdAt: new Date(seat.event!.ts),
    })
    expect(tables.correction.get(c.id)).toMatchObject({ status: "ACCEPTED" })
  })

  it("an upheld scope CORRECT of a seated successor entry projects (the seat is not rebuilt)", async () => {
    const { w, facts } = recordedWorld()
    const { author, challenger } = players(w)
    const { succ, seat } = seatEntrySuccessor(w, author, challenger)
    w.must(cand("CONTEST_FILED", challenger, { targetType: "ENTRY", targetId: succ, mode: "CORRECT", correction: { part: "scope", value: "made and maintained" }, reasoning: "[1 made]" }))
    const c = pending(w, succ)
    w.courtRule(c.id, "ACCEPTED", "CHALLENGE")

    const tables = await project(facts)
    expect(tables.entry.get(succ)).toMatchObject({ status: "ACCEPTED", scopeJustification: "made", createdAt: new Date(seat.event!.ts) })
    expect(tables.correction.get(c.id)).toMatchObject({ status: "ACCEPTED", shown: "made and maintained" })
  })

  it("an upheld trailer CORRECT of a seated successor definition, and of a drafted entry's succdef:, projects", async () => {
    const { w, facts } = recordedWorld()
    const { author, challenger } = players(w)
    const { succ } = seatDefinitionSuccessor(w, author, challenger)
    const drafted = seatEntrySuccessor(w, author, challenger)
    for (const target of [succ, drafted.succdef]) {
      w.must(cand("CONTEST_FILED", challenger, { targetType: "DEFINITION", targetId: target, mode: "CORRECT", correction: { part: "horizon", value: "a life" }, reasoning: "[6 trailer: horizon]" }))
      w.courtRule(pending(w, target).id, "ACCEPTED", "CHALLENGE")
      expect(w.sim.state.acts[target].corrections).toHaveLength(1)
    }
    const tables = await project(facts)
    for (const target of [succ, drafted.succdef]) {
      const fix = Object.values(w.sim.state.challenges).find(c => c.targetId === target && c.mode === "CORRECT")!
      expect(tables.correction.get(fix.id)).toMatchObject({ status: "ACCEPTED" })
      expect(String(tables.correction.get(fix.id)!.shown)).toContain("horizon: a life")
    }
  })

  it("an upheld STRIKE of a seated successor entry cascades its succdef:, and both rows fall (release 49's latent case)", async () => {
    const { w, facts } = recordedWorld()
    const { author, challenger } = players(w)
    const { succ, succdef } = seatEntrySuccessor(w, author, challenger)
    w.must(cand("CONTEST_FILED", challenger, { targetType: "ENTRY", targetId: succ, mode: "STRIKE", reasoning: "fails to carve" }))
    w.courtRule(pending(w, succ).id, "ACCEPTED", "CHALLENGE")
    expect(w.sim.state.acts[succ].status).toBe("REJECTED")
    expect(w.sim.state.acts[succdef].status).toBe("REJECTED")

    const tables = await project(facts)
    expect(tables.entry.get(succ)).toMatchObject({ status: "REJECTED" })
    expect(tables.definition.get(succdef)).toMatchObject({ status: "REJECTED" })
  })

  it("an upheld STRIKE of a seated successor definition projects", async () => {
    const { w, facts } = recordedWorld()
    const { author, challenger } = players(w)
    const { succ } = seatDefinitionSuccessor(w, author, challenger)
    w.must(cand("CONTEST_FILED", challenger, { targetType: "DEFINITION", targetId: succ, mode: "STRIKE", reasoning: "fails to carve" }))
    w.courtRule(pending(w, succ).id, "ACCEPTED", "CHALLENGE")
    const tables = await project(facts)
    expect(tables.definition.get(succ)).toMatchObject({ status: "REJECTED" })
  })

  it("a second REPLACE of a seated successor entry orphans its succdef: and transfers its alias by id", async () => {
    const { w, facts } = recordedWorld()
    const { author, challenger } = players(w)
    const first = seatEntrySuccessor(w, author, challenger)
    const alias = `succalias:${first.swap.id}`
    expect(w.sim.state.acts[alias]).toMatchObject({ kind: "LABEL", entryId: first.succ })
    w.must(cand("CONTEST_FILED", challenger, {
      targetType: "ENTRY", targetId: first.succ, mode: "REPLACE", reasoning: "better still",
      replacementSpec: { canonicalName: "best-kernel", scopeJustification: "made", definitionBody: GOOD_A17 },
    }))
    const second = pending(w, first.succ)
    w.courtRule(second.id, "ACCEPTED", "CHALLENGE")
    expect(w.sim.state.acts[first.succdef]).toMatchObject({ status: "REJECTED", orphaned: true })
    expect(w.sim.state.acts[alias].entryId).toBe(`succ:${second.id}`)

    const tables = await project(facts)
    expect(tables.definition.get(first.succdef)).toMatchObject({ status: "REJECTED" })
    expect(tables.label.get(alias)).toMatchObject({ entryId: `succ:${second.id}`, kind: "ALIAS" })
    expect(tables.entry.get(first.succ)).toMatchObject({ status: "SUPERSEDED" })
  })

  it("re-projecting the seating fact verifies the seat, and still refuses a row that disagrees with it", async () => {
    const { w, facts } = recordedWorld()
    const { author, challenger } = players(w)
    const { succ, seat } = seatEntrySuccessor(w, author, challenger, "CONCEPT")
    const tables = await project(facts)
    expect(tables.entry.get(succ)).toMatchObject({ referent: "CONCEPT", createdAt: new Date(seat.event!.ts) })
    const seatFact = facts.find(f => f.event.seq === seat.event!.seq)!
    // the same database, the same fact: idempotent
    const again = () => {
      const ids = new Map(Object.keys(seatFact.state.actors).map(fp => [fp, { type: fp.startsWith("fp-u") ? "user" as const : "agent" as const, id: fp }]))
      return projectEvent(seatFact.event, seatFact.outcome, seatFact.state, memoryDb(tables).db as never, ids as never, { events: 0, rows: {}, exclusions: [], skipped: [] })
    }
    await expect(again()).resolves.toBeUndefined()
    tables.entry.get(succ)!.referent = "THING"
    await expect(again()).rejects.toThrow(`successor entry ${succ} disagrees with its REPLACE ruling`)
  })
})
