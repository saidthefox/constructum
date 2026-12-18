import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"
import { a17SurfacesWorld } from "./a17-surfaces-world"
import type { Tables } from "./reader-world"
import type { CoreState } from "@/core/types"

/**
 * The one filing's mark on its definition (Amendment 17 Part K item 2). While the filing is judged, the definition an
 * entry's one filing carried is no target of its own: the core refuses a nudge on it ("a nudge on the one filing points
 * at its entry") and counts a flag on it at the entry. The readers a construct or act page is built from, GET
 * /api/entries/:id (each version) and GET /api/act/:id, mark it `oneFiling: { entryId }`, so a surface can offer the
 * nudge at the entry instead; /api/schema says what the mark is. A definition filed on its own carries none. With the
 * amendment not in force, none of it is served.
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

let ids: Record<string, string>
let state: CoreState
beforeAll(() => {
  const made = a17SurfacesWorld()
  ids = made.ids
  state = made.state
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
const version = async (entryId: string, definitionId: string) =>
  ((await entry(entryId)).definitions as Array<Record<string, unknown>>).find(d => d.id === definitionId)!
const schemaDefinition = async () => (await read(async () => (await import("../schema/route")).GET())).entities.Definition

describe("the one filing's definition is marked with its entry, the amendment in force", () => {
  it("folds the world the tests assume: two definitions a one filing carried, two filed on their own", () => {
    expect(state.acts[ids.freshDef]).toMatchObject({ status: "PROVISIONAL", filingParentId: ids.fresh })
    expect(state.acts[ids.shellDef]).toMatchObject({ status: "ACCEPTED", filingParentId: ids.shell })
    for (const id of [ids.twoActsDef, ids.oldDef]) expect(state.acts[id].filingParentId).toBeUndefined()
  })

  it("GET /api/entries/:id marks the version its one filing carried, provisional or accepted, and no other", async () => {
    expect(await version(ids.fresh, ids.freshDef)).toMatchObject({ status: "PROVISIONAL", oneFiling: { entryId: ids.fresh } })
    expect(await version(ids.shell, ids.shellDef)).toMatchObject({ status: "ACCEPTED", oneFiling: { entryId: ids.shell } })
    expect((await entry(ids.shell)).currentDefinition).toMatchObject({ id: ids.shellDef, oneFiling: { entryId: ids.shell } })
    expect(await version(ids.twoActs, ids.twoActsDef)).not.toHaveProperty("oneFiling")
    expect(await version(ids.old, ids.oldDef)).not.toHaveProperty("oneFiling")
  })

  it("GET /api/act/:id marks it too, and never an entry, an edge or a definition filed on its own", async () => {
    expect(await act(ids.freshDef)).toMatchObject({ type: "DEFINITION", entryId: ids.fresh, oneFiling: { entryId: ids.fresh } })
    expect(await act(ids.shellDef)).toMatchObject({ oneFiling: { entryId: ids.shell } })
    for (const id of [ids.twoActsDef, ids.oldDef, ids.fresh, ids.edge]) expect(await act(id), id).not.toHaveProperty("oneFiling")
  })

  it("GET /api/schema says what the mark is", async () => {
    const definition = await schemaDefinition()
    expect(definition.oneFiling).toMatch(/^\{ entryId \} — present on a definition filed with its entry as one filing \(Law 5\)/)
    expect(definition.oneFiling).toContain("a nudge points at that entry")
  })
})

describe("with the amendment not in force", () => {
  it("serves no mark, and the schema names none", async () => {
    h.inForce = false
    expect(await version(ids.fresh, ids.freshDef)).not.toHaveProperty("oneFiling")
    expect(await act(ids.freshDef)).not.toHaveProperty("oneFiling")
    expect(await schemaDefinition()).not.toHaveProperty("oneFiling")
  })
})
