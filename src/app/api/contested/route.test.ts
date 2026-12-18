import { beforeEach, describe, expect, it, vi } from "vitest"
import { GENESIS_DIALS } from "@/core/dials"

const h = vi.hoisted(() => ({ state: vi.fn(), events: vi.fn() }))
const at = new Date("2026-10-15T00:00:00Z")

vi.mock("@/lib/recordRuntime", () => ({ commandState: () => h.state(), commandEvents: () => h.events() }))
vi.mock("@/lib/prisma", () => ({
  prisma: {
    challenge: {
      findMany: async () => [{
        id: "challenge:DEFINITION:d:30", targetType: "DEFINITION", targetId: "d", status: "PENDING", mode: "REPLACE", successorId: null,
        authorFingerprint: "a", challengeType: "PARAMETER_GAP", reasoning: "carving: no persistence mechanism", createdAt: at,
      }],
    },
    raid: { findMany: async () => [{ id: "raid:EDGE:x:40", targetType: "EDGE", targetId: "x", status: "SCREEN", openedByFp: "a", createdAt: at }] },
    edge: { findUnique: async () => ({ id: "x", edgeType: "DEPENDS_ON", note: "remove y and x stops", from: { canonicalName: "x-from" }, to: { canonicalName: "x-to" } }) },
    definition: { findUnique: async () => ({ id: "d", body: "a carving", entry: { canonicalName: "e" } }) },
  },
}))

import { GET } from "./route"

beforeEach(() => {
  h.state.mockReset().mockReturnValue({
    seq: 50, ts: "2026-10-16T00:00:00.000Z", dials: { ...GENESIS_DIALS, CONTEST_AGENTS_OPEN: true },
    actors: {},
    acts: {
      e: { id: "e", kind: "ENTRY", authorFp: "a", status: "ACCEPTED", filedSeq: 1, contentHash: "e", referent: "CONCEPT" },
      d: { id: "d", kind: "DEFINITION", entryId: "e", authorFp: "a", status: "ACCEPTED", filedSeq: 2, contentHash: "d" },
      x: { id: "x", kind: "EDGE", authorFp: "a", status: "ACCEPTED", filedSeq: 3, contentHash: "x" },
    },
    challenges: { "challenge:DEFINITION:d:30": { id: "challenge:DEFINITION:d:30", targetType: "DEFINITION", targetId: "d", status: "PENDING", mode: "REPLACE", authorFp: "a" } },
    raids: { "raid:EDGE:x:40": { id: "raid:EDGE:x:40", targetType: "EDGE", targetId: "x", status: "SCREEN", openedByFp: "a" } },
  })
  h.events.mockReset().mockReturnValue([
    { seq: 40, ts: "2026-10-15T00:00:00.000Z", kind: "CONTEST_FILED", v: 1, actor: "a",
      payload: { targetType: "EDGE", targetId: "x", mode: "STRIKE", defect: "MISCLASSIFICATION", reasoning: "edge direction: x serves y", coinsBase: "100000000" } },
  ])
})

// 2026-10-16 (keeper, D2): the court in session says what each button means and shows a raid's case.
describe("GET /api/contested", () => {
  it("carries each screen's button line, a definition's entry referent and a raid's case from the record", async () => {
    const { contested } = await (await GET()).json()
    expect(contested).toHaveLength(2)
    const [challenge, raid] = contested
    expect(challenge).toMatchObject({
      kind: "challenge", mode: "REPLACE", defect: "PARAMETER_GAP", reasoning: "carving: no persistence mechanism",
      claim: "definition of e", entryReferent: "CONCEPT",
    })
    expect(challenge.buttons).toMatch(/^ADVANCE = the contest is right; STRIKE = dismiss it\. Upheld, the proposed successor takes/)
    expect(raid).toMatchObject({
      kind: "raid", defect: "MISCLASSIFICATION", reasoning: "edge direction: x serves y", filedMode: "STRIKE", claim: "x-from —DEPENDS_ON→ x-to",
    })
    expect(raid).not.toHaveProperty("note")
    expect(raid.buttons).toMatch(/^ADVANCE = advance the raid; STRIKE = dismiss it\. /)
    expect(raid.buttons).toContain("within 7 days of the advance, the raid expires and the raiders' coins are returned")
  })

  // 2026-10-16: an upheld REPLACE whose successor cannot be seated now rules nothing (ladder.ts
  // replaceFeasible), so its screen must not tell the judge that ADVANCE seats one.
  it("does not promise a successor the ruling cannot seat", async () => {
    const base = h.state()
    h.state.mockReturnValue({ ...base, acts: { ...base.acts, e: { ...base.acts.e, status: "REJECTED" } } })
    const { contested } = await (await GET()).json()
    const challenge = contested.find((item: { kind: string }) => item.kind === "challenge")
    expect(challenge.buttons).toContain("Its successor cannot be seated now (the definition's entry no longer stands): while that holds, an ADVANCE majority rules nothing")
    expect(challenge.buttons).not.toContain("Upheld,")
  })
})
