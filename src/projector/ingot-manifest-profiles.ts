import { createHash } from "node:crypto"
import type { CoinAssayState } from "../core/coin-lots"
import type { AnyEventEnvelope, CoreState } from "../core/types"

/**
 * Ingot metadata is externally committed bytes, not a view that may be repainted by whichever
 * manifest builder happens to be in the current checkout. Selection therefore comes only from a
 * fact's recorded protocol/ruleset, plus one closed protocol-v1 compatibility set bound to its
 * exact kingdom genesis and event hashes. Unknown profiles fail closed.
 */

export const INGOT_MANIFEST_V2_SCHEMA = "systema.ingot-manifest.v2" as const
export const INGOT_MANIFEST_V2_PRE_RATIFICATION_PROFILE =
  "systema.ingot-manifest-profile.v2-pre-ratification" as const
export const INGOT_MANIFEST_V1_STAGING_PROFILE =
  "systema.ingot-manifest-profile.v1-staging-2026-08-19" as const

export type IngotManifestProfile =
  | typeof INGOT_MANIFEST_V2_PRE_RATIFICATION_PROFILE
  | typeof INGOT_MANIFEST_V1_STAGING_PROFILE

export interface IngotManifestProjectionContext {
  /** Required for protocol-v1 compatibility; optional for ruleset-addressed protocol-v2 facts. */
  recordGenesisHash?: string
}

export interface ProjectedIngotManifest {
  profile: IngotManifestProfile
  manifest: Record<string, unknown>
  manifestJson: string
  manifestHash: string
}

const STAGING_GENESIS = "8e6464aee7a9f9a0219618e41ac1f95574fe65657d50f3d9aca6d4672787f3c7"

/**
 * These rulesets either carried the byte-identical v2 builder in their retained artifact or have
 * a chain-/record-bound cast whose manifest proves this exact profile. A new ruleset is not
 * silently assumed compatible: its release must explicitly retain and register a profile first.
 */
const V2_PRE_RATIFICATION_RULESETS = new Set([
  // Existing production/staging casts and byte-identical retained/current candidates.
  "294fc9996caa6413b7b0ccbf851fb84203fa62958a143b8b0ca9b518aacad782",
  "26c02214e170dc34f16c5f237d72ee469ce843d68e40318efb7daf29c2cec2ac",
  "63f749598c2b074b7987bf1e3a510ee8af1346b5e4f2bca6430f2213c6c01c26",
  "a645c4f7f10f2974e4d07748f08285a7cfb54b0c1bd6f26f5f456b96821556ef",
  "f3879d983d3d2d4198cad9dcb9bcca6ab87e216b944e0bf59ff46847a452a7f0",
  "33c2c02f065b8a77e387651ab16ddf109899623ffac2fbf0aebdf6a772b98a96",
  "8399fd5e9586e4f661b552761d1c6e01971cfaf99e55eba013912577f949cb15",
  "9c4bd897d0dd02c73b8d91b0ec98a05f7c03217602476c3a2c36dae0b733a3bd",
  "6a878105d5e62fa3177e72364fcf9f77a0a17110827b4cf891cc885deb5e71c6",
  "77b338bd5cd602ac729d041860991122d5b38855c2e8ecdf4dfa76da25f921fe",
])

type PreExportV2Cast = {
  genesisHash: string
  seq: number
  eventHash: string
  rulesetHash: string
  manifestHash: string
}

/** These two artifacts predate the exported manifest builder. Their one surviving cast apiece
 * proves the frozen bytes, not a global schema promise for every event the old artifact could
 * conceivably admit. Keep the compatibility seam closed to the exact canonical facts. */
const PRE_EXPORT_V2_CASTS: readonly PreExportV2Cast[] = Object.freeze([
  Object.freeze({
    genesisHash: STAGING_GENESIS,
    seq: 114160,
    eventHash: "4e48c9b9c8ce2164c1a578b1121a8e432538662b2490a4fd06da518ee32baa92",
    rulesetHash: "507cad2ef7c810411d7efdf6282c1bf69fe8e724f16af52f6492cd52ffb6db1a",
    manifestHash: "2879875b8bb7df2f14154b4c5575d2ff4fe96d4f303c58401419faf457f75335",
  }),
  Object.freeze({
    genesisHash: STAGING_GENESIS,
    seq: 133187,
    eventHash: "71574f27d27cfc3c77ae7d1ceb9d098367b414a21b4f81e9f5ec8244f76b2577",
    rulesetHash: "378acbbfde1cea6b86d79fc51252238f33b350cef2f2bd0361b0fe8e7643b767",
    manifestHash: "06bd907aa8563986c9e884e5945233a82d500eee86ab5c6f92e0b84bd08c0371",
  }),
])

const preExportV2CastFor = (
  event: AnyEventEnvelope,
  context: IngotManifestProjectionContext,
): PreExportV2Cast | undefined => {
  if (!("protocol" in event) || event.protocol !== 2) return undefined
  return PRE_EXPORT_V2_CASTS.find(cast =>
    context.recordGenesisHash === cast.genesisHash && event.seq === cast.seq &&
    event.hash === cast.eventHash && event.cause.rulesetHash === cast.rulesetHash)
}

