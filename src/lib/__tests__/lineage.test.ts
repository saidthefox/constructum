import { afterEach, describe, expect, it, vi } from "vitest"
import type { CoreState } from "@/core/types"

const harness = vi.hoisted(() => ({ fold: null as CoreState | null }))
vi.mock("../../command/door", () => ({ foldState: () => harness.fold }))

import { ensureLineagePilotOpen, lineageAgentSlotError, lineageDoorEnabled } from "../lineage"

afterEach(() => {
  delete process.env.LINEAGES_STAGING
  delete process.env.LINEAGES_DOOR
  harness.fold = null
})

describe("lineage pilot guard", () => {
  it("admits ceremonies only when instance and canonical gates are already open", async () => {
    process.env.LINEAGES_DOOR = "1"
    harness.fold = { dials: { LINEAGES_OPEN: true } } as unknown as CoreState
    await expect(ensureLineagePilotOpen("keeper", "request")).resolves.toMatchObject({ accepted: true })
  })

  it("does not turn an instance switch into an implicit governance change", async () => {
    process.env.LINEAGES_STAGING = "1"
    harness.fold = { dials: { LINEAGES_OPEN: false } } as unknown as CoreState
    await expect(ensureLineagePilotOpen("keeper", "request")).resolves.toMatchObject({
      accepted: false,
      reason: expect.stringContaining("reviewed DIAL_SET"),
    })
  })

  it("names the door LINEAGES_DOOR, honors the deprecated alias, and fails closed on conflict", () => {
    expect(lineageDoorEnabled({})).toBe(false)
    expect(lineageDoorEnabled({ LINEAGES_DOOR: "1" })).toBe(true)
    expect(lineageDoorEnabled({ LINEAGES_STAGING: "1" })).toBe(true)
    expect(lineageDoorEnabled({ LINEAGES_DOOR: "0", LINEAGES_STAGING: "1" })).toBe(false)
    expect(lineageDoorEnabled({ LINEAGES_DOOR: "1", LINEAGES_STAGING: "1" })).toBe(true)
  })

  it("refuses a second Lineage-only agent at the court's door without counting House-hand affiliations", () => {
    const state = {
      houses: { h: { agentFps: ["fable"] } },
      lineages: { claude: { agentFps: ["fable"] }, gpt: { agentFps: ["fable-free", "universal-gpt"].slice(1) } },
    } as unknown as CoreState
    expect(lineageAgentSlotError(state, "claude")).toBeNull()
    expect(lineageAgentSlotError(state, "gpt")).toContain("exactly one Lineage-only agent")
    expect(lineageAgentSlotError(state, "missing")).toContain("not in the canonical record")
    expect(lineageAgentSlotError(null, "claude")).toContain("unavailable")
  })
})
