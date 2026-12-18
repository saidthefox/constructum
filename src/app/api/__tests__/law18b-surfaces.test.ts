import { readFileSync } from "node:fs"
import { join } from "node:path"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"
import { a17SurfacesWorld } from "./a17-surfaces-world"
import type { Tables } from "./reader-world"

/**
 * Law 18b word for word on the app's judging surfaces (Law 18b-v; Part I item 8; Part J; CHECKLIST A2 and A3): with
 * Amendment 17 in force, orient's judge move, GET /api/pending and GET /api/schema each hold the three lists and 18b-iv
 * exactly as the canon (src/lib/a17-canon.json, read here from the file) holds them, name the list each act and screen
 * is judged on, and state what the judges own of the trailer; orient's filing moves state what the trailer's fields
 * mean (Part H item 5.1), orient's paragraph on the map says a trailer that carries an epoch is refused (Part G items 5
 * and 7.1), and the queue's label item names the flag (Part M item 5). With it not in force none of it is served;
 * release 50's answers themselves are readers-release50.test.ts's snapshots.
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
// No DIAL_SET selects the retained Amendment 17 ruleset (lib/nextSeqDials.ts AMENDMENT_17_RULESETS) here: this world
// selects the legacy ruleset hash, which the test names as the stand-in that carries the amendment. `inForce: false`
// reads the same world as an application where it is not in force.
vi.mock("@/lib/nextSeqDials", async importOriginal => {
  const real = await importOriginal<typeof import("@/lib/nextSeqDials")>()
  const { LEGACY_PROTOCOL_V2_RULESET_HASH } = await import("@/core/ruleset-policy")
  return { ...real, amendment17InForce: (state: never) => h.inForce && real.amendment17InForce(state, new Set([LEGACY_PROTOCOL_V2_RULESET_HASH])) }
})

const CANON = JSON.parse(readFileSync(join(process.cwd(), "src/lib/a17-canon.json"), "utf8"))
const LISTS = {
  "18b-i": CANON.law18b.lists.filing.block.text as string,
  "18b-ii": CANON.law18b.lists.edge.block.text as string,
  "18b-iii": CANON.law18b.lists.label.block.text as string,
  "18b-iv": CANON.law18b.strike.law.text as string,
}
const { from: _from, note: _note, ...WHICH } = CANON.law18b.whichList
const FOR_FILERS: string = CANON.trailer.forFilers.text
const DEFECT: string = CANON.trailer.forJudges.defect.text
const FLAG: string = CANON.labels.flagDraft.text

let ids: Record<string, string>
beforeAll(() => {
  const made = a17SurfacesWorld()
  ids = made.ids
  h.state = made.state
  h.events = made.world.sim.events
  h.tables = made.world.rows()
  vi.useFakeTimers({ now: new Date(Date.parse(made.state.ts) + 60_000), toFake: ["Date"] })
})
afterAll(() => { vi.useRealTimers() })
beforeEach(() => { h.inForce = true })

const req = (path: string) => new NextRequest(`http://systema.test${path}`)
const json = async (call: () => Promise<Response>) => {
  const response = await call()
  expect(response.status).toBe(200)
  return response.json()
}
const orientBody = async () => {
  const { GET } = await import("../orient/route")
  return json(() => GET(req("/api/orient")))
}
const orient = async () =>
  Object.fromEntries(((await orientBody()).moves as Array<{ id: string }>).map(m => [m.id, m])) as Record<string, Record<string, unknown>>
const pending = async (query = "") => {
  const { GET } = await import("../pending/route")
  return json(() => GET(req(`/api/pending${query}`)))
}
const schema = async () => {
  const { GET } = await import("../schema/route")
  return json(() => GET())
}

describe("the Law 18b lists on the judging surfaces, Amendment 17 in force", () => {
  it("orient's judge move holds the three lists and 18b-iv word for word, names which list, and states item 6's defect", async () => {
    const judge = (await orient()).judge
    expect(judge.lists).toEqual(LISTS)
    expect(judge.whichList).toEqual(WHICH)
    expect(judge.law).toContain(` ${DEFECT}`)
    expect(judge.law).toMatch(/What a judge tests is the Law 18b list for the act before it, in lists, word for word/)
    // the clause's sentences that stood in for item 7 gave way to it: Law 6b-iii and 6b-v remain (CHECKLIST A2)
    expect(judge.law).toContain(CANON.examplesClause.judges.text)
    expect(judge.law).toContain(CANON.examplesClause.standing.text)
    expect(judge.law).not.toContain("test its examples clause")
  })

  it("orient's filing moves say what the trailer's four fields mean, after the trailer's shape (Part H item 5.1)", async () => {
    const moves = await orient()
    for (const id of ["file_entry", "file_definition"]) {
      const law = moves[id].law as string
      expect(law).toContain(FOR_FILERS)
      expect(law.indexOf(FOR_FILERS)).toBeGreaterThan(law.indexOf(CANON.trailer.shape.text))
      // and the clause, opening with the canon's rule and limits (CHECKLIST A4)
      expect(law).toContain(` Law 6b (Amendment 17): ${CANON.examplesClause.rule.text} ${CANON.examplesClause.limits.text} `)
    }
  })

  it("orient's paragraph on the map no longer says the door requires an epoch: it says the door refuses one (Part G items 5 and 7.1)", async () => {
    const noosphere: string = (await orientBody()).frame.noosphere
    expect(noosphere).toContain(` ${CANON.trailer.epochNotRead.text} ${CANON.trailer.epochLaw.text} `)
    expect(noosphere).not.toContain("still required at the door")
  })

  it("the judge queue holds the lists, and each item and screen names the list it is judged on", async () => {
    for (const query of ["", "?compact=1"]) {
      const body = await pending(query)
      expect(body.law18b).toEqual({ lists: LISTS, whichList: WHICH })
      const item = (kind: string, id: string) => (body[kind] as Array<{ id: string }>).find(x => x.id === id) as Record<string, unknown>
      // a one filing on all seven; an entry and a definition filed as two acts before the amendment on their own items
      expect(item("entries", ids.fresh)).toMatchObject({ list: "18b-i", listItems: [1, 2, 3, 4, 5, 6, 7] })
      expect(item("entries", ids.twoActs)).toMatchObject({ list: "18b-i", listItems: [1, 2, 3, 4] })
      expect(item("definitions", ids.twoActsDef)).toMatchObject({ list: "18b-i", listItems: [5, 6, 7] })
      expect(item("edges", ids.edge)).toMatchObject({ list: "18b-ii" })
      expect(item("edges", ids.edge)).not.toHaveProperty("listItems")
      expect(item("labels", ids.alias)).toMatchObject({ list: "18b-iii", flag: FLAG })
      const screen = (id: string) => (body.contested as Array<{ id: string }>).find(x => x.id === id) as Record<string, unknown>
      expect(screen(ids.correction)).toMatchObject({ list: "18b-i", listItems: [1] })
      expect(screen(ids.replace)).toMatchObject({ list: "18b-i", listItems: [5, 6, 7] })
      expect(screen(ids.strike)).toMatchObject({ list: "18b-i" })
      expect(screen(ids.strike)).not.toHaveProperty("listItems")
      expect(screen(ids.raid)).toMatchObject({ kind: "raid", list: "18b-i" })
    }
  })

  it("the contract holds them beside its judging door", async () => {
    const body = await schema()
    expect(body.judging.lists).toEqual(LISTS)
    expect(body.judging.whichList).toEqual(WHICH)
    expect(body.entities.Definition.fields.body).toContain(FOR_FILERS)
  })
})

describe("with Amendment 17 not in force", () => {
  it("no surface serves a list, a list name, the trailer's meanings or the flag", async () => {
    h.inForce = false
    const judge = (await orient()).judge
    expect(judge).not.toHaveProperty("lists")
    expect(judge).not.toHaveProperty("whichList")
    const moves = await orient()
    for (const move of Object.values(moves)) expect(JSON.stringify(move)).not.toMatch(/18b|Each field asks one thing/)
    expect((await orientBody()).frame.noosphere).toContain(" The trailer's epoch: 0.NN is still required at the door but no longer read for the map. ")
    const queue = await pending()
    expect(queue).not.toHaveProperty("law18b")
    for (const kind of ["entries", "edges", "labels", "definitions", "contested"]) {
      for (const item of queue[kind] as Array<Record<string, unknown>>) {
        for (const key of ["list", "listItems", "flag"]) expect(item).not.toHaveProperty(key)
      }
    }
    const contract = await schema()
    expect(contract.judging).not.toHaveProperty("lists")
    expect(JSON.stringify(contract)).not.toMatch(/18b-i\)|Each field asks one thing/)
  })
})
