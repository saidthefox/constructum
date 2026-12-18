import { describe, expect, it, vi } from "vitest"
import type { CoreState, EventEnvelope, EventEnvelopeV2, Outcome } from "../../core/types"
import type { CoinAssayState } from "../../core/coin-lots"
import type { MixedRecordReplay, MixedRecordReplayOptions } from "../../verifier/mixed-record"

const catchUpHarness = vi.hoisted(() => ({
  initCoinAssayForRecord: vi.fn(),
  prepareCoinEffectCompatibility: vi.fn(),
  proveGovernanceBedrockCommitment: vi.fn(),
  replayMixedRecord: vi.fn(),
}))

vi.mock("../coin-assay", async importOriginal => ({
  ...await importOriginal<typeof import("../coin-assay")>(),
  initCoinAssayForRecord: catchUpHarness.initCoinAssayForRecord,
  prepareCoinEffectCompatibility: catchUpHarness.prepareCoinEffectCompatibility,
  proveGovernanceBedrockCommitment: catchUpHarness.proveGovernanceBedrockCommitment,
}))

vi.mock("../../verifier/mixed-record", async importOriginal => ({
  ...await importOriginal<typeof import("../../verifier/mixed-record")>(),
  replayMixedRecord: catchUpHarness.replayMixedRecord,
}))

import { catchUpProjection, projectEventAtomically } from "../cursor"

const event = (seq = 11, kind: EventEnvelope["kind"] = "TICK", payload: Record<string, unknown> = {}): EventEnvelope => ({
  seq, ts: "2026-08-24T12:00:00.000Z", kind, v: 1, actor: "sequencer",
  payload, sig: "sig", prev: "a".repeat(64), entityPrev: null, hash: String(seq).padStart(64, "0"),
})

const eventV2 = (): EventEnvelopeV2 => ({
  protocol: 2, seq: 11, ts: "2026-08-24T12:00:00.000Z", kind: "TICK", v: 1, actor: "sequencer",
  payload: {},
  cause: {
    command: { protocol: 2, id: "tick-11", command: "Tick", v: 1, actor: "sequencer", payload: {}, sig: "sig" },
    eventIndex: 0,
    rulesetHash: "a".repeat(64),
  },
  prev: "a".repeat(64), entityPrev: null, hash: "b".repeat(64),
})

function state(seq = 11): CoreState {
  return {
    seq, ts: "2026-08-24T12:00:00.000Z", dials: {}, keys: { court: "court", governance: "gov", sequencer: "sequencer" },
    actors: {}, attestations: {}, houses: {}, lineages: {}, credentialToHouse: {}, revokedCredentials: {}, acts: {}, challenges: {}, raids: {},
    amendments: {}, pendingActivations: [], laws: {}, burns: {}, flags: {}, nudges: {}, gallery: {}, ingots: {}, names: {}, votes: {}, stakes: {},
    supply: { coinMintedBase: 0n, coinBurnedBase: 0n, repMintedMilli: 0n, repBurnedMilli: 0n, escrowPoolBase: 0n },
  }
}

const emptyAssay = (): CoinAssayState => ({
  schema: "systema.coin-lots.v1",
  bedrockManifestHash: "e".repeat(64),
  throughSeq: 0,
  stacks: {},
  smelts: {},
})

function catchUpClient(seq: number, eventHash: string) {
  return {
    projectionCursor: {
      findUnique: vi.fn(async () => ({
        name: "canonical", seq, eventHash, updatedAt: new Date("2026-08-24T12:00:00.000Z"),
      })),
    },
    $transaction: vi.fn(),
  }
}

function transactionalFake(initialSeq = 10, initialHash = "f".repeat(64)) {
  let committed = { seq: initialSeq, eventHash: initialHash }
  const client = {
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      const staged = { ...committed }
      const tx = {
        $queryRaw: async () => [{ name: "canonical", seq: staged.seq, event_hash: staged.eventHash }],
        chainKey: { findMany: async () => [] },
        projectionCursor: { update: async (args: { data: { seq: number; eventHash: string } }) => Object.assign(staged, args.data) },
        entry: { updateMany: async () => { throw new Error("synthetic projection failure") } },
      }
      const result = await fn(tx)
      committed = staged
      return result
    },
  }
  return { client, position: () => committed }
}

