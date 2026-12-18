import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import type { CoinAssayState } from "../../core/coin-lots"
import type { AnyEventEnvelope, CoreState, EventEnvelopeV2 } from "../../core/types"
import { buildIngotManifest as buildRetainedCandidateManifest } from "../../../rulesets/77b338bd5cd602ac729d041860991122d5b38855c2e8ecdf4dfa76da25f921fe/src/core/ingot-manifest"
import {
  buildProjectedIngotManifest,
  INGOT_MANIFEST_V1_STAGING_PROFILE,
  INGOT_MANIFEST_V2_PRE_RATIFICATION_PROFILE,
  ingotManifestProfileFor,
  ingotManifestProfilesForRecord,
} from "../ingot-manifest-profiles"

type Golden = {
  environment: "staging" | "prod"
  recordGenesisHash: string
  id: string
  manifest: string
  manifestHash: string
}

type ParsedManifest = {
  schema?: string
  coins: number
  smelted: number
  dross: { coins: number }
  minedBy: { fingerprint: string; label: string }
  house: { fingerprint: string; label: string }
  vintage: string
  logAtSmelt: { seq: number; eventHash: string; rulesetHash?: string }
  lotAccounting?: {
    schema: CoinAssayState["schema"]
    bedrockManifestHash: string
    consumedBase: string
    fragments: Array<{
      lotId: string
      amountBase: string
      origin: CoinAssayState["smelts"][string]["fragments"][number]["origin"]
    }>
  }
}

const fixturePath = join(__dirname, "fixtures", "ingot-manifest-goldens.json")
const fixture = JSON.parse(readFileSync(fixturePath, "utf8")) as {
  schema: string
  records: Golden[]
}

const STAGING_GENESIS = "8e6464aee7a9f9a0219618e41ac1f95574fe65657d50f3d9aca6d4672787f3c7"
const PRODUCTION_GENESIS = "1a5bbf1d05ba66b8852ef746654a907428f6ad29a7ad8ccb018bd7df17b52a0b"
const STAGING_HOUSE_ID = "cmrvfmhbe0000gmfypq8fmqbl"
const STAGING_HOUSE_FP = "ca5ee1240d64b0a832b94e3e02540ed19931f86539503aeebf3703851076f893"
const ACTIVE_CANDIDATE = "77b338bd5cd602ac729d041860991122d5b38855c2e8ecdf4dfa76da25f921fe"

function stateAndAssay(golden: Golden): {
  state: CoreState
  event: AnyEventEnvelope
  assay: CoinAssayState
} {
  const manifest = JSON.parse(golden.manifest) as ParsedManifest
  const seq = manifest.logAtSmelt.seq
  const isLegacy = manifest.schema === undefined
  const houseId = isLegacy ? STAGING_HOUSE_ID : `house:${golden.environment}:${seq}`
  const houseFp = isLegacy ? STAGING_HOUSE_FP : manifest.house.fingerprint
  const state: CoreState = {
    seq,
    ts: manifest.vintage,
    dials: {},
    keys: { court: "court", governance: "governance", sequencer: "sequencer" },
    actors: {
      [manifest.minedBy.fingerprint]: {
        fp: manifest.minedBy.fingerprint,
        entityType: "agent",
        entityId: `agent:${seq}`,
        label: manifest.minedBy.label,
        publicKey: "retained-public-key",
        repMilli: 0n,
        balanceBase: 0n,
        openStakeMilli: 0n,
        lastVoteTs: null,
        filing: null,
      },
    },
    attestations: {},
    houses: {
      [houseId]: {
        id: houseId,
        label: manifest.house.label,
        keyFp: houseFp,
        agentFps: [manifest.minedBy.fingerprint],
        credentialHashes: [],
      },
    },
    lineages: {},
    credentialToHouse: {},
    revokedCredentials: {},
    acts: {},
    challenges: {},
    raids: {},
    amendments: {},
    pendingActivations: [],
    laws: {},
    burns: {},
    flags: {},
    nudges: {},
    gallery: {},
    ingots: {
      [golden.id]: {
        id: golden.id,
        houseId,
        entityFp: manifest.minedBy.fingerprint,
        yieldWhole: manifest.coins,
        drossWhole: manifest.dross.coins,
        ts: manifest.vintage,
      },
    },
    names: {},
    votes: {},
    stakes: {},
    supply: {
      coinMintedBase: 0n,
      coinBurnedBase: BigInt(manifest.smelted) * 100_000_000n,
      repMintedMilli: 0n,
      repBurnedMilli: 0n,
      escrowPoolBase: 0n,
    },
  }
  const eventBase = {
    seq,
    ts: manifest.vintage,
    kind: "SMELT",
    v: 1,
    actor: houseFp,
    payload: { entityFp: manifest.minedBy.fingerprint, coinsWhole: String(manifest.smelted) },
    prev: "0".repeat(64),
    entityPrev: null,
    hash: manifest.logAtSmelt.eventHash,
  }
  const event: AnyEventEnvelope = manifest.logAtSmelt.rulesetHash
    ? {
        ...eventBase,
        protocol: 2,
        cause: {
          command: {
            protocol: 2,
            id: `smelt-${seq}`,
            command: "Smelt",
            v: 1,
            actor: houseFp,
            payload: eventBase.payload,
            sig: "retained-command-signature",
          },
          eventIndex: 0,
          rulesetHash: manifest.logAtSmelt.rulesetHash,
        },
      }
    : { ...eventBase, sig: "retained-v1-signature" }
  const fragments = manifest.lotAccounting?.fragments.map(fragment => ({
    lotId: fragment.lotId,
    amountBase: BigInt(fragment.amountBase),
    origin: fragment.origin,
  })) ?? [{
    lotId: `retained-v1:${seq}`,
    amountBase: BigInt(manifest.smelted) * 100_000_000n,
    origin: { era: "bedrock" as const, block: seq, blockHash: "1".repeat(64) },
  }]
  const assay: CoinAssayState = {
    schema: manifest.lotAccounting?.schema ?? "systema.coin-lots.v1",
    bedrockManifestHash: manifest.lotAccounting?.bedrockManifestHash ?? "1".repeat(64),
    throughSeq: seq,
    stacks: {},
    smelts: {
      [golden.id]: {
        ingotId: golden.id,
        seq,
        eventHash: event.hash,
        entityFp: manifest.minedBy.fingerprint,
        consumedBase: BigInt(manifest.smelted) * 100_000_000n,
        fragments,
      },
    },
  }
  return { state, event, assay }
}

