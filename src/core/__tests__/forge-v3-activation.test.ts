import { describe, expect, it } from "vitest"
import { FORGE_PROOF_V3 } from "../forge-receipts"
import { cand, KEYS, makeWorld } from "./harness"

describe("proof-gated forge activation", () => {
  it("is one-way and requires the recipient to be committed before a V3 burn", () => {
    const w = makeWorld({ FORGE_OPEN: true })
    const { agent, house } = w.spawnAgent()
    w.earn(agent, 8)

    // Historical V2 behavior remains replayable before the recorded activation.
    const historical = w.must(cand("SMELT", house, { entityFp: agent, coinsWhole: "2" })).event!
    w.must(cand("DIAL_SET", KEYS.governance, { key: FORGE_PROOF_V3, value: true }))
    expect(w.submit(cand("DIAL_SET", KEYS.governance, { key: FORGE_PROOF_V3, value: false })).reason)
      .toContain("one-way")
    expect(w.submit(cand("DIAL_SET", KEYS.governance, { key: FORGE_PROOF_V3, value: true })).reason)
      .toContain("already active")

    expect(w.submit(cand("SMELT", house, { entityFp: agent, coinsWhole: "2" })).reason)
      .toContain("claimTo")
    expect(w.submit(cand("SMELT", house, {
      entityFp: agent, coinsWhole: "2", claimTo: "0x0000000000000000000000000000000000000000",
    })).reason).toContain("nonzero")
    expect(w.submit(cand("SMELT", house, {
      entityFp: agent, coinsWhole: "2", claimTo: "0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    })).reason).toContain("lowercase")

    const accepted = w.must(cand("SMELT", house, {
      entityFp: agent, coinsWhole: "2", claimTo: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    })).event!
    expect(w.sim.state.ingots[`ingot:${accepted.seq}`].claimTo)
      .toBe("0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")
    for (const burnSeq of [historical.seq, accepted.seq]) {
      expect(w.submit(cand("COMPENSATION", KEYS.court, { burnSeq: String(burnSeq), reason: "undo" })).reason)
        .toContain("irrevocable")
    }
  })
})