function screenTransactionalFake() {
  let committed = { seq: 10, eventHash: "f".repeat(64) }
  const challengeWrites: Record<string, unknown>[] = []
  const raidWrites: Record<string, unknown>[] = []
  const voteWrites: Record<string, unknown>[] = []
  const revisionWrites: Record<string, unknown>[] = []
  let standingVote: Record<string, unknown> | null = null
  const client = {
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      const staged = { ...committed }
      const tx = {
        $queryRaw: async () => [{ name: "canonical", seq: staged.seq, event_hash: staged.eventHash }],
        chainKey: { findMany: async () => [{ ownerType: "agent", ownerId: "a1", fingerprint: "fp-a" }] },
        judgeVote: {
          findFirst: async () => standingVote,
          create: async (args: { data: Record<string, unknown> }) => {
            standingVote = { id: "vote-1", agentId: "a1", userId: null, ...args.data }
            voteWrites.push({ create: args.data })
            return standingVote
          },
          update: async (args: { data: Record<string, unknown> }) => {
            standingVote = { ...standingVote, ...args.data }
            voteWrites.push({ update: args.data })
            return standingVote
          },
        },
        judgeVoteRevision: {
          findUnique: async () => null,
          findMany: async () => [],
          create: async (args: { data: Record<string, unknown> }) => {
            revisionWrites.push(args.data)
            return args.data
          },
        },
        challenge: {
          findUnique: async () => ({ parkedAt: null }),
          updateMany: async (args: Record<string, unknown>) => { challengeWrites.push(args); return { count: 1 } },
        },
        raid: {
          findUnique: async () => ({ parkedAt: null }),
          updateMany: async (args: Record<string, unknown>) => { raidWrites.push(args); return { count: 1 } },
        },
        projectionCursor: { update: async (args: { data: { seq: number; eventHash: string } }) => Object.assign(staged, args.data) },
      }
      const result = await fn(tx)
      committed = staged
      return result
    },
  }
  return { client, challengeWrites, raidWrites, voteWrites, revisionWrites, position: () => committed }
}

