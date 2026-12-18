import { describe, expect, it } from "vitest"
import type { CoreState } from "../../core/types"
import { stateFromJson, stateToJson } from "../codec"

const TS = "2026-09-13T00:00:00.000Z"

function coreState(): CoreState {
  return {
    seq: 0,
    ts: TS,
    dials: {},
    keys: { court: "court", governance: "governance", sequencer: "sequencer" },
    actors: {
      fp: {
        fp: "fp", entityType: "user", entityId: "user", label: "user", publicKey: "pk",
        repMilli: 1n, balanceBase: 2n, openStakeMilli: 3n,
        lastVoteTs: null, filing: null,
      },
    },
    attestations: {},
    houses: {},
    lineages: {},
    credentialToHouse: {},
    revokedCredentials: {},
    acts: {
      act: {
        id: "act", kind: "ENTRY", authorFp: "fp", status: "PROVISIONAL", filedSeq: 0,
        contentHash: "content", awardedRepMilli: 4n,
        holdback: { heldBase: 5n, released: false },
      },
    },
    challenges: {},
    raids: {
      raid: {
        id: "raid", targetType: "ENTRY", targetId: "act", status: "SCREEN",
        openedByFp: "fp", frozenAttestBase: 6n, advancedTs: null,
      },
    },
    amendments: {},
    pendingActivations: [],
    laws: {},
    burns: { "1": { fp: "fp", amountBase: 7n, compensated: false } },
    flags: { act: { fp: { weightMilli: 8n, ts: TS } } },
    nudges: {},
    gallery: {},
    ingots: {},
    names: {},
    votes: { "ENTRY:act": { fp: { dir: "ADVANCE", stakeMilli: 9n, ts: TS } } },
    stakes: {
      "ENTRY:act": [{
        fp: "fp", side: "ATTEST", amountBase: 10n, status: "OPEN", payoutBase: 0n,
        placedSeq: 0,
      }],
    },
    supply: {
      coinMintedBase: 11n,
      coinBurnedBase: 12n,
      escrowPoolBase: 13n,
      repMintedMilli: 14n,
      repBurnedMilli: 15n,
    },
  }
}

type Encoded = Record<string, unknown> | unknown[]
type Segment = string | number

function valueAt(root: Encoded, path: readonly Segment[]): unknown {
  let value: unknown = root
  for (const segment of path) value = (value as Record<Segment, unknown>)[segment]
  return value
}

function setAt(root: Encoded, path: readonly Segment[], value: unknown): void {
  const parent = valueAt(root, path.slice(0, -1)) as Record<Segment, unknown>
  parent[path.at(-1)!] = value
}

describe("CoreState sidecar codec", () => {
  it("round-trips every bigint-bearing CoreState family as a runtime bigint", () => {
    const revived = stateFromJson(stateToJson(coreState()))
    expect(revived.actors.fp.repMilli).toBe(1n)
    expect(revived.acts.act.holdback?.heldBase).toBe(5n)
    expect(revived.raids.raid.frozenAttestBase).toBe(6n)
    expect(revived.burns["1"].amountBase).toBe(7n)
    expect(revived.flags.act.fp.weightMilli).toBe(8n)
    expect(revived.votes["ENTRY:act"].fp.stakeMilli).toBe(9n)
    expect(revived.stakes["ENTRY:act"][0].amountBase).toBe(10n)
    expect(revived.supply.repBurnedMilli).toBe(15n)
  })

  it.each([
    [{ $big: "01" }],
    [{ $big: "-0" }],
    [{ $big: "+1" }],
    [{ $big: " 1" }],
    [{ $big: "1.0" }],
    [{ $big: 1 }],
    [{ $big: "1", extra: true }],
  ])("rejects a malformed or non-canonical bigint tag: %j", malformed => {
    expect(() => stateFromJson(JSON.stringify(malformed))).toThrow("invalid bigint tag at $")
  })

  it("rejects decimal-string substitution at every bigint-bearing state path", () => {
    const bigintPaths: Segment[][] = [
      ["actors", "fp", "repMilli"],
      ["actors", "fp", "balanceBase"],
      ["actors", "fp", "openStakeMilli"],
      ["acts", "act", "awardedRepMilli"],
      ["acts", "act", "holdback", "heldBase"],
      ["raids", "raid", "frozenAttestBase"],
      ["burns", "1", "amountBase"],
      ["flags", "act", "fp", "weightMilli"],
      ["votes", "ENTRY:act", "fp", "stakeMilli"],
      ["stakes", "ENTRY:act", 0, "amountBase"],
      ["stakes", "ENTRY:act", 0, "payoutBase"],
      ["supply", "coinMintedBase"],
      ["supply", "coinBurnedBase"],
      ["supply", "escrowPoolBase"],
      ["supply", "repMintedMilli"],
      ["supply", "repBurnedMilli"],
    ]

    for (const path of bigintPaths) {
      const encoded = JSON.parse(stateToJson(coreState())) as Encoded
      const tag = valueAt(encoded, path) as { $big: string }
      setAt(encoded, path, tag.$big)
      expect(
        () => stateFromJson(JSON.stringify(encoded)),
        `plain decimal string was accepted at ${JSON.stringify(path)}`,
      ).toThrow("expected canonical bigint tag, got string")
    }
  })

  it("rejects a bigint tag in a non-bigint state slot", () => {
    const encoded = JSON.parse(stateToJson(coreState())) as Record<string, unknown>
    ;(encoded.dials as Record<string, unknown>).NOT_A_BIGINT = { $big: "1" }
    expect(() => stateFromJson(JSON.stringify(encoded)))
      .toThrow("expected finite number, string, or boolean, got bigint")
  })

  it("validates runtime CoreState before serializing it", () => {
    const state = coreState()
    ;(state.supply as unknown as Record<string, unknown>).coinMintedBase = "11"
    expect(() => stateToJson(state)).toThrow("expected canonical bigint tag, got string")
  })

  it("accepts the historical single-holder names representation for reducer upcast", () => {
    const encoded = JSON.parse(stateToJson(coreState())) as Record<string, unknown>
    encoded.names = { word: "act" }
    expect(stateFromJson(JSON.stringify(encoded)).names as unknown).toEqual({ word: "act" })
  })

  it("round-trips an own __proto__ data member without changing an object prototype", () => {
    const state = coreState()
    state.dials = JSON.parse('{"__proto__":"committed","ordinary":true}') as CoreState["dials"]

    const json = stateToJson(state)
    const revived = stateFromJson(json)
    expect(Object.prototype.hasOwnProperty.call(revived.dials, "__proto__")).toBe(true)
    expect(revived.dials.__proto__).toBe("committed")
    expect(revived.dials.ordinary).toBe(true)
    expect(Object.getPrototypeOf(revived.dials)).toBe(Object.prototype)
    expect(({} as { committed?: boolean }).committed).toBeUndefined()
  })
})
