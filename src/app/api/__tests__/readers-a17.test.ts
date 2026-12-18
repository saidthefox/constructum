import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"
import { renderToStaticMarkup } from "react-dom/server"
import { AMENDMENT_16_DIALS, BODY_A16, recordedWorld, type Row, type Tables } from "./reader-world"
import { AMENDMENT_17, CARVE, CLAUSE, TRAILER_A17 } from "@/core/__tests__/a17world"
import { partHash } from "@/core/corrections"
import { CORRECT_WAITS } from "@/core/ladder"
import { parseTrailer } from "@/lib/trailer"
import { RESTATES_FILED_SCOPE } from "@/lib/contest"
import { definitionParts, definitionShown } from "@/lib/shownText"
import { fold } from "@/core/reducer"
import { captureAccepted, captureStatus } from "@/lib/historicalGraph"
import { installGraphHistoryCheckpoint, resetGraphHistoryIndex } from "@/lib/graphHistoryIndex"
import type { CoreState, EventEnvelope } from "@/core/types"

/**
 * Amendment 17 build spec 2.4: the readers on a world where corrections stand. Each shows an act as it stands (its
 * upheld corrections applied), its text as filed and each correction beside it, oldest first; a correction's screen
 * shows what the part held before; a correction names no defect anywhere; and what a correction reaches now is served
 * only while the amendment is in force. The world (a recorded LogSim, its projection rows beside it, the readers' Prisma
 * stand-in) is the one readers-release50.test.ts reads, with Amendment 17 activated and corrections filed through the
 * door: upheld, dismissed, lapsed, voided with their entry, and live.
 */

const h = vi.hoisted(() => ({ state: null as unknown, events: [] as unknown[], tables: {} as Record<string, unknown[]>, log: [] as string[], inForce: true }))

vi.mock("@/lib/recordRuntime", () => ({
  commandState: () => h.state,
  commandEvents: () => h.events,
  commandGenesisCutTs: () => "2026-10-01T00:00:00.000Z",
  commandGenesisState: () => h.state,
}))
vi.mock("@/lib/prisma", async () => {
  const { fakePrisma: fake } = await import("./reader-world")
  return { prisma: new Proxy({}, { get: (_, model: string) => (fake(h.tables as Tables, h.log) as Record<string, unknown>)[model] }) }
})
vi.mock("@/lib/auth", () => ({ getContributor: async () => null }))
vi.mock("@/lib/publicJudgments", () => ({
  publicJudgmentHistory: async (id: string, targetType: string) => ({ judgments: [], judgmentHistory: [], ruledAt: null, target: `${targetType}:${id}` }),
}))
// No DIAL_SET selects the retained Amendment 17 ruleset (lib/nextSeqDials.ts AMENDMENT_17_RULESETS) here: this world
// selects the legacy ruleset hash, which the test names as the stand-in that carries the amendment, as
// one-filing.test.ts does. `inForce: false` reads the same world as an application where the amendment is not in force.
vi.mock("@/lib/nextSeqDials", async importOriginal => {
  const real = await importOriginal<typeof import("@/lib/nextSeqDials")>()
  const { LEGACY_PROTOCOL_V2_RULESET_HASH } = await import("@/core/ruleset-policy")
  return { ...real, amendment17InForce: (state: never) => h.inForce && real.amendment17InForce(state, new Set([LEGACY_PROTOCOL_V2_RULESET_HASH])) }
})

const DAY = 86_400_000
const BODY_A17 = `${CARVE}\n${CLAUSE}\n${TRAILER_A17}`
// short enough that a one-line reader's cut (160 or 240 characters) reaches the examples clause
const SHELL_BODY = `A shell is the program people type commands into; it persists as maintained source.\n${CLAUSE}\n${TRAILER_A17}`
const NEW_CLAUSE = "e.g.: the Linux kernel; the seL4 microkernel | not: a hypervisor's guest"
const OLD_SCOPE = "People made the kernel so programs share one machine; its maintainers keep it."
const SHELL_SCOPE = "A command interpreter people wrote."

