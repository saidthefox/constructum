import { describe, expect, it } from "vitest"
import type { EventEnvelope } from "../../core/types"
import { namedRecordCut, parseNamedSequence, sameRecordHead } from "../replay-proof"

const event = (seq: number, hash = String(seq).padStart(64, "0")): EventEnvelope => ({
  seq,
  ts: "2026-09-13T00:00:00.000Z",
  kind: "TICK",
  v: 1,
  actor: "clock",
  payload: {},
  sig: "sig",
  prev: seq ? String(seq - 1).padStart(64, "0") : "0".repeat(64),
  entityPrev: null,
  hash,
})

describe("replay proof cut", () => {
  it("accepts only a canonical, safe, explicitly named sequence", () => {
    expect(parseNamedSequence("0")).toBe(0)
    expect(parseNamedSequence("42")).toBe(42)
    for (const bad of [undefined, "", "01", "-1", "1.0", "1e2", "9007199254740992"]) {
      expect(() => parseNamedSequence(bad)).toThrow()
    }
  })

  it("binds the cut to an event hash and refuses a short record", () => {
    expect(namedRecordCut([event(0), event(1)], 1)).toEqual({ seq: 1, hash: String(1).padStart(64, "0") })
    expect(() => namedRecordCut([event(0)], 1)).toThrow("absent")
  })

  it("detects an appended or replaced head", () => {
    const before = [event(0), event(1)]
    expect(sameRecordHead(before, [...before])).toBe(true)
    expect(sameRecordHead(before, [...before, event(2)])).toBe(false)
    expect(sameRecordHead(before, [event(0), event(1, "f".repeat(64))])).toBe(false)
    expect(sameRecordHead(before, [event(0), { ...event(1), payload: { changed: true } }])).toBe(false)
  })
})
