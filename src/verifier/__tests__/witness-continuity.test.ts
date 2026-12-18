import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import type { AnyEventEnvelope } from "../../core/types"
import {
  recordThrough,
  assertExtendsWitnessedHead,
  assertRecordExtends,
  readWitnessedHead,
  recordWitnessedHead,
} from "../witness-continuity"

const hash = (label: string, seq: number) => (label + seq.toString(16)).padEnd(64, "0")
const record = (length: number, label = "a"): AnyEventEnvelope[] =>
  Array.from({ length }, (_, seq) => ({ seq, hash: seq === 0 ? hash("9", 0) : hash(label, seq) }) as AnyEventEnvelope)

describe("assertRecordExtends", () => {
  it("accepts a record holding the pinned head, in any hash spelling", () => {
    const events = record(10)
    expect(() => assertRecordExtends(events, 6, hash("a", 6), "the pin")).not.toThrow()
    expect(() => assertRecordExtends(events, 6, `0x${hash("a", 6).toUpperCase()}`, "the pin")).not.toThrow()
    expect(() => assertRecordExtends(events, 9, hash("a", 9), "the pin")).not.toThrow()
  })

  it("refuses a record rewritten at or below the pin", () => {
    const rewritten = [...record(4), ...record(10, "b").slice(4)]
    expect(() => assertRecordExtends(rewritten, 6, hash("a", 6), "the last on-chain checkpoint"))
      .toThrow(/does not extend the last on-chain checkpoint/)
  })

  it("refuses a record that stops before the pin", () => {
    expect(() => assertRecordExtends(record(5), 6, hash("a", 6), "the pin")).toThrow(/stops at seq 4, before 6/)
  })

  it("finds the pinned event when the record does not start at seq 0", () => {
    const events = record(10).slice(3)
    expect(() => assertRecordExtends(events, 6, hash("a", 6), "the pin")).not.toThrow()
  })
})

describe("the witness's own memory", () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "witness-continuity-")) })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it("starts with no memory and remembers the head it accepted", () => {
    expect(readWitnessedHead(dir)).toBeNull()
    expect(() => assertExtendsWitnessedHead(record(8), "prod", dir)).not.toThrow()
    recordWitnessedHead(dir, "prod", record(8))
    expect(readWitnessedHead(dir)).toEqual({
      schema: "systema.witnessed-head.v1",
      environment: "prod",
      recordGenesisHash: `0x${hash("9", 0)}`,
      seq: 7,
      hash: `0x${hash("a", 7)}`,
    })
  })

  it("accepts growth and refuses a rewrite or a rollback of what it accepted", () => {
    recordWitnessedHead(dir, "prod", record(8))
    expect(() => assertExtendsWitnessedHead(record(12), "prod", dir)).not.toThrow()
    expect(() => assertExtendsWitnessedHead([...record(5), ...record(12, "b").slice(5)], "prod", dir))
      .toThrow(/does not extend the head this witness last accepted \(seq 7\)/)
    expect(() => assertExtendsWitnessedHead(record(6), "prod", dir)).toThrow(/stops at seq 5, before 7/)
  })

  it("refuses another genesis or environment instead of re-learning it", () => {
    recordWitnessedHead(dir, "prod", record(8))
    const refounded = record(12).map(event => event.seq === 0 ? { ...event, hash: hash("8", 0) } : event)
    expect(() => assertExtendsWitnessedHead(refounded, "prod", dir)).toThrow(/deliberately re-founded/)
    expect(() => assertExtendsWitnessedHead(record(12), "staging", dir)).toThrow(/last accepted a prod record/)
  })

  it("refuses a memory file it cannot read rather than guessing", () => {
    writeFileSync(join(dir, "witnessed-head.json"), JSON.stringify({ seq: 3 }))
    expect(() => assertExtendsWitnessedHead(record(8), "prod", dir)).toThrow(/not a witnessed-head record/)
    expect(readFileSync(join(dir, "witnessed-head.json"), "utf8")).toContain("seq")
  })
})

describe("recordThrough (a candidate at a past position)", () => {
  const log = [{ seq: 0 }, { seq: 1 }, { seq: 2 }, { seq: 3 }]
  it("returns the record through that position, and the whole record without one", () => {
    expect(recordThrough(log, 2)).toEqual([{ seq: 0 }, { seq: 1 }, { seq: 2 }])
    expect(recordThrough(log, undefined)).toBe(log)
  })
  it("refuses a position the record does not hold", () => {
    expect(() => recordThrough(log, 9)).toThrow("holds no event at --through-seq 9")
  })
})
