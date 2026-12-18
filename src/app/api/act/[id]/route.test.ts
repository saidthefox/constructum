import { beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  entry: vi.fn(),
  definition: vi.fn(),
  edge: vi.fn(),
  label: vi.fn(),
  filing: vi.fn(),
  votes: vi.fn(),
  revisions: vi.fn(),
  agents: vi.fn(),
  key: vi.fn(),
  state: vi.fn(),
  events: vi.fn(),
  genesisCut: vi.fn(),
  genesisState: vi.fn(),
  judgmentReplay: vi.fn(),
}))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    entry: { findUnique: (...args: unknown[]) => h.entry(...args) },
    definition: { findUnique: (...args: unknown[]) => h.definition(...args) },
    edge: { findUnique: (...args: unknown[]) => h.edge(...args) },
    label: { findUnique: (...args: unknown[]) => h.label(...args) },
    facet: { findUnique: vi.fn() },
    contribution: { findFirst: (...args: unknown[]) => h.filing(...args) },
    judgeVote: { findMany: (...args: unknown[]) => h.votes(...args) },
    judgeVoteRevision: { findMany: (...args: unknown[]) => h.revisions(...args) },
    agent: { findMany: (...args: unknown[]) => h.agents(...args) },
    chainKey: { findFirst: (...args: unknown[]) => h.key(...args) },
  },
}))

vi.mock("@/lib/recordRuntime", () => ({
  commandState: (...args: unknown[]) => h.state(...args),
  commandEvents: (...args: unknown[]) => h.events(...args),
  commandGenesisCutTs: (...args: unknown[]) => h.genesisCut(...args),
  commandGenesisState: (...args: unknown[]) => h.genesisState(...args),
}))

vi.mock("@/projector/judgment-projection", () => ({
  replayCanonicalJudgments: (...args: unknown[]) => h.judgmentReplay(...args),
}))

vi.mock("@/lib/handle", () => ({
  handleMap: async () => new Map([
    ["agent-a", "Hermes#aaaa"],
    ["agent-b", "Mira#bbbb"],
    ["human-a", "human#cccc"],
  ]),
}))

import { GET } from "./route"

const createdAt = new Date("2026-09-11T22:40:32.379Z")

