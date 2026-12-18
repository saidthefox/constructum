import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { describe, expect, it } from "vitest"
import { CHAIN_TERMINUS_ACT_HASH, CHAIN_TERMINUS_ACT_ID } from "../../src/core/canonical"
import { KEYS, cand, makeWorld } from "../../src/core/__tests__/harness"
import { chainTerminusOf } from "../systema-verify"

const path = resolve(process.cwd(), "records/systema-chain-terminus-v1.json")

describe("the archived Chain terminus record", () => {
  it("names one exact chain, authority, scope, and immutable head", () => {
    const bytes = readFileSync(path, "utf8")
    const r = JSON.parse(bytes)
    expect(r).toMatchObject({
      schema: "systema.chain-archive-terminus.v1",
      subject: {
        service: "systema-chain", deployment: "production",
        genesisHeight: 0, genesisHash: "49d23c53fefefad2be3a09d066209fca5555e0ca76a1433711331ea2294fd62b",
      },
      terminus: {
        height: 24488, hash: "a871a3924196415a1a933e40b42ee98a7a086b1afce8b05c47e0df7a4c8c3852",
        effectiveAt: "2026-08-18T05:10:03.431Z",
      },
      closure: { scope: "All POST writes to this ledger are closed.", writeResponse: "HTTP 410 Gone" },
      authority: {
        amendmentId: "amendment-13", docHash: "3f1a489d276fcfaafae005f9f4607ec070644f1ca0fe2ff2a838a83063ae7d48",
        productionRatificationSeq: 638,
      },
    })
    expect(CHAIN_TERMINUS_ACT_ID).toBe("systema-chain-archive-terminus-v1")
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(CHAIN_TERMINUS_ACT_HASH)
  })

  it("reserves the named fact to governance and the exact inline bytes", () => {
    const record = readFileSync(path, "utf8")
    const w = makeWorld()
    const outsider = w.spawnAgent().agent
    expect(w.submit(cand("ATTESTATION", outsider, {
      actId: CHAIN_TERMINUS_ACT_ID, actHash: CHAIN_TERMINUS_ACT_HASH, record,
    })).reason).toContain("governance's voice alone")
    expect(w.submit(cand("ATTESTATION", KEYS.governance, {
      actId: CHAIN_TERMINUS_ACT_ID, actHash: "0".repeat(64), record,
    })).reason).toContain("exact v1 record")
    const accepted = w.must(cand("ATTESTATION", KEYS.governance, {
      actId: CHAIN_TERMINUS_ACT_ID, actHash: CHAIN_TERMINUS_ACT_HASH, record,
    }))
    expect(chainTerminusOf(w.sim.events)).toEqual({
      seq: accepted.event!.seq,
      height: 24488,
      hash: "a871a3924196415a1a933e40b42ee98a7a086b1afce8b05c47e0df7a4c8c3852",
      effectiveAt: "2026-08-18T05:10:03.431Z",
    })
  })
})
