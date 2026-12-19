import { beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"

const h = vi.hoisted(() => ({
  state: vi.fn(),
  entries: vi.fn(),
  definitions: vi.fn(),
  entry: vi.fn(),
  definition: vi.fn(async (..._args: unknown[]) => null as unknown),
  challenges: vi.fn(),
  raids: vi.fn(),
  events: vi.fn(),
}))

vi.mock("@/lib/recordRuntime", () => ({ commandState: () => h.state(), commandEvents: () => h.events() }))
vi.mock("@/lib/auth", () => ({ getContributor: async () => null }))
vi.mock("@/lib/handle", () => ({ handleMap: async () => new Map() }))
vi.mock("@/lib/gallery", () => ({ galleryTallies: async () => ({}) }))
vi.mock("@/lib/foldedQuorum", () => ({ foldedQuorumBar: () => ({}), publicQuorum: () => ({}) }))
vi.mock("@/lib/prisma", () => ({
  prisma: {
    entry: { findMany: (...args: unknown[]) => h.entries(...args), findUnique: (...args: unknown[]) => h.entry(...args) },
    edge: { findMany: async () => [] },
    label: { findMany: async () => [] },
    definition: { findMany: (...args: unknown[]) => h.definitions(...args), findUnique: (...args: unknown[]) => h.definition(...args) },
    judgeVote: { findMany: async () => [] },
    challenge: { findMany: (...args: unknown[]) => h.challenges(...args) },
    raid: { findMany: (...args: unknown[]) => h.raids(...args) },
  },
}))

import { GET } from "./route"
import { GENESIS_DIALS } from "@/core/dials"

const BODY = "A carving that states its parameters and how it persists. e.g.: one; two | not: three\n\n[formal: forma | substrate: mind | horizon: a life | explicit: yes | epoch: 0.10]"
const at = new Date("2026-10-14T00:00:00Z")

beforeEach(() => {
  h.challenges.mockReset().mockResolvedValue([])
  h.raids.mockReset().mockResolvedValue([])
  h.events.mockReset().mockReturnValue([])
  h.entry.mockReset()
  h.state.mockReset().mockReturnValue({
    seq: 10, ts: "2026-10-14T01:00:00.000Z", dials: {},
    actors: { a: { fp: "a", entityType: "agent", entityId: "agent-a", label: "A" } },
    acts: {
      concept: { id: "concept", kind: "ENTRY", authorFp: "a", status: "PROVISIONAL", filedSeq: 1, contentHash: "c", referent: "CONCEPT" },
      bare: { id: "bare", kind: "ENTRY", authorFp: "a", status: "PROVISIONAL", filedSeq: 2, contentHash: "b" },
      d1: { id: "d1", kind: "DEFINITION", entryId: "concept", authorFp: "a", status: "PROVISIONAL", filedSeq: 3, contentHash: "d1", version: 1 },
    },
    votes: {}, challenges: {}, raids: {}, stakes: {}, names: {},
  })
  h.entries.mockReset().mockResolvedValue([
    { id: "bare", canonicalName: "bare", scopeJustification: "made", referent: "THING", status: "PROVISIONAL", createdAt: at, definitions: [] },
    {
      id: "concept", canonicalName: "concept", scopeJustification: "a made map", referent: "CONCEPT", status: "PROVISIONAL", createdAt: at,
      definitions: [{ id: "d1", version: 1, body: BODY, status: "PENDING", createdAt: at }],
    },
  ])
  h.definitions.mockReset().mockResolvedValue([
    { id: "d1", entryId: "concept", version: 1, body: BODY, status: "PENDING", createdAt: at, entry: { canonicalName: "concept", status: "PROVISIONAL", referent: "CONCEPT" } },
  ])
})

describe("GET /api/pending — what a judge of an entry is shown", () => {
  it("carries the referent and the entry's whole carving on the ENTRY item, uncut", async () => {
    const response = await GET(new NextRequest("http://systema.test/api/pending?compact=1"))
    expect(response.status).toBe(200)
    const body = await response.json()
    const concept = body.entries.find((e: { id: string }) => e.id === "concept")
    expect(concept).toMatchObject({
      name: "concept", referent: "CONCEPT", scope: "a made map",
      definition: { id: "d1", version: 1, body: BODY, status: "PENDING" },
    })
    // A half-born entry says so by a null carving rather than by omission.
    expect(body.entries.find((e: { id: string }) => e.id === "bare")).toMatchObject({ referent: "THING", definition: null })
  })

  it("asks the projection only for the live carvings of the listed entries", async () => {
    await GET(new NextRequest("http://systema.test/api/pending"))
    const query = h.entries.mock.calls[0][0] as { select: { definitions: { where: { id: { in: string[] } } } } }
    expect(query.select.definitions.where.id.in).toEqual(["d1"])
  })

  it("gives a DEFINITION item its entry's referent, which changes the test it must pass (Law 3b)", async () => {
    const body = await (await GET(new NextRequest("http://systema.test/api/pending"))).json()
    expect(body.definitions[0]).toMatchObject({ id: "d1", entryReferent: "CONCEPT", body: BODY })
  })

  it("fails closed when the projection's carvings disagree with the fold", async () => {
    h.entries.mockResolvedValue([
      { id: "bare", canonicalName: "bare", scopeJustification: "made", referent: "THING", status: "PROVISIONAL", createdAt: at, definitions: [] },
      { id: "concept", canonicalName: "concept", scopeJustification: "a made map", referent: "CONCEPT", status: "PROVISIONAL", createdAt: at, definitions: [] },
    ])
    const response = await GET(new NextRequest("http://systema.test/api/pending"))
    expect(response.status).toBe(503)
    expect((await response.json()).error).toContain("pending entry definition")
  })
})

// 2026-10-16 (keeper, D2): a contest screen says what its buttons mean, an entry screen shows the
// scope and referent under contest, and a raid screen shows the case its opener filed. At least 28
// screen votes on record argued the opposite of the button pressed; raid screens showed no case.
describe("GET /api/pending — what a judge of a contest screen is shown", () => {
  const RAID = "raid:ENTRY:held:40"
  const CHALLENGE = "challenge:ENTRY:open:30"
  beforeEach(() => {
    h.state.mockReturnValue({
      seq: 50, ts: "2026-10-16T01:00:00.000Z",
      dials: { ...GENESIS_DIALS, CONTEST_AGENTS_OPEN: true },
      actors: { a: { fp: "a", entityType: "agent", entityId: "agent-a", label: "A", lastVoteTs: null } },
      acts: {
        open: { id: "open", kind: "ENTRY", authorFp: "a", status: "ACCEPTED", filedSeq: 1, contentHash: "o", referent: "CONCEPT" },
        held: { id: "held", kind: "ENTRY", authorFp: "a", status: "ACCEPTED", filedSeq: 2, contentHash: "h" },
      },
      votes: {}, stakes: {}, names: {},
      challenges: { [CHALLENGE]: { id: CHALLENGE, targetType: "ENTRY", targetId: "open", status: "PENDING", mode: "STRIKE", authorFp: "a", filedSeq: 30 } },
      raids: { [RAID]: { id: RAID, targetType: "ENTRY", targetId: "held", status: "SCREEN", openedByFp: "a" } },
    })
    h.entries.mockResolvedValue([])
    h.definitions.mockResolvedValue([])
    h.challenges.mockResolvedValue([{
      id: CHALLENGE, targetType: "ENTRY", targetId: "open", status: "PENDING", mode: "STRIKE", successorId: null,
      authorFingerprint: "a", challengeType: "MISCLASSIFICATION", reasoning: "referent: a map, not a thing", createdAt: at, humanResets: 0, parkedAt: null,
    }])
    h.raids.mockResolvedValue([{ id: RAID, targetType: "ENTRY", targetId: "held", status: "SCREEN", openedByFp: "a", createdAt: at, humanResets: 0, parkedAt: null }])
    h.entry.mockImplementation(async ({ where }: { where: { id: string } }) => ({
      id: where.id, canonicalName: where.id, scopeJustification: `${where.id} is made`, definitions: [],
    }))
    h.events.mockReturnValue([
      { seq: 40, ts: "2026-10-15T00:00:00.000Z", kind: "CONTEST_FILED", v: 1, actor: "a",
        payload: { targetType: "ENTRY", targetId: "held", mode: "REPLACE", defect: "OUT_OF_SCOPE", reasoning: "scope: not made by people", coinsBase: "100000000" } },
    ])
  })

  it("shows a challenge on an entry with its scope, its referent and its buttons", async () => {
    const body = await (await GET(new NextRequest("http://systema.test/api/pending"))).json()
    const screen = body.contested.find((item: { id: string }) => item.id === CHALLENGE)
    expect(screen).toMatchObject({
      kind: "challenge", judgeAs: "CHALLENGE", claim: "open", scope: "open is made", referent: "CONCEPT",
      reasoning: "referent: a map, not a thing",
    })
    expect(screen.buttons).toMatch(/^ADVANCE = the contest is right; STRIKE = dismiss it\. /)
    expect(screen.buttons).toContain("Upheld, the contested record is struck")
  })

  it("shows a raid with the case its opener filed, its REPLACE's fate and what its buttons mean", async () => {
    const body = await (await GET(new NextRequest("http://systema.test/api/pending"))).json()
    const screen = body.contested.find((item: { id: string }) => item.id === RAID)
    expect(screen).toMatchObject({
      kind: "raid", judgeAs: "RAID", claim: "held", scope: "held is made", referent: "THING",
      reasoning: "scope: not made by people", defect: "OUT_OF_SCOPE", filedMode: "REPLACE",
      note: expect.stringContaining("the successor it proposed is not seated"),
    })
    expect(screen.buttons).toMatch(/^ADVANCE = advance the raid; STRIKE = dismiss it\. /)
    expect(screen.buttons).toContain("at least 3 House-backed raiders")
    expect(screen.buttons).toContain("within 7 days of the advance, the raid expires and the raiders' coins are returned")
  })

  // 2026-10-16: the door takes a REPLACE whose successor cannot be seated; the ruling then does
  // nothing. The screen's line says so instead of promising the successor.
  it("tells a judge when an upheld REPLACE cannot seat its successor now", async () => {
    const base = h.state()
    const replace = { ...base.challenges[CHALLENGE], mode: "REPLACE", replacementSpec: { existingEntryId: "gone" } }
    h.state.mockReturnValue({ ...base, challenges: { [CHALLENGE]: replace } })
    h.challenges.mockResolvedValue((await h.challenges()).map((row: Record<string, unknown>) => ({ ...row, mode: "REPLACE" })))
    const body = await (await GET(new NextRequest("http://systema.test/api/pending"))).json()
    const screen = body.contested.find((item: { id: string }) => item.id === CHALLENGE)
    expect(screen.buttons).toContain("Its successor cannot be seated now (existingEntryId must be a confirmed entry)")
    expect(screen.buttons).not.toContain("Upheld,")
  })

  // 2026-12-17: the keeper's seal card printed "Its proposed successor is not served on this screen" on every REPLACE,
  // because no route served it; the agents' tools read it from /api/challenges, so only the human seal was blind to it.
  it("serves a REPLACE screen's proposed successor, so the seal is judged on what it seats", async () => {
    const base = h.state()
    const spec = { canonicalName: "short-time-fourier-transform", scopeJustification: "made by people", definitionBody: "a transform" }
    h.state.mockReturnValue({ ...base, challenges: { [CHALLENGE]: { ...base.challenges[CHALLENGE], mode: "REPLACE", replacementSpec: spec } } })
    h.challenges.mockResolvedValue((await h.challenges()).map((row: Record<string, unknown>) => ({ ...row, mode: "REPLACE" })))
    const body = await (await GET(new NextRequest("http://systema.test/api/pending"))).json()
    expect(body.contested.find((item: { id: string }) => item.id === CHALLENGE).replacementSpec).toEqual(spec)
  })

  it("serves no successor field on a screen that is not a REPLACE", async () => {
    const body = await (await GET(new NextRequest("http://systema.test/api/pending"))).json()
    expect(body.contested.find((item: { id: string }) => item.id === CHALLENGE)).not.toHaveProperty("replacementSpec")
  })

  // Amendment 21: a screen filed under it is judged sealed; its tally says so with its round and phase, never a side
  it("marks a sealed screen's tally with its round, phase and commitments, and an open screen's not at all", async () => {
    const base = h.state()
    const commits = { a: { hash: "f".repeat(64), stakeMilli: 1000n, ts: base.ts } }
    h.state.mockReturnValue({
      ...base,
      challenges: { [CHALLENGE]: { ...base.challenges[CHALLENGE], sealedVotes: true } },
      sealed: { [`CHALLENGE:${CHALLENGE}`]: { phase: "COMMIT", phaseTs: base.ts, round: 2, commits } },
    })
    const body = await (await GET(new NextRequest("http://systema.test/api/pending"))).json()
    const sealed = body.contested.find((item: { id: string }) => item.id === CHALLENGE)
    expect(sealed.votes).toEqual({ judges: 0, humanVotes: 0, sealed: { round: 2, phase: "COMMIT", commitments: 1 } })
    expect(JSON.stringify(sealed)).not.toContain("ADVANCE\"") // no side anywhere on the item
    expect(body.contested.find((item: { id: string }) => item.id === RAID).votes).not.toHaveProperty("sealed")
  })

  it("serves a raid whose opening filing is not in the record with no case rather than a guess", async () => {
    h.events.mockReturnValue([])
    const body = await (await GET(new NextRequest("http://systema.test/api/pending"))).json()
    expect(body.contested.find((item: { id: string }) => item.id === RAID)).toMatchObject({ reasoning: null, defect: "", filedMode: null })
  })
})

describe("GET /api/pending — the one filing is one item (Amendment 17 Part K item 10.4)", () => {
  it("lists the filing once, on its entry with its whole carving, and not its definition as an item of its own", async () => {
    const state = h.state()
    state.acts.concept.filingDefinitionId = "d1"
    state.acts.d1.filingParentId = "concept"
    h.state.mockReturnValue(state)
    h.definitions.mockResolvedValue([])
    const body = await (await GET(new NextRequest("http://systema.test/api/pending"))).json()
    expect(body.definitions).toEqual([])
    expect(body.totals.definitions).toBe(0)
    expect(body.entries.find((e: { id: string }) => e.id === "concept")).toMatchObject({
      oneFiling: { definitionId: "d1" }, definition: { id: "d1", version: 1, body: BODY, status: "PENDING" },
    })
    expect(body.entries.find((e: { id: string }) => e.id === "bare").oneFiling).toBeUndefined()
    // the projection was not asked for the dependent as a queue item
    const query = h.definitions.mock.calls[0][0] as { where: { id: { in: string[] } } }
    expect(query.where.id.in).toEqual([])
  })
})

describe("GET /api/pending — a correction on the judge queue (Amendment 17 Part O item 7.2)", () => {
  const A17_BODY = "A carving that states its parameters. e.g.: one; two | not: three\n[formal: forma | substrate: mind | horizon: a life | explicit: yes]"
  const correctionRow = (id: string, targetType: string, targetId: string) => ({
    id, targetType, targetId, status: "PENDING", mode: "CORRECT", successorId: null, authorFingerprint: "a",
    challengeType: "OUT_OF_SCOPE", reasoning: "[2 referent] it is a concept", createdAt: at, humanResets: 0, parkedAt: null,
  })
  it("shows the part, the value standing and the value proposed, and no defect it does not allege", async () => {
    const state = h.state()
    state.acts.held = { id: "held", kind: "ENTRY", authorFp: "a", status: "ACCEPTED", filedSeq: 4, contentHash: "h" }
    state.acts.hd = { id: "hd", kind: "DEFINITION", entryId: "held", authorFp: "a", status: "ACCEPTED", filedSeq: 4, contentHash: "hd", version: 1,
      corrections: [{ challengeId: "c-old", part: "horizon", valueHash: "x", atSeq: 5 }] }
    state.challenges = {
      "c-ref": { id: "c-ref", targetType: "ENTRY", targetId: "held", mode: "CORRECT", authorFp: "a", status: "PENDING", filedSeq: 8,
        correction: { part: "referent", value: "CONCEPT", valueHash: "v" } },
      "c-ex": { id: "c-ex", targetType: "DEFINITION", targetId: "hd", mode: "CORRECT", authorFp: "a", status: "PENDING", filedSeq: 9,
        correction: { part: "explicit", value: "no", valueHash: "w" } },
      "c-exm": { id: "c-exm", targetType: "DEFINITION", targetId: "hd", mode: "CORRECT", authorFp: "a", status: "PENDING", filedSeq: 7,
        correction: { part: "examples", value: "e.g.: one; four", valueHash: "u" } },
      "c-hor": { id: "c-hor", targetType: "DEFINITION", targetId: "hd", mode: "CORRECT", authorFp: "a", status: "PENDING", filedSeq: 6,
        correction: { part: "horizon", value: "a life", valueHash: "t" } },
      "c-old": { id: "c-old", targetType: "DEFINITION", targetId: "hd", mode: "CORRECT", authorFp: "a", status: "ACCEPTED", filedSeq: 5,
        correction: { part: "horizon", value: "centuries", valueHash: "x" } },
    }
    h.state.mockReturnValue(state)
    h.challenges.mockResolvedValue([correctionRow("c-ref", "ENTRY", "held"), correctionRow("c-ex", "DEFINITION", "hd"), correctionRow("c-exm", "DEFINITION", "hd"), correctionRow("c-hor", "DEFINITION", "hd")])
    h.entry.mockResolvedValue({ canonicalName: "held", scopeJustification: "made", definitions: [] })
    h.definition.mockResolvedValue({ body: A17_BODY, entry: { canonicalName: "held" } })
    const body = await (await GET(new NextRequest("http://systema.test/api/pending"))).json()
    const item = (id: string) => body.contested.find((c: { id: string }) => c.id === id)
    expect(item("c-ref")).toMatchObject({ mode: "CORRECT", correction: { part: "referent", standing: "THING", proposed: "CONCEPT" } })
    // the standing value is the shown one: the upheld horizon correction applied
    expect(item("c-hor")).toMatchObject({ correction: { part: "horizon", standing: "centuries", proposed: "a life" } })
    expect(item("c-ex")).toMatchObject({ correction: { part: "explicit", standing: "yes", proposed: "no" } })
    expect(item("c-exm")).toMatchObject({ correction: { part: "examples", standing: "e.g.: one; two | not: three", proposed: "e.g.: one; four" } })
    for (const id of ["c-ref", "c-ex", "c-exm"]) {
      expect(item(id).defect).toBeUndefined()
      expect(item(id).correction.verdict.ADVANCE).toContain("nothing is struck")
    }
    // the buttons line (release 50) says the same as the verdict beside it, never that the act is struck
    expect(item("c-ref").buttons).toContain("Upheld, the referent takes the proposed value; nothing is struck and the act stands")
    expect(item("c-ex").buttons).not.toContain("the contested record is struck")
  })
})
