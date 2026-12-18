import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const harness = vi.hoisted(() => ({
  assertConfiguration: vi.fn(),
  readDials: vi.fn(),
  proveWriter: vi.fn(),
  warmJudgments: vi.fn(),
  warmEvidence: vi.fn(),
  startWatch: vi.fn(),
}))

vi.mock("./lib/runtimeConfig", () => ({
  assertReleaseRuntimeConfiguration: harness.assertConfiguration,
}))
vi.mock("./record/liveDials", () => ({ liveDials: harness.readDials }))
vi.mock("./lib/recordRuntime", () => ({ assertFlipWriterReady: harness.proveWriter, persistDerivedCheckpointsAtHead: vi.fn() }))
vi.mock("./lib/warmJudgmentReplay", () => ({ warmCanonicalJudgmentReplay: harness.warmJudgments }))
vi.mock("./lib/warmJudgmentEvidence", () => ({ warmJudgmentEvidence: harness.warmEvidence }))
vi.mock("./lib/eventLoopWatch", () => ({ startEventLoopWatch: harness.startWatch }))

import { register } from "./instrumentation"

describe("release instrumentation boundary", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs")
    harness.assertConfiguration.mockReset()
    harness.readDials.mockReset()
    harness.proveWriter.mockReset()
    harness.warmJudgments.mockReset().mockResolvedValue({ warmed: true, ms: 1, headSeq: 1 })
    harness.warmEvidence.mockReset().mockResolvedValue({ warmed: true, ms: 1 })
    harness.startWatch.mockReset()
    vi.spyOn(console, "log").mockImplementation(() => undefined)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it("completes configuration, dial, and writer proofs before boot succeeds", async () => {
    await expect(register()).resolves.toBeUndefined()
    expect(harness.assertConfiguration).toHaveBeenCalledOnce()
    expect(harness.readDials).toHaveBeenCalledOnce()
    expect(harness.proveWriter).toHaveBeenCalledOnce()
    // The judgment replay costs minutes on a grown record and blocks the single request thread;
    // boot is where that belongs, not the first public read of an act (2026-09-19).
    expect(harness.warmJudgments).toHaveBeenCalledOnce()
    // So is loading the sealed judgment evidence, which the first act read paid 2.0 s for (2026-10-14).
    expect(harness.warmEvidence).toHaveBeenCalledOnce()
  })

  it("starts the event-loop freeze log before any boot proof, so boot's own replays are covered", async () => {
    await expect(register()).resolves.toBeUndefined()
    expect(harness.startWatch).toHaveBeenCalledOnce()
    expect(harness.startWatch.mock.invocationCallOrder[0]).toBeLessThan(harness.assertConfiguration.mock.invocationCallOrder[0])
  })

  it("boots even when the freeze log cannot start", async () => {
    harness.startWatch.mockImplementationOnce(() => { throw new Error("no diagnostics channel") })
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined)
    await expect(register()).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalledWith("event-loop watch could not start", expect.any(Error))
    expect(harness.proveWriter).toHaveBeenCalledOnce()
  })

  it("serves even when the judgment warm-up cannot complete", async () => {
    harness.warmJudgments.mockResolvedValueOnce({ warmed: false, ms: 5, reason: "record unavailable" })
    await expect(register()).resolves.toBeUndefined()
    expect(harness.proveWriter).toHaveBeenCalledOnce()
  })

  it("serves even when the judgment evidence cannot be warmed", async () => {
    harness.warmEvidence.mockResolvedValueOnce({ warmed: false, ms: 5, reason: "judgment evidence is invalid JSON" })
    await expect(register()).resolves.toBeUndefined()
    expect(harness.proveWriter).toHaveBeenCalledOnce()
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining("judgment repair evidence not warmed"))
  })

  it("terminates instead of leaving Next listening after a boot proof fails", async () => {
    harness.assertConfiguration.mockImplementationOnce(() => { throw new Error("invalid release configuration") })
    vi.spyOn(console, "error").mockImplementation(() => undefined)
    const exit = vi.spyOn(process, "exit").mockImplementation(((code?: string | number | null) => {
      throw new Error(`forced exit ${code}`)
    }) as typeof process.exit)

    await expect(register()).rejects.toThrow("forced exit 1")
    expect(exit).toHaveBeenCalledWith(1)
    expect(harness.readDials).not.toHaveBeenCalled()
    expect(harness.proveWriter).not.toHaveBeenCalled()
    expect(harness.warmJudgments).not.toHaveBeenCalled()
    expect(harness.warmEvidence).not.toHaveBeenCalled()
  })
})
