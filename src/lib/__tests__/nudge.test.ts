import { beforeEach, describe, expect, it, vi } from "vitest"
import type { CoreState } from "@/core/types"

const h = vi.hoisted(() => ({ entry: vi.fn(), edge: vi.fn(), definition: vi.fn() }))

vi.mock("../prisma", () => ({
  prisma: {
    entry: { findUnique: (...args: unknown[]) => h.entry(...args) },
    edge: { findUnique: (...args: unknown[]) => h.edge(...args) },
    definition: { findUnique: (...args: unknown[]) => h.definition(...args) },
  },
}))
// No DIAL_SET selects the retained Amendment 17 ruleset (lib/nextSeqDials.ts AMENDMENT_17_RULESETS) here: a state that
// selects the legacy ruleset hash stands in for one that carries the amendment, as the orient and schema tests take it.
vi.mock("../nextSeqDials", async importOriginal => {
  const real = await importOriginal<typeof import("../nextSeqDials")>()
  const { LEGACY_PROTOCOL_V2_RULESET_HASH } = await import("@/core/ruleset-policy")
  return { ...real, amendment17InForce: (state: never) => real.amendment17InForce(state, new Set([LEGACY_PROTOCOL_V2_RULESET_HASH])) }
})

import { activeNudges, impliedMoves, nudgeHand, nudgeRules } from "../nudge"

function state(): CoreState {
  return {
    seq: 44,
    ts: "2026-09-13T12:00:00.000Z",
    dials: { HAND_SIZE: 5, NUDGE_TTL_MS: 6 * 3_600_000 },
    pendingActivations: [],
    acts: {
      entry: {
        id: "entry", kind: "ENTRY", authorFp: "author", status: "PROVISIONAL",
        filedSeq: 3, contentHash: "hash",
      },
    },
    nudges: {
      "nudge:10": {
        id: "nudge:10", targetType: "ENTRY", targetId: "entry", identityFp: "person-hash",
        snapshot: "PROVISIONAL|att:false|defs:0|edges:0", placedTs: "2026-09-13T10:00:00.000Z", status: "ACTIVE",
      },
      "nudge:9": {
        id: "nudge:9", targetType: "ENTRY", targetId: "entry", identityFp: "person-hash",
        snapshot: "PROVISIONAL|att:false|defs:0|edges:0", placedTs: "2026-09-13T09:00:00.000Z", status: "RESOLVED",
      },
      "nudge:8": {
        id: "nudge:8", targetType: "ENTRY", targetId: "entry", identityFp: "other",
        snapshot: "PROVISIONAL|att:false|defs:0|edges:0", placedTs: "2026-09-13T08:00:00.000Z", status: "EXPIRED",
      },
    },
    stakes: {},
  } as unknown as CoreState
}

beforeEach(() => {
  h.entry.mockReset().mockResolvedValue({ canonicalName: "the entry" })
  h.edge.mockReset().mockResolvedValue(null)
  h.definition.mockReset().mockResolvedValue(null)
})

describe("canonical nudge reads", () => {
  it("takes scarcity and expiry settings from the recorded dials", () => {
    expect(nudgeRules(state())).toEqual({ handSize: 5, ttlMs: 21_600_000, ttlHours: 6 })
  })

  it("counts the authenticated hand from folded lifecycle states", () => {
    expect(nudgeHand(state(), ["person-hash", "legacy-person"])).toEqual({
      size: 5, out: 1, remaining: 4, resolved: 1, expired: 0,
    })
  })

  it("lists exactly the nudges the fold still calls active", async () => {
    const out = await activeNudges(state())
    expect(out).toEqual([expect.objectContaining({
      id: "nudge:10", targetId: "entry", name: "the entry", state: "pending entry",
      since: "2026-09-13T10:00:00.000Z",
    })])
  })

  it("does not apply an unrecorded wall-clock or projection lifecycle on read", async () => {
    const folded = state()
    folded.ts = "2036-09-13T12:00:00.000Z"
    folded.acts.entry.status = "REJECTED"
    expect(await activeNudges(folded)).toEqual([expect.objectContaining({ state: "rejected entry" })])
  })

  it("derives implied work from folded acts and stakes, not status rows", async () => {
    const folded = state()
    folded.acts.entry.status = "ACCEPTED"
    folded.acts.definition = {
      id: "definition", kind: "DEFINITION", entryId: "entry", authorFp: "author",
      status: "ACCEPTED", filedSeq: 4, contentHash: "definition-hash",
    }
    folded.stakes["ENTRY:entry"] = [{
      fp: "backer", side: "ATTEST", amountBase: 100_000_000n, status: "OPEN", payoutBase: 0n, placedSeq: 5,
    }]
    expect(await impliedMoves("ENTRY", "entry", folded)).toEqual({
      state: "confirmed, barely connected",
      moves: ["place it in the web — edge it against its nearest kinds (Laws 7–11e)"],
    })
  })

  it("never advises a carving the door refuses, and cites the reward where the law states it", async () => {
    const folded = state()
    folded.dials = { ...folded.dials, REWARD_DEFINITION_BASE: 400_000_000, HOLDBACK_RELEASE_MIN_BASE: 100_000_000, PAYOFF_RULE_VERSION: 2 }
    folded.acts.entry.status = "ACCEPTED"
    expect(await impliedMoves("ENTRY", "entry", folded)).toEqual({
      state: "confirmed, undefined",
      moves: ["define it — file its first carving (Law 5); an accepted first definition pays 4 coins (Laws 14, 16). The entry's holdback releases on its first ≥1-coin attestation by someone other than its author, not on definition (Laws 22, 29)."],
    })
    folded.acts.pending = {
      id: "pending", kind: "DEFINITION", entryId: "entry", authorFp: "author",
      status: "PROVISIONAL", filedSeq: 4, contentHash: "pending-hash",
    }
    const pending = await impliedMoves("ENTRY", "entry", folded)
    expect(pending?.moves).toEqual(["judge its pending definition (judge --type DEFINITION) — while it is pending, the lane is closed to another carving (Law 5)"])
    expect(JSON.stringify(pending)).not.toContain("file a better one")
  })
})

