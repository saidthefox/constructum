import { readFileSync } from "node:fs"
import { join } from "node:path"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"
import { a17SurfacesWorld } from "./a17-surfaces-world"
import type { Tables } from "./reader-world"

/**
 * PROVISIONAL as one status word and the cascade's two words on the readers (Amendment 17 Part N item 2; Law 15;
 * CHECKLIST A7). On the A17 world, with the amendment in force, every reader that serves an act's status serves
 * PROVISIONAL where it served PENDING, answers ?status=PENDING as PROVISIONAL's alias, and serves shownAs beside an act
 * that fell with its entry (GET /api/act/:id, /api/entries/:id, /api/edges, /api/rejected; beside the ruling on
 * /api/history/:id; and on the readers that serve a projection row's status, /api/record, /api/acts and /api/entity);
 * none of them answers 503, though the projection keeps the projector's PENDING. With it not in force, release 50's
 * words. The words are the canon's (src/lib/a17-canon.json, read here from the file).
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
  publicJudgmentHistory: async (id: string, targetType: string) => ({
    judgments: [], judgmentHistory: [], judgmentRevisions: [], filedAt: null, filedBy: null, ruledAt: null, target: `${targetType}:${id}`,
  }),
}))
vi.mock("@/lib/nextSeqDials", async importOriginal => {
  const real = await importOriginal<typeof import("@/lib/nextSeqDials")>()
  const { LEGACY_PROTOCOL_V2_RULESET_HASH } = await import("@/core/ruleset-policy")
  return { ...real, amendment17InForce: (state: never) => h.inForce && real.amendment17InForce(state, new Set([LEGACY_PROTOCOL_V2_RULESET_HASH])) }
})

const CANON = JSON.parse(readFileSync(join(process.cwd(), "src/lib/a17-canon.json"), "utf8"))
const VOIDED: string = CANON.status.voidedWithItsEntry.text
const STRUCK: string = CANON.status.struckWithItsEntry.text
const PROVISIONAL: string = CANON.status.provisional.text
const NO_VERDICT = "no verdict" // Amendment 18 decision 66 (Law 18a): not in the 2026-10-17.3 canon (lib/a17Canon.ts noVerdict)

let ids: Record<string, string>
beforeAll(() => {
  const made = a17SurfacesWorld()
  // the author's latest act still provisional, so /api/entity's eight most recent hold one
  made.ids.lateEdge = made.world.edge(made.ids.author, made.ids.shell, made.ids.old, "DERIVED_FROM", "the shell was written for the kernel's machines")
  // Amendment 18 decision 66 (Law 18a): an edge whose sealed market reached MARKET_ROUND_CAP without ruling. The
  // world's door rules by quorum, so the act is ruled REJECTED here and then marked as src/core/effects.ts
  // concludeWithoutVerdict marks it: the same status, the no-verdict rule and `noVerdict`. The backer's, so the
  // author's eight most recent acts on /api/entity stay as the test below reads them.
  made.ids.noVerdict = made.world.edge(made.ids.backer, made.ids.old, made.ids.shell, "SERVES", "the kernel runs programs for the shell")
  made.world.rule(made.ids.noVerdict, "REJECTED")
  const noVerdict = made.state.acts[made.ids.noVerdict]
  noVerdict.noVerdict = true
  noVerdict.ruling = { ...noVerdict.ruling!, rule: "quorum.v1.sealed.no-verdict" }
  ids = made.ids
  h.state = made.state
  h.events = made.world.sim.events
  h.tables = made.world.rows()
  vi.useFakeTimers({ now: new Date(Date.parse(made.state.ts) + 60_000), toFake: ["Date"] })
})
afterAll(() => { vi.useRealTimers() })
beforeEach(() => { h.inForce = true })

const req = (path: string) => new NextRequest(`http://systema.test${path}`)
const params = (id: string) => ({ params: Promise.resolve({ id }) })
async function read(call: () => Promise<Response>) {
  const response = await call()
  const body = await response.json()
  expect(response.status, JSON.stringify(body).slice(0, 300)).toBe(200)
  return body
}
const act = async (id: string) => read(async () => (await import("../act/[id]/route")).GET(req(`/api/act/${id}`), params(id)))
const entry = async (id: string) => (await read(async () => (await import("../entries/[id]/route")).GET(req(`/api/entries/${id}`), params(id)))).entry
const edges = async (query = "") => (await read(async () => (await import("../edges/route")).GET(req(`/api/edges${query}`)))).edges as Array<Record<string, unknown>>
const definitions = async (query = "") => (await read(async () => (await import("../definitions/route")).GET(req(`/api/definitions${query}`)))).definitions as Array<Record<string, unknown>>
const entries = async (query = "") => (await read(async () => (await import("../entries/route")).GET(req(`/api/entries${query}`)))).entries as Array<Record<string, unknown>>
const rejected = async (query = "") => (await read(async () => (await import("../rejected/route")).GET(req(`/api/rejected${query}`)))).acts as Array<Record<string, unknown>>
const history = async (id: string) => read(async () => (await import("../history/[id]/route")).GET(req(`/api/history/${id}`), params(id)))
const pending = async () => read(async () => (await import("../pending/route")).GET(req("/api/pending")))
const orient = async () => read(async () => (await import("../orient/route")).GET(req("/api/orient")))
const graph = async () => read(async () => (await import("../graph/route")).GET(req("/api/graph")))
const record = async (query: string) => read(async () => (await import("../record/route")).GET(req(`/api/record${query}`)))
const lookup = async (type: string, id = "") =>
  (await read(async () => (await import("../acts/route")).GET(req(`/api/acts?type=${encodeURIComponent(type)}&id=${encodeURIComponent(id)}`)))).display
const entity = async (fp: string) => read(async () => (await import("../entity/route")).GET(req(`/api/entity?fp=${fp}`)))
const byId = (rows: Array<Record<string, unknown>>) => Object.fromEntries(rows.map(row => [row.id as string, row]))
const statuses = (value: unknown): string[] => JSON.stringify(value).match(/"status":"[A-Z]+"/g) ?? []

describe("one status word, with the amendment in force (Law 15)", () => {
  it("GET /api/act/:id serves PROVISIONAL, and shownAs beside an act that fell with its entry", async () => {
    expect((await act(ids.twoActsDef)).status).toBe(PROVISIONAL)
    expect((await act(ids.edge)).status).toBe(PROVISIONAL)
    expect((await act(ids.fresh)).status).toBe(PROVISIONAL)
    expect(await act(ids.doomedEdge)).toMatchObject({ status: "REJECTED", shownAs: VOIDED })
    expect(await act(ids.doomedLabel)).toMatchObject({ status: "REJECTED", shownAs: VOIDED })
    expect(await act(ids.doomedDef)).toMatchObject({ status: "REJECTED", shownAs: STRUCK })
    expect(await act(ids.doomedPipe)).toMatchObject({ status: "REJECTED", shownAs: STRUCK })
    for (const id of [ids.ruledOut, ids.struckFilingDef, ids.doomed]) expect(await act(id), id).not.toHaveProperty("shownAs")
    // Amendment 18 decision 66 (Law 18a): a no-verdict act is REJECTED, shown "no verdict", its ruling's rule still served
    expect(await act(ids.noVerdict)).toMatchObject({ status: "REJECTED", shownAs: NO_VERDICT, ruling: { status: "REJECTED", rule: "quorum.v1.sealed.no-verdict" } })
  })
  it("GET /api/entries/:id serves its versions and its live edges so, the current carving selected as before", async () => {
    const shell = await entry(ids.shell)
    expect(shell.status).toBe("ACCEPTED")
    expect(byId(shell.edgesFrom)[ids.edge].status).toBe(PROVISIONAL)
    const doomed = await entry(ids.doomed)
    expect(byId(doomed.definitions)[ids.doomedDef]).toMatchObject({ status: "REJECTED", shownAs: STRUCK })
    const twoActs = await entry(ids.twoActs)
    expect(byId(twoActs.definitions)[ids.twoActsDef].status).toBe(PROVISIONAL)
    expect(twoActs.currentDefinition).toBeNull() // release 50 selects no definition it calls PENDING; nor does this
    for (const read of [shell, doomed, twoActs]) expect(statuses(read)).not.toContain('"status":"PENDING"')
  })
  it("GET /api/edges reads PENDING as PROVISIONAL's alias, and serves shownAs on REJECTED", async () => {
    const byDefault = await edges()
    expect(byDefault.map(e => e.id)).toContain(ids.edge)
    expect(byDefault.every(e => e.status === PROVISIONAL)).toBe(true)
    expect(await edges("?status=PENDING")).toEqual(byDefault)
    expect(await edges("?status=PROVISIONAL")).toEqual(byDefault)
    const fallen = byId(await edges("?status=REJECTED"))
    expect(fallen[ids.doomedEdge].shownAs).toBe(VOIDED)
    expect(fallen[ids.doomedPipe].shownAs).toBe(STRUCK)
    expect(fallen[ids.ruledOut]).not.toHaveProperty("shownAs")
    expect(fallen[ids.noVerdict].shownAs).toBe(NO_VERDICT)
  })
  it("GET /api/definitions and /api/entries take ?status=PENDING as the alias and serve PROVISIONAL", async () => {
    const queue = await definitions("?status=PENDING")
    expect(queue.map(d => d.id)).toEqual([ids.twoActsDef])
    expect(queue[0]).toMatchObject({ status: PROVISIONAL })
    expect(await definitions("?status=PROVISIONAL")).toEqual(queue)
    const waiting = await entries("?status=PENDING")
    expect(waiting.map(e => e.id).sort()).toEqual([ids.fresh, ids.twoActs].sort())
    expect(await entries("?status=PROVISIONAL")).toEqual(waiting)
    expect(statuses(await entries())).not.toContain('"status":"PENDING"')
  })
  it("GET /api/rejected serves shownAs, and ?status=PENDING as the alias", async () => {
    const docket = byId(await rejected())
    expect(docket[ids.doomedEdge]).toMatchObject({ status: "REJECTED", shownAs: VOIDED })
    expect(docket[ids.doomedLabel]).toMatchObject({ status: "REJECTED", shownAs: VOIDED })
    expect(docket[ids.doomedDef]).toMatchObject({ status: "REJECTED", shownAs: STRUCK })
    expect(docket[ids.ruledOut]).not.toHaveProperty("shownAs")
    expect(docket[ids.noVerdict]).toMatchObject({ status: "REJECTED", shownAs: NO_VERDICT })
    expect(docket[ids.twoActsDef].status).toBe(PROVISIONAL)
    expect(await rejected("?status=PENDING")).toEqual(await rejected("?status=PROVISIONAL"))
    expect((await rejected("?status=PENDING")).map(a => a.id)).toContain(ids.edge)
  })
  it("GET /api/history/:id says so beside a null ruling", async () => {
    expect(await history(ids.doomedEdge)).toMatchObject({ ruling: null, shownAs: VOIDED })
    expect(await history(ids.ruledOut)).not.toHaveProperty("shownAs")
  })
  it("GET /api/record, which reads the projection's rows, serves the same: my-record and scout-peers", async () => {
    const mine = await record("?agent=Author")
    const acts = byId(mine.acts)
    for (const id of [ids.twoActsDef, ids.edge, ids.freshDef, ids.lateEdge]) expect(acts[id].status, id).toBe(PROVISIONAL)
    expect(acts[ids.doomedEdge]).toMatchObject({ status: "REJECTED", shownAs: VOIDED })
    expect(acts[ids.doomedDef]).toMatchObject({ status: "REJECTED", shownAs: STRUCK })
    expect(acts[ids.doomedPipe]).toMatchObject({ status: "REJECTED", shownAs: STRUCK })
    for (const id of [ids.ruledOut, ids.struckFilingDef, ids.doomed]) expect(acts[id], id).not.toHaveProperty("shownAs")
    expect(statuses(mine)).not.toContain('"status":"PENDING"')
    const peers = (await record("?peers=Backer")).peers as Array<{ agent: string; act: Record<string, unknown> }>
    const theirs = byId(peers.filter(p => p.agent === "Author").map(p => p.act))
    expect(theirs[ids.lateEdge].status).toBe(PROVISIONAL)
    expect(theirs[ids.doomedEdge]).toMatchObject({ status: "REJECTED", shownAs: VOIDED })
  })
  it("GET /api/acts, which the window proxies, serves the same on a filing and on an economic act's target; a contest keeps its own", async () => {
    expect(await lookup("DEFINITION", ids.twoActsDef)).toMatchObject({ status: PROVISIONAL })
    expect(await lookup("EDGE", ids.edge)).toMatchObject({ status: PROVISIONAL })
    expect(await lookup("NEW_ENTRY", ids.fresh)).toMatchObject({ status: PROVISIONAL })
    expect(await lookup("EDGE", ids.doomedEdge)).toMatchObject({ status: "REJECTED", shownAs: VOIDED })
    expect(await lookup("DEFINITION", ids.doomedDef)).toMatchObject({ status: "REJECTED", shownAs: STRUCK })
    expect(await lookup("EDGE", ids.ruledOut)).not.toHaveProperty("shownAs")
    expect(await lookup(`esc:EDGE:${ids.doomedPipe}:A`)).toMatchObject({ status: "REJECTED", shownAs: STRUCK })
    expect(await lookup("SETTLE", `settle:DEFINITION:${ids.twoActsDef}`)).toMatchObject({ status: PROVISIONAL })
    expect(await lookup("SUPERSEDE", `supersede:EDGE:${ids.doomedEdge}`)).toMatchObject({ status: "REJECTED", shownAs: VOIDED })
    expect(await lookup("challenge-stake", ids.correction)).toMatchObject({ status: "PENDING" }) // decision 39
  })
  it("GET /api/entity serves the same on a player's recent acts", async () => {
    const recent = (await entity(ids.author)).recent as Array<Record<string, unknown>>
    const bySummary = Object.fromEntries(recent.map(r => [r.summary as string, r]))
    expect(bySummary["unix-shell —DERIVED_FROM→ operating-system-kernel"].status).toBe(PROVISIONAL)
    expect(bySummary["unix-shell —DEPENDS_ON→ doomed-construct"]).toMatchObject({ status: "REJECTED", shownAs: VOIDED })
    expect(bySummary["define doomed-construct"]).toMatchObject({ status: "REJECTED", shownAs: STRUCK })
    expect(bySummary["operating-system-kernel —DEPENDS_ON→ unix-shell"]).not.toHaveProperty("shownAs")
    expect(statuses(recent)).not.toContain('"status":"PENDING"')
  })
  it("the queue, orient's board and the graph serve no PENDING act", async () => {
    const queue = await pending()
    for (const kind of ["entries", "edges", "labels", "definitions"]) expect(statuses(queue[kind])).not.toContain('"status":"PENDING"')
    expect(byId(queue.definitions)[ids.twoActsDef].status).toBe(PROVISIONAL)
    const board = (await orient()).board
    for (const kind of ["entries", "edges", "definitions"]) expect(board[kind]).not.toHaveProperty("PENDING")
    expect(board.definitions[PROVISIONAL]).toBeGreaterThan(0)
    expect((await graph()).edges.map((e: { status: string }) => e.status)).not.toContain("PENDING")
  })
})

describe("with the amendment not in force", () => {
  it("every reader serves release 50's words and no shownAs", async () => {
    h.inForce = false
    expect((await act(ids.edge)).status).toBe("PENDING")
    expect(await act(ids.doomedEdge)).not.toHaveProperty("shownAs")
    expect(await act(ids.noVerdict)).not.toHaveProperty("shownAs")
    expect(byId((await entry(ids.twoActs)).definitions)[ids.twoActsDef].status).toBe("PENDING")
    expect((await edges()).every(e => e.status === "PENDING")).toBe(true)
    expect(await edges("?status=PROVISIONAL")).not.toEqual(await edges("?status=PENDING"))
    expect((await edges("?status=REJECTED")).some(e => "shownAs" in e)).toBe(false)
    expect((await definitions("?status=PENDING"))[0].status).toBe("PENDING")
    expect(await definitions("?status=PROVISIONAL")).toEqual([])
    expect((await rejected()).some(a => "shownAs" in a)).toBe(false)
    expect(await history(ids.doomedEdge)).not.toHaveProperty("shownAs")
    expect(byId((await pending()).definitions)[ids.twoActsDef].status).toBe("PENDING")
    expect((await orient()).board.definitions).toHaveProperty("PENDING")
    const mine = byId((await record("?agent=Author")).acts)
    expect(mine[ids.lateEdge].status).toBe("PENDING")
    expect(Object.values(mine).some(a => "shownAs" in a)).toBe(false)
    expect(await lookup("EDGE", ids.edge)).toEqual(expect.objectContaining({ status: "PENDING" }))
    expect(await lookup("EDGE", ids.doomedEdge)).not.toHaveProperty("shownAs")
    expect(await lookup(`esc:EDGE:${ids.doomedPipe}:A`)).not.toHaveProperty("shownAs")
    const recent = (await entity(ids.author)).recent as Array<Record<string, unknown>>
    expect(recent.find(r => r.summary === "unix-shell —DERIVED_FROM→ operating-system-kernel")!.status).toBe("PENDING")
    expect(recent.some(r => "shownAs" in r)).toBe(false)
  })
})
