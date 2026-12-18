import { describe, it, expect } from "vitest"
import { KEYS, cand, makeWorld } from "./harness"
import { activatePending } from "../reducer"
import {
  LEGACY_PROTOCOL_V2_RULESET_HASH,
  PROTOCOL_V2_ACTIVE_RULESET,
  protocolV2RulesetSelection,
} from "../ruleset-policy"

/** The amendment machinery (D1 spec 3), key rotation, law anchoring, and the A8 mirror. */

describe("AMENDMENT_RATIFIED — rules change at their activation seq, never before", () => {
  it("a ratified dial waits for its seq, then binds", () => {
    const w = makeWorld()
    const { agent: a } = w.spawnAgent()
    const at = w.sim.state.seq + 6
    w.must(cand("AMENDMENT_RATIFIED", KEYS.governance, {
      id: "amendment-test", docHash: "dh", activationSeq: at, dials: { HOUSE_AGENT_SLOTS: 2 },
    }))
    // before activation the old rule holds: the hand is still one
    const second = w.submit(cand("AGENT_MINTED", "fp-a99", { agentId: "a99", houseId: "h1", label: "second", modelFamily: "t", publicKey: "pk" }))
    expect(second.reason).toContain("mint grant is spent")
    // burn seqs until the activation arrives
    while (w.sim.state.seq + 1 < at) w.sim.tick(w.clock())
    const after = w.must(cand("AGENT_MINTED", "fp-a99", { agentId: "a99", houseId: "h1", label: "second", modelFamily: "t", publicKey: "pk" }))
    expect(after.accepted).toBe(true) // Law 38's dial turned — by amendment, at its seq
    expect(w.sim.state.amendments["amendment-test"].activationSeq).toBe(at)
    void a
  })

  it("only governance ratifies; the past cannot be legislated; ids ratify once", () => {
    const w = makeWorld()
    expect(w.submit(cand("AMENDMENT_RATIFIED", KEYS.court, { id: "x", docHash: "d", activationSeq: 99 })).reason)
      .toContain("governance's voice alone")
    expect(w.submit(cand("AMENDMENT_RATIFIED", KEYS.governance, { id: "x", docHash: "d", activationSeq: 1 })).reason)
      .toContain("must lie in the future")
    w.must(cand("AMENDMENT_RATIFIED", KEYS.governance, { id: "x", docHash: "d", activationSeq: 50 }))
    expect(w.submit(cand("AMENDMENT_RATIFIED", KEYS.governance, { id: "x", docHash: "d2", activationSeq: 60 })).reason)
      .toContain("already ratified")
  })

  it.each([1.5, Number.MAX_SAFE_INTEGER + 1, Number.NaN, Number.POSITIVE_INFINITY])(
    "requires a safe integer activation sequence (%s)",
    activationSeq => {
      const w = makeWorld()
      expect(w.submit(cand("AMENDMENT_RATIFIED", KEYS.governance, {
        id: "unsafe-activation", docHash: "d", activationSeq,
      })).reason).toContain("safe integer activationSeq")
      expect(w.sim.state.pendingActivations).toEqual([])
    },
  )

  it("an unimplemented quorum rule version halts folding rather than guessing", () => {
    const w = makeWorld()
    const { agent: author } = w.spawnAgent()
    const j = w.spawnAgent().agent
    w.accept(j)
    const at = w.sim.state.seq + 2
    w.must(cand("AMENDMENT_RATIFIED", KEYS.governance, { id: "quorum-v2", docHash: "d", activationSeq: at, dials: { QUORUM_RULE_VERSION: 2 } }))
    w.sim.tick(w.clock()) // activation lands
    const target = w.fileEntry(author)
    expect(() => w.vote(j, "ENTRY", target, "ADVANCE")).toThrowError(/quorum rule v2.*not implemented/)
  })

  it.each([1, 1.5, Number.MAX_SAFE_INTEGER + 1, Number.NaN, Number.POSITIVE_INFINITY, "2", true])(
    "refuses an unsafe SMELT_MIN_WHOLE amendment (%s)",
    value => {
      const w = makeWorld()
      const result = w.submit(cand("AMENDMENT_RATIFIED", KEYS.governance, {
        id: "unsafe-forge-floor", docHash: "d", activationSeq: 50,
        dials: { SMELT_MIN_WHOLE: value },
      }))
      expect(result.reason).toContain("SMELT_MIN_WHOLE must be a safe integer >= 2")
      expect(w.sim.state.amendments["unsafe-forge-floor"]).toBeUndefined()
      expect(w.sim.state.pendingActivations).toEqual([])
    },
  )

  it("accepts an integer Forge floor through amendment and activates it exactly at its sequence", () => {
    const w = makeWorld()
    const at = w.sim.state.seq + 2
    w.must(cand("AMENDMENT_RATIFIED", KEYS.governance, {
      id: "raise-forge-floor", docHash: "d", activationSeq: at,
      dials: { SMELT_MIN_WHOLE: 7 },
    }))
    expect(w.sim.state.dials.SMELT_MIN_WHOLE).toBe(2)
    w.sim.tick(w.clock())
    expect(w.sim.state.dials.SMELT_MIN_WHOLE).toBe(7)
  })

  it("halts a malformed retained activation without shifting or partially applying it", () => {
    const w = makeWorld()
    w.sim.state.pendingActivations.push({
      seq: w.sim.state.seq + 1,
      id: "malformed-retained-forge-floor",
      dials: { FORGE_OPEN: true, SMELT_MIN_WHOLE: 1 },
    })
    expect(() => activatePending(w.sim.state, w.sim.state.seq + 1)).toThrowError(
      "dial SMELT_MIN_WHOLE must be a safe integer >= 2",
    )
    expect(w.sim.state.pendingActivations).toHaveLength(1)
    expect(w.sim.state.dials.FORGE_OPEN).toBe(false)
    expect(w.sim.state.dials.SMELT_MIN_WHOLE).toBe(2)
  })
})