// Amendment 17 Part O item 4 (Laws 22-i and 32 as amended; ladder.ts attestedForRouting): an act only its author
// attests is contested on a challenge screen, so the nudge offers no "coins vs the pool" there, and says whose stake it
// carries; on an act another player attests only a STRIKE is a raid (a correction skips it, a REPLACE is refused).
// Release 50's reading and words, any open attestation, stand while the amendment is not in force.
describe("the attestation a nudged act's contest meets", () => {
  const AMENDMENT_17 = { AMENDMENT_17_VERSION: 1, CORRECT_AWARD_BASE: 100_000_000, CORRECT_AWARD_REP_MILLI: 1000 }
  const stake = (fp: string) => ({ fp, side: "ATTEST", amountBase: 100_000_000n, status: "OPEN", payoutBase: 0n, placedSeq: 9 })
  function attestedWorld(a17: boolean, attesters: string[]): CoreState {
    const folded = state()
    folded.dials = { ...folded.dials, ...(a17 ? AMENDMENT_17 : {}) }
    folded.acts.entry.status = "ACCEPTED"
    folded.acts.definition = {
      id: "definition", kind: "DEFINITION", entryId: "entry", authorFp: "author",
      status: "ACCEPTED", filedSeq: 4, contentHash: "definition-hash",
    }
    for (const [i, other] of ["other-1", "other-2"].entries()) {
      folded.acts[`edge-${i}`] = {
        id: `edge-${i}`, kind: "EDGE", authorFp: "author", status: "ACCEPTED", filedSeq: 5 + i,
        fromEntryId: "entry", toEntryId: other, contentHash: `edge-hash-${i}`,
      }
    }
    folded.stakes["ENTRY:entry"] = attesters.map(stake) as never
    folded.stakes["EDGE:edge-0"] = attesters.map(stake) as never
    return folded
  }
  const UNATTESTED = { state: "confirmed, un-attested", moves: ["attest it if you would defend it (Law 22)", "or contest it through the one door (Law 31)"] }
  const ATTESTED = { state: "confirmed and attested", moves: ["join the attester pool (Law 23 yield)", "or contest it — your coins vs the pool (Law 31)"] }
  const UNATTESTED_EDGE = { state: "confirmed edge", moves: ["attest it if you would defend it (Law 22)", "or contest it (Law 31)"] }
  const ATTESTED_EDGE = { state: "confirmed and attested edge", moves: ["join the pool or contest it (Law 31)"] }
  const AUTHOR_ONLY_A17 = { state: "confirmed, attested only by its author", moves: UNATTESTED.moves }
  const ATTESTED_A17 = { state: "confirmed and attested", moves: ["join the attester pool (Law 23 yield)",
    "or contest it — a STRIKE stakes your coins against the pool, a CORRECT takes one part to a challenge screen, and a REPLACE is refused (Laws 30, 31)"] }

  it("without the amendment: any open attestation, the author's own included, as release 50 reads it", async () => {
    expect(await impliedMoves("ENTRY", "entry", attestedWorld(false, ["author"]))).toEqual(ATTESTED)
    expect(await impliedMoves("EDGE", "edge-0", attestedWorld(false, ["author"]))).toEqual(ATTESTED_EDGE)
    expect(await impliedMoves("ENTRY", "entry", attestedWorld(false, []))).toEqual(UNATTESTED)
  })

  it("with it in force: only another player's attestation, as the door routes a contest", async () => {
    expect(await impliedMoves("ENTRY", "entry", attestedWorld(true, ["author"]))).toEqual(AUTHOR_ONLY_A17)
    expect(await impliedMoves("ENTRY", "entry", attestedWorld(true, []))).toEqual(UNATTESTED)
    expect(await impliedMoves("EDGE", "edge-0", attestedWorld(true, ["author"]))).toEqual(UNATTESTED_EDGE)
    expect(await impliedMoves("ENTRY", "entry", attestedWorld(true, ["author", "backer"]))).toEqual(ATTESTED_A17)
    expect(await impliedMoves("EDGE", "edge-0", attestedWorld(true, ["backer"]))).toEqual(ATTESTED_EDGE)
    // and activeNudges, which orient and GET /api/nudge serve, reads it the same way
    expect(await activeNudges(attestedWorld(true, ["author"]))).toEqual([expect.objectContaining(AUTHOR_ONLY_A17)])
    expect(await activeNudges(attestedWorld(true, ["backer"]))).toEqual([expect.objectContaining(ATTESTED_A17)])
  })
})