type LegacyV1Cast = {
  seq: number
  eventHash: string
  manifestHash: string
  /** The first live cast preserved the projector's then-buggy DB-id vocabulary in its bytes. */
  houseIdentity: "fold-id" | "key-fingerprint"
}

const LEGACY_V1_CASTS: readonly LegacyV1Cast[] = Object.freeze([
  Object.freeze({
    seq: 17563,
    eventHash: "e8add51fb03b73d85747feee772f17c296a92eed27ba38a26385bed28fc5b42e",
    manifestHash: "6be0956a91a5cf6dba7c8eb034937f8a2e4e1e41a30fd1e0fe99ed3043f68060",
    houseIdentity: "fold-id" as const,
  }),
  Object.freeze({
    seq: 17564,
    eventHash: "641b60c9dee4ead3180b7422ec76be31467d02cc54c25c99fe05448b699c8859",
    manifestHash: "32c8125f9fadea114878412a6013c20422845ff4111ed757d0df3d2556680087",
    houseIdentity: "key-fingerprint" as const,
  }),
])

const legacyCastFor = (event: AnyEventEnvelope, context: IngotManifestProjectionContext): LegacyV1Cast => {
  if (context.recordGenesisHash !== STAGING_GENESIS) {
    throw new Error(`protocol-v1 SMELT at seq ${event.seq} has no genesis-bound retained manifest profile`)
  }
  const selected = LEGACY_V1_CASTS.find(cast => cast.seq === event.seq && cast.eventHash === event.hash)
  if (!selected) {
    throw new Error(`protocol-v1 SMELT at seq ${event.seq} is outside the closed retained manifest profile`)
  }
  return selected
}

export function ingotManifestProfileFor(
  event: AnyEventEnvelope,
  context: IngotManifestProjectionContext = {},
): IngotManifestProfile {
  if (event.kind !== "SMELT") throw new Error(`seq ${event.seq} is not a SMELT`)
  if ("protocol" in event && event.protocol === 2) {
    if (!V2_PRE_RATIFICATION_RULESETS.has(event.cause.rulesetHash) && !preExportV2CastFor(event, context)) {
      throw new Error(
        `SMELT at seq ${event.seq} names ruleset ${event.cause.rulesetHash} without a retained manifest profile`,
      )
    }
    return INGOT_MANIFEST_V2_PRE_RATIFICATION_PROFILE
  }
  legacyCastFor(event, context)
  return INGOT_MANIFEST_V1_STAGING_PROFILE
}

/** Validate the complete selected cut before a replay is allowed to write, and return every
 * profile the evidence relied on in first-use order. */
export function ingotManifestProfilesForRecord(
  events: readonly AnyEventEnvelope[],
): IngotManifestProfile[] {
  const genesis = events[0]
  if (!genesis) throw new Error("cannot select ingot manifest profiles for an empty record")
  const context = { recordGenesisHash: genesis.hash }
  const selected = new Set<IngotManifestProfile>()
  for (const event of events) {
    if (event.kind === "SMELT") selected.add(ingotManifestProfileFor(event, context))
  }
  return [...selected]
}

type CastAndAssay = {
  cast: CoreState["ingots"][string]
  assay: CoinAssayState["smelts"][string]
}

function castAndAssay(state: CoreState, event: AnyEventEnvelope, coinAssay: CoinAssayState): CastAndAssay {
  const cast = state.ingots[`ingot:${event.seq}`]
  if (!cast) throw new Error(`SMELT ingot:${event.seq} is absent from the folded state`)
  const assay = coinAssay.smelts[cast.id]
  if (!assay) throw new Error(`SMELT ${cast.id} has no exact deterministic coin-lot assay`)
  if (assay.entityFp !== cast.entityFp || assay.eventHash !== event.hash || assay.seq !== event.seq) {
    throw new Error(`SMELT ${cast.id} assay does not name the canonical cast`)
  }
  if (assay.consumedBase !== BigInt(cast.yieldWhole + cast.drossWhole) * 100_000_000n) {
    throw new Error(`SMELT ${cast.id} assay does not conserve its folded amount`)
  }
  return { cast, assay }
}

/** Frozen key-sorted serializer used by the v2 profile. Keep this local: importing the current
 * protocol helper would let an unrelated future canonicalization change rewrite old metadata. */
function canonicalV2(value: unknown): string {
  const stable = (candidate: unknown): unknown => {
    if (typeof candidate === "bigint") return candidate.toString()
    if (Array.isArray(candidate)) return candidate.map(stable)
    if (candidate && typeof candidate === "object") {
      const object = candidate as Record<string, unknown>
      return Object.keys(object).sort().reduce((out, key) => {
        if (object[key] !== undefined) out[key] = stable(object[key])
        return out
      }, {} as Record<string, unknown>)
    }
    return candidate
  }
  return JSON.stringify(stable(value))
}

