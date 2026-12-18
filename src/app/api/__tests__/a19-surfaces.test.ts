import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"
import { a17SurfacesWorld } from "./a17-surfaces-world"
import type { Tables } from "./reader-world"
import { RAID_FAILS_A18, RAID_FAILS_A19 } from "@/lib/contestHowTo"

/**
 * Amendment 19 on the surfaces (decision 67, Law 24): with the amendment in force the readers say that a raid opened now
 * forfeits the raiders' coins to the act's attesters if it fails, and with it not in force they read as Amendment 18
 * left them. A raid screen states the rule its own raid was opened under, so a raid opened before the amendment and
 * still live keeps saying the coins come back. The world is the Amendment 17 surfaces world with Amendment 18 in
 * force; `amendment19InForce` is the switch under test.
 */
const h = vi.hoisted(() => ({ state: null as unknown, events: [] as unknown[], tables: {} as Record<string, unknown[]>, log: [] as string[],
  a19: true, me: null as null | { type: string; id: string } }))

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
vi.mock("@/lib/auth", () => ({ getContributor: async () => h.me }))
vi.mock("@/lib/publicJudgments", () => ({
  publicJudgmentHistory: async (id: string, targetType: string) => ({
    judgments: [], judgmentHistory: [], judgmentRevisions: [], filedAt: null, filedBy: null, ruledAt: null, target: `${targetType}:${id}`,
  }),
}))
vi.mock("@/lib/nextSeqDials", async importOriginal => {
  const real = await importOriginal<typeof import("@/lib/nextSeqDials")>()
  const { LEGACY_PROTOCOL_V2_RULESET_HASH } = await import("@/core/ruleset-policy")
  return {
    ...real,
    amendment17InForce: (state: never) => real.amendment17InForce(state, new Set([LEGACY_PROTOCOL_V2_RULESET_HASH])),
    amendment18InForce: () => true,
    amendment19InForce: () => h.a19,
  }
})

type Fold = { raids: Record<string, { forfeitsToAttesters?: true }> }
beforeAll(() => {
  const made = a17SurfacesWorld()
  made.state.dials.MARKET_ROUND_CAP = 3
  h.state = made.state
  h.events = made.world.sim.events
  h.tables = made.world.rows()
  vi.useFakeTimers({ now: new Date(Date.parse(made.state.ts) + 60_000), toFake: ["Date"] })
})
afterAll(() => { vi.useRealTimers() })
beforeEach(() => {
  h.a19 = true
  h.me = null
  for (const raid of Object.values((h.state as Fold).raids)) delete raid.forfeitsToAttesters
})

const req = (path: string) => new NextRequest(`http://systema.test${path}`)
async function read(call: () => Promise<Response>) {
  const response = await call()
  const body = await response.json()
  expect(response.status, JSON.stringify(body).slice(0, 300)).toBe(200)
  return body
}
const pending = async () => read(async () => (await import("../pending/route")).GET(req("/api/pending")))
const contested = async () => read(async () => (await import("../contested/route")).GET())
const orient = async () => read(async () => (await import("../orient/route")).GET(req("/api/orient")))
const move = (o: { moves: Array<Record<string, unknown>> }, id: string) => o.moves.find(m => m.id === id)!
const raidOf = (rows: Array<Record<string, unknown>>) => rows.find(c => c.kind === "raid")!
const FORFEITS = "Dismissed, the raiders' coins go to the act's attesters and the record stands, still attested."
const REFUNDS = "Dismissed, the raiders' coins come back to them and the record stands, still attested."

describe("Amendment 19 on the surfaces", () => {
  it("orient's contest and attest moves say a failed raid forfeits the raiders' coins to the act's attesters", async () => {
    const o = await orient()
    expect(String(move(o, "contest").law)).toContain(RAID_FAILS_A19)
    expect(String(move(o, "contest").earns)).toContain(
      "a raid that fails — dismissed at its screen, or ruled against by the court — forfeits the raiders' coins to the act's attesters and the act stays attested (Law 24)")
    expect(String(move(o, "attest").law)).toContain("a failed one pays you a share of the raiders' coins and leaves yours standing (Laws 22, 24)")
    expect(String(move(o, "attest").earns)).toContain("a share of the raiders' coins if a raid against it fails")
    const all = JSON.stringify(o)
    expect(all).not.toContain(RAID_FAILS_A18)
    expect(all).not.toContain("a failed one returns the raiders' coins")
    expect(all).not.toContain("a raid against it that fails returns the raiders' coins")
    expect(all).not.toContain("the attesters take the raiders' coins")
    h.a19 = false
    const before = await orient()
    expect(String(move(before, "contest").law)).toContain(RAID_FAILS_A18)
    expect(String(move(before, "attest").law)).toContain("a failed one returns the raiders' coins and leaves yours standing (Laws 22, 24)")
    expect(JSON.stringify(before)).not.toContain("forfeits the raiders' coins")
  })

  it("orient changes in those four strings and nowhere else", async () => {
    const on = await orient()
    h.a19 = false
    const off = await orient()
    const strip = (o: { moves: Array<Record<string, unknown>> }) => JSON.parse(JSON.stringify(o, (key, value) =>
      key === "moves" ? (value as Array<Record<string, unknown>>).map(m =>
        m.id === "contest" ? { ...m, law: "", earns: "" } : m.id === "attest" ? { ...m, law: "", earns: "" } : m) : value))
    expect(strip(on)).toEqual(strip(off))
  })

  it("a raid screen says what its own raid risks: one opened before the amendment keeps the refund, one stamped by it forfeits", async () => {
    const older = raidOf((await pending()).contested)
    expect(String(older.buttons)).toContain(REFUNDS)
    expect(String(raidOf((await contested()).contested).buttons)).toContain(REFUNDS)
    ;(h.state as Fold).raids[String(older.id)].forfeitsToAttesters = true
    expect(String(raidOf((await pending()).contested).buttons)).toContain(FORFEITS)
    expect(String(raidOf((await contested()).contested).buttons)).toContain(FORFEITS)
    expect(String(raidOf((await pending()).contested).buttons)).not.toContain("come back to them")
    // the rollback: the stamp stays on the raid, the ruleset in force does not read it
    h.a19 = false
    expect(String(raidOf((await pending()).contested).buttons)).toContain(REFUNDS)
    expect(String(raidOf((await contested()).contested).buttons)).toContain(REFUNDS)
  })
})
