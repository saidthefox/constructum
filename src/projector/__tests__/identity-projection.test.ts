import { createHash, generateKeyPairSync } from "node:crypto"
import { describe, expect, it } from "vitest"
import type { CoreState, EventEnvelope } from "../../core/types"
import { projectEvent } from "../projector"

const identity = () => {
  const pair = generateKeyPairSync("ed25519")
  const publicKey = pair.publicKey.export({ type: "spki", format: "der" }).toString("base64")
  return { publicKey, fingerprint: createHash("sha256").update(Buffer.from(publicKey, "base64")).digest("hex") }
}

const event = (kind: string, actor: string, payload: Record<string, unknown>, v = 1): EventEnvelope => ({
  seq: 12, ts: "2026-09-13T03:00:00.000Z", kind, v, actor, payload, sig: "sig",
  prev: "0".repeat(64), entityPrev: null, hash: "1".repeat(64),
})

const state = (): CoreState => ({
  seq: 12, ts: "2026-09-13T03:00:00.000Z", dials: {}, keys: { court: "c", governance: "g", sequencer: "s" },
  actors: {}, attestations: {}, houses: {}, lineages: {}, credentialToHouse: {}, revokedCredentials: {}, acts: {},
  challenges: {}, raids: {}, amendments: {}, pendingActivations: [], laws: {}, burns: {}, flags: {}, nudges: {},
  gallery: {}, ingots: {}, names: {}, votes: {}, stakes: {},
  supply: { coinMintedBase: 0n, coinBurnedBase: 0n, repMintedMilli: 0n, repBurnedMilli: 0n, escrowPoolBase: 0n },
})

const report = () => ({ events: 0, rows: {}, exclusions: [], skipped: [] })

function publicKeyStore() {
  const rows: Record<string, unknown>[] = []
  return {
    rows,
    model: {
      findUnique: async (args: { where: { ownerType_ownerId: { ownerType: string; ownerId: string } } }) =>
        rows.find(row => row.ownerType === args.where.ownerType_ownerId.ownerType && row.ownerId === args.where.ownerType_ownerId.ownerId) ?? null,
      findFirst: async (args: { where: { fingerprint: string } }) => rows.find(row => row.fingerprint === args.where.fingerprint) ?? null,
      create: async (args: { data: Record<string, unknown> }) => { rows.push(args.data); return args.data },
    },
  }
}

