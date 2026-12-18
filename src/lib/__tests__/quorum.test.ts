import { describe, expect, it } from "vitest"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { Actor, CoreState } from "@/core/types"

import { foldedQuorumBar, LINEAGE_BOUNDED_QUORUM_RULESETS, publicQuorum } from "../foldedQuorum"

const TS = "2026-09-13T12:00:00.000Z"

function actor(fp: string, lastVoteTs: string | null): Actor {
  return {
    fp,
    entityType: "agent",
    entityId: fp,
    label: fp,
    publicKey: fp,
    repMilli: 10_000n,
    balanceBase: 0n,
    openStakeMilli: 0n,
    lastVoteTs,
    filing: null,
  }
}

function state(options: {
  ts?: string
  floor?: number
  ceiling?: number
  windowMs?: number
  version?: number
  votes?: Array<string | null>
} = {}): CoreState {
  const votes = options.votes ?? []
  const actors = Object.fromEntries([
    ...votes.map((lastVoteTs, i) => [`judge-${i}`, actor(`judge-${i}`, lastVoteTs)] as const),
    ["filer-only", actor("filer-only", null)] as const,
  ])
  return {
    seq: 4321,
    ts: options.ts ?? TS,
    dials: {
      QUORUM_RULE_VERSION: options.version ?? 1,
      QUORUM_FLOOR: options.floor ?? 3,
      QUORUM_CEILING: options.ceiling ?? 9,
      JUDGE_WINDOW_MS: options.windowMs ?? 30 * 86_400_000,
    },
    actors,
  } as unknown as CoreState
}

describe("the public Law 18 bar", () => {
  it("uses recorded dials and folded last-vote timestamps, not PostgreSQL constants", () => {
    const fresh = "2026-09-13T11:30:00.000Z"
    const expired = "2026-09-13T09:59:59.999Z"
    const bar = foldedQuorumBar(state({
      floor: 5,
      ceiling: 6,
      windowMs: 2 * 3_600_000,
      votes: [...Array(12).fill(fresh), expired, null],
    }))

    expect(bar).toMatchObject({
      source: "canonical-fold",
      ruleVersion: 1,
      seq: 4321,
      asOf: TS,
      active: 12,
      minJudges: 6,
      minWeight: 6,
      floor: 5,
      ceiling: 6,
      windowMs: 7_200_000,
    })
  })

  it("describes the named record cut, so replay does not depend on the verifier's wall clock", () => {
    const historical = state({
      ts: "2020-01-02T00:00:00.000Z",
      windowMs: 86_400_000,
      votes: ["2020-01-01T00:00:00.000Z", "2019-12-31T23:59:59.999Z"],
    })

    expect(foldedQuorumBar(historical).active).toBe(1)
  })

  it("publishes the actual recorded policy instead of a hardcoded 30-day/floor-3 claim", () => {
    const summary = publicQuorum(foldedQuorumBar(state({ floor: 4, ceiling: 7, windowMs: 123_456 })))

    expect(summary).toMatchObject({
      source: "canonical-fold",
      recordSeq: 4321,
      active: 0,
      judgesNeeded: 4,
      judgingWindowMs: 123_456,
      floor: 4,
      ceiling: 7,
    })
    expect(summary.rule).toContain("starts at 4")
    expect(summary.rule).toContain("caps at 7")
    expect(summary).not.toHaveProperty("activeFingerprints30d")
  })

  it("counts Lineage-only judges exactly as the deciding ruleset does, before and after selection", () => {
    const fresh = "2026-09-13T11:30:00.000Z"
    const base = state({ floor: 2, ceiling: 9, votes: [fresh, fresh, fresh] })
    const withLineage = {
      ...base,
      actors: { ...base.actors, "universal-gpt": actor("universal-gpt", fresh) },
      houses: { h1: { agentFps: ["judge-0", "judge-1", "judge-2"] } },
      lineages: { gpt: { agentFps: ["universal-gpt"] } },
    } as unknown as CoreState

    const legacy = foldedQuorumBar(withLineage)
    expect(legacy).toMatchObject({ active: 4, minJudges: 3, lineageOnlyExcluded: false })

    const selected = foldedQuorumBar({
      ...withLineage,
      dials: { ...withLineage.dials, PROTOCOL_V2_ACTIVE_RULESET: LINEAGE_BOUNDED_QUORUM_RULESETS[0] },
    } as unknown as CoreState)
    expect(selected).toMatchObject({ active: 3, minJudges: 2, lineageOnlyExcluded: true })
    expect(publicQuorum(selected).rule).toContain("Lineage-only agents neither enter that population")
    expect(publicQuorum(legacy).rule).not.toContain("Lineage-only")
  })

  it("fails closed when the canonical state or its implemented rule is unavailable", () => {
    expect(() => foldedQuorumBar(null)).toThrow("canonical fold state is unavailable")
    expect(() => foldedQuorumBar(state({ version: 2 }))).toThrow("only implements v1")
  })

  it("keeps both public judgment surfaces wired to the shared folded summary", () => {
    for (const route of ["orient", "pending"]) {
      const source = readFileSync(join(process.cwd(), "src/app/api", route, "route.ts"), "utf8")
      expect(source).toContain("foldedQuorumBar(folded)")
      expect(source).toContain("publicQuorum(bar)")
      expect(source).not.toContain('from "@/lib/ruling"')
    }
    const orient = readFileSync(join(process.cwd(), "src/app/api/orient/route.ts"), "utf8")
    expect(orient).not.toContain("activeFingerprints30d")
    expect(orient).not.toContain("floor of 3")
  })
})
