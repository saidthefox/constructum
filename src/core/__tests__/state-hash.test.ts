import { describe, it, expect } from "vitest"
import { canonical, stateHashOf, hashOf, STATE_HASH_V } from "../canonical"
import { initState } from "../reducer"
import type { CoreState, EventEnvelope } from "../types"

/**
 * THE PIN'S FOUNDATION — that a state hash survives the struct growing.
 *
 * A checkpoint is worthless unless a stranger can re-derive it later. On 2026-08-19 both prod
 * pins failed to reproduce: `logHash` was byte-identical (the record was intact) while
 * `stateHash` had moved, because CoreState had gained `attestations` and `hashOf` serializes
 * whatever fields exist today. Every historical state silently acquired an `"attestations":{}`
 * in its serialization, and every anchored digest before that day became unreachable.
 *
 * These tests are the guard. The first three pin the PROPERTY; the last one fails the moment
 * CoreState gains a field, so that whoever adds it has to decide — deliberately — whether it
 * will ever be populated for a historical state. An additive field that is empty in the past is
 * safe. One that is computed FROM the past is a new epoch, and must be treated as one.
 *
 * Runs anywhere: no log, no database, no network.
 */

const GENESIS: EventEnvelope = {
  seq: 0, ts: "2026-01-01T00:00:00.000Z", kind: "GENESIS", v: 1,
  actor: "gov", payload: { keys: { court: "court", governance: "gov", sequencer: "seq" } },
  sig: "genesis", prev: "0".repeat(64), entityPrev: null, hash: "h",
}

const fresh = (): CoreState => initState(GENESIS)

describe("stateHashOf — stable against the struct growing", () => {
  it("retains an own __proto__ member instead of invoking the legacy prototype setter", () => {
    const withMember = JSON.parse('{"z":1,"__proto__":{"polluted":true}}') as unknown
    expect(canonical(withMember)).toBe('{"__proto__":{"polluted":true},"z":1}')
    expect(hashOf(withMember)).not.toBe(hashOf({ z: 1 }))

    const stateWithMember = fresh() as CoreState & { extension?: Record<string, unknown> }
    stateWithMember.extension = JSON.parse('{"__proto__":{"committed":true}}') as Record<string, unknown>
    expect(stateHashOf(stateWithMember)).not.toBe(stateHashOf(fresh()))
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined()
  })

  it("ignores a NEW field that holds nothing", () => {
    const a = fresh()
    const before = stateHashOf(a)

    // the exact shape of the 2026-08-19 break: a field appears, empty, on every historical state
    const b = fresh() as CoreState & { somethingNew?: Record<string, unknown> }
    b.somethingNew = {}
    expect(stateHashOf(b)).toBe(before)

    // …and an empty ARRAY is the same claim as an empty map: nothing recorded
    const c = fresh() as CoreState & { alsoNew?: unknown[] }
    c.alsoNew = []
    expect(stateHashOf(c)).toBe(before)

    // for contrast: the OLD hash moves, which is precisely why the pins broke
    const d = fresh() as CoreState & { somethingNew?: Record<string, unknown> }
    d.somethingNew = {}
    expect(hashOf(d)).not.toBe(hashOf(a))
  })

  it("does NOT ignore a field that holds something", () => {
    const a = fresh()
    const b = fresh() as CoreState & { somethingNew?: Record<string, unknown> }
    b.somethingNew = { real: "value" }
    expect(stateHashOf(b)).not.toBe(stateHashOf(a))
  })

  it("still sees real state — nesting does not swallow content", () => {
    const a = fresh()
    const b = fresh()
    b.dials.A_NEW_DIAL = 1
    expect(stateHashOf(b)).not.toBe(stateHashOf(a))

    // an empty container nested inside a populated one is dropped; its siblings are not
    const c = fresh()
    c.actors["fp"] = {
      fp: "fp", entityType: "agent", entityId: "a1", label: "x", publicKey: "k",
      repMilli: 0n, balanceBase: 0n, openStakeMilli: 0n, lastVoteTs: null, filing: null,
    }
    const d = fresh()
    d.actors["fp"] = { ...c.actors["fp"], houseId: undefined }
    expect(stateHashOf(d)).toBe(stateHashOf(c)) // undefined is absent, as it always was
  })

  /**
   * THE DRIFT GUARD. If this fails, CoreState gained (or lost) a top-level field.
   * That is not automatically wrong — it is a decision:
   *   - empty for every historical state?  → add it to the list; pins are unaffected.
   *   - computed from history, so populated for past states? → the hash of every past state
   *     moves. That is a NEW EPOCH: bump STATE_HASH_V, and record where the boundary falls
   *     so old receipts are read under the old rule instead of reported as tampering.
   */
  it("CoreState's shape is what the pin was designed around", () => {
    const KNOWN = [
      "acts", "actors", "amendments", "attestations", "burns", "challenges",
      "credentialToHouse", "dials", "flags", "gallery", "houses", "ingots", "keys",
      "laws", "lineages", "names", "nudges", "pendingActivations", "raids",
      // added 2026-08-19 with ALIAS_REVOKED. EMPTY for every state that predates it, so
      // stateHashOf drops it and no anchored pin moves — the first case in this test's own
      // docstring. Had it been computed from history it would have been an epoch instead.
      "revokedCredentials",
      "seq", "stakes", "supply", "ts", "votes",
    ].sort()
    expect(Object.keys(fresh()).sort()).toEqual(KNOWN)
    expect(STATE_HASH_V).toBe(2)
  })
})
