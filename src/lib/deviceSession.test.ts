import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({ resolveHouse: vi.fn(), state: vi.fn(), fp: vi.fn() }))

vi.mock("./house", () => ({ resolveHouse: (...args: unknown[]) => h.resolveHouse(...args) }))
vi.mock("./recordRuntime", () => ({
  commandState: (...args: unknown[]) => h.state(...args),
  shadowActorFp: (...args: unknown[]) => h.fp(...args),
}))

import { admitDeviceReport } from "./deviceSession"
import { encodeDeviceReport, type DeviceReport } from "./deviceStamp"
import { mintSession } from "./worldSession"

/**
 * Who may send a device report. The report is a header, and on the LAN door any holder of an
 * agent key can write a header; what such a holder cannot write is a World session this
 * application minted for the agent's own House. The session here is real (minted and verified
 * with a test secret); only the record's fold is a stand-in.
 */

const report: DeviceReport = {
  runtime: "browser", listed: true, modelId: "systema-v6-qwen3-0.6b", family: "qwen3", version: "0.6B-systema-v6-q4f16_1",
  filesSha256: "7b723445cba859c81694ad6b13ae2cdae8a834cce43615b64a707d1fd4411955",
}
const HOUSE = "house-keeper"
const AGENT_FP = "fp-agent-001"
const fold = (houses: Record<string, { agentFps: string[] }>) => ({ houses: Object.fromEntries(
  Object.entries(houses).map(([id, house]) => [id, { id, label: id, keyFp: `key-${id}`, credentialHashes: [], ...house }]),
) })
const ask = (extra: Partial<Parameters<typeof admitDeviceReport>[0]> = {}) => admitDeviceReport({
  report: encodeDeviceReport(report), session: mintSession("0xperson", "wallet"), agentId: "a_001", rowHouseId: HOUSE, ...extra,
})

describe("admitting a device report", () => {
  const saved = { secret: process.env.WORLD_SESSION_SECRET, flip: process.env.FLIP_WRITES }

  beforeEach(() => {
    process.env.WORLD_SESSION_SECRET = "device-session-test-secret"
    process.env.FLIP_WRITES = "1"
    h.resolveHouse.mockReset().mockResolvedValue({ id: HOUSE, label: "house", fingerprint: "key-house" })
    h.state.mockReset().mockReturnValue(fold({ [HOUSE]: { agentFps: [AGENT_FP] }, other: { agentFps: ["fp-else"] } }))
    h.fp.mockReset().mockResolvedValue(AGENT_FP)
  })
  afterEach(() => {
    if (saved.secret === undefined) delete process.env.WORLD_SESSION_SECRET; else process.env.WORLD_SESSION_SECRET = saved.secret
    if (saved.flip === undefined) delete process.env.FLIP_WRITES; else process.env.FLIP_WRITES = saved.flip
  })

  it("admits the report when the signed-in person is of the agent's own House", async () => {
    expect(await ask()).toEqual({ device: report })
    expect(h.resolveHouse).toHaveBeenCalledWith("0xperson")
    expect(h.fp).toHaveBeenCalledWith({ type: "agent", id: "a_001" })
  })

  it("finds the agent's House in the record's fold, as the reducer does for a declaration, not in the row", async () => {
    // The row names another House; the fold's roster is what counts.
    expect(await ask({ rowHouseId: "row-says-otherwise" })).toEqual({ device: report })
    h.state.mockReturnValue(fold({ [HOUSE]: { agentFps: [] }, other: { agentFps: [AGENT_FP] } }))
    expect(await ask()).toMatchObject({ deviceRefusal: { status: 403, code: "DEVICE_SESSION_OTHER_HOUSE" } })
  })

  it("refuses a holder of the agent key who brings no session, a forged one, or an expired one", async () => {
    for (const session of [null, "", "not-a-token", mintSession("0xperson", "wallet") + "x"]) {
      expect(await ask({ session })).toMatchObject({ deviceRefusal: { status: 403, code: "DEVICE_SESSION_REQUIRED" } })
    }
    // Signed with another instance's secret.
    process.env.WORLD_SESSION_SECRET = "another-instance"
    const foreign = mintSession("0xperson", "wallet")
    process.env.WORLD_SESSION_SECRET = "device-session-test-secret"
    expect(await ask({ session: foreign })).toMatchObject({ deviceRefusal: { code: "DEVICE_SESSION_REQUIRED" } })
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date("2026-01-01T00:00:00Z"))
      const old = mintSession("0xperson", "wallet")
      vi.setSystemTime(new Date("2026-03-01T00:00:00Z"))
      expect(await ask({ session: old })).toMatchObject({ deviceRefusal: { code: "DEVICE_SESSION_REQUIRED" } })
    } finally { vi.useRealTimers() }
    expect(h.resolveHouse).not.toHaveBeenCalled()
  })

  it("refuses a signed-in person of another House, and one whose credential names no House", async () => {
    h.resolveHouse.mockResolvedValue({ id: "other", label: "other", fingerprint: "key-other" })
    expect(await ask()).toMatchObject({ deviceRefusal: { status: 403, code: "DEVICE_SESSION_OTHER_HOUSE" } })
    h.resolveHouse.mockResolvedValue(null)
    expect(await ask()).toMatchObject({ deviceRefusal: { status: 403, code: "DEVICE_SESSION_OTHER_HOUSE" } })
  })

  it("refuses an agent that belongs to no House, or has no key in the record", async () => {
    h.state.mockReturnValue(fold({ [HOUSE]: { agentFps: [] } }))
    expect(await ask()).toMatchObject({ deviceRefusal: { status: 403, code: "DEVICE_AGENT_UNHOUSED" } })
    h.state.mockReturnValue(fold({ [HOUSE]: { agentFps: [AGENT_FP] } }))
    h.fp.mockResolvedValue(null)
    expect(await ask()).toMatchObject({ deviceRefusal: { status: 403, code: "DEVICE_AGENT_UNHOUSED" } })
  })

  it("refuses a report it cannot read before it looks at anything else", async () => {
    expect(await ask({ report: "v1.e30" })).toMatchObject({ deviceRefusal: { status: 400, code: "DEVICE_REPORT_MALFORMED" } })
    expect(await ask({ report: "" })).toMatchObject({ deviceRefusal: { status: 400, code: "DEVICE_REPORT_MALFORMED" } })
    expect(h.state).not.toHaveBeenCalled()
  })

  it("fails closed when the record's fold is gone under the record door", async () => {
    h.state.mockReturnValue(null)
    expect(await ask()).toMatchObject({ deviceRefusal: { status: 503, code: "DEVICE_HOUSE_UNAVAILABLE" } })
    h.state.mockImplementation(() => { throw new Error("shadow writer lease is not held") })
    expect(await ask()).toMatchObject({ deviceRefusal: { status: 503, code: "DEVICE_HOUSE_UNAVAILABLE" } })
  })

  it("reads the agent row's House only where no fold exists at all", async () => {
    delete process.env.FLIP_WRITES
    h.state.mockReturnValue(null)
    expect(await ask()).toEqual({ device: report })
    expect(await ask({ rowHouseId: "other" })).toMatchObject({ deviceRefusal: { code: "DEVICE_SESSION_OTHER_HOUSE" } })
    expect(await ask({ rowHouseId: null })).toMatchObject({ deviceRefusal: { code: "DEVICE_AGENT_UNHOUSED" } })
    expect(h.fp).not.toHaveBeenCalled()
  })
})
