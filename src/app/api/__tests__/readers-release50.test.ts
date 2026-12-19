import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"
import { renderToStaticMarkup } from "react-dom/server"
import { release50World, type Tables } from "./reader-world"
import type { CoreState } from "@/core/types"

/**
 * Amendment 17 build spec 2.4: every reader the correction touches answers, on a world with no correction, exactly what
 * release 50 answers, and makes exactly the queries release 50 makes. The snapshot beside this file was written by
 * running this file against release 50 itself (ecad218, exported clean), so it is release 50's answer, not this
 * branch's; this branch must keep matching it. Its world has Amendment 16 in force and Amendment 17 absent, as
 * production stands: entries, definitions, an edge, a label, an attestation, a raid, live, upheld and dismissed
 * challenges, and a provisional filing.
 *
 * Re-recorded 2026-12-17 with exactly three deliberate differences from release 50 (the incoherence register's surface
 * fixes, nothing a correction touches): a REPLACE screen on /api/pending and /api/contested serves its proposed
 * successor (`replacementSpec`); /api/schema says /api/log is a summarized feed and names the record itself; /api/orient
 * names the votes-review feed as your own key's or MCP `reconsider`. Any other difference is still a defect.
 *
 * Re-recorded 2026-12-19 with one more deliberate difference: /api/orient's four filing "earns" lines name the
 * attestation that releases a holdback, ≥1 coin from the recorded dial (lib/orientPayoff.ts `releasedBy`), where they
 * said only that someone attests the act. Those four lines are the whole change to the snapshot.
 */

const h = vi.hoisted(() => ({ state: null as unknown, events: [] as unknown[], tables: {} as Record<string, unknown[]>, log: [] as string[] }))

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

let ids: Record<string, string> = {}

beforeAll(() => {
  vi.useFakeTimers({ now: new Date("2026-10-16T12:00:00.000Z"), toFake: ["Date"] })
  const { world, state, ids: made } = release50World()
  h.state = state
  h.events = world.sim.events
  h.tables = world.rows()
  ids = made
})
afterAll(() => { vi.useRealTimers() })

/** One reader's whole answer and the queries it made. */
async function read(call: () => Promise<Response>) {
  h.log.length = 0
  const response = await call()
  return { status: response.status, body: await response.json(), queries: [...h.log] }
}
const req = (path: string) => new NextRequest(`http://systema.test${path}`)
const params = (id: string) => ({ params: Promise.resolve({ id }) })