function buildV2(
  state: CoreState,
  event: AnyEventEnvelope,
  coinAssay: CoinAssayState,
): ProjectedIngotManifest {
  const { cast, assay } = castAndAssay(state, event, coinAssay)
  const entityLabel = state.actors[cast.entityFp]?.label ?? cast.entityFp.slice(0, 12)
  const house = state.houses[cast.houseId]
  const houseFp = house?.keyFp ?? cast.houseId
  const houseLabel = house?.label ?? cast.houseId
  const rulesetHash = "protocol" in event && event.protocol === 2
    ? event.cause.rulesetHash
    : "protocol-v1-retained-core"
  const manifest = {
    schema: INGOT_MANIFEST_V2_SCHEMA,
    coins: cast.yieldWhole,
    smelted: cast.yieldWhole + cast.drossWhole,
    // Historical bytes named pending Law 35c before ratification. They remain exact evidence;
    // served documentation, rather than a hash-breaking rewrite, must disclose that status.
    dross: { coins: cast.drossWhole, law: "35c — one in ten, minimum one, burned to no one" },
    minedBy: { fingerprint: cast.entityFp, label: entityLabel },
    house: { fingerprint: houseFp, label: houseLabel },
    vintage: cast.ts,
    logAtSmelt: { seq: event.seq, eventHash: event.hash, rulesetHash },
    lotAccounting: {
      schema: coinAssay.schema,
      consumption: "LIFO",
      bedrockManifestHash: coinAssay.bedrockManifestHash,
      consumedBase: assay.consumedBase.toString(),
      fragments: assay.fragments.map(fragment => ({
        lotId: fragment.lotId,
        amountBase: fragment.amountBase.toString(),
        origin: fragment.origin,
      })),
    },
    burn: `SMELT at seq ${event.seq}`,
  }
  const manifestJson = canonicalV2(manifest)
  return {
    profile: INGOT_MANIFEST_V2_PRE_RATIFICATION_PROFILE,
    manifest,
    manifestJson,
    manifestHash: createHash("sha256").update(manifestJson).digest("hex"),
  }
}

function buildLegacyV1(
  state: CoreState,
  event: AnyEventEnvelope,
  coinAssay: CoinAssayState,
  selected: LegacyV1Cast,
): ProjectedIngotManifest {
  const { cast } = castAndAssay(state, event, coinAssay)
  const entityLabel = state.actors[cast.entityFp]?.label ?? cast.entityFp.slice(0, 12)
  const house = state.houses[cast.houseId]
  const houseFingerprint = selected.houseIdentity === "fold-id"
    ? cast.houseId
    : house?.keyFp ?? cast.houseId
  // Exact JSON insertion order recovered from 7b4f7315 and the two surviving public rows. Unlike
  // v2 this historical format deliberately had no schema/ruleset field and claimed only a coarse
  // pointer to the sealed lot archive. Those limitations are preserved, not silently upgraded.
  const manifest = {
    coins: cast.yieldWhole,
    smelted: cast.yieldWhole + cast.drossWhole,
    dross: { coins: cast.drossWhole, law: "35c — one in ten, minimum one, burned to no one" },
    minedBy: { fingerprint: cast.entityFp, label: entityLabel },
    house: { fingerprint: houseFingerprint, label: house?.label ?? cast.houseId },
    vintage: cast.ts,
    logAtSmelt: { seq: event.seq, eventHash: event.hash },
    lots: null,
    lotProvenance:
      "BEDROCK — this cast is accounted at the log seq above, not by Amendment 9 lots. " +
      "The fold carries balances, not lots; per-lot assay for chain-era metal lives in the " +
      "sealed archive at or below block 24488, which is anchored on World Chain.",
    burn: `SMELT at seq ${event.seq}`,
  }
  const manifestJson = JSON.stringify(manifest)
  const manifestHash = createHash("sha256").update(manifestJson).digest("hex")
  if (manifestHash !== selected.manifestHash) {
    throw new Error(
      `retained v1 SMELT ingot:${event.seq} no longer reproduces its exact historical manifest`,
    )
  }
  return { profile: INGOT_MANIFEST_V1_STAGING_PROFILE, manifest, manifestJson, manifestHash }
}

export function buildProjectedIngotManifest(
  state: CoreState,
  event: AnyEventEnvelope,
  coinAssay: CoinAssayState,
  context: IngotManifestProjectionContext = {},
): ProjectedIngotManifest {
  const profile = ingotManifestProfileFor(event, context)
  if (profile === INGOT_MANIFEST_V2_PRE_RATIFICATION_PROFILE) {
    const built = buildV2(state, event, coinAssay)
    const preExport = preExportV2CastFor(event, context)
    if (preExport && built.manifestHash !== preExport.manifestHash) {
      throw new Error(`retained v2 SMELT ingot:${event.seq} no longer reproduces its exact historical manifest`)
    }
    return built
  }
  return buildLegacyV1(state, event, coinAssay, legacyCastFor(event, context))
}
