import { describe, expect, it } from "vitest"
import { computeChallengeContentHash, computeContentHash } from "./contentHash"

describe("canonical challenge content hash", () => {
  it("keeps the legacy STRIKE shape while binding a REPLACE successor", () => {
    const common = {
      targetType: "ENTRY", targetId: "entry-1", challengeType: "EQUIVOCATION", reasoning: "two senses",
    }
    expect(computeChallengeContentHash({ ...common, mode: "STRIKE" })).toBe(computeContentHash(common))
    expect(computeChallengeContentHash({
      ...common, mode: "REPLACE", replacementSpec: { canonicalName: "clearer" },
    })).toBe(computeContentHash({
      ...common, mode: "REPLACE", replacementSpec: { canonicalName: "clearer" },
    }))
  })

  it("changes when a rebase changes the judged target or remedy", () => {
    const first = computeChallengeContentHash({
      targetType: "DEFINITION", targetId: "def-1", challengeType: "DEFINITION_FAILS_TO_CARVE",
      reasoning: "too broad", mode: "REPLACE", replacementSpec: { body: "first remedy" },
    })
    const rebased = computeChallengeContentHash({
      targetType: "DEFINITION", targetId: "def-2", challengeType: "DEFINITION_FAILS_TO_CARVE",
      reasoning: "still too broad", mode: "REPLACE", replacementSpec: { body: "second remedy" },
    })
    expect(rebased).not.toBe(first)
  })
})