function correctedWorld() {
  const w = recordedWorld()
  w.activate("amendment-16", AMENDMENT_16_DIALS)
  const author = w.agent("Author")
  const backer = w.agent("Backer")
  const corrector = w.user("Corrector")
  for (const [fp, n] of [[corrector, 20], [author, 6], [backer, 6]] as const) {
    for (let i = 0; i < n; i++) w.rule(w.entry(fp, `${fp}-construct-${i}`, "made by people to persist"), "ACCEPTED")
  }
  // filed before Amendment 17: no value hashes, so the door never sees the scope as filed
  const old = w.entry(author, "operating-system-kernel", OLD_SCOPE)
  w.rule(old, "ACCEPTED")
  const oldDef = w.define(author, old, BODY_A16)
  w.rule(oldDef, "ACCEPTED")
  const old2 = w.entry(author, "kernel-module", "A loadable piece people wrote for the kernel.")
  w.rule(old2, "ACCEPTED")
  w.activate("amendment-17", AMENDMENT_17)
  // filed after it, each the one filing of an entry and its definition
  const shell = w.filing(author, "unix-shell", SHELL_SCOPE, SHELL_BODY)
  w.rule(shell, "ACCEPTED")
  const lapse = w.filing(author, "lapsing-construct", "made", BODY_A17)
  w.rule(lapse, "ACCEPTED")
  const doomed = w.filing(author, "doomed-construct", "made", BODY_A17)
  w.rule(doomed, "ACCEPTED")
  const shellDef = `${shell}-def`
  const correct = (fp: string, targetType: string, targetId: string, part: string, value: string) =>
    w.contest(fp, { targetType, targetId, mode: "CORRECT", correction: { part, value }, reasoning: `[${part}] it is wrong` })!
  const upheld = (id: string) => { w.rule(id, "ACCEPTED", "CHALLENGE"); return id }
  const ids = {
    author, backer, corrector, old, oldDef, old2, shell, shellDef, lapse, doomed, doomedDef: `${doomed}-def`,
    oldScope: upheld(correct(corrector, "ENTRY", old, "scope", "made: a kernel people keep releasing")),
    referent: upheld(correct(corrector, "ENTRY", shell, "referent", "CONCEPT")),
    scope: upheld(correct(corrector, "ENTRY", shell, "scope", "made: the program people write and maintain")),
    dismissed: correct(corrector, "DEFINITION", shellDef, "formal", "nucleus alter"),
    horizon: "", examples: "", lapsed: "", voided: "", strike: "", struck: "", struckDef: "", restates: "", fresh: "", liveHorizon: "",
  }
  w.rule(ids.dismissed, "REJECTED", "CHALLENGE")
  ids.horizon = upheld(correct(corrector, "DEFINITION", shellDef, "horizon", "centuries"))
  ids.examples = upheld(correct(author, "DEFINITION", shellDef, "examples", NEW_CLAUSE)) // on the author's own act
  // a correction that lapses at its screen (Law 31e)
  ids.lapsed = correct(corrector, "ENTRY", lapse, "scope", "made by people, lately")
  w.tick(8 * DAY)
  // a correction live on a definition whose entry is struck: it concludes void (Part P rider 1)
  ids.voided = correct(corrector, "DEFINITION", ids.doomedDef, "horizon", "centuries")
  ids.strike = w.contest(backer, { targetType: "ENTRY", targetId: doomed, defect: "OUT_OF_SCOPE", reasoning: "[1 made] natural", mode: "STRIKE" })!
  w.rule(ids.strike, "ACCEPTED", "CHALLENGE")
  // corrected, then struck: what fell is shown as it stood when it fell
  ids.struck = w.filing(author, "struck-construct", "made", BODY_A17)
  ids.struckDef = `${ids.struck}-def`
  w.rule(ids.struck, "ACCEPTED")
  upheld(correct(corrector, "ENTRY", ids.struck, "scope", "made by people, and struck since"))
  upheld(correct(corrector, "DEFINITION", ids.struckDef, "examples", NEW_CLAUSE))
  w.rule(w.contest(corrector, { targetType: "ENTRY", targetId: ids.struck, defect: "OUT_OF_SCOPE", reasoning: "[1 made] natural", mode: "STRIKE" })!, "ACCEPTED", "CHALLENGE")
  // live: the old entry's scope as filed, which the door cannot see; a new scope for another old entry; a horizon
  ids.restates = correct(corrector, "ENTRY", old, "scope", ` ${OLD_SCOPE.replace("one machine", "one​ machine")}`)
  ids.fresh = correct(corrector, "ENTRY", old2, "scope", "A loadable module people write for a kernel.")
  ids.liveHorizon = correct(corrector, "DEFINITION", shellDef, "horizon", "a life")
  return { w, state: w.sim.state, ids }
}

let ids: ReturnType<typeof correctedWorld>["ids"]
let state: CoreState
let tables: Tables

beforeAll(() => {
  const world = correctedWorld()
  ids = world.ids
  state = world.state
  h.state = state
  h.events = world.w.sim.events
  tables = world.w.rows()
  h.tables = tables
  vi.useFakeTimers({ now: new Date(Date.parse(state.ts) + 60_000), toFake: ["Date"] })
})
afterAll(() => { vi.useRealTimers() })
beforeEach(() => { h.inForce = true; h.tables = tables })

