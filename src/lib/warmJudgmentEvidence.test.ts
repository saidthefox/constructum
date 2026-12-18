import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const harness = vi.hoisted(() => ({
  load: vi.fn(),
  index: vi.fn(),
}))

vi.mock("./judgmentEvidence", () => ({ configuredVoteRevisionEvidence: harness.load }))
vi.mock("./publicJudgments", () => ({ indexSealedJudgmentEvidence: harness.index }))

import { warmJudgmentEvidence } from "./warmJudgmentEvidence"

const sealed = { evidenceDigest: "a".repeat(64) }

describe("judgment evidence warm-up", () => {
  beforeEach(() => {
    harness.load.mockReset().mockReturnValue(sealed)
    harness.index.mockReset().mockReturnValue(true)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it("loads through the readers' own loader and indexes exactly what it returned", async () => {
    const result = await warmJudgmentEvidence()
    expect(result.warmed).toBe(true)
    expect(harness.load).toHaveBeenCalledOnce()
    expect(harness.index).toHaveBeenCalledWith(sealed)
  })

  it("never fails boot when the evidence is refused", async () => {
    harness.load.mockImplementationOnce(() => { throw new Error("judgment evidence does not match the deployment-approved digest") })
    const refused = await warmJudgmentEvidence()
    expect(refused.warmed).toBe(false)
    expect(refused.reason).toContain("deployment-approved digest")

    harness.index.mockImplementationOnce(() => { throw new Error("expected-revision inventory disagrees") })
    const unindexed = await warmJudgmentEvidence()
    expect(unindexed.warmed).toBe(false)
    expect(unindexed.reason).toContain("expected-revision inventory disagrees")

    harness.index.mockReturnValueOnce(false)
    expect((await warmJudgmentEvidence()).warmed).toBe(false)
  })

  it("skips a runtime without evidence, and an explicit opt-out", async () => {
    harness.load.mockReturnValueOnce(null)
    const none = await warmJudgmentEvidence()
    expect(none.warmed).toBe(false)
    expect(none.reason).toContain("no judgment repair evidence configured")
    expect(harness.index).not.toHaveBeenCalled()

    vi.stubEnv("SYSTEMA_WARM_JUDGMENT_EVIDENCE", "0")
    const optedOut = await warmJudgmentEvidence()
    expect(optedOut.warmed).toBe(false)
    expect(optedOut.reason).toContain("SYSTEMA_WARM_JUDGMENT_EVIDENCE=0")
    expect(harness.load).toHaveBeenCalledOnce()
    expect(harness.index).not.toHaveBeenCalled()
  })
})
