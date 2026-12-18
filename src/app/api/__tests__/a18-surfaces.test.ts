import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"
import { a17SurfacesWorld } from "./a17-surfaces-world"
import type { Tables } from "./reader-world"
import { RAID_FAILS_A18 } from "@/lib/contestHowTo"

/**
 * Amendment 18 on the surfaces (release 54): with the amendment in force the readers say what its decisions changed, and
 * with it not in force they read as release 53 served them. Decision 64: a failed raid returns the raiders' coins and the
 * act stays attested (orient's contest and attest moves, a raid screen's buttons). Decisions 62, 66 and 63: orient's judge
 * move states the two-judge rule, the round cap and that a screen's target author may not judge it; the judge queue gates
 * that author's screens instead of handing out a vote the door refuses. Decision 66: /api/rejected counts a no-verdict act
 * apart from the struck. The world is the Amendment 17 surfaces world; `amendment18InForce` is the switch under test.
 */
const h = vi.hoisted(() => ({ state: null as unknown, events: [] as unknown[], tables: {} as Record<string, unknown[]>, log: [] as string[],
  a18: true, me: null as null | { type: string; id: string } }))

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
    amendment18InForce: () => h.a18,
  }
})

let ids: Record<string, string>
let author: { type: string; id: string }
beforeAll(() => {
  const made = a17SurfacesWorld()
  made.ids.noVerdict = made.world.edge(made.ids.backer, made.ids.old, made.ids.shell, "SERVES", "the kernel runs programs for the shell")
  made.world.rule(made.ids.noVerdict, "REJECTED")
  const act = made.state.acts[made.ids.noVerdict]
  act.noVerdict = true
  act.ruling = { ...act.ruling!, rule: "quorum.v1.sealed.no-verdict" }
  made.state.dials.MARKET_ROUND_CAP = 3
  ids = made.ids
  const a = made.state.actors[made.ids.author]
  author = { type: a.entityType, id: a.entityId }
  h.state = made.state
  h.events = made.world.sim.events
  h.tables = made.world.rows()
  vi.useFakeTimers({ now: new Date(Date.parse(made.state.ts) + 60_000), toFake: ["Date"] })
})
afterAll(() => { vi.useRealTimers() })
beforeEach(() => { h.a18 = true; h.me = null })

const req = (path: string) => new NextRequest(`http://systema.test${path}`)
async function read(call: () => Promise<Response>) {
  const response = await call()
  const body = await response.json()
  expect(response.status, JSON.stringify(body).slice(0, 300)).toBe(200)
  return body
}
const pending = async () => read(async () => (await import("../pending/route")).GET(req("/api/pending")))
const orient = async () => read(async () => (await import("../orient/route")).GET(req("/api/orient")))
const rejected = async () => read(async () => (await import("../rejected/route")).GET(req("/api/rejected")))
const move = (o: { moves: Array<Record<string, unknown>> }, id: string) => o.moves.find(m => m.id === id)!

describe("Amendment 18 on the surfaces", () => {
  it("orient's judge move states the two-judge rule, the round cap and the author off their own screen", async () => {
    const law = String(move(await orient(), "judge").law)
    expect(law).toContain("A ruling needs at least two distinct judges on the winning side: a lone stake, whatever its weight, rules nothing")
    expect(law).toContain("A sealed market that has ruled nothing after 3 rounds (the recorded MARKET_ROUND_CAP) concludes without a verdict")
    expect(law).toContain("The author of the act a contest screen contests may not judge that screen; its attesters may (Law 15).")
    h.a18 = false
    const before = String(move(await orient(), "judge").law)
    expect(before).not.toContain("two distinct judges on the winning side")
    expect(before).not.toContain("MARKET_ROUND_CAP")
  })
  it("orient's contest and attest moves say a failed raid returns the raiders' coins", async () => {
    const o = await orient()
    expect(String(move(o, "contest").law)).toContain(RAID_FAILS_A18)
    expect(String(move(o, "contest").earns)).toContain("a raid that fails — dismissed at its screen, or ruled against by the court — returns the raiders' coins and the act stays attested (Law 24)")
    expect(String(move(o, "attest").law)).toContain("a failed one returns the raiders' coins and leaves yours standing (Laws 22, 24)")
    expect(String(move(o, "attest").earns)).toContain("a raid against it that fails returns the raiders' coins to them and leaves your attestation standing (Law 24)")
    const all = JSON.stringify(o)
    expect(all).not.toContain("the attesters take the raiders' coins")
    expect(all).not.toContain("you win any failed raid")
    expect(all).not.toContain("loses its coins to the attesters")
    h.a18 = false
    const before = JSON.stringify(await orient())
    expect(before).toContain("the attesters take the raiders' coins")
    expect(before).toContain("you win any failed raid")
  })
  it("the judge queue gates the screens on the caller's own acts, and a raid screen's buttons say the coins come back", async () => {
    h.me = author
    const q = await pending()
    const contested = q.contested as Array<Record<string, unknown>>
    const own = contested.filter(c => (h.state as { acts: Record<string, { authorFp: string }> }).acts[c.targetId as string]?.authorFp === ids.author)
    expect(own.length).toBeGreaterThan(0)
    for (const c of own) {
      expect(c).toMatchObject({ gate: "you are the author of the act this screen contests, so you may not judge it (Law 15; Amendment 18)", youAuthoredTarget: true })
      expect(c).not.toHaveProperty("judgeAs")
    }
    const raid = contested.find(c => c.kind === "raid")!
    expect(String(raid.buttons)).toContain("Dismissed, the raiders' coins come back to them and the record stands, still attested.")
    h.a18 = false
    const before = (await pending()).contested as Array<Record<string, unknown>>
    for (const c of before) expect(c).not.toHaveProperty("youAuthoredTarget")
    expect(String(before.find(c => c.kind === "raid")!.buttons)).toContain("Dismissed, the raiders' coins go to the attesters and the record stands.")
  })
  it("the queue does not gate another player's screens", async () => {
    h.me = null
    const q = await pending()
    for (const c of q.contested as Array<Record<string, unknown>>) expect(c).not.toHaveProperty("youAuthoredTarget")
  })
  it("/api/rejected counts a no-verdict act apart from the struck", async () => {
    const totals = (await rejected()).totals
    h.a18 = false
    const before = (await rejected()).totals
    expect(totals.noVerdict).toBe(1)
    expect(totals.struck).toBe(before.struck - 1)
    expect(before).not.toHaveProperty("noVerdict")
  })
})