describe("SMELT_MIN_WHOLE — every constitutional entry preserves positive V3 yield", () => {
  it.each([1, 1.5, Number.MAX_SAFE_INTEGER + 1, Number.NaN, Number.POSITIVE_INFINITY, "2", true])(
    "refuses an unsafe GENESIS override (%s)",
    value => {
      expect(() => makeWorld({ SMELT_MIN_WHOLE: value as number })).toThrowError(
        "dial SMELT_MIN_WHOLE must be a safe integer >= 2",
      )
    },
  )

  it.each([1, 1.5, Number.MAX_SAFE_INTEGER + 1, Number.NaN, Number.POSITIVE_INFINITY, "2", true])(
    "refuses an unsafe DIAL_SET value (%s)",
    value => {
      const w = makeWorld()
      const result = w.submit(cand("DIAL_SET", KEYS.court, { key: "SMELT_MIN_WHOLE", value }))
      expect(result.reason).toContain("SMELT_MIN_WHOLE must be a safe integer >= 2")
      expect(w.sim.state.dials.SMELT_MIN_WHOLE).toBe(2)
    },
  )

  it("accepts the lower safe boundary through DIAL_SET", () => {
    const w = makeWorld({ SMELT_MIN_WHOLE: 9 })
    w.must(cand("DIAL_SET", KEYS.court, { key: "SMELT_MIN_WHOLE", value: 2 }))
    expect(w.sim.state.dials.SMELT_MIN_WHOLE).toBe(2)
  })
})