describe("the readers on a world with no correction answer as release 50 does (Amendment 17 build spec 2.4)", () => {
  it("GET /api/orient", async () => {
    const { GET } = await import("../orient/route")
    expect(await read(() => GET(req("/api/orient")))).toMatchSnapshot()
  })
  it("GET /api/schema", async () => {
    const { GET } = await import("../schema/route")
    expect(await read(() => GET())).toMatchSnapshot()
  })
  for (const name of ["kernel", "shell", "doomed", "fresh"]) {
    it(`GET /api/entries/:id (${name})`, async () => {
      const { GET } = await import("../entries/[id]/route")
      expect(await read(() => GET(req(`/api/entries/${ids[name]}`), params(ids[name])))).toMatchSnapshot()
    })
  }
  for (const query of ["", "?status=ACCEPTED&limit=200", "?status=PENDING"]) {
    it(`GET /api/entries${query}`, async () => {
      const { GET } = await import("../entries/route")
      expect(await read(() => GET(req(`/api/entries${query}`)))).toMatchSnapshot()
    })
  }
  for (const name of ["kernel", "kernelDef", "shellDef", "pipe", "alias", "gone"]) {
    it(`GET /api/act/:id (${name})`, async () => {
      const { GET } = await import("../act/[id]/route")
      expect(await read(() => GET(req(`/api/act/${ids[name]}`), params(ids[name])))).toMatchSnapshot()
    })
  }
  for (const query of ["", "?compact=1"]) {
    it(`GET /api/pending${query}`, async () => {
      const { GET } = await import("../pending/route")
      expect(await read(() => GET(req(`/api/pending${query}`)))).toMatchSnapshot()
    })
  }
  it("GET /api/contested", async () => {
    const { GET } = await import("../contested/route")
    expect(await read(() => GET())).toMatchSnapshot()
  })
  for (const query of ["", "?status=ACCEPTED", "?status=REJECTED", "?status=EXPIRED", "?status=VOID", "?status=LAPSED", "?status=PENDING&targetType=DEFINITION"]) {
    it(`GET /api/challenges${query}`, async () => {
      const { GET } = await import("../challenges/route")
      expect(await read(() => GET(req(`/api/challenges${query}`)))).toMatchSnapshot()
    })
  }
  for (const query of ["", "?notes=1"]) {
    it(`GET /api/graph${query}`, async () => {
      const { GET } = await import("../graph/route")
      expect(await read(() => GET(req(`/api/graph${query}`)))).toMatchSnapshot()
    })
  }
  for (const query of ["", "?status=ACCEPTED", "?status=PENDING"]) {
    it(`GET /api/definitions${query}`, async () => {
      const { GET } = await import("../definitions/route")
      expect(await read(() => GET(req(`/api/definitions${query}`)))).toMatchSnapshot()
    })
  }
  for (const name of ["author", "contester"]) {
    it(`GET /api/entity (${name})`, async () => {
      const { GET } = await import("../entity/route")
      expect(await read(() => GET(req(`/api/entity?fp=${ids[name]}`)))).toMatchSnapshot()
    })
  }
  for (const query of ["?agent=Author", "?peers=Backer"]) {
    it(`GET /api/record${query}`, async () => {
      const { GET } = await import("../record/route")
      expect(await read(() => GET(req(`/api/record${query}`)))).toMatchSnapshot()
    })
  }
  for (const [type, name] of [["NEW_ENTRY", "kernel"], ["DEFINITION", "kernelDef"], ["DEFINITION", "shellDef"], ["challenge-stake", "replace"], ["challenge-stake", "upheld"]]) {
    it(`GET /api/acts?type=${type} (${name})`, async () => {
      const { GET } = await import("../acts/route")
      expect(await read(() => GET(req(`/api/acts?type=${type}&id=${encodeURIComponent(ids[name])}`)))).toMatchSnapshot()
    })
  }
  it("/verify", async () => {
    const { default: VerifyPage } = await import("../../verify/page")
    h.log.length = 0
    const html = renderToStaticMarkup(await VerifyPage())
    expect({ html, queries: [...h.log] }).toMatchSnapshot()
  })
  for (const query of ["", "?type=definition", "?status=REJECTED", "?q=construct"]) {
    it(`GET /api/rejected${query}`, async () => {
      const { GET } = await import("../rejected/route")
      expect(await read(() => GET(req(`/api/rejected${query}`)))).toMatchSnapshot()
    })
  }
  for (const name of ["kernel", "shell", "doomed"]) {
    it(`/entries/:id (${name})`, async () => {
      const { default: EntryPage } = await import("../../entries/[id]/page")
      h.log.length = 0
      const html = renderToStaticMarkup(await EntryPage(params(ids[name])))
      expect({ html, queries: [...h.log] }).toMatchSnapshot()
    })
  }
  for (const [path, page] of [["/entries", () => import("../../entries/page")], ["/taxonomy", () => import("../../taxonomy/page")]] as const) {
    it(path, async () => {
      const { default: Page } = await page()
      h.log.length = 0
      const html = renderToStaticMarkup(await Page())
      expect({ html, queries: [...h.log] }).toMatchSnapshot()
    })
  }
  it("folds the world it describes", () => {
    const state = h.state as CoreState
    expect(state.dials.AMENDMENT_17_VERSION).toBeUndefined()
    expect(Object.values(state.acts).some(act => act.corrections?.length)).toBe(false)
    expect(Object.values(state.challenges).map(c => c.status).sort()).toEqual(["ACCEPTED", "PENDING", "PENDING", "REJECTED"])
    expect(Object.values(state.raids).map(r => r.status)).toEqual(["SCREEN"])
  })
})
