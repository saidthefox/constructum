import { describe, expect, it, vi } from "vitest"
import { ensureHourlyTick, type TickResult, type TickTimer } from "../tick-driver"

function harness(now = Date.parse("2026-08-30T05:42:00.000Z")) {
  let callback: (() => void) | undefined
  const unref = vi.fn()
  const timer = { unref } as unknown as TickTimer
  const schedule = vi.fn((next: () => void, delayMs: number) => {
    callback = next
    expect(delayMs).toBe(3_600_000)
    return timer
  })
  const submit = vi.fn<(actor: string, id: string) => Promise<TickResult>>(async () => ({ accepted: true }))
  const report = vi.fn()
  const installed = ensureHourlyTick(null, () => "sequencer", submit, {
    now: () => now,
    schedule,
    report,
  })
  return { callback: () => callback?.(), installed, report, schedule, submit, timer, unref }
}

describe("the constitutional tick driver", () => {
  it("installs once and submits the stable identity for the current hour", async () => {
    const h = harness()
    expect(h.installed).toBe(h.timer)
    expect(h.schedule).toHaveBeenCalledOnce()
    expect(h.unref).toHaveBeenCalledOnce()

    h.callback()
    await Promise.resolve()
    expect(h.submit).toHaveBeenCalledWith("sequencer", "system.tick:496685")
    expect(h.report).not.toHaveBeenCalled()

    expect(ensureHourlyTick(h.timer, () => "other", h.submit)).toBe(h.timer)
    expect(h.schedule).toHaveBeenCalledOnce()
  })

  it("resolves the actor when the timer fires and reports a refusal", async () => {
    const state: { sequencer?: string } = {}
    const h = harness()
    h.submit.mockResolvedValueOnce({ accepted: false, reason: "writer halted" })

    const reports = vi.fn()
    let callback: (() => void) | undefined
    ensureHourlyTick(null, () => state.sequencer, h.submit, {
      schedule: next => {
        callback = next
        return h.timer
      },
      report: reports,
    })

    callback?.()
    expect(reports).toHaveBeenCalledWith("shadow: TICK failed — command state unavailable")
    state.sequencer = "rotated-sequencer"
    callback?.()
    await Promise.resolve()
    expect(h.submit).toHaveBeenLastCalledWith("rotated-sequencer", expect.stringMatching(/^system\.tick:\d+$/))
    expect(reports).toHaveBeenLastCalledWith("shadow: TICK rejected — writer halted")
  })
})