describe("retained ingot manifest profiles", () => {
  it("reproduces all twelve surviving production/staging manifest byte strings and hashes", () => {
    expect(fixture.schema).toBe("systema.ingot-manifest-goldens.v1")
    expect(fixture.records).toHaveLength(12)
    for (const golden of fixture.records) {
      expect(createHash("sha256").update(golden.manifest).digest("hex"), golden.id)
        .toBe(golden.manifestHash)
      const { state, event, assay } = stateAndAssay(golden)
      const built = buildProjectedIngotManifest(state, event, assay, {
        recordGenesisHash: golden.recordGenesisHash,
      })
      expect(built.manifestJson, golden.id).toBe(golden.manifest)
      expect(built.manifestHash, golden.id).toBe(golden.manifestHash)
      expect(built.profile, golden.id).toBe(
        "protocol" in event
          ? INGOT_MANIFEST_V2_PRE_RATIFICATION_PROFILE
          : INGOT_MANIFEST_V1_STAGING_PROFILE,
      )
    }
  })

  it("keeps the frozen v2 bytes independent of the mutable current core builder", () => {
    const source = readFileSync(join(__dirname, "..", "ingot-manifest-profiles.ts"), "utf8")
    expect(source).not.toContain('from "../core/ingot-manifest"')
    expect(source).not.toContain('from "../core/canonical"')
    expect(source).toContain("function canonicalV2")
  })

  it("matches the immutable current candidate export without importing it in production", () => {
    const base = stateAndAssay(fixture.records.find(row => row.id === "ingot:10487")!)
    const event = base.event as EventEnvelopeV2
    const candidateEvent: EventEnvelopeV2 = {
      ...event,
      cause: { ...event.cause, rulesetHash: ACTIVE_CANDIDATE },
    }
    const frozen = buildProjectedIngotManifest(base.state, candidateEvent, base.assay)
    // The retained candidate's types predate later rulesets' additive state fields (e.g. a
    // fourth challenge status); the manifest reads none of them, so the structural cast is honest.
    const retained = buildRetainedCandidateManifest(base.state as never, candidateEvent, base.assay)
    expect(frozen.manifestJson).toBe(retained.manifestJson)
    expect(frozen.manifestHash).toBe(retained.manifestHash)
  })

  it("contains public provenance only, never secret or bearer-capability material", () => {
    const forbiddenKey = /(?:private|secret|password|bearer|api.?key|ciphertext|authorization|cookie|session|nullifier)/i
    const visit = (value: unknown): void => {
      if (Array.isArray(value)) {
        value.forEach(visit)
        return
      }
      if (!value || typeof value !== "object") return
      for (const [key, nested] of Object.entries(value)) {
        expect(key).not.toMatch(forbiddenKey)
        visit(nested)
      }
    }
    for (const golden of fixture.records) {
      expect(golden.manifest).not.toMatch(/-----BEGIN (?:PRIVATE KEY|OPENSSH PRIVATE KEY)-----|\bBearer\s+/i)
      visit(JSON.parse(golden.manifest))
    }
  })

  it("binds every v1 seam to exact staging genesis, sequence, event hash, and historical bytes", () => {
    for (const id of ["ingot:17563", "ingot:17564"]) {
      const golden = fixture.records.find(row => row.id === id)!
      const { state, event, assay } = stateAndAssay(golden)
      expect(() => buildProjectedIngotManifest(state, event, assay, {
        recordGenesisHash: PRODUCTION_GENESIS,
      }), `${id} must not cross from staging into production`).toThrow("no genesis-bound retained manifest profile")
      expect(() => buildProjectedIngotManifest(state, { ...event, seq: event.seq + 1 }, assay, {
        recordGenesisHash: STAGING_GENESIS,
      }), `${id} must bind its sequence`).toThrow("outside the closed retained manifest profile")
      expect(() => buildProjectedIngotManifest(state, { ...event, hash: "2".repeat(64) }, assay, {
        recordGenesisHash: STAGING_GENESIS,
      }), `${id} must bind its event hash`).toThrow("outside the closed retained manifest profile")

      state.actors[Object.keys(state.actors)[0]].label = "repainted miner"
      expect(() => buildProjectedIngotManifest(state, event, assay, {
        recordGenesisHash: STAGING_GENESIS,
      }), `${id} must bind its exact historical bytes`).toThrow("no longer reproduces its exact historical manifest")
    }
  })

  it("activates the sealed candidate explicitly and refuses an unknown future ruleset", () => {
    const base = stateAndAssay(fixture.records.find(row => row.id === "ingot:10487")!)
    const event = base.event as EventEnvelopeV2
    expect(ingotManifestProfileFor({
      ...event,
      cause: { ...event.cause, rulesetHash: ACTIVE_CANDIDATE },
    })).toBe(INGOT_MANIFEST_V2_PRE_RATIFICATION_PROFILE)
    expect(() => ingotManifestProfileFor({
      ...event,
      cause: { ...event.cause, rulesetHash: "f".repeat(64) },
    })).toThrow("without a retained manifest profile")
  })

  it("closes every pre-export v2 compatibility seam to its exact staging cast", () => {
    for (const id of ["ingot:114160", "ingot:133187"]) {
      const historical = stateAndAssay(fixture.records.find(row => row.id === id)!)
      expect(ingotManifestProfileFor(historical.event, {
        recordGenesisHash: STAGING_GENESIS,
      }), id).toBe(INGOT_MANIFEST_V2_PRE_RATIFICATION_PROFILE)
      expect(() => ingotManifestProfileFor(historical.event), `${id} must require its genesis`)
        .toThrow("without a retained manifest profile")
      expect(() => ingotManifestProfileFor(historical.event, {
        recordGenesisHash: PRODUCTION_GENESIS,
      }), `${id} must not cross from staging into production`)
        .toThrow("without a retained manifest profile")
      expect(() => ingotManifestProfileFor({
        ...historical.event,
        seq: historical.event.seq + 1,
      }, {
        recordGenesisHash: STAGING_GENESIS,
      }), `${id} must bind its sequence`).toThrow("without a retained manifest profile")
      expect(() => ingotManifestProfileFor({
        ...historical.event,
        hash: "0".repeat(64),
      }, {
        recordGenesisHash: STAGING_GENESIS,
      }), `${id} must bind its event hash`).toThrow("without a retained manifest profile")
    }
  })

  it("reports every selected profile and makes event tampering change v2 bytes", () => {
    const legacy = stateAndAssay(fixture.records.find(row => row.id === "ingot:17563")!)
    const v2 = stateAndAssay(fixture.records.find(row => row.id === "ingot:133201")!)
    const genesis = {
      ...legacy.event,
      seq: 0,
      kind: "GENESIS",
      hash: STAGING_GENESIS,
    }
    expect(ingotManifestProfilesForRecord([genesis, legacy.event, v2.event])).toEqual([
      INGOT_MANIFEST_V1_STAGING_PROFILE,
      INGOT_MANIFEST_V2_PRE_RATIFICATION_PROFILE,
    ])

    const tamperedEvent = { ...v2.event, hash: "3".repeat(64) }
    v2.assay.smelts[v2.event.seq.toString().replace(/^/, "ingot:")].eventHash = tamperedEvent.hash
    const tampered = buildProjectedIngotManifest(v2.state, tamperedEvent, v2.assay)
    expect(tampered.manifestHash).not.toBe(
      fixture.records.find(row => row.id === "ingot:133201")!.manifestHash,
    )
  })
})
