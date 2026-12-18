import { describe, expect, it } from "vitest"
import { cand, COIN, KEYS, makeWorld } from "./harness"
import { ingotStatus } from "../forge-receipts"

const INGOT = `0x${"1".repeat(40)}`
const MOLT = `0x${"2".repeat(40)}`
const H = (digit: string) => `0x${digit.repeat(64)}`

function castWorld(proofV3 = false) {
  const to = `0x${"3".repeat(40)}`
  const w = makeWorld({
    FORGE_OPEN: true,
    FORGE_PROOF_V3: proofV3,
    FORGE_RECEIPTS_OPEN: true,
    FORGE_CHAIN_ID: 4801,
    FORGE_INGOT_CONTRACT: INGOT,
    FORGE_MOLT_CONTRACT: MOLT,
  })
  const { agent, house } = w.spawnAgent()
  w.earn(agent, 4)
  const smelt = w.must(cand("SMELT", house, {
    entityFp: agent, coinsWhole: "2", ...(proofV3 ? { claimTo: to } : {}),
  })).event!
  const ingotId = `ingot:${smelt.seq}`
  const forge = {
    ingotId, chainId: "4801", contract: INGOT,
    txHash: H("a"), blockNumber: "100", blockHash: H("b"), logIndex: "2",
    tokenId: proofV3 ? String(smelt.seq) : "11", to, sourceEventSeq: String(smelt.seq),
    sourceEventHash: `0x${smelt.hash}`, manifestHash: H("c"), rulesetHash: H("d"),
    consumedBase: String(2n * COIN), yieldBase: String(COIN), drossBase: String(COIN),
    pinSeq: String(smelt.seq), pinDigest: H("e"), sourceId: H("f"),
  }
  return { w, ingotId, forge }
}

describe("external forge receipts", () => {
  it("admits a court-signed finalized forge fact and binds it to the source cast", () => {
    const { w, ingotId, forge } = castWorld()
    w.must(cand("INGOT_FORGED", KEYS.court, forge))
    const ingot = w.sim.state.ingots[ingotId]
    expect(ingotStatus(ingot)).toBe("FORGED")
    expect(ingot.forge).toMatchObject({ tokenId: "11", sourceId: H("f"), yieldBase: String(COIN) })
    expect(ingot.forge).not.toHaveProperty("ingotId")
  })

  it("fails closed on authority, realm, amount, duplicate token, and unknown fields", () => {
    const one = castWorld()
    expect(one.w.submit(cand("INGOT_FORGED", one.w.spawnAgent().agent, one.forge)).reason).toContain("court receipt key")
    expect(one.w.submit(cand("INGOT_FORGED", KEYS.court, { ...one.forge, contract: MOLT })).reason).toContain("different configured")
    expect(one.w.submit(cand("INGOT_FORGED", KEYS.court, { ...one.forge, yieldBase: "2" })).reason).toContain("do not conserve")
    expect(one.w.submit(cand("INGOT_FORGED", KEYS.court, { ...one.forge, metadata: "ignore me" })).reason).toContain("unknown fields")
    one.w.must(cand("INGOT_FORGED", KEYS.court, one.forge))
    expect(one.w.submit(cand("INGOT_FORGED", KEYS.court, one.forge)).reason).toContain("already FORGED")
  })

  it("requires the recorded activation dial", () => {
    const { w, forge } = castWorld()
    w.sim.state.dials.FORGE_RECEIPTS_OPEN = false
    expect(w.submit(cand("INGOT_FORGED", KEYS.court, forge)).reason).toContain("not open")
  })

  it("binds a V3 token and recipient to the source SMELT", () => {
    const { w, forge } = castWorld(true)
    expect(w.submit(cand("INGOT_FORGED", KEYS.court, { ...forge, tokenId: "99" })).reason)
      .toContain("source SMELT sequence")
    expect(w.submit(cand("INGOT_FORGED", KEYS.court, {
      ...forge, to: `0x${"4".repeat(40)}`,
    })).reason).toContain("recipient disagrees")
    expect(w.submit(cand("INGOT_FORGED", KEYS.court, forge)).accepted).toBe(true)
  })

  it("admits an atomic melt/pour fact only after forge and at the exact MOLT scale", () => {
    const { w, ingotId, forge } = castWorld()
    w.must(cand("INGOT_FORGED", KEYS.court, forge))
    const melt = {
      ingotId, chainId: "4801", contract: INGOT, moltContract: MOLT,
      txHash: H("8"), blockNumber: "101", blockHash: H("9"), ingotLogIndex: "3", moltLogIndex: "4",
      tokenId: "11", by: forge.to, sourceId: forge.sourceId, yieldBase: forge.yieldBase,
      manifestHash: forge.manifestHash, moltAmount: String(COIN * 10_000_000_000n),
    }
    expect(w.submit(cand("INGOT_MELTED", KEYS.court, { ...melt, moltAmount: "1" })).reason).toContain("exactly scale")
    w.must(cand("INGOT_MELTED", KEYS.court, melt))
    expect(ingotStatus(w.sim.state.ingots[ingotId])).toBe("MELTED")
    expect(w.sim.state.ingots[ingotId].melt).toMatchObject({ tokenId: "11", moltContract: MOLT })
    expect(w.submit(cand("INGOT_MELTED", KEYS.court, melt)).reason).toContain("not FORGED")
  })
})
