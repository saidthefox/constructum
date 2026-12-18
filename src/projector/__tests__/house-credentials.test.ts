import { describe, expect, it } from "vitest"
import type { CoreState, EventEnvelope } from "../../core/types"
import {
  applyHouseCredentialFact,
  assertHouseCredentialProjectionMatchesFold,
  canonicalHouseCredentialProjection,
  genesisHouseCredentialClaims,
  planHouseCredentialReconciliation,
} from "../house-credentials"

const state = (): CoreState => ({
  seq: 0, ts: "2026-08-16T00:00:00.000Z", dials: {}, keys: { court: "c", governance: "g", sequencer: "s" },
  actors: {}, attestations: {}, houses: {}, lineages: {},
  credentialToHouse: { ["a".repeat(64)]: "h1", ["b".repeat(64)]: "h2" },
  revokedCredentials: { ["b".repeat(64)]: { houseId: "h2", atSeq: 0 } },
  acts: {}, challenges: {}, raids: {}, amendments: {}, pendingActivations: [], laws: {}, burns: {}, flags: {}, nudges: {},
  gallery: {}, ingots: {}, names: {}, votes: {}, stakes: {},
  supply: { coinMintedBase: 0n, coinBurnedBase: 0n, repMintedMilli: 0n, repBurnedMilli: 0n, escrowPoolBase: 0n },
})

const event = (seq: number, kind: string, payload: Record<string, unknown>): EventEnvelope => ({
  seq, ts: `2026-08-16T00:00:${String(seq).padStart(2, "0")}.000Z`, kind, v: 1, actor: "fp",
  payload, sig: "sig", prev: "0".repeat(64), entityPrev: null, hash: "1".repeat(64),
})

describe("house credential projection bootstrap", () => {
  it("uses the explicit genesis seam without consulting raw aliases", () => {
    const claims = genesisHouseCredentialClaims(state())
    expect([...claims.values()]).toEqual([
      expect.objectContaining({
        credentialHash: "a".repeat(64), houseId: "h1", source: null, status: "ACTIVE",
        createdAt: new Date("2026-08-16T00:00:00.000Z"), revokedAt: null,
      }),
      expect.objectContaining({
        credentialHash: "b".repeat(64), houseId: "h2", source: null, status: "REVOKED",
        createdAt: new Date("2026-08-16T00:00:00.000Z"), revokedAt: new Date("2026-08-16T00:00:00.000Z"),
      }),
    ])
  })

  it("preserves claim time across a recorded revoke and reactivation", () => {
    const claims = genesisHouseCredentialClaims(state())
    const hash = "a".repeat(64)
    applyHouseCredentialFact(claims, event(1, "ALIAS_REVOKED", { credentialHash: hash, houseId: "h1" }))
    applyHouseCredentialFact(claims, event(2, "HOUSE_ALIAS_ADDED", { credentialHash: hash, houseId: "h1", source: "wallet" }))
    expect(claims.get(hash)).toEqual({
      credentialHash: hash, houseId: "h1", source: "wallet", status: "ACTIVE",
      createdAt: new Date("2026-08-16T00:00:00.000Z"), revokedAt: null,
    })
  })

  it("plans only missing rows and fails differences or non-record extras visibly", () => {
    const expected = [...genesisHouseCredentialClaims(state()).values()]
    const stored = [
      { ...expected[0] },
      { ...expected[1], status: "ACTIVE" as const },
      { credentialHash: "c".repeat(64), houseId: "h3", source: null, status: "ACTIVE" as const,
        createdAt: new Date("2026-08-16T00:00:00.000Z"), revokedAt: null },
    ]
    expect(planHouseCredentialReconciliation(expected, stored)).toMatchObject({
      create: [],
      verified: ["a".repeat(64)],
      conflicts: [{ credentialHash: "b".repeat(64), fields: ["status"] }],
      unexpected: ["c".repeat(64)],
    })
  })

  it("serializes the exact lifecycle and refuses an incomplete companion ledger", () => {
    const folded = state()
    const claims = [...genesisHouseCredentialClaims(folded).values()]
    expect(() => assertHouseCredentialProjectionMatchesFold(claims, folded)).not.toThrow()
    expect(canonicalHouseCredentialProjection(claims)).toEqual([
      {
        credentialHash: "a".repeat(64), houseId: "h1", source: null, status: "ACTIVE",
        createdAt: "2026-08-16T00:00:00.000Z", revokedAt: null,
      },
      {
        credentialHash: "b".repeat(64), houseId: "h2", source: null, status: "REVOKED",
        createdAt: "2026-08-16T00:00:00.000Z", revokedAt: "2026-08-16T00:00:00.000Z",
      },
    ])
    expect(() => assertHouseCredentialProjectionMatchesFold(claims.slice(1), folded))
      .toThrow(/omits folded claim/)
    expect(() => assertHouseCredentialProjectionMatchesFold([
      ...claims,
      { ...claims[0], credentialHash: "c".repeat(64) },
    ], folded)).toThrow(/absent from folded truth/)
  })
})