async function read(call: () => Promise<Response>) {
  h.log.length = 0
  const response = await call()
  return { status: response.status, body: await response.json(), queries: [...h.log] }
}
const req = (path: string) => new NextRequest(`http://systema.test${path}`)
const params = (id: string) => ({ params: Promise.resolve({ id }) })
const row = (model: string, id: string) => (tables[model] as Row[]).find(r => r.id === id)!
const fact = (actId: string, challengeId: string) => state.acts[actId].corrections!.find(c => c.challengeId === challengeId)!

describe("the corrected world the readers read", () => {
  it("folds what the tests below assume", () => {
    expect(state.acts[ids.shell].referent).toBe("CONCEPT")
    expect(state.acts[ids.shell].corrections!.map(c => c.challengeId)).toEqual([ids.referent, ids.scope])
    expect(state.acts[ids.shellDef].corrections!.map(c => c.challengeId)).toEqual([ids.horizon, ids.examples])
    expect(state.acts[ids.old].corrections!.map(c => [c.challengeId, c.replacedHash])).toEqual([[ids.oldScope, undefined]])
    const status = (id: string) => state.challenges[id].status
    expect([ids.dismissed, ids.lapsed, ids.voided, ids.restates, ids.fresh, ids.liveHorizon].map(status))
      .toEqual(["REJECTED", "EXPIRED", "VOID", "PENDING", "PENDING", "PENDING"])
    // corrected, then struck with its definition
    expect([ids.struck, ids.struckDef].map(id => [state.acts[id].status, state.acts[id].corrections!.length])).toEqual([["REJECTED", 1], ["REJECTED", 1]])
    // the rows hold the text as filed: the projector never rewrites a scope or a body
    expect(row("entry", ids.shell).scopeJustification).toBe(SHELL_SCOPE)
    expect(row("definition", ids.shellDef).body).toBe(SHELL_BODY)
  })
})

describe("GET /api/entries/:id (Amendment 17 build spec 2.4)", () => {
  it("shows the entry and its carving as they stand, the text as filed and each correction beside them", async () => {
    const { GET } = await import("../entries/[id]/route")
    const { status, body } = await read(() => GET(req(`/api/entries/${ids.shell}`), params(ids.shell)))
    expect(status).toBe(200)
    const entry = body.entry
    expect(entry.scopeJustification).toBe("made: the program people write and maintain")
    expect(entry.referent).toBe("CONCEPT")
    expect(entry.asFiled).toEqual({ scopeJustification: SHELL_SCOPE, referent: "THING" })
    expect(entry.corrections).toEqual([
      { id: ids.referent, part: "referent", value: "CONCEPT", valueHash: partHash("referent", "CONCEPT"), replacedHash: partHash("referent", "THING"), upheldSeq: fact(ids.shell, ids.referent).atSeq },
      { id: ids.scope, part: "scope", value: "made: the program people write and maintain", valueHash: partHash("scope", "made: the program people write and maintain"), replacedHash: partHash("scope", SHELL_SCOPE), upheldSeq: fact(ids.shell, ids.scope).atSeq },
    ])
    expect(entry.correctable).toEqual(["scope", "referent"])
    expect(entry.filedUnderAmendment17).toBe(true)
    const [def] = entry.definitions
    expect(def.id).toBe(ids.shellDef)
    expect(def.body).toContain(NEW_CLAUSE)
    expect(def.body).toContain("horizon: centuries")
    expect(def.trailer).toEqual(parseTrailer(def.body, true))
    // the four-field trailer a definition filed after Amendment 17 ends with, read from the shown body
    expect(def.trailer).toMatchObject({ formal: "nucleus systematis", substrate: "matter", horizon: "centuries", explicit: true, epoch: null, error: null })
    expect(def.parts).toEqual({ formal: "nucleus systematis", substrate: "matter", horizon: "centuries", explicit: "yes", examples: NEW_CLAUSE })
    expect(def.asFiled).toEqual({ body: SHELL_BODY, parts: definitionParts(SHELL_BODY) })
    expect(def.corrections.map((c: { id: string }) => c.id)).toEqual([ids.horizon, ids.examples])
    expect(def.correctable).toEqual(["formal", "substrate", "horizon", "explicit", "examples"])
    expect(entry.currentDefinition.body).toBe(def.body)
    expect(entry.currentDefinition.trailer).toEqual(def.trailer)
    // the parts: each with its Law 18b item, and a correction's own route beside the parts it reaches
    const part = (name: string) => body.howToContest.parts.find((p: { part: string }) => p.part === name)
    expect(part("scope")).toMatchObject({ item: "1 made", correct: { route: "open" } })
    expect(part("referent")).toMatchObject({ item: "2 referent", correct: { route: "open" } })
    // a correction of the horizon is live on the definition: its route waits, in the door's words
    expect(part("trailer field")).toMatchObject({ item: "6 trailer: <field>", correct: { route: "closed", note: CORRECT_WAITS, liveContest: ids.liveHorizon } })
    expect(body.howToContest.routes.correct).toContain("a correction, on any route")
  })

  it("lists a live correction with its part and value, and no placeholder defect", async () => {
    const { GET } = await import("../entries/[id]/route")
    const { body } = await read(() => GET(req(`/api/entries/${ids.old}`), params(ids.old)))
    expect(body.entry.scopeJustification).toBe("made: a kernel people keep releasing")
    expect(body.entry.asFiled).toEqual({ scopeJustification: OLD_SCOPE })
    expect(body.entry.corrections).toEqual([expect.objectContaining({ id: ids.oldScope, replacedHash: null })])
    expect(body.entry.filedUnderAmendment17).toBe(false)
    // filed before the amendment: the definition is replaced whole, never corrected
    expect(body.entry.definitions[0]).toMatchObject({ id: ids.oldDef, body: BODY_A16, correctable: [], filedUnderAmendment17: false })
    expect(body.entry.definitions[0]).not.toHaveProperty("parts")
    expect(body.challenges).toHaveLength(1)
    expect(body.challenges[0]).toMatchObject({ id: ids.restates, mode: "CORRECT", correction: { part: "scope", proposed: state.challenges[ids.restates].correction!.value } })
    expect(body.challenges[0]).not.toHaveProperty("challengeType")
  })

  it("serves no correctable and release 50's howToContest where the amendment is not in force", async () => {
    h.inForce = false
    const { GET } = await import("../entries/[id]/route")
    const { body } = await read(() => GET(req(`/api/entries/${ids.shell}`), params(ids.shell)))
    expect(body.entry).not.toHaveProperty("correctable")
    expect(body.entry).not.toHaveProperty("filedUnderAmendment17")
    expect(body.entry.definitions[0]).not.toHaveProperty("correctable")
    expect(body.howToContest.parts[0]).not.toHaveProperty("item")
    expect(body.howToContest.routes).not.toHaveProperty("correct")
    // the shown text is the data's, not the predicate's: a correction that stands is shown
    expect(body.entry.scopeJustification).toBe("made: the program people write and maintain")
  })
})

