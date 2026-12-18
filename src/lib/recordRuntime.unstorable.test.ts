import { afterEach, describe, expect, it } from "vitest"
import type { CommandEnvelopeV2 } from "../core/types"
import { protocolSubmit, submitExternalCommandV2 } from "./recordRuntime"

/**
 * 2026-12-14 security pass, finding A1. Both command doors refuse text the database cannot hold
 * before anything is signed, journaled or appended. No writer exists in this test: a command that
 * got past the refusal would fail for a different reason, which is what these assertions rule out.
 */
describe("the command doors refuse text the database cannot hold", () => {
  const before = process.env.SHADOW_LOG
  afterEach(() => { if (before === undefined) delete process.env.SHADOW_LOG; else process.env.SHADOW_LOG = before })

  it("the custodial door, for U+0000 and for a lone surrogate, at any depth", async () => {
    process.env.SHADOW_LOG = "1"
    for (const payload of [
      { targetType: "ENTRY", targetId: "e1", reasoning: "a\u0000b" },
      { targetType: "ENTRY", targetId: "e1", reasoning: "a\ud800b" },
      { actKind: "ENTRY", name: "thing", provenance: { reasoningTrace: ["fine", { note: "x\u0000" }] } },
    ]) {
      const result = await protocolSubmit("FLAG_FILED", "fp-agent", payload, "id-1")
      expect(result.accepted).toBe(false)
      expect(result.reason).toContain("the record's database cannot hold")
      expect(result.notes).toEqual([])
    }
  })

  it("the outside-signing door", async () => {
    const command = { protocol: 2, command: "Attest", v: 1, actor: "fp-attester", id: "id-1", payload: { note: "a\u0000b" }, sig: "s" } as unknown as CommandEnvelopeV2
    const result = await submitExternalCommandV2(command)
    expect(result).toMatchObject({ accepted: false, facts: [], events: [], replayed: false })
    expect(result.reason).toContain("payload.note")
  })
})
