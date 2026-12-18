import { beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"

const h = vi.hoisted(() => ({ state: vi.fn(), entry: vi.fn() }))

vi.mock("@/lib/recordRuntime", () => ({ commandState: () => h.state() }))
vi.mock("@/lib/prisma", () => ({
  prisma: {
    entry: { findUnique: (...args: unknown[]) => h.entry(...args) },
    challenge: { findMany: async () => [] },
    contribution: { findMany: async () => [] },
  },
}))

import { GET } from "./route"
import { GENESIS_DIALS } from "@/core/dials"

const at = new Date("2026-10-01T00:00:00Z")
const BODY = "A carving.\n\n[Formal: Res | Substrate: Matter | Horizon: Hours | Explicit: No | Epoch: 0.12]"

beforeEach(() => {
  h.state.mockReset().mockReturnValue({
    seq: 20, ts: "2026-10-14T00:00:00.000Z",
    dials: { ...GENESIS_DIALS, CONTEST_AGENTS_OPEN: true, PAYOFF_RULE_VERSION: 2, CHALLENGE_TTL_MS: 604_800_000, AMENDMENT_16_VERSION: 1 },
    actors: {
      author: { fp: "author", label: "Author" },
      backer: { fp: "backer", label: "Backer" },
    },
    acts: {
      e: { id: "e", kind: "ENTRY", authorFp: "author", status: "ACCEPTED", filedSeq: 1, contentHash: "e", referent: "WORD" },
      d: { id: "d", kind: "DEFINITION", entryId: "e", authorFp: "author", status: "ACCEPTED", filedSeq: 2, contentHash: "d", version: 1 },
    },
    challenges: {},
    raids: {},
    stakes: {
      "ENTRY:e": [
        { fp: "author", side: "ATTEST", amountBase: 100_000_000n, status: "OPEN", payoutBase: 0n, placedSeq: 3 },
        { fp: "backer", side: "ATTEST", amountBase: 300_000_000n, status: "OPEN", payoutBase: 0n, placedSeq: 4 },
      ],
    },
  })
  h.entry.mockReset().mockResolvedValue({
    id: "e", canonicalName: "e", status: "ACCEPTED", referent: "THING", createdAt: at,
    definitions: [{ id: "d", entryId: "e", version: 1, body: BODY, status: "ACCEPTED", createdAt: at }],
    edgesFrom: [], edgesTo: [],
  })
})

describe("GET /api/entries/:id", () => {
  it("publishes the entry's attesters and its referent from the fold", async () => {
    const response = await GET(new NextRequest("http://systema.test/api/entries/e"), { params: Promise.resolve({ id: "e" }) })
    expect(response.status).toBe(200)
    const { entry } = await response.json()
    expect(entry.referent).toBe("WORD")
    expect(entry.attesters).toEqual([
      { fingerprint: "backer", label: "Backer", coins: 3, author: false },
      { fingerprint: "author", label: "Author", coins: 1, author: true },
    ])
    expect(entry.definitions[0].attesters).toEqual([])
  })

  it("neither reads nor serves the retired classification facets (keeper, 2026-10-15)", async () => {
    const { entry } = await (await GET(new NextRequest("http://systema.test/api/entries/e"), { params: Promise.resolve({ id: "e" }) })).json()
    expect(h.entry.mock.calls[0][0].include).not.toHaveProperty("facets")
    expect(entry).not.toHaveProperty("facets")
  })

  it("gives each version its trailer as the door reads it, with where it starts", async () => {
    const { entry } = await (await GET(new NextRequest("http://systema.test/api/entries/e"), { params: Promise.resolve({ id: "e" }) })).json()
    const trailer = entry.definitions[0].trailer
    expect(trailer).toMatchObject({ formal: "Res", substrate: "matter", horizon: "hours", explicit: false, epoch: 0.12, error: null })
    expect(BODY.slice(0, trailer.start).trim()).toBe("A carving.")
    expect(entry.currentDefinition.trailer.text).toBe("[Formal: Res | Substrate: Matter | Horizon: Hours | Explicit: No | Epoch: 0.12]")
  })

  // 2026-10-16 (keeper, D2): beside each part of an entry, how to contest it under today's rules.
  it("says beside each part which record holds it, the route a contest takes today and the call", async () => {
    const { howToContest } = await (await GET(new NextRequest("http://systema.test/api/entries/e"), { params: Promise.resolve({ id: "e" }) })).json()
    const part = (name: string) => howToContest.parts.find((p: { part: string }) => p.part === name)
    // The entry is attested (by its author and by Backer): its name, scope and referent go to a
    // strike-only raid, so the only call offered is a STRIKE carrying coins.
    for (const name of ["name", "scope", "referent"]) {
      expect(part(name)).toMatchObject({ targetType: "ENTRY", targetId: "e", route: "raid", attesterCoins: 4 })
      expect(part(name).call).toContain('"coins":1')
      expect(part(name).call).not.toContain("REPLACE")
    }
    // Its definition is a separate record with no attester: the carving is corrected by a challenge.
    expect(part("carving")).toMatchObject({ targetType: "DEFINITION", targetId: "d", route: "challenge" })
    expect(part("carving").call).toBe('POST /api/contest {"targetType":"DEFINITION","targetId":"d","defect":"<defect>","reasoning":"carving: <why it is wrong>","mode":"REPLACE","replacementSpec":{"body":"<the whole corrected body, ending with the Law 6 trailer>"}}')
    expect(howToContest.routes.raid).toContain("its successor is NOT seated")
    expect(howToContest.routes.challenge).toContain("nothing when the record is your own act")
    expect(howToContest.reasoning).toContain("Open the reasoning by naming the part you contest")
  })
})
