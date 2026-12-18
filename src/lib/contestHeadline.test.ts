import { describe, expect, it } from "vitest"
import { contestHeadline } from "./contestHeadline"

describe("contestHeadline", () => {
  it("names a STRIKE's or a REPLACE's defect, and a correction by what it is, never by the column's placeholder", () => {
    expect(contestHeadline({ mode: "STRIKE", challengeType: "OUT_OF_SCOPE" })).toBe("OUT_OF_SCOPE")
    expect(contestHeadline({ mode: "REPLACE", challengeType: "PARAMETER_GAP" })).toBe("PARAMETER_GAP")
    expect(contestHeadline({ mode: "CORRECT", challengeType: "OUT_OF_SCOPE" })).toBe("CORRECTION")
    expect(contestHeadline({ mode: "CORRECT", challengeType: "OUT_OF_SCOPE", part: "referent" })).toBe("CORRECTION of referent")
  })
})