describe("dial schemas — constitutional arithmetic is safe before it enters state", () => {
  it.each([
    ["FORGE_OPEN", 1, "must be boolean"],
    ["HAND_SIZE", 0, "safe integer >= 1"],
    ["INCOHERENCE_FLAGGER_SHARE_PCT", 101, "must be <= 100"],
    ["SOFT_FORFEIT_PERMILLE", 1001, "must be <= 1000"],
    ["UNRECOGNIZED_EXTENSION", 1.5, "must be a safe integer"],
    ["UNRECOGNIZED_EXTENSION", { mutable: true }, "deterministic scalar"],
    ["__proto__", 1, "uppercase ASCII"],
  ])("refuses malformed DIAL_SET %s=%j", (key, value, message) => {
    const w = makeWorld()
    const before = w.sim.state.dials[key as string]
    expect(w.submit(cand("DIAL_SET", KEYS.court, { key, value })).reason).toContain(message)
    expect(w.sim.state.dials[key as string]).toBe(before)
  })

  it("validates cross-dial bounds against the resulting policy", () => {
    const w = makeWorld()
    expect(w.submit(cand("DIAL_SET", KEYS.court, { key: "QUORUM_FLOOR", value: 10 })).reason)
      .toContain("QUORUM_FLOOR must be <= QUORUM_CEILING")
    expect(w.submit(cand("AMENDMENT_RATIFIED", KEYS.governance, {
      id: "inverted-quorum", docHash: "d", activationSeq: 50,
      dials: { QUORUM_FLOOR: 10 },
    })).reason).toContain("QUORUM_FLOOR must be <= QUORUM_CEILING")
  })

  it("rejects malformed genesis dials and fails a retained activation before partial mutation", () => {
    expect(() => makeWorld({ HAND_SIZE: 0 })).toThrowError("dial HAND_SIZE must be a safe integer >= 1")
    const w = makeWorld()
    w.sim.state.pendingActivations.push({
      seq: w.sim.state.seq + 1,
      id: "malformed-retained-policy",
      dials: { FORGE_OPEN: true, HAND_SIZE: Number.MAX_SAFE_INTEGER + 1 },
    })
    expect(() => activatePending(w.sim.state, w.sim.state.seq + 1)).toThrowError("dial HAND_SIZE must be a safe integer >= 1")
    expect(w.sim.state.pendingActivations).toHaveLength(1)
    expect(w.sim.state.dials.FORGE_OPEN).toBe(false)
  })

  it("fails loudly on an unsafe retained activation sequence instead of leaving it inert forever", () => {
    const w = makeWorld()
    w.sim.state.pendingActivations.push({
      seq: Number.NaN,
      id: "non-sequence",
      dials: { FORGE_OPEN: true },
    })
    expect(() => activatePending(w.sim.state, w.sim.state.seq + 1)).toThrowError(
      "activation seq must be a safe integer",
    )
    expect(w.sim.state.pendingActivations).toHaveLength(1)
    expect(w.sim.state.dials.FORGE_OPEN).toBe(false)
  })
})