describe("transactional projection cursor", () => {
  it("advances over a protocol-v2 fact without inventing a legacy envelope", async () => {
    const fake = transactionalFake()
    await expect(projectEventAtomically(
      eventV2(), { accepted: true, notes: [] }, state(), fake.client as never,
    )).resolves.toBe("advanced")
    expect(fake.position()).toEqual({ seq: 11, eventHash: eventV2().hash })
  })

  it("advances only after the event projection succeeds", async () => {
    const fake = transactionalFake()
    await expect(projectEventAtomically(
      event(), { accepted: true, notes: [] }, state(), fake.client as never,
    )).resolves.toBe("advanced")
    expect(fake.position()).toEqual({ seq: 11, eventHash: event().hash })
  })

  it("leaves the cursor behind when any projection write fails", async () => {
    const fake = transactionalFake()
    const s = state()
    s.acts.entry1 = {
      id: "entry1", kind: "ENTRY", authorFp: "fp", status: "ACCEPTED", filedSeq: 1,
      contentHash: "hash", nameNorm: "entry one",
    }
    const outcome: Outcome = {
      accepted: true, notes: [], fx: [{ t: "act-status", id: "entry1", kind: "ENTRY", status: "ACCEPTED" }],
    }
    await expect(projectEventAtomically(event(), outcome, s, fake.client as never))
      .rejects.toThrow("synthetic projection failure")
    expect(fake.position()).toEqual({ seq: 10, eventHash: "f".repeat(64) })
  })

  it("leaves the cursor behind when any direct projector branch fails", async () => {
    let committed = { seq: 10, eventHash: "f".repeat(64) }
    const client = {
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
        const staged = { ...committed }
        const tx = {
          $queryRaw: async () => [{ name: "canonical", seq: staged.seq, event_hash: staged.eventHash }],
          chainKey: { findMany: async () => [] },
          galleryVote: { upsert: async () => { throw new Error("synthetic swallowed failure") } },
          projectionCursor: { update: async (args: { data: { seq: number; eventHash: string } }) => Object.assign(staged, args.data) },
        }
        const result = await fn(tx)
        committed = staged
        return result
      },
    }
    const folded = state()
    folded.acts.entry1 = {
      id: "entry1", kind: "ENTRY", authorFp: "fp", status: "PROVISIONAL", filedSeq: 1,
      contentHash: "hash", nameNorm: "entry one",
    }
    const gallery = event(11, "GALLERY_VERDICT", {
      targetType: "ENTRY", targetId: "entry1", verdict: "ADVANCE", identityHash: "1".repeat(64),
    })
    await expect(projectEventAtomically(gallery, { accepted: true, notes: [] }, folded, client as never))
      .rejects.toThrow("synthetic swallowed failure")
    expect(committed).toEqual({ seq: 10, eventHash: "f".repeat(64) })
  })

  it("persists a first human-dissent reset before advancing the live cursor", async () => {
    const fake = screenTransactionalFake()
    const folded = state()
    folded.challenges.c1 = {
      id: "c1", targetType: "ENTRY", targetId: "entry-1", mode: "STRIKE", authorFp: "author",
      status: "PENDING", filedSeq: 1, humanResets: 1,
    }
    const vote = { ...event(11, "VOTE_CAST", {
      targetType: "CHALLENGE", targetId: "c1", vote: "STRIKE", stakeMilli: "0", reasoning: "human doubt",
    }), actor: "fp-a" }
    await expect(projectEventAtomically(vote, { accepted: true, notes: [] }, folded, fake.client as never))
      .resolves.toBe("advanced")
    expect(fake.challengeWrites).toEqual([expect.objectContaining({ data: expect.objectContaining({
      status: "PENDING", targetId: "entry-1", humanResets: 1,
    }) })])
    expect(fake.position()).toEqual({ seq: 11, eventHash: vote.hash })
  })

  it("timestamps a second-dissent park before advancing the live cursor", async () => {
    const fake = screenTransactionalFake()
    const folded = state()
    folded.challenges.c1 = {
      id: "c1", targetType: "ENTRY", targetId: "entry-1", mode: "STRIKE", authorFp: "author",
      status: "PENDING", filedSeq: 1, humanResets: 1, parked: true,
    }
    const vote = { ...event(11, "VOTE_CAST", {
      targetType: "CHALLENGE", targetId: "c1", vote: "STRIKE", stakeMilli: "0", reasoning: "doubt remains",
    }), actor: "fp-a" }
    await projectEventAtomically(vote, { accepted: true, notes: [] }, folded, fake.client as never)
    expect(fake.challengeWrites[0]).toMatchObject({ data: {
      status: "PENDING", targetId: "entry-1", humanResets: 1,
      parkedAt: new Date(vote.ts),
    } })
    expect(fake.position().seq).toBe(11)
  })

  it("projects sealed-screen parking and RAID parity fields on their causing facts", async () => {
    const parked = screenTransactionalFake()
    const sealed = state()
    sealed.challenges.c1 = {
      id: "c1", targetType: "ENTRY", targetId: "entry-1", mode: "STRIKE", authorFp: "author",
      status: "PENDING", filedSeq: 1,
      v2: { phase: "PARKED", phaseTs: event().ts },
    }
    await projectEventAtomically(event(), { accepted: true, notes: [] }, sealed, parked.client as never)
    expect(parked.challengeWrites[0]).toMatchObject({ data: { parkedAt: new Date(event().ts) } })

    const advanced = screenTransactionalFake()
    const raidState = state()
    raidState.raids.r1 = {
      id: "r1", targetType: "ENTRY", targetId: "entry-1", openedByFp: "raider",
      status: "COALITION", frozenAttestBase: 900n, advancedTs: event().ts, humanResets: 1,
    }
    await projectEventAtomically(
      event(),
      { accepted: true, notes: [], fx: [{ t: "screen-status", id: "r1", kind: "RAID", status: "COALITION" }] },
      raidState, advanced.client as never,
    )
    expect(advanced.raidWrites[0]).toMatchObject({ data: {
      status: "COALITION", frozenAttestBase: 900n, humanResets: 1,
      advancedAt: new Date(event().ts),
    } })
    expect(advanced.position().seq).toBe(11)
  })

  it("materializes and settles a sealed reveal before advancing the live cursor", async () => {
    const fake = screenTransactionalFake()
    const folded = state()
    folded.challenges.c1 = {
      id: "c1", targetType: "ENTRY", targetId: "entry-1", mode: "STRIKE", authorFp: "author",
      status: "ACCEPTED", filedSeq: 1,
    }
    const reveal = { ...event(11, "VOTE_REVEAL", {
      targetType: "CHALLENGE", targetId: "c1", vote: "ADVANCE", stakeMilli: "1000", salt: "salt",
    }), actor: "fp-a" }
    await projectEventAtomically(reveal, { accepted: true, notes: [], fx: [
      { t: "vote", targetType: "CHALLENGE", targetId: "c1", fp: "fp-a", payoutMilli: 250n, stakeMilli: 1000n },
      { t: "screen-status", id: "c1", kind: "CHALLENGE", status: "ACCEPTED" },
    ] }, folded, fake.client as never)
    expect(fake.voteWrites).toEqual([
      { create: expect.objectContaining({ targetType: "CHALLENGE", targetId: "c1", vote: "ADVANCE", reasoning: null }) },
      { update: expect.objectContaining({ status: "SETTLED", payout: 0.25 }) },
    ])
    expect(fake.challengeWrites[0]).toMatchObject({ data: { status: "ACCEPTED" } })
    expect(fake.position()).toEqual({ seq: 11, eventHash: reveal.hash })
  })

  it("projects a sealed reveal on an act as its standing position once Amendment 16 is in force, and refuses it before", async () => {
    const reveal = { ...event(11, "VOTE_REVEAL", {
      targetType: "ENTRY", targetId: "entry-1", vote: "STRIKE", stakeMilli: "2000", salt: "salt",
    }), actor: "fp-a" }
    const before = screenTransactionalFake()
    await expect(projectEventAtomically(reveal, { accepted: true, notes: [] }, state(), before.client as never))
      .rejects.toThrow("names non-screen target ENTRY:entry-1")
    const fake = screenTransactionalFake()
    const sealed = state()
    sealed.dials.AMENDMENT_16_VERSION = 1
    await projectEventAtomically(reveal, { accepted: true, notes: [] }, sealed, fake.client as never)
    expect(fake.voteWrites).toEqual([
      { create: expect.objectContaining({ targetType: "ENTRY", targetId: "entry-1", vote: "STRIKE", stake: 2, reasoning: null }) },
    ])
    expect(fake.position()).toEqual({ seq: 11, eventHash: reveal.hash })
  })

  it("records a prior sealed position when dissent is followed by a same-juror re-reveal", async () => {
    const fake = screenTransactionalFake()
    const open = state()
    open.challenges.c1 = {
      id: "c1", targetType: "ENTRY", targetId: "entry-1", mode: "STRIKE", authorFp: "author",
      status: "PENDING", filedSeq: 1,
    }
    const first = { ...event(11, "VOTE_REVEAL", {
      targetType: "CHALLENGE", targetId: "c1", vote: "ADVANCE", stakeMilli: "1000", salt: "one",
    }), actor: "fp-a" }
    await projectEventAtomically(first, { accepted: true, notes: [] }, open, fake.client as never)

    const reset = state(12)
    reset.challenges.c1 = { ...open.challenges.c1, humanResets: 1 }
    await projectEventAtomically(event(12), { accepted: true, notes: [], fx: [{
      t: "vote-void", targetType: "CHALLENGE", targetId: "c1", fp: "fp-a",
    }] }, reset, fake.client as never)

    const second = { ...event(13, "VOTE_REVEAL", {
      targetType: "CHALLENGE", targetId: "c1", vote: "STRIKE", stakeMilli: "500", salt: "two",
    }), actor: "fp-a" }
    const reopened = state(13)
    reopened.challenges.c1 = { ...open.challenges.c1, humanResets: 1 }
    await projectEventAtomically(second, { accepted: true, notes: [] }, reopened, fake.client as never)
    expect(fake.revisionWrites).toEqual([expect.objectContaining({
      eventSeq: 13, targetType: "CHALLENGE", targetId: "c1",
      fromVote: "ADVANCE", fromStake: 1, fromReason: null,
      toVote: "STRIKE", toStake: 0.5, toReason: null, flipped: true,
    })])
    expect(fake.position()).toEqual({ seq: 13, eventHash: second.hash })
  })

  it("refuses to jump over a missing event", async () => {
    const fake = transactionalFake(8)
    await expect(projectEventAtomically(event(11), { accepted: true, notes: [] }, state(), fake.client as never))
      .rejects.toThrow("projection order violation: cursor is 8, event is 11")
    expect(fake.position().seq).toBe(8)
  })
})

