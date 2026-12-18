import { describe, expect, it } from "vitest"
import { createHash, generateKeyPairSync } from "node:crypto"
import { stateHashOf } from "../../core/canonical"
import { LogSim } from "../../core/sequencer"
import type { Candidate, EventEnvelope } from "../../core/types"
import type { ExecutionResolverV1 } from "../../core/verify"
import { applyEvent, evolveV1, fold, initState } from "../../core/reducer"
import { cand } from "../../core/__tests__/harness"
import { projectLog } from "../projector"

/** Synthetic records are not allowed to borrow a production/staging v1 compatibility profile.
 * This explicit bootstrap binds current test execution to the fixture's exact genesis and head. */
const resolveFixtureV1: ExecutionResolverV1 = events => {
  const genesis = events[0] as EventEnvelope | undefined
  const head = events.at(-1) as EventEnvelope | undefined
  if (!genesis || !head || events.some(event => "protocol" in event)) return null
  const state = fold(events as EventEnvelope[]).state
  return {
    commitment: {
      profile: "systema.protocol-v1.projector-test-bootstrap.v1",
      claim: "explicit-bootstrap",
      rulesetHash: "f".repeat(64),
      recordGenesisHash: genesis.hash,
      through: {
        seq: head.seq,
        hash: head.hash,
        stateHashV: 2,
        stateHash: stateHashOf(state),
      },
    },
    initState,
    admitFactV1: applyEvent,
    evolveFactV1: evolveV1,
  }
}

describe("batch projection retained-law preflight", () => {
  it("writes no projection row when the complete selected record does not verify", async () => {
    const sim = new LogSim({
      ts: "2027-01-01T00:00:00.000Z",
      keys: { court: "court", governance: "gov", sequencer: "seq" },
    })
    const candidate: Candidate = {
      kind: "DIAL_SET", v: 1, actor: "gov",
      payload: { key: "PREFLIGHT_FIXTURE", value: true }, sig: "fixture",
    }
    const submitted = sim.submit(candidate, "2027-01-01T00:01:00.000Z")
    if (!submitted.accepted) throw new Error(submitted.reason)
    const events = sim.events.map(event => event.seq === 1 ? { ...event, hash: "0".repeat(64) } : event)

    let projectionWrites = 0
    const db = {
      chainKey: { findMany: async () => [] },
      judgeVote: { findMany: async () => [] },
      // Any mutation is a projection write for this fixture.
      dial: { upsert: async () => { projectionWrites++; return null } },
    }

    await expect(projectLog(events, fold([sim.events[0]]).state, db as never))
      .rejects.toThrow("retained-ruleset replay preflight failed at seq 1: hash mismatch")
    expect(projectionWrites).toBe(0)
  })

  it("propagates a batch projection write failure instead of reporting success", async () => {
    const key = () => {
      const pair = generateKeyPairSync("ed25519")
      const publicKey = pair.publicKey.export({ type: "spki", format: "der" }).toString("base64")
      return { publicKey, fingerprint: createHash("sha256").update(Buffer.from(publicKey, "base64")).digest("hex") }
    }
    const houseKey = key()
    const userKey = key()
    const sim = new LogSim({
      ts: "2027-03-01T00:00:00.000Z", keys: { court: "court", governance: "gov", sequencer: "seq" },
    })
    const submit = (candidate: Candidate, minute: number) => {
      const result = sim.submit(candidate, `2027-03-01T00:0${minute}:00.000Z`)
      if (!result.accepted) throw new Error(result.reason)
    }
    submit(cand("HOUSE_FOUNDED", houseKey.fingerprint, {
      houseId: "h1", label: "house", credentialHash: "credential-hash",
      credentialKind: "uniqueness", publicKey: houseKey.publicKey,
    }), 1)
    submit(cand("ENTITY_REGISTERED", userKey.fingerprint, {
      entityType: "user", entityId: "u1", label: "user", publicKey: userKey.publicKey, houseId: "h1",
    }), 2)
    submit(cand("ACT_FILED", userKey.fingerprint, {
      actKind: "ENTRY", actId: "act-1", contentHash: "ch", name: "construct", scope: "scope",
    }), 3)
    submit(cand("GALLERY_VERDICT", userKey.fingerprint, {
      targetType: "ENTRY", targetId: "act-1", verdict: "ADVANCE", identityHash: "1".repeat(64),
    }), 4)
    const genesis = fold([sim.events[0]]).state
    const callerSnapshot = structuredClone(genesis)
    const keys: Record<string, unknown>[] = []
    const credentials: Record<string, unknown>[] = []
    const db = {
      chainKey: {
        findMany: async () => keys,
        findUnique: async (args: { where: { ownerType_ownerId: { ownerType: string; ownerId: string } } }) =>
          keys.find(row => row.ownerType === args.where.ownerType_ownerId.ownerType && row.ownerId === args.where.ownerType_ownerId.ownerId) ?? null,
        findFirst: async (args: { where: { fingerprint: string } }) => keys.find(row => row.fingerprint === args.where.fingerprint) ?? null,
        create: async (args: { data: Record<string, unknown> }) => { keys.push(args.data); return args.data },
      },
      judgeVote: { findMany: async () => [] },
      house: { findUnique: async () => null, create: async (args: unknown) => args },
      houseCredential: {
        findUnique: async (args: { where: { credentialHash: string } }) =>
          credentials.find(row => row.credentialHash === args.where.credentialHash) ?? null,
        create: async (args: { data: Record<string, unknown> }) => { credentials.push(args.data); return args.data },
      },
      user: { findUnique: async () => null, create: async (args: unknown) => args },
      entry: { upsert: async (args: unknown) => args },
      label: {
        findFirst: async () => null,
        create: async (args: unknown) => args,
      },
      contribution: {
        findMany: async () => [],
        create: async (args: unknown) => args,
      },
      galleryVote: { upsert: async () => { throw new Error("synthetic swallowed failure") } },
    }

    let mutatedCallerEvidence = false
    await expect(projectLog(sim.events, callerSnapshot, db as never, Number.POSITIVE_INFINITY, {
      resolveV1Execution: events => {
        // Retained resolution is asynchronous in production. Mutating the caller's source while
        // it runs must not change either the record or snapshot used by projection.
        if (!mutatedCallerEvidence) {
          mutatedCallerEvidence = true
          ;(sim.events[3].payload as Record<string, unknown>).actId = "caller-tampered-act"
          Object.defineProperty(callerSnapshot, "votes", {
            configurable: true,
            get: () => { throw new Error("projector reread the caller-owned snapshot") },
          })
        }
        expect(Object.isFrozen(events)).toBe(true)
        expect(Object.isFrozen(events[3].payload)).toBe(true)
        return resolveFixtureV1(events)
      },
    }))
      .rejects.toThrow("synthetic swallowed failure")
    expect(mutatedCallerEvidence).toBe(true)
  })
})