describe("PROTOCOL_V2_ACTIVE_RULESET — source authority is recorded prospectively", () => {
  const NEXT = "a".repeat(64)

  it("uses the immutable legacy fallback only while no policy fact exists", () => {
    const w = makeWorld()
    expect(protocolV2RulesetSelection(w.sim.state)).toEqual({
      rulesetHash: LEGACY_PROTOCOL_V2_RULESET_HASH,
      source: "legacy-fallback",
    })
    w.must(cand("DIAL_SET", KEYS.governance, { key: PROTOCOL_V2_ACTIVE_RULESET, value: NEXT }))
    expect(protocolV2RulesetSelection(w.sim.state)).toEqual({ rulesetHash: NEXT, source: "recorded-dial" })
  })

  it("refuses genesis, court, malformed, redundant, and amendment shortcuts", () => {
    expect(() => makeWorld({ [PROTOCOL_V2_ACTIVE_RULESET]: NEXT } as never)).toThrowError(
      `${PROTOCOL_V2_ACTIVE_RULESET} must be recorded by DIAL_SET, not GENESIS`,
    )

    const w = makeWorld()
    expect(w.submit(cand("DIAL_SET", KEYS.court, {
      key: PROTOCOL_V2_ACTIVE_RULESET, value: NEXT,
    })).reason).toContain("requires the governance key")
    for (const value of ["A".repeat(64), "a".repeat(63), 7, true]) {
      expect(w.submit(cand("DIAL_SET", KEYS.governance, {
        key: PROTOCOL_V2_ACTIVE_RULESET, value,
      })).reason).toContain("lowercase sha256 ruleset hash")
    }
    expect(w.submit(cand("DIAL_SET", KEYS.governance, {
      key: PROTOCOL_V2_ACTIVE_RULESET, value: LEGACY_PROTOCOL_V2_RULESET_HASH,
    })).reason).toContain("already selects")
    expect(w.submit(cand("AMENDMENT_RATIFIED", KEYS.governance, {
      id: "scheduled-ruleset", docHash: "d", activationSeq: 50,
      dials: { [PROTOCOL_V2_ACTIVE_RULESET]: NEXT },
    })).reason).toContain("only by its own DIAL_SET")
  })

  it("halts a retained scheduled shortcut before mutating any dial", () => {
    const w = makeWorld()
    w.sim.state.pendingActivations.push({
      seq: w.sim.state.seq + 1,
      id: "malformed-retained-ruleset-policy",
      dials: { FORGE_OPEN: true, [PROTOCOL_V2_ACTIVE_RULESET]: NEXT },
    })
    expect(() => activatePending(w.sim.state, w.sim.state.seq + 1)).toThrowError("only by its own DIAL_SET")
    expect(w.sim.state.pendingActivations).toHaveLength(1)
    expect(w.sim.state.dials.FORGE_OPEN).toBe(false)
    expect(w.sim.state.dials[PROTOCOL_V2_ACTIVE_RULESET]).toBeUndefined()
  })
})

describe("KEY_EVENT and LAW_ANCHORED", () => {
  it("governance rotates a role key; the old court key loses the bench", () => {
    const w = makeWorld()
    const { agent: author } = w.spawnAgent()
    const target = w.fileEntry(author)
    w.must(cand("KEY_EVENT", KEYS.governance, { role: "court", fingerprint: "fp-new-court" }))
    expect(w.submit(cand("COURT_RULING", KEYS.court, { targetId: target, ruling: "ACCEPTED" })).reason)
      .toContain("requires the court key")
    expect(w.must(cand("COURT_RULING", "fp-new-court", { targetId: target, ruling: "ACCEPTED" })).accepted).toBe(true)
  })

  it("laws anchor per-law, append-only", () => {
    const w = makeWorld()
    w.must(cand("LAW_ANCHORED", KEYS.court, { lawId: "law-18", docHash: "h1" }))
    w.must(cand("LAW_ANCHORED", KEYS.court, { lawId: "law-18", docHash: "h2-rev2" }))
    expect(w.sim.state.laws["law-18"].map(x => x.docHash)).toEqual(["h1", "h2-rev2"])
  })
})

describe("COMPENSATION — a mirror reflects once (Amendment 8's heir)", () => {
  it("mirrors a recorded burn exactly, once, court-signed", () => {
    const w = makeWorld()
    const { agent: author } = w.spawnAgent()
    const challenger = w.spawnUser()
    w.earn(challenger, 4)
    const target = w.accept(author)
    const before = w.bal(challenger)
    const r = w.must(cand("CONTEST_FILED", challenger, { targetType: "ENTRY", targetId: target, mode: "STRIKE", reasoning: "r" }))
    const burnSeq = String(r.event!.seq)
    expect(w.bal(challenger)).toBe(before - 200_000_000n)
    // a venue reset: the court mirrors the burn
    expect(w.submit(cand("COMPENSATION", KEYS.governance, { burnSeq, reason: "venue reset" })).reason).toContain("court key")
    expect(w.submit(cand("COMPENSATION", KEYS.court, { burnSeq: "99999", reason: "r" })).reason).toContain("none recorded")
    w.must(cand("COMPENSATION", KEYS.court, { burnSeq, reason: "venue reset — the screen could not be judged" }))
    expect(w.bal(challenger)).toBe(before) // made whole, exactly
    expect(w.submit(cand("COMPENSATION", KEYS.court, { burnSeq, reason: "again" })).reason).toContain("reflects once")
  })
})