describe("startup projection catch-up", () => {
  it("uses and closes the retained coin-effect compatibility before returning an assay", async () => {
    catchUpHarness.initCoinAssayForRecord.mockReset()
    catchUpHarness.prepareCoinEffectCompatibility.mockReset()
    catchUpHarness.proveGovernanceBedrockCommitment.mockReset()
    catchUpHarness.replayMixedRecord.mockReset()

    const genesis = event(0, "GENESIS")
    const fact = event(1)
    const assay = emptyAssay()
    const onGenesis = vi.fn()
    const effectsFor = vi.fn(() => [{
      t: "coin-credit" as const, fp: "fp", amountBase: 5n, reason: "TEST_COMPATIBILITY",
    }])
    const finish = vi.fn()
    catchUpHarness.initCoinAssayForRecord.mockReturnValue(assay)
    catchUpHarness.prepareCoinEffectCompatibility.mockResolvedValue({ onGenesis, effectsFor, finish })
    catchUpHarness.proveGovernanceBedrockCommitment.mockResolvedValue({})
    catchUpHarness.replayMixedRecord.mockImplementation(async (
      _events: readonly EventEnvelope[], options: MixedRecordReplayOptions,
    ) => {
      const initial = state(0)
      await options.onGenesis?.(initial)
      const folded = state(1)
      folded.actors.fp = { balanceBase: 5n } as CoreState["actors"][string]
      const outcome: Outcome = { accepted: true, notes: [] }
      await options.onFact?.({ event: fact, outcome, state: folded })
      return { state: folded } as MixedRecordReplay
    })
    const prisma = catchUpClient(fact.seq, fact.hash)

    const result = await catchUpProjection([genesis, fact], "/unused", prisma as never)

    expect(catchUpHarness.prepareCoinEffectCompatibility).toHaveBeenCalledWith([genesis, fact])
    expect(catchUpHarness.proveGovernanceBedrockCommitment).toHaveBeenCalledWith(
      [genesis, fact], undefined, assay.bedrockManifestHash,
    )
    expect(onGenesis).toHaveBeenCalledOnce()
    expect(effectsFor).toHaveBeenCalledWith(fact, { accepted: true, notes: [] }, expect.objectContaining({ seq: 1 }))
    expect(finish).toHaveBeenCalledOnce()
    expect(result.coinAssay?.stacks.fp).toEqual([expect.objectContaining({
      id: "event:1:0", remainingBase: 5n,
    })])
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it("fails before replay or projection when a known compatibility epoch is only partial", async () => {
    catchUpHarness.initCoinAssayForRecord.mockReset()
    catchUpHarness.prepareCoinEffectCompatibility.mockReset()
    catchUpHarness.proveGovernanceBedrockCommitment.mockReset()
    catchUpHarness.replayMixedRecord.mockReset()

    const genesis = event(0, "GENESIS")
    const partial = event(1)
    catchUpHarness.initCoinAssayForRecord.mockReturnValue(emptyAssay())
    catchUpHarness.prepareCoinEffectCompatibility.mockRejectedValue(
      new Error("closed coin-effect compatibility is incomplete"),
    )
    const prisma = catchUpClient(genesis.seq, genesis.hash)

    await expect(catchUpProjection([genesis, partial], "/unused", prisma as never))
      .rejects.toThrow("closed coin-effect compatibility is incomplete")
    expect(catchUpHarness.replayMixedRecord).not.toHaveBeenCalled()
    expect(catchUpHarness.proveGovernanceBedrockCommitment).not.toHaveBeenCalled()
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it("proves the governance bedrock commitment before the write replay can begin", async () => {
    catchUpHarness.initCoinAssayForRecord.mockReset()
    catchUpHarness.prepareCoinEffectCompatibility.mockReset()
    catchUpHarness.proveGovernanceBedrockCommitment.mockReset()
    catchUpHarness.replayMixedRecord.mockReset()

    const genesis = event(0, "GENESIS")
    const fact = event(1)
    const assay = emptyAssay()
    catchUpHarness.initCoinAssayForRecord.mockReturnValue(assay)
    catchUpHarness.prepareCoinEffectCompatibility.mockResolvedValue({
      onGenesis: vi.fn(), effectsFor: vi.fn(), finish: vi.fn(),
    })
    catchUpHarness.proveGovernanceBedrockCommitment.mockRejectedValue(
      new Error("bedrock manifest commitment was not made by the governance key at commit"),
    )
    const prisma = catchUpClient(genesis.seq, genesis.hash)

    await expect(catchUpProjection([genesis, fact], "/unused", prisma as never))
      .rejects.toThrow("bedrock manifest commitment was not made by the governance key at commit")
    expect(catchUpHarness.replayMixedRecord).not.toHaveBeenCalled()
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })
})
