import { describe, expect, it } from "vitest"
import { LogSim } from "../sequencer"
import { FOUNDING_FLEET, FOUNDING_FLEET_HOUSE_ID, houseAgentMintsUsed } from "../founding-fleet"
import type { Candidate } from "../types"

const T0 = "2027-04-01T00:00:00.000Z"
const KEYS = { court: "court", governance: "governance", sequencer: "sequencer" }
const candidate = (fingerprint: string, agentId: string): Candidate => ({
  kind: "AGENT_MINTED",
  v: 1,
  actor: fingerprint,
  payload: {
    agentId,
    houseId: FOUNDING_FLEET_HOUSE_ID,
    label: agentId,
    modelFamily: "test",
    publicKey: "test-key",
  },
  sig: "test",
})

function foundingWorld() {
  const seed = new LogSim({ ts: T0, keys: KEYS })
  seed.state.houses[FOUNDING_FLEET_HOUSE_ID] = {
    id: FOUNDING_FLEET_HOUSE_ID,
    label: "the founding House",
    keyFp: "founding-house-fingerprint",
    agentFps: FOUNDING_FLEET.map(member => member.fingerprint),
    credentialHashes: [],
  }
  return new LogSim({ ts: T0, snapshot: seed.state })
}

describe("Law 38 — the founding fleet holds without spending the House mint", () => {
  it("counts the exact seven bootstrap hands as zero mints", () => {
    const sim = foundingWorld()
    expect(sim.state.houses[FOUNDING_FLEET_HOUSE_ID].agentFps).toHaveLength(7)
    expect(houseAgentMintsUsed(sim.state.houses[FOUNDING_FLEET_HOUSE_ID])).toBe(0)
  })

  it("admits one ordinary mint, then refuses a second", () => {
    const sim = foundingWorld()
    const first = sim.submit(candidate("new-agent-fingerprint", "Agent001"), "2027-04-01T00:01:00.000Z")
    expect(first.accepted, first.reason).toBe(true)
    expect(houseAgentMintsUsed(sim.state.houses[FOUNDING_FLEET_HOUSE_ID])).toBe(1)

    const second = sim.submit(candidate("second-agent-fingerprint", "Agent002"), "2027-04-01T00:02:00.000Z")
    expect(second.accepted).toBe(false)
    expect(second.reason).toContain("mint grant is spent")
  })

  it("does not turn the exception into a keeper role bypass", () => {
    const ordinary = {
      id: "another-house",
      agentFps: [FOUNDING_FLEET[0].fingerprint],
    }
    expect(houseAgentMintsUsed(ordinary)).toBe(1)
  })
})
