import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const harness = vi.hoisted(() => ({
  events: vi.fn(),
  genesisState: vi.fn(),
  replay: vi.fn(),
}))

vi.mock("./recordRuntime", () => ({
  commandEvents: harness.events,
  commandGenesisState: harness.genesisState,
}))
vi.mock("../projector/judgment-projection", () => ({
  replayCanonicalJudgments: harness.replay,
}))

import { warmCanonicalJudgmentReplay } from "./warmJudgmentReplay"

const record = [{ seq: 0, kind: "GENESIS" }, { seq: 12_813, kind: "VOTE_CAST" }]
const snapshot = { votes: {} }

describe("canonical judgment warm-up", () => {
  beforeEach(() => {
    harness.events.mockReset().mockReturnValue(record)
    harness.genesisState.mockReset().mockReturnValue(snapshot)
    harness.replay.mockReset().mockResolvedValue({})
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it("builds the projection from exactly the inputs a public read would use", async () => {
    const result = await warmCanonicalJudgmentReplay()
    expect(result.warmed).toBe(true)
    expect(result.headSeq).toBe(12_813)
    // Same record object and same snapshot object: the cache is keyed by their identity, so a copy
    // here would warm an entry no read could ever hit.
    expect(harness.replay).toHaveBeenCalledWith(record, snapshot)
  })

  it("never fails boot when the replay refuses", async () => {
    harness.replay.mockRejectedValueOnce(new Error("retained ruleset is unavailable"))
    const result = await warmCanonicalJudgmentReplay()
    expect(result.warmed).toBe(false)
    expect(result.reason).toContain("retained ruleset is unavailable")
  })

  it("skips a tier with no command door, and an explicit opt-out", async () => {
    harness.events.mockReturnValueOnce(null)
    expect((await warmCanonicalJudgmentReplay()).warmed).toBe(false)
    harness.genesisState.mockReturnValueOnce(null)
    expect((await warmCanonicalJudgmentReplay()).warmed).toBe(false)
    expect(harness.replay).not.toHaveBeenCalled()

    vi.stubEnv("SYSTEMA_WARM_JUDGMENT_REPLAY", "0")
    const optedOut = await warmCanonicalJudgmentReplay()
    expect(optedOut.warmed).toBe(false)
    expect(optedOut.reason).toContain("SYSTEMA_WARM_JUDGMENT_REPLAY=0")
    expect(harness.replay).not.toHaveBeenCalled()
  })
})
