import { describe, expect, it } from "vitest"
import { auditReconstructionBaselineDatabase } from "../reconstruction-database"

const model = (count = 0) => ({ count: async () => count })

function database(overrides: Record<string, number> = {}) {
  const named = (name: string) => model(overrides[name] ?? 0)
  return {
    user: named("User"), agent: named("Agent"), chainKey: named("ChainKey"),
    entry: named("Entry"), definition: named("Definition"), edge: named("Edge"),
    challenge: named("Challenge"), label: named("Label"), galleryVote: named("GalleryVote"),
    nudge: named("Nudge"), coherenceFlag: named("CoherenceFlag"),
    judgeVoteRevision: {
      count: async (args?: { where?: { eventSeq?: unknown } }) =>
        args?.where?.eventSeq ? (overrides["JudgeVoteRevision.eventSeq"] ?? 0) : (overrides.JudgeVoteRevision ?? 0),
    },
    contribution: named("Contribution"), judgeVote: named("JudgeVote"), stake: named("Stake"),
    holdback: named("Holdback"), raid: named("Raid"), house: named("House"),
    houseCredential: named("HouseCredential"), lineage: named("Lineage"), ingot: named("Ingot"),
    projectionCursor: named("ProjectionCursor"),
  }
}

describe("reconstruction target contamination audit", () => {
  const genesis = "2026-08-16T17:13:50.190Z"

  it("accepts only a target with no event-era projection or cursor rows", async () => {
    await expect(auditReconstructionBaselineDatabase(database() as never, genesis)).resolves.toEqual({
      clean: true,
      code: "BASELINE_DB_READY",
      genesisTs: genesis,
      contamination: {},
    })
  })

  it("rejects final-projection identity, ingot, revision, and cursor evidence", async () => {
    const audit = await auditReconstructionBaselineDatabase(database({
      Agent: 1,
      HouseCredential: 2,
      Ingot: 1,
      "JudgeVoteRevision.eventSeq": 3,
      ProjectionCursor: 1,
    }) as never, genesis)
    expect(audit).toMatchObject({
      clean: false,
      code: "BASELINE_DB_CONTAMINATED",
      contamination: {
        Agent: 1,
        HouseCredential: 2,
        Ingot: 1,
        "JudgeVoteRevision.eventSeq": 3,
        ProjectionCursor: 1,
      },
    })
  })

  it("refuses an ambiguous timestamp rather than changing the cut", async () => {
    await expect(auditReconstructionBaselineDatabase(database() as never, "2026-08-16 17:13:50Z"))
      .rejects.toThrow("not canonical")
  })
})
