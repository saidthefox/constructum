import { createHash } from "node:crypto"
import { describe, expect, it } from "vitest"
import { hashOf } from "../../core/canonical"
import type { CoreState } from "../../core/types"
import { stateToJson } from "../../record/codec"
import { verifyBedrockGenesisBinding } from "../bedrock-genesis"

const TS = "2026-09-13T01:02:03.000Z"

function state(): CoreState {
  return {
    seq: 0,
    ts: TS,
    dials: {},
    keys: { court: "court", governance: "governance", sequencer: "sequencer" },
    actors: {
      fp: {
        fp: "fp", entityType: "user", entityId: "user", label: "user", publicKey: "pk",
        repMilli: 1n, balanceBase: 2n, openStakeMilli: 0n, lastVoteTs: null, filing: null,
      },
    },
    attestations: {}, houses: {}, lineages: {}, credentialToHouse: {}, revokedCredentials: {},
    acts: {}, challenges: {}, raids: {}, amendments: {}, pendingActivations: [], laws: {},
    burns: {}, flags: {}, nudges: {}, gallery: {}, ingots: {}, names: {}, votes: {}, stakes: {},
    supply: {
      coinMintedBase: 2n, coinBurnedBase: 0n, escrowPoolBase: 0n,
      repMintedMilli: 1n, repBurnedMilli: 0n,
    },
  }
}

const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex")

function boundFixture() {
  const snapshot = state()
  const bytes = Buffer.from(stateToJson(snapshot), "utf8")
  return {
    snapshot,
    bytes,
    commitment: { ts: snapshot.ts, bytes: bytes.length, sha256: sha256(bytes), stateHash: hashOf(snapshot) },
  }
}

describe("governance-attested bedrock genesis binding", () => {
  it("accepts only when exact bytes and decoded state match the commitment", () => {
    const { bytes, commitment } = boundFixture()
    const result = verifyBedrockGenesisBinding(commitment, bytes)
    expect(result.failures).toEqual([])
    expect(result.snapshot?.supply.coinMintedBase).toBe(2n)
  })

  it("rejects a different byte representation even when it decodes to the same state", () => {
    const { bytes, commitment } = boundFixture()
    const sameStateDifferentBytes = Buffer.concat([bytes, Buffer.from("\n")])
    const result = verifyBedrockGenesisBinding(commitment, sameStateDifferentBytes)
    expect(hashOf(result.snapshot)).toBe(commitment.stateHash)
    expect(result.failures).toEqual(expect.arrayContaining([
      expect.stringContaining("bedrock genesis byte length differs"),
      expect.stringContaining("bedrock genesis SHA-256 differs"),
    ]))
  })

  it("checks byte length independently", () => {
    const { bytes, commitment } = boundFixture()
    const result = verifyBedrockGenesisBinding({ ...commitment, bytes: commitment.bytes + 1 }, bytes)
    expect(result.failures).toEqual([expect.stringContaining("bedrock genesis byte length differs")])
  })

  it("checks the exact SHA-256 independently", () => {
    const { bytes, commitment } = boundFixture()
    const result = verifyBedrockGenesisBinding({ ...commitment, sha256: "0".repeat(64) }, bytes)
    expect(result.failures).toEqual([expect.stringContaining("bedrock genesis SHA-256 differs")])
  })

  it("checks the decoded genesis-cut state hash independently", () => {
    const { bytes, commitment } = boundFixture()
    const result = verifyBedrockGenesisBinding({ ...commitment, stateHash: "0".repeat(64) }, bytes)
    expect(result.failures).toEqual([expect.stringContaining("bedrock genesis state hash differs")])
  })

  it("does not let a byte-and-hash-matched decimal string enter a bigint state slot", () => {
    const { commitment, snapshot } = boundFixture()
    const encoded = JSON.parse(stateToJson(snapshot)) as {
      supply: Record<string, unknown>
    }
    encoded.supply.coinMintedBase = "2"
    const forgedBytes = Buffer.from(JSON.stringify(encoded), "utf8")
    const result = verifyBedrockGenesisBinding(
      { ...commitment, bytes: forgedBytes.length, sha256: sha256(forgedBytes) },
      forgedBytes,
    )
    expect(result.snapshot).toBeNull()
    expect(result.failures).toEqual([
      expect.stringContaining("expected canonical bigint tag, got string"),
    ])
  })
})