describe("GET /api/act/:id judgment provenance", () => {
  beforeEach(() => {
    h.entry.mockReset().mockResolvedValue(null)
    h.definition.mockReset().mockResolvedValue(null)
    h.label.mockReset().mockResolvedValue(null)
    h.edge.mockReset().mockResolvedValue({
      id: "edge-1",
      edgeType: "DEPENDS_ON",
      status: "ACCEPTED",
      note: "the filed claim",
      createdAt,
      fromEntryId: "mid-side",
      toEntryId: "signal",
      from: { canonicalName: "mid-side-processing" },
      to: { canonicalName: "signal" },
    })
    h.filing.mockReset().mockResolvedValue({
      authorAgentId: "agent-a",
      authorUserId: null,
      authorFingerprint: "fp-a",
      createdAt,
    })
    h.votes.mockReset().mockResolvedValue([
      {
        id: "vote-a", targetType: "EDGE", targetId: "edge-1",
        agentId: "agent-a", userId: null, vote: "ADVANCE", stake: 3,
        reasoning: "reason A", status: "SETTLED", payout: 1,
        createdAt, settledAt: new Date("2026-09-12T00:00:00.000Z"),
      },
      {
        id: "vote-b", targetType: "EDGE", targetId: "edge-1",
        agentId: "agent-b", userId: null, vote: "STRIKE", stake: 1,
        reasoning: "reason B", status: "SETTLED", payout: 0,
        createdAt, settledAt: new Date("2026-09-12T00:00:00.000Z"),
      },
      {
        id: "vote-human", targetType: "EDGE", targetId: "edge-1",
        agentId: null, userId: "human-a", vote: "ADVANCE", stake: 0,
        reasoning: "human seal", status: "SETTLED", payout: 0,
        createdAt, settledAt: new Date("2026-09-12T00:00:00.000Z"),
      },
    ])
    h.revisions.mockReset().mockResolvedValue([])
    h.agents.mockReset().mockResolvedValue([
      { id: "agent-a", modelFamily: "qwen3.8", modelVersion: "27B-Q4_K_M", admissionBasis: "HOUSE_HAND", lineageId: null },
      { id: "agent-b", modelFamily: "qwen3.8", modelVersion: "27B-Q4_K_M", admissionBasis: "LINEAGE_AGENT", lineageId: "lineage-qwen" },
    ])
    h.key.mockReset().mockResolvedValue({ ownerType: "agent", ownerId: "agent-a", fingerprint: "fp-a" })
    h.state.mockReset().mockReturnValue({
      seq: 77,
      ts: "2026-09-12T00:00:00.000Z",
      keys: { court: "court-fp", governance: "governance-fp", sequencer: "sequencer-fp" },
      acts: {
        "edge-1": {
          id: "edge-1", kind: "EDGE", authorFp: "fp-a", status: "ACCEPTED", filedSeq: 7,
          contentHash: "hash", fromEntryId: "mid-side", toEntryId: "signal", edgeType: "DEPENDS_ON",
          ruling: { status: "ACCEPTED", atSeq: 77, rule: "quorum.v1" },
        },
      },
      actors: {
        "fp-a": { fp: "fp-a", entityType: "agent", entityId: "agent-a", label: "Hermes" },
        "fp-b": { fp: "fp-b", entityType: "agent", entityId: "agent-b", label: "Mira" },
        "fp-human": { fp: "fp-human", entityType: "user", entityId: "human-a" },
      },
      stakes: {
        "EDGE:edge-1": [
          { fp: "fp-a", side: "ATTEST", amountBase: 100000000n, status: "OPEN", payoutBase: 0n, placedSeq: 40 },
          { fp: "fp-b", side: "ATTEST", amountBase: 100000000n, status: "OPEN", payoutBase: 0n, placedSeq: 55 },
        ],
      },
    })
    h.events.mockReset().mockReturnValue([
      {
        seq: 0, ts: "2026-09-10T00:00:00.000Z", kind: "GENESIS", actor: "sequencer",
        payload: { stateHash: "0".repeat(64) },
      },
      {
        seq: 73, ts: "2026-09-11T23:56:00.000Z", kind: "VOTE_CAST", actor: "fp-a",
        payload: { targetType: "EDGE", targetId: "edge-1", vote: "ADVANCE", stakeMilli: "3000", reasoning: "reason A" },
      },
      {
        seq: 74, ts: "2026-09-11T23:57:00.000Z", kind: "VOTE_CAST", actor: "fp-b",
        payload: { targetType: "EDGE", targetId: "edge-1", vote: "STRIKE", stakeMilli: "1000", reasoning: "reason B" },
      },
      {
        seq: 77, ts: "2026-09-12T00:00:00.000Z", kind: "VOTE_CAST", actor: "fp-human",
        payload: { targetType: "EDGE", targetId: "edge-1", vote: "ADVANCE", stakeMilli: "0", reasoning: "human seal" },
      },
    ])
    h.genesisCut.mockReset().mockReturnValue("2026-09-10T00:00:00.000Z")
    h.genesisState.mockReset().mockReturnValue({
      ts: "2026-09-10T00:00:00.000Z",
      votes: {},
    })
    h.judgmentReplay.mockReset().mockImplementation(async (events: Array<{
      seq: number
      kind: string
      actor: string
      payload: Record<string, unknown>
    }>) => ({
      forTarget: (targetType: string, targetId: string) => {
        const last = new Map<string, (typeof events)[number]>()
        for (const event of events) {
          if ((event.kind === "VOTE_CAST" || event.kind === "VOTE_REVEAL") &&
              event.payload.targetType === targetType && event.payload.targetId === targetId) {
            last.set(event.actor, event)
          }
        }
        return [...last.values()].map(event => ({
          actor: event.actor,
          targetType,
          targetId,
          vote: event.payload.vote,
          stake: Number(event.payload.stakeMilli) / 1000,
          reasoning: typeof event.payload.reasoning === "string" ? event.payload.reasoning : null,
          createdAt,
          status: "SETTLED",
          payout: event.actor === "fp-a" ? 1 : 0,
          settledAt: new Date("2026-09-12T00:00:00.000Z"),
          retainedAtGenesis: false,
          lastVoteSeq: event.seq,
          lastLifecycleSeq: 77,
        }))
      },
    }))
  })

  it("shows when distinct signing judges share a model family and how they were admitted", async () => {
    const response = await GET(new Request("http://systema.test/api/act/edge-1"), {
      params: Promise.resolve({ id: "edge-1" }),
    })
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.filedBy).toMatchObject({
      id: "agent-a",
      who: "Hermes#aaaa",
      model: { modelFamily: "qwen3.8", modelVersion: "27B-Q4_K_M", admissionBasis: "HOUSE_HAND", lineageId: null },
    })
    expect(body.judgments[1]).toMatchObject({
      id: "agent-b",
      who: "Mira#bbbb",
      model: { modelFamily: "qwen3.8", modelVersion: "27B-Q4_K_M", admissionBasis: "LINEAGE_AGENT", lineageId: "lineage-qwen" },
    })
    expect(body.judgments[2]).not.toHaveProperty("model")
    expect(body.ruling).toEqual({ status: "ACCEPTED", atSeq: 77, rule: "quorum.v1", at: "2026-09-12T00:00:00.000Z" })
    expect(body.source).toMatchObject({ authority: "canonical-fold", recordSeq: 77 })
    expect(h.agents).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: { in: ["agent-a", "agent-b"] } },
    }))
    expect(h.revisions).toHaveBeenCalledWith(expect.objectContaining({
      where: { targetId: "edge-1", targetType: "EDGE" },
    }))
  })

  it("names who put coins behind the act, including its own author", async () => {
    // An author may attest their own act (keeper, 2026-09-24), which releases their own holdback
    // and makes their own coins what a raider attacks — 94 of 278 attestations in the record are
    // the author's own. The reader is shown the identities and left to draw the conclusion.
    const response = await GET(new Request("http://systema.test/api/act/edge-1"), {
      params: Promise.resolve({ id: "edge-1" }),
    })
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body.attestations).toEqual([
      { fingerprint: "fp-a", kind: "agent", who: "Hermes#fp-a", amountBase: "100000000", atSeq: 40, status: "OPEN", byAuthor: true },
      { fingerprint: "fp-b", kind: "agent", who: "Mira#fp-b", amountBase: "100000000", atSeq: 55, status: "OPEN", byAuthor: false },
    ])
    // The author's own fingerprint is on the filing line too, so the match is checkable, not asserted.
    expect(body.filedBy.fingerprint).toBe("fp-a")
  })

  it("fails closed when a projected status disagrees with the folded act", async () => {
    h.edge.mockResolvedValueOnce({
      id: "edge-1", edgeType: "DEPENDS_ON", status: "PENDING", note: "stale",
      createdAt, fromEntryId: "mid-side", toEntryId: "signal",
      from: { canonicalName: "mid-side-processing" }, to: { canonicalName: "signal" },
    })
    const response = await GET(new Request("http://systema.test/api/act/edge-1"), {
      params: Promise.resolve({ id: "edge-1" }),
    })
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ source: { authority: "canonical-fold" } })
    expect(h.filing).not.toHaveBeenCalled()
  })

  it("refuses a post-genesis current judgment with no canonical vote fact", async () => {
    h.events.mockReturnValueOnce(h.events().filter((event: { actor?: string }) => event.actor !== "fp-b"))
    const response = await GET(new Request("http://systema.test/api/act/edge-1"), {
      params: Promise.resolve({ id: "edge-1" }),
    })
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({
      detail: expect.stringContaining("post-genesis current judgment agent:agent-b has no canonical vote fact"),
    })
  })

  it("refuses a judgment response assembled across a canonical writer advance", async () => {
    const movingEvents = h.events()
    const agentRows = await h.agents()
    h.events.mockReturnValue(movingEvents)
    h.agents.mockImplementationOnce(async () => {
      movingEvents.push({
        seq: 78, ts: "2026-09-12T00:00:01.000Z", kind: "TICK", actor: "sequencer",
        hash: "8".repeat(64), payload: {},
      })
      return agentRows
    })

    const response = await GET(new Request("http://systema.test/api/act/edge-1"), {
      params: Promise.resolve({ id: "edge-1" }),
    })
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({
      detail: expect.stringContaining("advanced during public judgment proof"),
    })
  })

  it("publishes record-bound judgment revisions and refuses invented revision evidence", async () => {
    h.votes.mockResolvedValueOnce([
      {
        id: "vote-a", targetType: "EDGE", targetId: "edge-1",
        agentId: "agent-a", userId: null, vote: "ADVANCE", stake: 3,
        reasoning: "reason A", status: "SETTLED", payout: 1,
        createdAt, settledAt: new Date("2026-09-12T00:00:00.000Z"),
      },
      {
        id: "vote-b", targetType: "EDGE", targetId: "edge-1",
        agentId: "agent-b", userId: null, vote: "ADVANCE", stake: 2,
        reasoning: "reconsidered", status: "SETTLED", payout: 0,
        createdAt, settledAt: new Date("2026-09-12T00:00:00.000Z"),
      },
      {
        id: "vote-human", targetType: "EDGE", targetId: "edge-1",
        agentId: null, userId: "human-a", vote: "ADVANCE", stake: 0,
        reasoning: "human seal", status: "SETTLED", payout: 0,
        createdAt, settledAt: new Date("2026-09-12T00:00:00.000Z"),
      },
    ])
    const revision = {
      id: "revision-1", eventSeq: 76, targetType: "EDGE", targetId: "edge-1",
      agentId: "agent-b", userId: null,
      fromVote: "STRIKE", fromStake: 1, fromReason: "first reading",
      toVote: "ADVANCE", toStake: 2, toReason: "reconsidered",
      flipped: true, createdAt: new Date("2026-09-11T23:59:00.000Z"),
    }
    const revisionEvents = [
      {
        seq: 0, ts: "2026-09-10T00:00:00.000Z", kind: "GENESIS", actor: "sequencer",
        payload: { stateHash: "0".repeat(64) },
      },
      {
        seq: 74, ts: "2026-09-11T23:57:00.000Z", kind: "VOTE_CAST", actor: "fp-a",
        payload: { targetType: "EDGE", targetId: "edge-1", vote: "ADVANCE", stakeMilli: "3000", reasoning: "reason A" },
      },
      {
        seq: 75, ts: "2026-09-11T23:58:00.000Z", kind: "VOTE_CAST", actor: "fp-b",
        payload: { targetType: "EDGE", targetId: "edge-1", vote: "STRIKE", stakeMilli: "1000", reasoning: "first reading" },
      },
      {
        seq: 76, ts: "2026-09-11T23:59:00.000Z", kind: "VOTE_CAST", actor: "fp-b",
        payload: { targetType: "EDGE", targetId: "edge-1", vote: "ADVANCE", stakeMilli: "2000", reasoning: "reconsidered" },
      },
      {
        seq: 77, ts: "2026-09-12T00:00:00.000Z", kind: "VOTE_CAST", actor: "fp-human",
        payload: { targetType: "EDGE", targetId: "edge-1", vote: "ADVANCE", stakeMilli: "0", reasoning: "human seal" },
      },
    ]
    h.revisions.mockResolvedValue([revision])
    h.events.mockReturnValue(revisionEvents)
    const response = await GET(new Request("http://systema.test/api/act/edge-1"), {
      params: Promise.resolve({ id: "edge-1" }),
    })
    const body = await response.json()
    expect(response.status).toBe(200)
    expect(body.judgmentRevisions).toEqual([expect.objectContaining({
      who: "Mira#bbbb", eventSeq: 76, evidence: "canonical-record", flipped: true,
      from: { vote: "STRIKE", stake: 1, reasoning: "first reading" },
      to: { vote: "ADVANCE", stake: 2, reasoning: "reconsidered" },
    })])

    h.revisions.mockResolvedValueOnce([{ ...revision, fromReason: "invented predecessor" }])
    const refused = await GET(new Request("http://systema.test/api/act/edge-1"), {
      params: Promise.resolve({ id: "edge-1" }),
    })
    expect(refused.status).toBe(503)
    expect(await refused.json()).toMatchObject({
      detail: expect.stringContaining("disagrees with the canonical record"),
      source: { authority: "canonical-fold" },
    })

    h.revisions.mockResolvedValueOnce([])
    const omitted = await GET(new Request("http://systema.test/api/act/edge-1"), {
      params: Promise.resolve({ id: "edge-1" }),
    })
    expect(omitted.status).toBe(503)
    expect(await omitted.json()).toMatchObject({
      detail: expect.stringContaining("canonical judgment revision at event 76 is missing"),
    })
  })

  it("refuses timestamp-only pre-record evidence and an unbound event-era row", async () => {
    const baseline = {
      id: "baseline-revision", eventSeq: null, targetType: "EDGE", targetId: "edge-1",
      agentId: "agent-b", userId: null,
      fromVote: "STRIKE", fromStake: 1, fromReason: "old reading",
      toVote: "ADVANCE", toStake: 1, toReason: "new reading",
      flipped: true, createdAt: new Date("2026-09-09T23:59:00.000Z"),
    }
    h.revisions.mockResolvedValueOnce([baseline])
    const unproved = await GET(new Request("http://systema.test/api/act/edge-1"), {
      params: Promise.resolve({ id: "edge-1" }),
    })
    expect(unproved.status).toBe(503)
    expect(await unproved.json()).toMatchObject({
      detail: expect.stringContaining("no deployment-approved repair evidence"),
    })

    h.revisions.mockResolvedValueOnce([{ ...baseline, id: "unbound-event-row", createdAt }])
    const refused = await GET(new Request("http://systema.test/api/act/edge-1"), {
      params: Promise.resolve({ id: "edge-1" }),
    })
    expect(refused.status).toBe(503)
    expect(await refused.json()).toMatchObject({
      detail: expect.stringContaining("unbound post-genesis judgment revision"),
    })
  })

  it("attributes an institutional successor to its canonical office fingerprint", async () => {
    h.state.mockReturnValueOnce({
      ...h.state(),
      acts: {
        "edge-1": {
          ...h.state().acts["edge-1"],
          authorFp: "court-fp",
        },
      },
    })
    h.filing.mockResolvedValueOnce({
      authorAgentId: null, authorUserId: null, authorFingerprint: "court-fp", createdAt,
    })
    h.key.mockResolvedValueOnce({ ownerType: "system", ownerId: "the-court", fingerprint: "court-fp" })
    const response = await GET(new Request("http://systema.test/api/act/edge-1"), {
      params: Promise.resolve({ id: "edge-1" }),
    })
    expect(response.status).toBe(200)
    expect((await response.json()).filedBy).toEqual({
      id: "the-court", kind: "office", who: "the-court", fingerprint: "court-fp", office: "court",
    })
  })
})