describe("GET /api/entries (Amendment 17 build spec 2.4)", () => {
  const listed = async (inForce: boolean) => {
    h.inForce = inForce
    const { GET } = await import("../entries/route")
    const { status, body } = await read(() => GET(req("/api/entries?status=ACCEPTED&limit=200")))
    expect(status).toBe(200)
    return (id: string) => body.entries.find((e: { id: string }) => e.id === id)
  }

  it("lists an entry and its carving as /api/entries/:id shows them, the text as filed and each correction beside them", async () => {
    const { GET } = await import("../entries/[id]/route")
    const detail = (await read(() => GET(req(`/api/entries/${ids.shell}`), params(ids.shell)))).body.entry
    const shell = (await listed(true))(ids.shell)
    expect(shell.scopeJustification).toBe("made: the program people write and maintain")
    expect(shell.scopeJustification).toBe(detail.scopeJustification)
    expect(shell.referent).toBe("CONCEPT")
    expect(shell.asFiled).toEqual(detail.asFiled)
    expect(shell.corrections).toEqual(detail.corrections)
    expect(shell.definitions).toHaveLength(1)
    const [def] = shell.definitions
    expect(def.id).toBe(ids.shellDef)
    expect(def.body).toBe(detail.currentDefinition.body)
    expect(def.body).toContain("horizon: centuries")
    expect(def.body).toContain(NEW_CLAUSE)
    expect(def.asFiled).toEqual({ body: SHELL_BODY, parts: definitionParts(SHELL_BODY) })
    expect(def.corrections.map((c: { id: string }) => c.id)).toEqual([ids.horizon, ids.examples])
    // the contentHash beside it still commits the text as filed
    expect(shell.contentHash).toBe(row("entry", ids.shell).contentHash)
  })

  it("lists an entry no correction has touched as release 50 lists it, and shows the data's text whatever the predicate", async () => {
    const on = await listed(true)
    const untouched = on(ids.old2)
    expect(untouched.scopeJustification).toBe(row("entry", ids.old2).scopeJustification)
    expect(untouched).not.toHaveProperty("asFiled")
    expect(untouched).not.toHaveProperty("corrections")
    // the old entry: its scope corrected, its definition (filed before the amendment) never
    const old = on(ids.old)
    expect(old.scopeJustification).toBe("made: a kernel people keep releasing")
    expect(old.asFiled).toEqual({ scopeJustification: OLD_SCOPE })
    expect(old.definitions[0]).toMatchObject({ id: ids.oldDef, body: BODY_A16 })
    expect(old.definitions[0]).not.toHaveProperty("corrections")
    const off = await listed(false)
    expect(off(ids.shell)).toEqual(on(ids.shell))
  })
})