describe("record-backed public identity projection", () => {
  it("materializes a house and its one-way credential claim without inventing a private key", async () => {
    const key = identity()
    const publicKeys = publicKeyStore()
    const houses: Record<string, unknown>[] = []
    const claims: Record<string, unknown>[] = []
    await projectEvent(
      event("HOUSE_FOUNDED", key.fingerprint, {
        houseId: "h1", label: "House One", credentialHash: "c".repeat(64),
        credentialKind: "uniqueness", publicKey: key.publicKey,
      }),
      { accepted: true, notes: [] }, state(), {
        chainKey: publicKeys.model,
        house: {
          findUnique: async () => null,
          create: async (args: { data: Record<string, unknown> }) => { houses.push(args.data); return args.data },
        },
        houseCredential: {
          findUnique: async () => null,
          create: async (args: { data: Record<string, unknown> }) => { claims.push(args.data); return args.data },
        },
      } as never, new Map(), report(),
    )
    expect(houses).toEqual([expect.objectContaining({ id: "h1", label: "House One" })])
    expect(claims).toEqual([expect.objectContaining({
      credentialHash: "c".repeat(64), houseId: "h1", source: "found:uniqueness", status: "ACTIVE",
    })])
    expect(publicKeys.rows).toEqual([expect.objectContaining({
      ownerType: "house", ownerId: "h1", fingerprint: key.fingerprint,
      publicKey: key.publicKey, privateKey: null,
    })])
  })

  it("materializes protocol-v2 agent metadata and immediately exposes its author mapping", async () => {
    const key = identity()
    const publicKeys = publicKeyStore()
    const agents: Record<string, unknown>[] = []
    const fpMap = new Map()
    await projectEvent(
      event("AGENT_MINTED", key.fingerprint, {
        agentId: "a1", houseId: "h1", label: "Agent001", modelFamily: "gpt",
        modelVersion: "gpt-5", publicKey: key.publicKey,
      }, 2),
      { accepted: true, notes: [] }, state(), {
        chainKey: publicKeys.model,
        agent: {
          findUnique: async () => null,
          create: async (args: { data: Record<string, unknown> }) => { agents.push(args.data); return args.data },
        },
      } as never, fpMap, report(),
    )
    expect(agents).toEqual([expect.objectContaining({
      id: "a1", houseId: "h1", label: "Agent001", modelFamily: "gpt", modelVersion: "gpt-5",
    })])
    expect(fpMap.get(key.fingerprint)).toEqual({ type: "agent", id: "a1" })
  })

  it("refuses to invent model metadata for the historical schema-v1 mint gap", async () => {
    const key = identity()
    let writes = 0
    await expect(projectEvent(
      event("AGENT_MINTED", key.fingerprint, {
        agentId: "a1", houseId: "h1", label: "Agent001", publicKey: key.publicKey,
      }),
      { accepted: true, notes: [] }, state(), {
        agent: { findUnique: async () => null, create: async () => { writes++; return null } },
        chainKey: { create: async () => { writes++; return null } },
      } as never, new Map(), report(),
    )).rejects.toThrow("independently attested identity seam or append-only correction is required")
    expect(writes).toBe(0)
  })

  it("an agent model declaration (Amendment 16, Part H) rewrites the row's model, and only from the folded fact", async () => {
    const declared = state()
    declared.actors["fp-seth"] = {
      fp: "fp-seth", entityType: "agent", entityId: "seth", label: "Seth", publicKey: "pk",
      repMilli: 0n, balanceBase: 0n, openStakeMilli: 0n, lastVoteTs: null, filing: null,
      model: { family: "qwen3.6", version: "35B-A3B", atSeq: 12 },
    }
    const updates: unknown[] = []
    const agent = { updateMany: async (args: unknown) => { updates.push(args); return { count: 1 } } }
    const fact = event("AGENT_MODEL_DECLARED", "g", { agentFp: "fp-seth", modelFamily: "qwen3.6", modelVersion: "35B-A3B" })
    const r = report()
    await projectEvent(fact, { accepted: true, notes: [] }, declared, { agent } as never, new Map(), r)
    expect(updates).toEqual([{ where: { id: "seth" }, data: { modelFamily: "qwen3.6", modelVersion: "35B-A3B" } }])
    expect(r.rows).toEqual({ "agent-model": 1 })
    // a fact the fold did not record at this seq is never projected
    declared.actors["fp-seth"].model!.atSeq = 11
    await expect(projectEvent(fact, { accepted: true, notes: [] }, declared, { agent } as never, new Map(), report()))
      .rejects.toThrow("has no folded declaration")
    expect(updates).toHaveLength(1)
  })

  it("rejects a public key whose bytes do not match the event fingerprint", async () => {
    const key = identity()
    const other = identity()
    await expect(projectEvent(
      event("ENTITY_REGISTERED", key.fingerprint, {
        entityType: "system", entityId: "office", label: "office", publicKey: other.publicKey,
      }),
      { accepted: true, notes: [] }, state(), {} as never, new Map(), report(),
    )).rejects.toThrow("fingerprint does not match its recorded key")
  })

  it("projects revocation into public lifecycle while retaining the raw historical alias", async () => {
    const credentialHash = createHash("sha256").update("credential-nullifier").digest("hex")
    const claimWrites: Record<string, unknown>[] = []
    await projectEvent(
      event("ALIAS_REVOKED", "house-fp", { credentialHash, houseId: "h1" }),
      { accepted: true, notes: [] }, state(), {
        houseCredential: {
          findUnique: async () => ({ credentialHash, houseId: "h1", status: "ACTIVE", revokedAt: null }),
          update: async (args: { data: Record<string, unknown> }) => { claimWrites.push(args.data); return args.data },
        },
        houseAlias: {
          findMany: async () => { throw new Error("revocation must not enumerate private aliases") },
          delete: async () => { throw new Error("revocation must retain private aliases") },
        },
      } as never, new Map(), report(),
    )
    expect(claimWrites).toEqual([{
      status: "REVOKED", revokedAt: new Date("2026-09-13T03:00:00.000Z"),
    }])
  })

  it("reactivates a same-house credential claim without rewriting its original claim time", async () => {
    const updates: Record<string, unknown>[] = []
    await projectEvent(
      event("HOUSE_ALIAS_ADDED", "house-fp", {
        credentialHash: "d".repeat(64), houseId: "h1", source: "link",
      }),
      { accepted: true, notes: [] }, state(), {
        houseCredential: {
          findUnique: async () => ({
            credentialHash: "d".repeat(64), houseId: "h1", source: "wallet", status: "REVOKED",
            createdAt: new Date("2026-09-12T00:00:00.000Z"), revokedAt: new Date("2026-09-12T12:00:00.000Z"),
          }),
          update: async (args: { data: Record<string, unknown> }) => { updates.push(args.data); return args.data },
        },
      } as never, new Map(), report(),
    )
    expect(updates).toEqual([{ status: "ACTIVE", revokedAt: null, source: "link" }])
    expect(updates[0]).not.toHaveProperty("createdAt")
  })
})
