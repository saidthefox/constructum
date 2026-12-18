import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"
import { initState, applyEvent } from "../../src/core/reducer"
import { hashOf } from "../../src/core/canonical"
import { stateFromJson } from "../../src/record/codec"
import type { EventEnvelope } from "../../src/core/types"
import { requiredStackDirectory, requiredStackFile } from "./paths"

/**
 * THE FIXED-PREFIX EQUIVALENCE HARNESS.
 *
 * The old test silently skipped without an operator's prod shadow and merely printed hashes when
 * it did run. That let both absence and semantic drift report green. This stack-only test requires
 * an explicitly selected production record, fails on every reducer refusal, and pins three stable
 * public prefixes. The full retained-ruleset fold remains the separate record gate in
 * `tools/verify-systema.sh`; this fast prefix catches accidental v1 reducer drift early.
 *
 * Provenance: the checkpoints were established from the immutable production prefix on
 * 2026-09-13. The record is append-only, so its tail may grow without changing these values.
 */
const RECORD = requiredStackDirectory("SYSTEMA_PROD_RECORD_ROOT")
const EVENTS = requiredStackFile(RECORD, "events.jsonl", "production canonical record")
const GENESIS = requiredStackFile(RECORD, "genesis-state.json", "production genesis sidecar")

const CHECKPOINTS = new Map<number, string>([
  [200, "42dd76c6ef686868a42047114cbca1b69b8cca786f870a58c8e9248c11161a9c"],
  [400, "c62fbc852670aa5ac9c2ce7d6984efcbfc13952917912ee4eba5727438a9e53b"],
  [800, "0a756ea0ec4b07e4735c1eb56f8e4e0eab359650bbd0ee1bef42afcb6056d1ac"],
])

describe("production fixed-prefix fold equivalence", () => {
  it("matches the frozen state hash at every checkpoint", () => {
    const snapshot = stateFromJson(readFileSync(GENESIS, "utf8"))
    const body = readFileSync(EVENTS, "utf8").trim()
    expect(body, "production canonical record is empty").not.toBe("")
    const events: EventEnvelope[] = body.split("\n").map(line => JSON.parse(line) as EventEnvelope)
    expect(events.length, "production canonical record does not contain the 800-event fixed prefix")
      .toBeGreaterThan(800)

    const state = initState(events[0], snapshot)
    const observed = new Map<number, string>()
    for (const [index, event] of events.slice(1, 801).entries()) {
      applyEvent(state, event)
      const eventCount = index + 1
      if (CHECKPOINTS.has(eventCount)) observed.set(eventCount, hashOf(state))
    }

    expect([...observed.entries()]).toEqual([...CHECKPOINTS.entries()])
  }, 30_000)
})