describe("GET /api/act/:id (Amendment 17 build spec 2.4)", () => {
  it("shows an entry's scope as it stands, as filed beside it", async () => {
    const { GET } = await import("../act/[id]/route")
    const { body } = await read(() => GET(req(`/api/act/${ids.shell}`), params(ids.shell)))
    expect(body).toMatchObject({
      type: "ENTRY", note: "made: the program people write and maintain", asFiled: { scopeJustification: SHELL_SCOPE, referent: "THING" },
      correctable: ["scope", "referent"], filedUnderAmendment17: true,
    })
    expect(body.corrections.map((c: { id: string }) => c.id)).toEqual([ids.referent, ids.scope])
  })

  it("shows a definition's body as it stands, with its parts, as filed beside it", async () => {
    const { GET } = await import("../act/[id]/route")
    const { body } = await read(() => GET(req(`/api/act/${ids.shellDef}`), params(ids.shellDef)))
    expect(body.type).toBe("DEFINITION")
    expect(body.note).toContain(NEW_CLAUSE)
    expect(body.parts.horizon).toBe("centuries")
    expect(body.asFiled.body).toBe(SHELL_BODY)
    expect(body.corrections.map((c: { id: string }) => c.id)).toEqual([ids.horizon, ids.examples])
    expect(body.correctable).toEqual(["formal", "substrate", "horizon", "explicit", "examples"])
    h.inForce = false
    const off = (await read(() => GET(req(`/api/act/${ids.shellDef}`), params(ids.shellDef)))).body
    expect(off).not.toHaveProperty("correctable")
    expect(off.note).toBe(body.note)
  })
})

describe("a correction's screen (GET /api/pending, GET /api/contested; Amendment 17 build spec 2.4)", () => {
  const screens = async () => {
    const pending = await import("../pending/route")
    const contested = await import("../contested/route")
    return {
      pending: (await read(() => pending.GET(req("/api/pending")))).body.contested as Array<Record<string, unknown>>,
      contested: (await read(() => contested.GET())).body.contested as Array<Record<string, unknown>>,
    }
  }

  it("shows what the part held before: as filed, and each upheld value, oldest first", async () => {
    for (const list of Object.values(await screens())) {
      const live = list.find(item => item.id === ids.liveHorizon)!
      expect(live.correction).toEqual({
        part: "horizon", standing: "centuries", proposed: "a life", asFiled: "generations",
        history: [{ value: "centuries", upheldSeq: fact(ids.shellDef, ids.horizon).atSeq }],
        verdict: expect.any(Object),
      })
      // the act beside it, as it stands
      expect(live.def).toContain(NEW_CLAUSE)
    }
  })

  it("marks the one value the door cannot see, and only that one", async () => {
    for (const list of Object.values(await screens())) {
      const restates = list.find(item => item.id === ids.restates)!
      expect(restates.correction).toMatchObject({
        part: "scope", standing: "made: a kernel people keep releasing", asFiled: OLD_SCOPE,
        history: [{ value: "made: a kernel people keep releasing", upheldSeq: fact(ids.old, ids.oldScope).atSeq }],
        restates: RESTATES_FILED_SCOPE,
      })
      expect(restates.scope).toBe("made: a kernel people keep releasing") // the entry as it stands
      for (const id of [ids.fresh, ids.liveHorizon]) expect(list.find(item => item.id === id)!.correction).not.toHaveProperty("restates")
    }
  })

  it("never shows a correction's placeholder as its defect (the /api/contested regression)", async () => {
    const { pending, contested } = await screens()
    for (const list of [pending, contested]) {
      const corrections = list.filter(item => item.mode === "CORRECT")
      expect(corrections.map(item => item.id).sort()).toEqual([ids.restates, ids.fresh, ids.liveHorizon].sort())
      for (const item of corrections) expect(item).not.toHaveProperty("defect")
    }
    expect(JSON.stringify(contested)).not.toContain("OUT_OF_SCOPE")
  })
})

describe("GET /api/challenges (Amendment 17 build spec 2.4)", () => {
  const list = async (query: string) => {
    const { GET } = await import("../challenges/route")
    return read(() => GET(req(`/api/challenges${query}`)))
  }

  it("lists an upheld correction with what the fold keeps of it, and whose act it was", async () => {
    const { body } = await list("?status=ACCEPTED")
    const byId = (id: string) => body.challenges.find((c: { id: string }) => c.id === id)
    expect(byId(ids.scope)).toMatchObject({
      mode: "CORRECT",
      correction: {
        part: "scope", proposed: "made: the program people write and maintain", valueHash: partHash("scope", "made: the program people write and maintain"),
        replacedHash: partHash("scope", SHELL_SCOPE), upheldSeq: fact(ids.shell, ids.scope).atSeq,
        upheldAt: (row("challenge", ids.scope).resolvedAt as Date).toISOString(),
      },
      own: false,
    })
    expect(byId(ids.examples)).toMatchObject({ own: true })
    expect(byId(ids.oldScope).correction.replacedHash).toBeNull()
    for (const c of body.challenges.filter((x: { mode: string }) => x.mode === "CORRECT")) expect(c).not.toHaveProperty("challengeType")
    // a STRIKE is listed as release 50 lists it
    expect(byId(ids.strike)).toMatchObject({ challengeType: "OUT_OF_SCOPE", mode: "STRIKE" })
    expect(byId(ids.strike)).not.toHaveProperty("correction")
    const dismissed = (await list("?status=REJECTED")).body.challenges.find((c: { id: string }) => c.id === ids.dismissed)
    expect(dismissed.correction).toMatchObject({ part: "formal", proposed: "nucleus alter", replacedHash: null, upheldSeq: null, upheldAt: null })
  })

  it("lists a lapsed and a voided contest while the amendment is in force, and refuses them as release 50 does without it", async () => {
    const expired = await list("?status=EXPIRED")
    expect(expired.status).toBe(200)
    expect(expired.body.challenges.map((c: { id: string }) => c.id)).toEqual([ids.lapsed])
    expect(expired.body.challenges[0]).toMatchObject({ status: "EXPIRED", correction: { part: "scope", upheldSeq: null } })
    const voided = await list("?status=VOID")
    expect(voided.body.challenges.map((c: { id: string }) => c.id)).toEqual([ids.voided])
    expect((await list("?status=LAPSED")).body).toEqual({ error: "status must be PENDING, ACCEPTED, REJECTED, EXPIRED, or VOID" })
    h.inForce = false
    for (const query of ["?status=EXPIRED", "?status=VOID", "?status=LAPSED"]) {
      expect(await list(query)).toEqual({ status: 400, body: { error: "status must be PENDING, ACCEPTED, or REJECTED" }, queries: [] })
    }
  })
})

describe("the other readers show one text (Amendment 17 build spec 2.4)", () => {
  it("GET /api/graph: the carving excerpt and the trailer fields from the shown body", async () => {
    const { GET } = await import("../graph/route")
    const { body } = await read(() => GET(req("/api/graph")))
    const node = body.nodes.find((n: { id: string }) => n.id === ids.shell)
    expect(node.definition).toContain("seL4")
    expect(node.definition).not.toContain("FreeBSD")
    // a corrected horizon is what the map reads, from the four-field trailer, which the excerpt leaves off
    expect(node).toMatchObject({ formal: "nucleus systematis", substrate: "matter", horizon: "centuries", explicit: true })
    expect(node.definition).not.toContain("[formal:")
  })

  // The four-field trailer is read once the record holds the amendment's dial (lib/trailer.ts readsFourFields), not by
  // the predicate: a rollback leaves the dial recorded and the fields read. With the dial absent, release 50's reading,
  // so a standing body that happens to end with four fields reads no trailer, on the map or in the entry's versions.
  it("GET /api/graph and /api/entries/:id: the four-field trailer read from the amendment's dial on, and not before it", async () => {
    const shown = async () => {
      const graph = await import("../graph/route")
      const node = (await read(() => graph.GET(req("/api/graph")))).body.nodes.find((n: { id: string }) => n.id === ids.shell)
      const entries = await import("../entries/[id]/route")
      const { body } = await read(() => entries.GET(req(`/api/entries/${ids.shell}`), params(ids.shell)))
      return { node, trailer: body.entry.definitions.find((d: { id: string }) => d.id === ids.shellDef).trailer }
    }
    h.inForce = false
    const recorded = await shown()
    expect(recorded.node).toMatchObject({ formal: "nucleus systematis", horizon: "centuries", explicit: true })
    expect(recorded.trailer).toMatchObject({ formal: "nucleus systematis", epoch: null, error: null })
    const { AMENDMENT_17_VERSION: _dial, ...dials } = state.dials
    h.state = { ...state, dials }
    try {
      const absent = await shown()
      expect(absent.node).toMatchObject({ formal: null, substrate: null, horizon: null, explicit: null })
      expect(absent.node.definition).toContain("[formal: nucleus systematis")
      expect(absent.trailer).toBeNull()
    } finally {
      h.state = state
    }
  })

  it("GET /api/graph/history: a cut shows a corrected act as the record showed it then, the last as /api/graph", async () => {
    // Cuts taken from the record itself, folded through each seq: just before the referent's ruling, at it, at the
    // horizon's, and at the examples' (the last correction of the shell's carving).
    const events = h.events as EventEnvelope[]
    const roster = Object.values(state.acts)
      .filter(act => act.kind === "ENTRY" || act.kind === "DEFINITION" || act.kind === "EDGE")
      .map(act => ({ id: act.id, kind: act.kind as "ENTRY" | "DEFINITION" | "EDGE" }))
    const actIds = roster.map(entry => entry.id)
    const referentSeq = fact(ids.shell, ids.referent).atSeq
    const horizonSeq = fact(ids.shellDef, ids.horizon).atSeq
    const examplesSeq = fact(ids.shellDef, ids.examples).atSeq
    expect(referentSeq).toBeLessThan(horizonSeq)
    expect(horizonSeq).toBeLessThan(examplesSeq)
    const cutAt = (seq: number) => {
      const then = fold(events.filter(e => e.seq <= seq)).state
      return { seq, ts: then.ts, accepted: captureAccepted(then, actIds), provisional: captureStatus(then, actIds, "PROVISIONAL"), era: "record" as const, certainty: "canonical" as const }
    }
    installGraphHistoryCheckpoint({
      head: { seq: examplesSeq, hash: "a".repeat(64), ts: state.ts }, roster, archive: null,
      recordCuts: [referentSeq - 1, referentSeq, horizonSeq, examplesSeq].map(cutAt),
    })
    try {
      const { GET } = await import("../graph/history/route")
      const shellAt = async (cut: number) => {
        const { status, body } = await read(() => GET(new Request(`http://systema.test/api/graph/history?cut=${cut}`)))
        expect(status).toBe(200)
        return body.nodes.find((n: { id: string }) => n.id === ids.shell)
      }
      // before the referent's ruling: the entry and its carving as filed
      expect(await shellAt(0)).toMatchObject({ referent: "THING", horizon: "generations" })
      expect((await shellAt(0)).definition).toContain("FreeBSD")
      // from it, the referent as corrected; the carving still as filed
      expect(await shellAt(1)).toMatchObject({ referent: "CONCEPT", horizon: "generations" })
      // from the horizon's ruling, the corrected horizon; the examples as filed until theirs
      expect(await shellAt(2)).toMatchObject({ referent: "CONCEPT", horizon: "centuries" })
      expect((await shellAt(2)).definition).toContain("FreeBSD")
      const last = await shellAt(3)
      expect(last.definition).toContain("seL4")
      expect(last.definition).not.toContain("FreeBSD")
      // the last cut, after every correction of the shell, reads it as /api/graph does
      const graph = await import("../graph/route")
      const live = (await read(() => graph.GET(req("/api/graph")))).body.nodes.find((n: { id: string }) => n.id === ids.shell)
      for (const field of ["referent", "formal", "substrate", "horizon", "explicit", "definition", "definitionId"]) expect(last[field]).toEqual(live[field])
    } finally {
      resetGraphHistoryIndex()
    }
  })

  it("GET /api/definitions: the body shown, its corrections beside it", async () => {
    const { GET } = await import("../definitions/route")
    const { body } = await read(() => GET(req("/api/definitions?status=ACCEPTED&limit=500")))
    const def = body.definitions.find((d: { id: string }) => d.id === ids.shellDef)
    expect(def.body).toContain(NEW_CLAUSE)
    expect(def.corrections.map((c: { id: string }) => c.id)).toEqual([ids.horizon, ids.examples])
    expect(body.definitions.find((d: { id: string }) => d.id === ids.oldDef)).not.toHaveProperty("corrections")
  })

  it("GET /api/entity and GET /api/record: a definition's note as it stands", async () => {
    const entity = await import("../entity/route")
    const recent = (await read(() => entity.GET(req(`/api/entity?fp=${ids.author}`)))).body.recent as Array<{ type: string; summary: string; note: string }>
    const shown = definitionShown(state, { id: ids.shellDef, body: SHELL_BODY }).body
    expect(shown.slice(0, 160)).toContain("seL4")
    expect(recent.find(r => r.type === "DEFINITION" && r.summary === "define unix-shell")!.note).toBe(shown.replace(/\s+/g, " ").slice(0, 240))
    expect(recent.find(r => r.type === "NEW_ENTRY" && r.summary === "entry unix-shell")!.note).toBe("made: the program people write and maintain")
    const record = await import("../record/route")
    const acts = (await read(() => record.GET(req("/api/record?agent=Author")))).body.acts as Array<{ id: string; note: string }>
    expect(acts.find(a => a.id === ids.shellDef)!.note).toBe(shown.slice(0, 160))
  })

  it("GET /api/rejected: an act corrected before it fell, as it stood, as /api/act/:id shows it", async () => {
    const { GET } = await import("../rejected/route")
    const { body } = await read(() => GET(req("/api/rejected?status=REJECTED")))
    const note = (id: string) => body.acts.find((a: { id: string }) => a.id === id)!.note
    expect(note(ids.struck)).toBe("made by people, and struck since")
    const shown = definitionShown(state, { id: ids.struckDef, body: BODY_A17 }).body
    expect(shown.slice(0, 300)).toContain("seL4")
    expect(note(ids.struckDef)).toBe(shown.slice(0, 300))
    const act = await import("../act/[id]/route")
    expect((await read(() => act.GET(req(`/api/act/${ids.struck}`), params(ids.struck)))).body.note).toBe(note(ids.struck))
    // an act struck with no correction: as filed
    expect(note(ids.doomed)).toBe("made")
  })

  it("GET /api/acts: the content as filed, which the act hash commits; the display as it stands", async () => {
    const { GET } = await import("../acts/route")
    const entry = (await read(() => GET(req(`/api/acts?type=NEW_ENTRY&id=${ids.shell}`)))).body
    expect(entry.content.scopeJustification).toBe(SHELL_SCOPE)
    expect(entry.display).toMatchObject({ body: "made: the program people write and maintain", corrected: 2 })
    const def = (await read(() => GET(req(`/api/acts?type=DEFINITION&id=${ids.shellDef}`)))).body
    expect(def.content.body).toBe(SHELL_BODY)
    expect(def.display.body).toContain(NEW_CLAUSE)
    expect(def.display.corrected).toBe(2)
    const old = (await read(() => GET(req(`/api/acts?type=DEFINITION&id=${ids.oldDef}`)))).body
    expect(old.display).not.toHaveProperty("corrected")
    // a correction's screen is titled by its part, never by the placeholder
    const screen = (await read(() => GET(req(`/api/acts?type=challenge-stake&id=${encodeURIComponent(ids.liveHorizon)}`)))).body
    expect(screen.display.body).toMatch(/^CORRECTION of horizon: /)
  })

  it("/entries/:id: the entry's scope and its carving as they stand, each marked corrected", async () => {
    const { default: EntryPage } = await import("../../entries/[id]/page")
    const html = renderToStaticMarkup(await EntryPage(params(ids.shell)))
    expect(html).toContain("made: the program people write and maintain")
    expect(html).not.toContain(SHELL_SCOPE)
    expect(html).toContain("horizon: centuries")
    expect(html).toContain("seL4")
    expect(html).not.toContain("horizon: generations")
    // the entry (its referent and scope) and its definition (its horizon and examples)
    expect(html.match(/corrected \((\d+)\)/g)).toEqual(["corrected (2)", "corrected (2)"])
    // an entry no correction touched is marked nowhere
    expect(renderToStaticMarkup(await EntryPage(params(ids.old2)))).not.toContain("corrected (")
  })

  it("/entries and /taxonomy: a carving's excerpt as it stands, marked corrected", async () => {
    for (const page of [() => import("../../entries/page"), () => import("../../taxonomy/page")]) {
      const { default: Page } = await page()
      const html = renderToStaticMarkup(await Page())
      // the excerpt (140 or 120 characters) reaches the examples clause of the shell's carving, and no other
      expect(html).toContain("the seL4")
      expect(html).not.toContain("FreeBSD")
      expect(html.match(/corrected \((\d+)\)/g)).toEqual(["corrected (2)"])
    }
  })

  it("/verify: a corrected act's subtitle as it stands, marked corrected", async () => {
    // Only a confirmed act is corrected, and /verify lists acts awaiting judgment: the projection is made to list the
    // corrected definition as pending so the page's reading of it can be seen.
    h.tables = { ...tables, definition: (tables.definition as Row[]).map(d => d.id === ids.shellDef ? { ...d, status: "PENDING" } : d) }
    const { default: VerifyPage } = await import("../../verify/page")
    const html = renderToStaticMarkup(await VerifyPage())
    expect(html.match(/corrected \((\d+)\)/g)).toEqual(["corrected (2)"])
    // a correction's screen is titled by its part, never by the placeholder
    expect(html).toContain("CORRECTION of horizon · DEFINITION")
    expect(html).not.toContain("OUT OF SCOPE · DEFINITION")
  })
})
