import { describe, expect, it } from "vitest"
import { createHash, generateKeyPairSync } from "node:crypto"
import { projectEvent } from "../projector"
import type { CoreState, EventEnvelope, EventEnvelopeV2, Outcome } from "../../core/types"
import { computeChallengeContentHash, computeContentHash } from "../../lib/contentHash"
import { galleryIdentityProjection } from "../../lib/galleryIdentityProjection"

const event = (kind = "TICK", payload: Record<string, unknown> = {}): EventEnvelope => ({
  seq: 12, ts: "2026-08-20T12:00:00.000Z", kind, v: 1, actor: "fp-a",
  payload, sig: "sig", prev: "0".repeat(64), entityPrev: null, hash: "1".repeat(64),
})

const eventV2 = (kind: string, payload: Record<string, unknown>, factVersion?: number): EventEnvelopeV2 => ({
  protocol: 2,
  seq: 12,
  ts: "2026-08-20T12:00:00.000Z",
  kind,
  v: factVersion ?? (kind === "NUDGE_PLACED" ? 2 : 1),
  actor: "fp-house-signer",
  payload,
  cause: {
    command: {
      protocol: 2, id: "nudge-12", command: "PlaceNudge", v: 1,
      actor: "fp-house-signer", payload, sig: "sig",
    },
    eventIndex: 0,
    rulesetHash: "a".repeat(64),
  },
  prev: "0".repeat(64), entityPrev: null, hash: "1".repeat(64),
})

function state(): CoreState {
  return {
    seq: 12, ts: "2026-08-20T12:00:00.000Z", dials: {}, keys: { court: "c", governance: "g", sequencer: "s" },
    actors: {}, attestations: {}, houses: {}, lineages: {}, credentialToHouse: {}, revokedCredentials: {}, acts: {}, challenges: {}, raids: {},
    amendments: {}, pendingActivations: [], laws: {}, burns: {}, flags: {}, nudges: {}, gallery: {}, ingots: {}, names: {}, votes: {}, stakes: {},
    supply: { coinMintedBase: 0n, coinBurnedBase: 0n, repMintedMilli: 0n, repBurnedMilli: 0n, escrowPoolBase: 0n },
  }
}

const report = () => ({ events: 0, rows: {}, exclusions: [], skipped: [] })

const identity = () => {
  const pair = generateKeyPairSync("ed25519")
  const publicKey = pair.publicKey.export({ type: "spki", format: "der" }).toString("base64")
  return {
    publicKey,
    fingerprint: createHash("sha256").update(Buffer.from(publicKey, "base64")).digest("hex"),
  }
}

describe("projection has one target and shape truth", () => {
  it("projects the filing hash and authorship into its contribution", async () => {
    const contributions: Record<string, unknown>[] = []
    const contentHash = "c".repeat(64)
    const provenance = { model: "judge-v1", prompt: "file-entry" }
    await projectEvent(
      event("ACT_FILED", {
        actKind: "ENTRY", actId: "entry-1", name: "Signal", scope: "an observable quantity",
        contentHash, provenance,
      }),
      { accepted: true, notes: [] }, state(), {
        entry: { upsert: async (args: unknown) => args },
        label: { findFirst: async () => null, create: async (args: unknown) => args },
        contribution: {
          findMany: async () => [],
          create: async (args: { data: Record<string, unknown> }) => { contributions.push(args.data); return args.data },
        },
      } as never, new Map([["fp-a", { type: "agent", id: "a1" }]]), report(),
    )
    expect(contributions).toEqual([expect.objectContaining({
      actType: "NEW_ENTRY", actId: "entry-1", authorAgentId: "a1", contentHash,
      provenance: { ...provenance, projected: true }, createdAt: new Date(event().ts),
    })])
  })

  it("projects the one filing's definition from its ENTRY fact: its row, version 1, PENDING, and its own contribution (Amendment 17 Part K)", async () => {
    const created: Record<string, Record<string, unknown>[]> = {}
    const folded = state()
    folded.acts["entry-1"] = { id: "entry-1", kind: "ENTRY", authorFp: "fp-a", status: "PROVISIONAL", filedSeq: 12, contentHash: "e", nameNorm: "signal", filingDefinitionId: "def-1" }
    folded.acts["def-1"] = { id: "def-1", kind: "DEFINITION", authorFp: "fp-a", status: "PROVISIONAL", filedSeq: 12, contentHash: "d", entryId: "entry-1", version: 1, filingParentId: "entry-1" }
    const table = (name: string) => new Proxy({}, {
      get: (_, method: string) => async (args: { data?: Record<string, unknown> }) => {
        if (method === "create") { (created[name] ??= []).push(args.data!); return args.data }
        if (method === "findMany") return []
        if (method === "findUnique" || method === "findFirst") return null
        return method === "upsert" ? {} : { count: 1 }
      },
    })
    const prisma = new Proxy({}, { get: (_, name: string) => table(name) })
    const payload = {
      actKind: "ENTRY", actId: "entry-1", name: "signal", scope: "s", contentHash: "e", provenance: { model: "m" },
      definition: { actId: "def-1", contentHash: "d", body: "carves it [formal: x | substrate: mind | horizon: hours | explicit: no]" },
    }
    await projectEvent(event("ACT_FILED", payload), { accepted: true, notes: [] }, folded, prisma as never, new Map([["fp-a", { type: "agent", id: "a1" }]]), report())
    expect(created.definition).toEqual([{
      id: "def-1", entryId: "entry-1", version: 1, body: payload.definition.body, provenance: { model: "m", projected: true },
      contentHash: "d", status: "PENDING", createdAt: new Date(event().ts),
    }])
    expect(created.contribution.map(row => [row.actType, row.actId, row.contentHash])).toEqual([["NEW_ENTRY", "entry-1", "e"], ["DEFINITION", "def-1", "d"]])
    // a fact whose definition disagrees with the fold is a projector bug, and stops the projection
    await expect(projectEvent(event("ACT_FILED", { ...payload, definition: { ...payload.definition, actId: "other" } }),
      { accepted: true, notes: [] }, folded, prisma as never, new Map([["fp-a", { type: "agent", id: "a1" }]]), report()))
      .rejects.toThrow("its one filing's definition def-1 disagrees with the fact that carried it")
    // with the dial absent the fold seats no dependent, and an entry fact projects one entry, as before
    const plain = state()
    plain.acts["entry-2"] = { id: "entry-2", kind: "ENTRY", authorFp: "fp-a", status: "PROVISIONAL", filedSeq: 12, contentHash: "e", nameNorm: "other" }
    delete created.definition
    await projectEvent(event("ACT_FILED", { ...payload, actId: "entry-2", name: "other" }), { accepted: true, notes: [] }, plain, prisma as never, new Map([["fp-a", { type: "agent", id: "a1" }]]), report())
    expect(created.definition).toBeUndefined()
  })

  it("writes a flag on the one filing's definition on its entry, where the fold counts it (Amendment 17 Part K item 2)", async () => {
    const folded = state()
    folded.actors["fp-a"] = { fp: "fp-a", entityType: "agent", entityId: "a1", label: "a", publicKey: "", repMilli: 7000n, balanceBase: 0n, openStakeMilli: 0n, lastVoteTs: null, filing: null }
    folded.acts["entry-1"] = { id: "entry-1", kind: "ENTRY", authorFp: "fp-b", status: "PROVISIONAL", filedSeq: 11, contentHash: "e", nameNorm: "signal", filingDefinitionId: "def-1" }
    folded.acts["def-1"] = { id: "def-1", kind: "DEFINITION", authorFp: "fp-b", status: "PROVISIONAL", filedSeq: 11, contentHash: "d", entryId: "entry-1", version: 1, filingParentId: "entry-1" }
    folded.flags["entry-1"] = { "fp-a": { weightMilli: 7000n, ts: event().ts } }
    const writes: Array<[string, Record<string, unknown>]> = []
    const prisma = {
      coherenceFlag: {
        findFirst: async (args: { where: Record<string, unknown> }) => { writes.push(["find", args.where]); return null },
        create: async (args: { data: Record<string, unknown> }) => { writes.push(["create", args.data]); return args.data },
      },
    }
    await projectEvent(event("FLAG_FILED", { targetType: "DEFINITION", targetId: "def-1", reasoning: "names nothing" }),
      { accepted: true, notes: [] }, folded, prisma as never, new Map([["fp-a", { type: "agent", id: "a1" }]]), report())
    expect(writes).toEqual([
      ["find", { targetType: "ENTRY", targetId: "entry-1", agentId: "a1" }],
      ["create", expect.objectContaining({ targetType: "ENTRY", targetId: "entry-1", agentId: "a1", weight: 7, status: "OPEN" })],
    ])
  })

  it("projects a correction (Amendment 17 Part O item 2): its challenge row and its own row at filing; once upheld, its fact and the shown text", async () => {
    const BODY = "Carves it.\ne.g.: ext4; XFS\n[formal: res | substrate: mind | horizon: hours | explicit: no]"
    const writes: Array<[string, string, Record<string, unknown>]> = []
    const table = (name: string) => new Proxy({}, {
      get: (_, method: string) => async (args: { data?: Record<string, unknown>; where?: Record<string, unknown>; select?: Record<string, unknown> }) => {
        if (method === "create" || method === "updateMany") writes.push([name, method, args.data!])
        if (method === "findUnique") return name === "definition" ? { body: BODY } : name === "challenge" && args.select?.parkedAt ? { parkedAt: null } : null
        if (method === "findMany") return []
        return method === "updateMany" ? { count: 1 } : args.data
      },
    })
    const prisma = new Proxy({}, { get: (_, name: string) => table(name) })
    const folded = state()
    folded.acts["def-1"] = { id: "def-1", kind: "DEFINITION", authorFp: "fp-b", status: "ACCEPTED", filedSeq: 5, contentHash: "d", entryId: "e-1", version: 1 }
    folded.challenges["c-1"] = {
      id: "c-1", targetType: "DEFINITION", targetId: "def-1", mode: "CORRECT", authorFp: "fp-a", status: "PENDING", filedSeq: 12,
      correction: { part: "horizon", value: "centuries", valueHash: "h-new" }, voidsWithTarget: true,
    }
    const filed = { targetType: "DEFINITION", targetId: "def-1", mode: "CORRECT", correction: { part: "horizon", value: "centuries" }, reasoning: "[6 trailer: horizon]" }
    await projectEvent(event("CONTEST_FILED", filed), { accepted: true, notes: ["challenge opened c-1"] }, folded, prisma as never, new Map([["fp-a", { type: "agent", id: "a1" }]]), report())
    const challengeRow = writes.find(([n, m]) => n === "challenge" && m === "create")![2]
    expect(challengeRow).toMatchObject({ id: "c-1", mode: "CORRECT", targetId: "def-1" })
    expect(challengeRow.contentHash).toBe(computeChallengeContentHash({
      targetType: "DEFINITION", targetId: "def-1", challengeType: "OUT_OF_SCOPE", reasoning: filed.reasoning, mode: "CORRECT", correction: { part: "horizon", value: "centuries" },
    }))
    expect(writes.find(([n, m]) => n === "correction" && m === "create")![2]).toEqual({
      id: "c-1", targetType: "DEFINITION", targetId: "def-1", part: "horizon", proposed: "centuries", valueHash: "h-new", status: "PENDING", createdAt: new Date(event().ts),
    })
    // upheld: the fold's fact and the body as filed with the correction applied
    writes.length = 0
    folded.challenges["c-1"].status = "ACCEPTED"
    folded.acts["def-1"].corrections = [{ challengeId: "c-1", part: "horizon", valueHash: "h-new", replacedHash: "h-old", atSeq: 12 }]
    await projectEvent(event("COURT_RULING", { targetType: "CHALLENGE", targetId: "c-1", ruling: "ACCEPTED" }),
      { accepted: true, notes: [], fx: [{ t: "screen-status", id: "c-1", kind: "CHALLENGE", status: "ACCEPTED" }, { t: "act-sync", id: "def-1", kind: "DEFINITION" }] },
      folded, prisma as never, new Map([["fp-a", { type: "agent", id: "a1" }]]), report())
    expect(writes.find(([n]) => n === "correction")![2]).toEqual({
      status: "ACCEPTED", replacedHash: "h-old", upheldSeq: 12, upheldAt: new Date(event().ts),
      shown: "Carves it.\ne.g.: ext4; XFS\n[formal: res | substrate: mind | horizon: centuries | explicit: no]",
    })
    // a referent correction rewrites the entry row's referent; an entry never corrected is written as before
    writes.length = 0
    folded.acts["e-1"] = { id: "e-1", kind: "ENTRY", authorFp: "fp-b", status: "ACCEPTED", filedSeq: 0, contentHash: "e", referent: "CONCEPT", corrections: [{ challengeId: "c-2", part: "referent", valueHash: "x", replacedHash: "y", atSeq: 13 }] }
    folded.acts["e-2"] = { id: "e-2", kind: "ENTRY", authorFp: "fp-b", status: "ACCEPTED", filedSeq: 0, contentHash: "e" }
    await projectEvent(event("TICK"), { accepted: true, notes: [], fx: [{ t: "act-sync", id: "e-1", kind: "ENTRY" }, { t: "act-sync", id: "e-2", kind: "ENTRY" }] },
      folded, prisma as never, new Map(), report())
    expect(writes.filter(([n]) => n === "entry").map(([, , data]) => data)).toEqual([{ status: "ACCEPTED", referent: "CONCEPT" }, { status: "ACCEPTED" }])
  })

  it("refuses an existing contribution that disagrees with its filing fact", async () => {
    await expect(projectEvent(
      event("ACT_FILED", {
        actKind: "EDGE", actId: "edge-1", fromEntryId: "entry-a", toEntryId: "entry-b",
        edgeType: "DEPENDS_ON", contentHash: "d".repeat(64), provenance: { model: "judge-v1" },
      }),
      { accepted: true, notes: [] }, state(), {
        edge: { upsert: async (args: unknown) => args },
        contribution: { findMany: async () => [{
          authorAgentId: "different-agent", authorUserId: null, contentHash: "d".repeat(64),
          provenance: { model: "judge-v1", projected: true }, createdAt: new Date(event().ts),
        }] },
      } as never, new Map([["fp-a", { type: "agent", id: "a1" }]]), report(),
    )).rejects.toThrow("contribution EDGE:edge-1 disagrees with ACT_FILED")
  })

  it("derives a challenge content hash from the exact filed evidence", async () => {
    const created: Record<string, unknown>[] = []
    const folded = state()
    const challengeId = "challenge:ENTRY:entry-1:12"
    const replacementSpec = {
      canonicalName: "clearer-entry",
      scopeJustification: "separates the referent",
      definitionBody: "the corrected carving",
    }
    folded.challenges[challengeId] = {
      id: challengeId, targetType: "ENTRY", targetId: "entry-1", mode: "REPLACE",
      authorFp: "fp-a", status: "PENDING", filedSeq: 12, replacementSpec,
    }
    const payload = {
      targetType: "ENTRY", targetId: "entry-1", defect: "OUT_OF_SCOPE",
      reasoning: "the current entry conflates two referents", mode: "REPLACE", replacementSpec,
    }
    await projectEvent(
      event("CONTEST_FILED", payload),
      { accepted: true, notes: [`challenge opened ${challengeId}`] }, folded, {
        challenge: {
          findUnique: async () => null,
          create: async (args: { data: Record<string, unknown> }) => { created.push(args.data); return args.data },
        },
      } as never, new Map([["fp-a", { type: "agent", id: "a1" }]]), report(),
    )
    expect(created).toHaveLength(1)
    expect(created[0]).toMatchObject({
      id: challengeId,
      contentHash: computeContentHash({
        targetType: "ENTRY", targetId: "entry-1", challengeType: "OUT_OF_SCOPE",
        reasoning: "the current entry conflates two referents", mode: "REPLACE", replacementSpec,
      }),
    })
    expect(created[0].contentHash).not.toBe("projected")
  })

  it("seats a drafted ENTRY successor's referent from the fold, THING where it carries none (Amendment 17 Part O item 5)", async () => {
    for (const referent of ["CONCEPT", "WORD", undefined] as const) {
      const entries: Record<string, unknown>[] = []
      const folded = state()
      const cid = "challenge:ENTRY:entry-1:12"
      folded.actors["fp-a"] = {
        fp: "fp-a", entityType: "agent", entityId: "a1", label: "A", publicKey: "k", repMilli: 0n, balanceBase: 0n,
        openStakeMilli: 0n, lastVoteTs: null, filing: null,
      } as never
      folded.challenges[cid] = {
        id: cid, targetType: "ENTRY", targetId: "entry-1", mode: "REPLACE", authorFp: "fp-a", status: "ACCEPTED", filedSeq: 11,
        // the projection reads the fold's seated act, never the spec's key
        replacementSpec: { canonicalName: "clearer-entry", scopeJustification: "s", definitionBody: "b", referent: "WORD" },
        ...(referent ? { successorReferent: referent } : {}),
      }
      folded.acts[`succ:${cid}`] = {
        id: `succ:${cid}`, kind: "ENTRY", authorFp: "fp-a", status: "ACCEPTED", filedSeq: 12,
        contentHash: `replace:${cid}`, nameNorm: "clearer-entry", ...(referent ? { referent } : {}),
      }
      // a fresh database: nothing to find, every write lands once; this test reads the Entry row created
      const table = (name: string) => new Proxy({}, {
        get: (_, method: string) => async (args: { data?: Record<string, unknown> }) => {
          if (name === "entry" && method === "create") { entries.push(args.data!); return args.data }
          if (method === "findMany") return []
          if (method === "findUnique" || method === "findFirst") return null
          return method === "create" ? args.data : { count: 1 }
        },
      })
      const prisma = new Proxy({}, { get: (_, name: string) => table(name) })
      await projectEvent(
        // the seating effect alone, as the fact that crosses the screen carries it (here on a tick)
        event("TICK"),
        { accepted: true, notes: [], fx: [{ t: "act-status", id: `succ:${cid}`, kind: "ENTRY", status: "ACCEPTED" }] } as Outcome,
        folded, prisma as never, new Map([["fp-a", { type: "agent", id: "a1" }]]), report(),
      )
      expect(entries.map(row => row.referent), String(referent)).toEqual([referent ?? "THING"])
    }
  })

  it("projects exactly the v2 nudge hand chosen by the retained fold", async () => {
    const identityHash = "d".repeat(64)
    const folded = state()
    folded.nudges["nudge:12"] = {
      id: "nudge:12", targetType: "ENTRY", targetId: "entry-1", identityFp: "fp-house-signer",
      snapshot: "PROVISIONAL|att:false|defs:0|edges:0", placedTs: eventV2("NUDGE_PLACED", {}).ts, status: "ACTIVE",
    }
    const lookedUp: Record<string, unknown>[] = []
    const created: Record<string, unknown>[] = []
    const client = {
      nudge: {
        findFirst: async (args: { where: Record<string, unknown> }) => { lookedUp.push(args.where); return null },
        create: async (args: { data: Record<string, unknown> }) => { created.push(args.data); return args.data },
      },
    }
    await projectEvent(
      eventV2("NUDGE_PLACED", {
        targetType: "ENTRY", targetId: "entry-1", identityHash,
      }),
      { accepted: true, notes: [] }, folded, client as never, new Map(), report(),
    )
    expect(lookedUp).toEqual([{
      identity: "fp-house-signer", targetId: "entry-1", createdAt: new Date("2026-08-20T12:00:00.000Z"),
    }])
    expect(created).toEqual([expect.objectContaining({
      id: "nudge:12", identity: "fp-house-signer", placedState: "PROVISIONAL|att:false|defs:0|edges:0",
    })])
    expect(created[0]).not.toMatchObject({ identity: identityHash })
  })

  it("retains the signing actor as a protocol-v1 nudge's historical identity", async () => {
    const folded = state()
    folded.nudges["nudge:12"] = {
      id: "nudge:12", targetType: "ENTRY", targetId: "entry-1", identityFp: "fp-a",
      snapshot: "PROVISIONAL|att:false|defs:0|edges:0", placedTs: event().ts, status: "ACTIVE",
    }
    const created: Record<string, unknown>[] = []
    const client = {
      nudge: {
        findFirst: async () => null,
        create: async (args: { data: Record<string, unknown> }) => { created.push(args.data); return args.data },
      },
    }
    await projectEvent(
      event("NUDGE_PLACED", { targetType: "ENTRY", targetId: "entry-1" }),
      { accepted: true, notes: [] }, folded, client as never, new Map(), report(),
    )
    expect(created).toEqual([expect.objectContaining({ identity: "fp-a" })])
  })

  it("retains the actor for a historical schema-v1 nudge inside a protocol-v2 envelope", async () => {
    const folded = state()
    folded.nudges["nudge:12"] = {
      id: "nudge:12", targetType: "ENTRY", targetId: "entry-1", identityFp: "fp-house-signer",
      snapshot: "PROVISIONAL|att:false|defs:0|edges:0", placedTs: event().ts, status: "ACTIVE",
    }
    const created: Record<string, unknown>[] = []
    const client = {
      nudge: {
        findFirst: async () => null,
        create: async (args: { data: Record<string, unknown> }) => { created.push(args.data); return args.data },
      },
    }
    await projectEvent(
      eventV2("NUDGE_PLACED", { targetType: "ENTRY", targetId: "entry-1" }, 1),
      { accepted: true, notes: [] }, folded, client as never, new Map(), report(),
    )
    expect(created).toEqual([expect.objectContaining({ identity: "fp-house-signer" })])
  })

  it("transcribes a folded nudge return on the clock fact that caused it", async () => {
    const writes: Record<string, unknown>[] = []
    const folded = state()
    folded.nudges["nudge:9"] = {
      id: "nudge:9", targetType: "ENTRY", targetId: "entry-1", identityFp: "fp-a",
      snapshot: "before", placedTs: "2026-08-20T10:00:00.000Z", status: "RESOLVED",
    }
    const client = {
      nudge: {
        findUnique: async () => ({
          id: "nudge:9", identity: "fp-a", targetId: "entry-1", status: "ACTIVE",
          createdAt: new Date("2026-08-20T10:00:00.000Z"),
        }),
        update: async (args: Record<string, unknown>) => { writes.push(args); return args },
      },
    }
    await projectEvent(event("TICK"), { accepted: true, notes: [] }, folded, client as never, new Map(), report())
    expect(writes).toEqual([{
      where: { id: "nudge:9" },
      data: { status: "RESOLVED", resolvedAt: new Date("2026-08-20T12:00:00.000Z") },
    }])
  })

  it("refuses to project a v2 nudge without its canonical hand identity", async () => {
    const client = { nudge: { findFirst: async () => null } }
    const folded = state()
    folded.nudges["nudge:12"] = {
      id: "nudge:12", targetType: "ENTRY", targetId: "entry-1", identityFp: "",
      snapshot: "PROVISIONAL|att:false|defs:0|edges:0", placedTs: eventV2("NUDGE_PLACED", {}).ts, status: "ACTIVE",
    }
    await expect(projectEvent(
      eventV2("NUDGE_PLACED", { targetType: "ENTRY", targetId: "entry-1" }),
      { accepted: true, notes: [] }, folded, client as never, new Map(), report(),
    )).rejects.toThrow("has no canonical folded hand identity")
  })

  it("clears stale gallery reasoning and derives target kind from the canonical fold", async () => {
    const writes: Record<string, unknown>[] = []
    const client = {
      galleryVote: { upsert: async (args: Record<string, unknown>) => { writes.push(args); return args } },
    }
    const folded = state()
    folded.acts["entry-1"] = {
      id: "entry-1", kind: "ENTRY", authorFp: "fp-a", status: "PROVISIONAL", filedSeq: 1,
      contentHash: "c".repeat(64),
    }
    await projectEvent(
      event("GALLERY_VERDICT", { targetType: "EDGE", targetId: "entry-1", identityHash: "hand", verdict: "STRIKE" }),
      { accepted: true, notes: [] }, folded, client as never, new Map(), report(),
    )
    const safeIdentity = galleryIdentityProjection("hand")
    expect(writes[0]).toMatchObject({
      where: { identity_targetType_targetId: { identity: "hand", targetType: "ENTRY", targetId: "entry-1" } },
      update: { identityHash: safeIdentity, verdict: "STRIKE", reasoning: null },
      create: { identity: "hand", identityHash: safeIdentity, targetType: "ENTRY", targetId: "entry-1" },
    })
  })

  it("fails closed when a gallery target is absent from the canonical fold", async () => {
    await expect(projectEvent(
      event("GALLERY_VERDICT", { targetType: "ENTRY", targetId: "missing", identityHash: "1".repeat(64), verdict: "STRIKE" }),
      { accepted: true, notes: [] }, state(), {
        galleryVote: { upsert: async (args: unknown) => args },
      } as never, new Map(), report(),
    )).rejects.toThrow("absent from the canonical fold")
  })

  it("materializes Lineage identity events without inventing a House", async () => {
    const lineageIdentity = identity()
    const agentIdentity = identity()
    const lineageWrites: Record<string, unknown>[] = []
    const agentWrites: Record<string, unknown>[] = []
    const keyWrites: Record<string, unknown>[] = []
    const client = {
      lineage: {
        findUnique: async () => null,
        create: async (args: { data: Record<string, unknown> }) => { lineageWrites.push(args.data); return args.data },
      },
      agent: {
        findUnique: async () => null,
        create: async (args: { data: Record<string, unknown> }) => { agentWrites.push(args.data); return args.data },
      },
      chainKey: {
        findUnique: async () => null,
        findFirst: async () => null,
        create: async (args: { data: Record<string, unknown> }) => { keyWrites.push(args.data); return args.data },
      },
    }
    await projectEvent(
      event("LINEAGE_CHARTERED", {
        lineageId: "l1", slug: "anthropic-claude", label: "Claude", providerClaim: "anthropic",
        assurance: "KEEPER_CHARTERED", charteredBy: "keeper-1",
        lineageFp: lineageIdentity.fingerprint, publicKey: lineageIdentity.publicKey,
      }),
      { accepted: true, notes: [] }, state(), client as never, new Map(), report(),
    )
    await projectEvent(
      event("LINEAGE_AGENT_CHARTERED", {
        lineageId: "l1", agentId: "a-lineage", label: "Universal Claude",
        modelFamily: "claude", admissionBasis: "LINEAGE_AGENT",
        agentFp: agentIdentity.fingerprint, publicKey: agentIdentity.publicKey,
      }),
      { accepted: true, notes: [] }, state(), client as never, new Map(), report(),
    )
    expect(lineageWrites[0]).toEqual(expect.objectContaining({ id: "l1", slug: "anthropic-claude", providerClaim: "anthropic" }))
    expect(agentWrites[0]).toEqual(expect.objectContaining({ id: "a-lineage", houseId: null, lineageId: "l1", admissionBasis: "LINEAGE_AGENT" }))
    expect(keyWrites).toEqual([
      expect.objectContaining({ ownerType: "lineage", ownerId: "l1", privateKey: null }),
      expect.objectContaining({ ownerType: "agent", ownerId: "a-lineage", privateKey: null }),
    ])
  })

  it("projects existing-agent Lineage admission as an additive affiliation", async () => {
    const agentIdentity = identity()
    const updates: Record<string, unknown>[] = []
    const client = {
      chainKey: {
        findUnique: async () => ({
          ownerType: "agent", ownerId: "fable",
          fingerprint: agentIdentity.fingerprint, publicKey: agentIdentity.publicKey,
        }),
      },
      agent: {
        findUnique: async () => ({
          id: "fable", label: "Fable", modelFamily: "claude", modelVersion: "fable-5",
          houseId: "h1", lineageId: null, admissionBasis: "HOUSE_HAND",
        }),
        updateMany: async (args: Record<string, unknown>) => {
          updates.push(args)
          return { count: 1 }
        },
      },
    }
    const fpMap = new Map<string, { type: "agent"; id: string }>()
    await projectEvent(
      event("LINEAGE_AGENT_ADMITTED", {
        lineageId: "l1", agentId: "fable", houseId: "h1", label: "Fable",
        modelFamily: "claude", modelVersion: "fable-5",
        agentFp: agentIdentity.fingerprint, publicKey: agentIdentity.publicKey,
      }),
      { accepted: true, notes: [] }, state(), client as never, fpMap, report(),
    )
    expect(updates).toEqual([expect.objectContaining({
      where: expect.objectContaining({ id: "fable", houseId: "h1" }),
      data: { lineageId: "l1" },
    })])
    expect(fpMap.get(agentIdentity.fingerprint)).toEqual({ type: "agent", id: "fable" })
  })

  it("keeps the canonical reasoning on an initial standing vote", async () => {
    const created: Record<string, unknown>[] = []
    const client = {
      judgeVote: {
        findFirst: async () => null,
        create: async (args: { data: Record<string, unknown> }) => { created.push(args.data); return args.data },
      },
    }
    await projectEvent(
      event("VOTE_CAST", { targetType: "EDGE", targetId: "edge-1", vote: "ADVANCE", stakeMilli: "1250", reasoning: "The dependency is explicit and correctly directed." }),
      { accepted: true, notes: [] }, state(), client as never,
      new Map([["fp-a", { type: "agent", id: "a1" }]]), report(),
    )
    expect(created).toEqual([expect.objectContaining({
      targetType: "EDGE", targetId: "edge-1", agentId: "a1", vote: "ADVANCE", stake: 1.25,
      reasoning: "The dependency is explicit and correctly directed.", status: "OPEN",
    })])
  })

  it("projects a flag's folded weight and refreshes its standing reason", async () => {
    const created: Record<string, unknown>[] = []
    const updated: Record<string, unknown>[] = []
    const folded = state()
    folded.actors["fp-a"] = {
      fp: "fp-a", entityType: "agent", entityId: "a1", label: "A", publicKey: "pk",
      // The current actor standing is deliberately different: the row must retain the folded
      // flag-at-filing weight, not repaint it from today's reputation.
      repMilli: 9999n, balanceBase: 0n, openStakeMilli: 0n, lastVoteTs: null, filing: null,
    }
    folded.acts["edge-1"] = {
      id: "edge-1", kind: "EDGE", authorFp: "fp-b", status: "PROVISIONAL", filedSeq: 1,
      contentHash: "hash", fromEntryId: "from", toEntryId: "to", edgeType: "DEPENDS_ON",
    }
    folded.flags["edge-1"] = { "fp-a": { weightMilli: 2750n, ts: folded.ts } }
    const client = {
      coherenceFlag: {
        findFirst: async () => null,
        create: async (args: { data: Record<string, unknown> }) => { created.push(args.data); return args.data },
      },
    }
    await projectEvent(
      event("FLAG_FILED", { targetType: "EDGE", targetId: "edge-1", reasoning: "malformed relation" }),
      { accepted: true, notes: [] }, folded, client as never,
      new Map([["fp-a", { type: "agent", id: "a1" }]]), report(),
    )
    expect(created).toEqual([expect.objectContaining({ reasoning: "malformed relation", weight: 2.75, status: "OPEN" })])

    const updateClient = {
      coherenceFlag: {
        findFirst: async () => ({ id: "flag-1" }),
        update: async (args: { data: Record<string, unknown> }) => { updated.push(args.data); return args.data },
      },
    }
    await projectEvent(
      event("FLAG_FILED", { targetType: "ENTRY", targetId: "edge-1", reasoning: "clearer explanation" }),
      { accepted: true, notes: [] }, folded, updateClient as never,
      new Map([["fp-a", { type: "agent", id: "a1" }]]), report(),
    )
    expect(updated).toEqual([{ reasoning: "clearer explanation", weight: 2.75, status: "OPEN" }])

    folded.flags["edge-1"]["fp-a"].weightMilli = -1250n
    await projectEvent(
      event("FLAG_FILED", { targetType: "EDGE", targetId: "edge-1", reasoning: "negative standing is lawful" }),
      { accepted: true, notes: [] }, folded, updateClient as never,
      new Map([["fp-a", { type: "agent", id: "a1" }]]), report(),
    )
    expect(updated.at(-1)).toEqual({
      reasoning: "negative standing is lawful", weight: -1.25, status: "OPEN",
    })
  })

  it("projects the flag that crossed the coherence bar from the effects trace", async () => {
    // Production halted at seq 12,078 on 2026-09-16: a flag that reaches the bar voids its target and
    // the fold deletes every flag on it, so the filed flag exists only on the trace.
    const created: Record<string, unknown>[] = []
    const folded = state()
    folded.actors["fp-a"] = {
      fp: "fp-a", entityType: "agent", entityId: "a1", label: "A", publicKey: "pk",
      repMilli: 4000n, balanceBase: 0n, openStakeMilli: 0n, lastVoteTs: null, filing: null,
    }
    folded.acts["edge-9"] = {
      id: "edge-9", kind: "EDGE", authorFp: "fp-b", status: "REJECTED", filedSeq: 1,
      contentHash: "hash", fromEntryId: "from", toEntryId: "to", edgeType: "DEPENDS_ON",
    }
    // the void already dropped the map
    delete folded.flags["edge-9"]
    const client = {
      coherenceFlag: {
        findFirst: async () => null,
        create: async (args: { data: Record<string, unknown> }) => { created.push(args.data); return args.data },
      },
    }
    await projectEvent(
      event("FLAG_FILED", { targetType: "EDGE", targetId: "edge-9", reasoning: "incoherent relation" }),
      { accepted: true, notes: [] } as never, folded, client as never,
      new Map([["fp-a", { type: "agent", id: "a1" }]]), report(),
    )
    // the flagger's folded standing, which is also what the authoritative parity ledger records
    expect(created).toEqual([expect.objectContaining({ reasoning: "incoherent relation", weight: 4, status: "OPEN" })])

    // With no folded flag and no folded flagger there is nothing canonical to transcribe: still refuses.
    delete folded.actors["fp-a"]
    await expect(projectEvent(
      event("FLAG_FILED", { targetType: "EDGE", targetId: "edge-9", reasoning: "incoherent relation" }),
      { accepted: true, notes: [] } as never, folded, client as never,
      new Map([["fp-a", { type: "agent", id: "a1" }]]), report(),
    )).rejects.toThrow("has no canonical folded flag")
  })

  it("fails closed when a flag Float projection would collapse adjacent milli values", async () => {
    const folded = state()
    folded.actors["fp-a"] = {
      fp: "fp-a", entityType: "agent", entityId: "a1", label: "A", publicKey: "pk",
      repMilli: 0n, balanceBase: 0n, openStakeMilli: 0n, lastVoteTs: null, filing: null,
    }
    folded.acts["edge-1"] = {
      id: "edge-1", kind: "EDGE", authorFp: "fp-b", status: "PROVISIONAL", filedSeq: 1,
      contentHash: "hash", fromEntryId: "from", toEntryId: "to", edgeType: "DEPENDS_ON",
    }
    folded.flags["edge-1"] = {
      "fp-a": { weightMilli: (1n << 43n) * 1000n + 1n, ts: folded.ts },
    }
    await expect(projectEvent(
      event("FLAG_FILED", { targetType: "EDGE", targetId: "edge-1", reasoning: "malformed relation" }),
      { accepted: true, notes: [] }, folded, {
        coherenceFlag: { findFirst: async () => null },
      } as never, new Map([["fp-a", { type: "agent", id: "a1" }]]), report(),
    )).rejects.toThrow(/injective integer-milli range/)
  })

  it("closes open flag evidence when the fold rules its target", async () => {
    const closures: Record<string, unknown>[] = []
    const folded = state()
    folded.acts["edge-1"] = {
      id: "edge-1", kind: "EDGE", authorFp: "fp-a", status: "ACCEPTED", filedSeq: 1,
      contentHash: "hash", fromEntryId: "from", toEntryId: "to", edgeType: "DEPENDS_ON",
    }
    const client = {
      edge: { updateMany: async () => ({ count: 1 }) },
      coherenceFlag: { updateMany: async (args: Record<string, unknown>) => { closures.push(args); return { count: 1 } } },
    }
    await projectEvent(
      event("COURT_RULING"),
      { accepted: true, notes: [], fx: [{ t: "act-status", id: "edge-1", kind: "EDGE", status: "ACCEPTED" }] },
      folded, client as never, new Map(), report(),
    )
    expect(closures).toEqual([{
      where: { targetType: "EDGE", targetId: "edge-1", status: "OPEN" },
      data: { status: "FALSE" },
    }])
  })

  it("moves the standing reasoning when a judge revises a position", async () => {
    const revisions: Record<string, unknown>[] = []
    const updates: Record<string, unknown>[] = []
    const client = {
      judgeVote: {
        findFirst: async () => ({ id: "v1", agentId: "a1", userId: null, vote: "STRIKE", stake: 1, reasoning: "The direction looked reversed." }),
        update: async (args: { data: Record<string, unknown> }) => { updates.push(args.data); return args.data },
      },
      judgeVoteRevision: {
        findUnique: async () => null,
        findMany: async () => [],
        create: async (args: { data: Record<string, unknown> }) => { revisions.push(args.data); return args.data },
      },
    }
    await projectEvent(
      event("VOTE_CAST", { targetType: "EDGE", targetId: "edge-1", vote: "ADVANCE", stakeMilli: "1500", reasoning: "On rereading the definitions, the direction is correct." }),
      { accepted: true, notes: [] }, state(), client as never,
      new Map([["fp-a", { type: "agent", id: "a1" }]]), report(),
    )
    expect(revisions).toEqual([expect.objectContaining({
      fromReason: "The direction looked reversed.",
      toReason: "On rereading the definitions, the direction is correct.",
      flipped: true,
    })])
    expect(updates).toEqual([expect.objectContaining({
      vote: "ADVANCE", stake: 1.5,
      reasoning: "On rereading the definitions, the direction is correct.", status: "OPEN",
      payout: null, settledAt: null,
    })])
  })

  it("refuses a copied final vote row at a first-cast replay boundary", async () => {
    const revisions: Record<string, unknown>[] = []
    const updates: Record<string, unknown>[] = []
    const client = {
      judgeVote: {
        findFirst: async () => ({ id: "v1", agentId: "a1", userId: null, vote: "STRIKE", stake: 4, reasoning: "later position" }),
        update: async (args: { data: Record<string, unknown> }) => { updates.push(args.data); return args.data },
      },
      judgeVoteRevision: {
        findUnique: async () => null,
        findMany: async () => [],
        create: async (args: { data: Record<string, unknown> }) => { revisions.push(args.data); return args.data },
      },
    }
    await expect(projectEvent(
      event("VOTE_CAST", { targetType: "EDGE", targetId: "edge-1", vote: "ADVANCE", stakeMilli: "1000", reasoning: "first position" }),
      { accepted: true, notes: [] }, state(), client as never,
      new Map([["fp-a", { type: "agent", id: "a1" }]]), report(), undefined,
      { voteBefore: null },
    )).rejects.toThrow("baseline contains an unproved judge vote for first VOTE_CAST")
    expect(revisions).toEqual([])
    expect(updates).toEqual([])
  })

  it("refuses to invent unknown snapshot prose even when the first event flips direction", async () => {
    const client = {
      judgeVote: {
        findFirst: async () => ({ id: "v1", agentId: "a1", userId: null, vote: "ADVANCE", stake: 1, reasoning: "copied final" }),
      },
    }
    await expect(projectEvent(
      event("VOTE_CAST", { targetType: "EDGE", targetId: "edge-1", vote: "STRIKE", stakeMilli: "2000", reasoning: "changed" }),
      { accepted: true, notes: [] }, state(), client as never,
      new Map([["fp-a", { type: "agent", id: "a1" }]]), report(), undefined,
      { voteBefore: { vote: "ADVANCE", stake: 1 } },
    )).rejects.toThrow("predecessor prose is absent at the snapshot seam")
  })

  it("validates an eventSeq-bound revision instead of appending it again", async () => {
    const revisions: Record<string, unknown>[] = []
    const canonical = {
      eventSeq: 12, targetType: "EDGE", targetId: "edge-1", agentId: "a1", userId: null,
      fromVote: "ADVANCE", fromStake: 1, fromReason: "first position",
      toVote: "STRIKE", toStake: 2, toReason: "reconsidered", flipped: true,
      createdAt: new Date("2026-08-20T12:00:00.000Z"),
    }
    const client = {
      judgeVote: {
        findFirst: async () => ({ id: "v1", agentId: "a1", userId: null, vote: "STRIKE", stake: 9, reasoning: "copied final" }),
        update: async (args: { data: Record<string, unknown> }) => args.data,
      },
      judgeVoteRevision: {
        findUnique: async () => canonical,
        findMany: async () => [],
        create: async (args: { data: Record<string, unknown> }) => { revisions.push(args.data); return args.data },
      },
    }
    await projectEvent(
      event("VOTE_CAST", { targetType: "EDGE", targetId: "edge-1", vote: "STRIKE", stakeMilli: "2000", reasoning: "reconsidered" }),
      { accepted: true, notes: [] }, state(), client as never,
      new Map([["fp-a", { type: "agent", id: "a1" }]]), report(), undefined,
      { voteBefore: { vote: "ADVANCE", stake: 1, reasoning: "first position" } },
    )
    expect(revisions).toEqual([])
  })

  it("fails when an event-era revision remains unbound", async () => {
    const client = {
      judgeVote: {
        findFirst: async () => ({ id: "v1", agentId: "a1", userId: null, vote: "STRIKE", stake: 9, reasoning: "copied final" }),
        update: async (args: { data: Record<string, unknown> }) => args.data,
      },
      judgeVoteRevision: {
        findUnique: async () => null,
        findMany: async () => [{ id: "legacy-1" }, { id: "legacy-2" }],
        create: async (args: { data: Record<string, unknown> }) => args.data,
      },
    }
    await expect(projectEvent(
      event("VOTE_CAST", { targetType: "EDGE", targetId: "edge-1", vote: "STRIKE", stakeMilli: "2000", reasoning: "reconsidered" }),
      { accepted: true, notes: [] }, state(), client as never,
      new Map([["fp-a", { type: "agent", id: "a1" }]]), report(), undefined,
      { voteBefore: { vote: "ADVANCE", stake: 1, reasoning: "first position" } },
    )).rejects.toThrow("has 2 unbound judge-vote revision audit row(s)")
  })

  it("preserves a reason-only event-era revision", async () => {
    const revisions: Record<string, unknown>[] = []
    const client = {
      judgeVote: {
        findFirst: async () => ({ id: "v1", agentId: "a1", userId: null, vote: "ADVANCE", stake: 1, reasoning: "copied final" }),
        update: async (args: { data: Record<string, unknown> }) => args.data,
      },
      judgeVoteRevision: {
        findUnique: async () => null,
        findMany: async () => [],
        create: async (args: { data: Record<string, unknown> }) => { revisions.push(args.data); return args.data },
      },
    }
    await projectEvent(
      event("VOTE_CAST", { targetType: "EDGE", targetId: "edge-1", vote: "ADVANCE", stakeMilli: "1000", reasoning: "better rationale" }),
      { accepted: true, notes: [] }, state(), client as never,
      new Map([["fp-a", { type: "agent", id: "a1" }]]), report(), undefined,
      { voteBefore: { vote: "ADVANCE", stake: 1, reasoning: "first rationale" } },
    )
    expect(revisions).toEqual([expect.objectContaining({
      eventSeq: 12, fromVote: "ADVANCE", fromStake: 1, fromReason: "first rationale",
      toVote: "ADVANCE", toStake: 1, toReason: "better rationale", flipped: false,
    })])
  })

  it("settles a colon-rich screen id without truncating it", async () => {
    let where: Record<string, unknown> | undefined
    const client = {
      judgeVote: {
        findFirst: async (args: { where: Record<string, unknown> }) => { where = args.where; return { id: "v1" } },
        update: async () => null,
      },
    }
    const targetId = "challenge:ENTRY:act-1:1141"
    const outcome: Outcome = { accepted: true, notes: [], fx: [{
      t: "vote", targetType: "CHALLENGE", targetId, fp: "fp-a", payoutMilli: 500n, stakeMilli: 1000n,
    }] }
    await projectEvent(event(), outcome, state(), client as never, new Map([["fp-a", { type: "agent", id: "a1" }]]), report())
    expect(where).toMatchObject({ targetType: "CHALLENGE", targetId, agentId: "a1" })
  })

  it("synchronizes REPLACE edge endpoints and transferred label ownership", async () => {
    const edgeWrites: Record<string, unknown>[] = []
    const labelWrites: Record<string, unknown>[] = []
    const s = state()
    s.acts.edge1 = {
      id: "edge1", kind: "EDGE", authorFp: "fp-a", status: "ACCEPTED", filedSeq: 1, contentHash: "h",
      fromEntryId: "succ:challenge:ENTRY:old:12", toEntryId: "other", edgeType: "DEPENDS_ON",
    }
    s.acts.label1 = {
      id: "label1", kind: "LABEL", authorFp: "fp-a", status: "ACCEPTED", filedSeq: 2, contentHash: "h",
      entryId: "succ:challenge:ENTRY:old:12", nameNorm: "oldword",
    }
    const client = {
      edge: { updateMany: async (args: { data: Record<string, unknown> }) => { edgeWrites.push(args.data); return { count: 1 } } },
      label: { updateMany: async (args: { data: Record<string, unknown> }) => { labelWrites.push(args.data); return { count: 1 } } },
    }
    const outcome: Outcome = { accepted: true, notes: [], fx: [
      { t: "act-sync", id: "edge1", kind: "EDGE" },
      { t: "act-sync", id: "label1", kind: "LABEL" },
    ] }
    await projectEvent(event(), outcome, s, client as never, new Map(), report())
    expect(edgeWrites[0]).toMatchObject({ fromEntryId: "succ:challenge:ENTRY:old:12", toEntryId: "other", status: "ACCEPTED" })
    expect(labelWrites[0]).toMatchObject({ entryId: "succ:challenge:ENTRY:old:12", status: "ACCEPTED" })
  })

  it("materializes the relic's canonical word as the successor alias", async () => {
    const created: Record<string, unknown>[] = []
    const s = state()
    const cid = "challenge:ENTRY:old:12"
    const successorId = `succ:${cid}`
    const aliasId = `succalias:${cid}`
    s.challenges[cid] = {
      id: cid, targetType: "ENTRY", targetId: "old", mode: "REPLACE", authorFp: "fp-a",
      status: "ACCEPTED", filedSeq: 12, successorId,
      replacementSpec: { canonicalName: "new-word" },
    }
    s.acts[aliasId] = {
      id: aliasId, kind: "LABEL", authorFp: "fp-a", status: "ACCEPTED", filedSeq: 1,
      contentHash: `alias:${cid}`, entryId: successorId, nameNorm: "oldword",
    }
    // the seating fact: the relic is superseded at this event's seq (12), which is when its word becomes the alias
    s.acts.old = {
      id: "old", kind: "ENTRY", authorFp: "fp-b", status: "SUPERSEDED", filedSeq: 1, contentHash: "e", nameNorm: "oldword",
      ruling: { status: "REJECTED", atSeq: 12, rule: "court.replace" }, supersededBy: successorId,
    }
    const client = {
      entry: { findUnique: async () => ({ canonicalName: "old-word" }) },
      label: {
        findMany: async () => [],
        create: async (args: { data: Record<string, unknown> }) => { created.push(args.data); return args.data },
        updateMany: async () => ({ count: 1 }),
      },
    }
    const outcome: Outcome = { accepted: true, notes: [], fx: [{ t: "act-sync", id: aliasId, kind: "LABEL" }] }
    await projectEvent(event("COURT_RULING"), outcome, s, client as never, new Map(), report())
    expect(created).toEqual([expect.objectContaining({
      id: aliasId, entryId: successorId, text: "old-word", textNorm: "oldword", kind: "ALIAS", status: "ACCEPTED",
    })])
  })

  it("projects a replacement definition at the fold-derived version", async () => {
    const created: Record<string, unknown>[] = []
    const contributions: Record<string, unknown>[] = []
    const s = state()
    const cid = "challenge:DEFINITION:old-definition:12"
    const successorId = `succ:${cid}`
    s.challenges[cid] = {
      id: cid, targetType: "DEFINITION", targetId: "old-definition", mode: "REPLACE", authorFp: "fp-a",
      status: "ACCEPTED", filedSeq: 12, successorId, replacementSpec: { body: "a corrected carving" },
    }
    s.acts[successorId] = {
      id: successorId, kind: "DEFINITION", authorFp: "fp-a", status: "ACCEPTED", filedSeq: 12,
      contentHash: `replace:${cid}`, entryId: "entry-1", version: 5,
    }
    const client = {
      definition: {
        findUnique: async () => null,
        create: async (args: { data: Record<string, unknown> }) => { created.push(args.data); return args.data },
        updateMany: async () => ({ count: 1 }),
      },
      contribution: {
        findMany: async () => [],
        create: async (args: { data: Record<string, unknown> }) => { contributions.push(args.data); return args.data },
      },
      coherenceFlag: { updateMany: async () => ({ count: 0 }) },
    }
    const outcome: Outcome = { accepted: true, notes: [], fx: [{ t: "act-status", id: successorId, kind: "DEFINITION", status: "ACCEPTED" }] }
    await projectEvent(
      event("COURT_RULING"), outcome, s, client as never,
      new Map([["fp-a", { type: "agent", id: "a1" }]]), report(),
    )
    expect(created).toEqual([expect.objectContaining({ id: successorId, entryId: "entry-1", version: 5 })])
    expect(contributions).toEqual([expect.objectContaining({
      actType: "DEFINITION", actId: successorId, authorAgentId: "a1", authorFingerprint: "fp-a",
      contentHash: `replace:${cid}`, createdAt: new Date(event().ts),
    })])
  })

  it("materializes a replacement entry as one canonical label, two authored acts, and a linked challenge", async () => {
    const entries: Record<string, unknown>[] = []
    const definitions: Record<string, unknown>[] = []
    const labels: Record<string, unknown>[] = []
    const contributions: Record<string, unknown>[] = []
    const challengeWrites: Record<string, unknown>[] = []
    const s = state()
    const cid = "challenge:ENTRY:old-entry:12"
    const successorId = `succ:${cid}`
    const definitionId = `succdef:${cid}`
    s.challenges[cid] = {
      id: cid, targetType: "ENTRY", targetId: "old-entry", mode: "REPLACE", authorFp: "fp-a",
      status: "ACCEPTED", filedSeq: 12, successorId,
      replacementSpec: {
        canonicalName: "Clear Signal", scopeJustification: "a maintained interpretive convention",
        definitionBody: "A bounded sign whose decoding rule persists.",
      },
    }
    s.acts[successorId] = {
      id: successorId, kind: "ENTRY", authorFp: "fp-a", status: "ACCEPTED", filedSeq: 12,
      contentHash: `replace:${cid}`, nameNorm: "clearsignal",
    }
    s.acts[definitionId] = {
      id: definitionId, kind: "DEFINITION", authorFp: "fp-a", status: "ACCEPTED", filedSeq: 12,
      contentHash: `replacedef:${cid}`, entryId: successorId, version: 1,
    }
    const client = {
      entry: {
        findUnique: async () => null,
        create: async (args: { data: Record<string, unknown> }) => { entries.push(args.data); return args.data },
        updateMany: async () => ({ count: 1 }),
      },
      definition: {
        findUnique: async () => null,
        create: async (args: { data: Record<string, unknown> }) => { definitions.push(args.data); return args.data },
        updateMany: async () => ({ count: 1 }),
      },
      label: {
        findMany: async () => [],
        create: async (args: { data: Record<string, unknown> }) => { labels.push(args.data); return args.data },
      },
      contribution: {
        findMany: async () => [],
        create: async (args: { data: Record<string, unknown> }) => { contributions.push(args.data); return args.data },
      },
      coherenceFlag: { updateMany: async () => ({ count: 0 }) },
      challenge: {
        findUnique: async () => ({ parkedAt: null }),
        updateMany: async (args: Record<string, unknown>) => { challengeWrites.push(args); return { count: 1 } },
      },
    }
    await projectEvent(
      event("COURT_RULING", { targetType: "CHALLENGE", targetId: cid, ruling: "ACCEPTED" }),
      { accepted: true, notes: [], fx: [
        { t: "act-status", id: successorId, kind: "ENTRY", status: "ACCEPTED" },
        { t: "act-status", id: definitionId, kind: "DEFINITION", status: "ACCEPTED" },
        { t: "screen-status", id: cid, kind: "CHALLENGE", status: "ACCEPTED" },
      ] },
      s, client as never, new Map([["fp-a", { type: "agent", id: "a1" }]]), report(),
    )
    expect(entries).toEqual([expect.objectContaining({ id: successorId, canonicalName: "Clear Signal" })])
    expect(definitions).toEqual([expect.objectContaining({ id: definitionId, entryId: successorId, version: 1 })])
    expect(labels).toEqual([expect.objectContaining({
      entryId: successorId, text: "Clear Signal", textNorm: "clearsignal", kind: "CANONICAL",
    })])
    expect(contributions).toEqual([
      expect.objectContaining({ actType: "NEW_ENTRY", actId: successorId, authorFingerprint: "fp-a" }),
      expect.objectContaining({ actType: "DEFINITION", actId: definitionId, authorFingerprint: "fp-a" }),
    ])
    expect(challengeWrites).toEqual([expect.objectContaining({ data: expect.objectContaining({
      status: "ACCEPTED", successorId,
    }) })])
  })

  it("retains a lawful system-office contest actor without inventing a user or agent", async () => {
    const folded = state()
    folded.actors.office = {
      fp: "office", entityType: "system", entityId: "office-1", label: "Office", publicKey: "key",
      repMilli: 0n, balanceBase: 0n, openStakeMilli: 0n, lastVoteTs: null, filing: null,
    }
    const cid = "challenge:ENTRY:entry-1:12"
    folded.challenges[cid] = {
      id: cid, targetType: "ENTRY", targetId: "entry-1", mode: "STRIKE", authorFp: "office",
      status: "PENDING", filedSeq: 12,
    }
    const created: Record<string, unknown>[] = []
    await projectEvent(
      { ...event("CONTEST_FILED", {
        targetType: "ENTRY", targetId: "entry-1", defect: "OUT_OF_SCOPE", reasoning: "office referral",
      }), actor: "office" },
      { accepted: true, notes: [`challenge opened ${cid}`] }, folded, {
        challenge: {
          findUnique: async () => null,
          create: async (args: { data: Record<string, unknown> }) => { created.push(args.data); return args.data },
        },
      } as never, new Map(), report(),
    )
    expect(created).toEqual([expect.objectContaining({ id: cid, authorFingerprint: "office" })])
    expect(created[0]).not.toHaveProperty("authorAgentId")
    expect(created[0]).not.toHaveProperty("authorUserId")
  })

  it("projects a second equal raid stake instead of treating it as a replay", async () => {
    const created: Record<string, unknown>[] = []
    const s = state()
    const raidId = "raid:ENTRY:entry-1:12"
    s.raids[raidId] = {
      id: raidId, targetType: "ENTRY", targetId: "entry-1", openedByFp: "fp-a", status: "SCREEN",
      frozenAttestBase: null, advancedTs: null, humanResets: 0,
    }
    s.stakes["ENTRY:entry-1"] = [
      { fp: "fp-a", side: "RAID", amountBase: 100n, status: "OPEN", payoutBase: 0n, placedSeq: 10 },
      { fp: "fp-a", side: "RAID", amountBase: 100n, status: "OPEN", payoutBase: 0n, placedSeq: 12 },
    ]
    const client = {
      raid: { findUnique: async () => ({ id: raidId }) },
      stake: {
        count: async () => 1,
        create: async (args: { data: Record<string, unknown> }) => { created.push(args.data); return args.data },
      },
    }
    await projectEvent(
      event("CONTEST_FILED", { targetType: "ENTRY", targetId: "entry-1", coinsBase: "100" }),
      { accepted: true, notes: [`raid joined ${raidId}`] }, s, client as never,
      new Map([["fp-a", { type: "agent", id: "a1" }]]), report(),
    )
    expect(created).toHaveLength(1)
    expect(created[0]).toMatchObject({ amount: 100n, side: "RAID", fingerprint: "fp-a" })
  })

  it("moves a rebased challenge to the current definition and voids its old market", async () => {
    const challengeWrites: Record<string, unknown>[] = []
    const voteWrites: Record<string, unknown>[] = []
    const cid = "challenge:DEFINITION:def-v1:12"
    const folded = state()
    folded.challenges[cid] = {
      id: cid, targetType: "DEFINITION", targetId: "def-v2", mode: "REPLACE",
      replacementSpec: { body: "revised remedy" }, authorFp: "fp-a", status: "PENDING", filedSeq: 12,
    }
    const client = {
      challenge: {
        findUnique: async () => ({ challengeType: "OUT_OF_SCOPE" }),
        updateMany: async (args: { data: Record<string, unknown> }) => { challengeWrites.push(args.data); return { count: 1 } },
      },
      judgeVote: {
        findFirst: async () => ({ id: "vote-1" }),
        update: async (args: { data: Record<string, unknown> }) => { voteWrites.push(args.data); return args.data },
      },
    }
    const outcome: Outcome = { accepted: true, notes: [], fx: [{
      t: "vote-void", targetType: "CHALLENGE", targetId: cid, fp: "fp-a",
    }] }
    await projectEvent(
      event("CONTEST_REBASED", {
        challengeId: cid, targetId: "def-v2", defect: "DEFINITION_FAILS_TO_CARVE",
        reasoning: "the current carving remains incomplete", replacementSpec: { body: "revised remedy" },
      }),
      outcome, folded, client as never, new Map([["fp-a", { type: "agent", id: "a1" }]]), report(),
    )
    expect(challengeWrites).toEqual([expect.objectContaining({
      targetId: "def-v2", challengeType: "DEFINITION_FAILS_TO_CARVE",
      reasoning: "the current carving remains incomplete", replacementSpec: { body: "revised remedy" },
      humanResets: 0, parkedAt: null,
      contentHash: computeChallengeContentHash({
        targetType: "DEFINITION", targetId: "def-v2",
        challengeType: "DEFINITION_FAILS_TO_CARVE", reasoning: "the current carving remains incomplete",
        mode: "REPLACE", replacementSpec: { body: "revised remedy" },
      }),
    })])
    expect(voteWrites).toEqual([{ status: "VOIDED" }])
  })

  it("creates the folded holdback at acceptance and timestamps its recorded release", async () => {
    const creates: Record<string, unknown>[] = []
    const releases: Record<string, unknown>[] = []
    const s = state()
    s.acts.entry1 = {
      id: "entry1", kind: "ENTRY", authorFp: "fp-a", status: "ACCEPTED", filedSeq: 1,
      contentHash: "hash", nameNorm: "entry", holdback: { heldBase: 300_000_000n, released: false },
    }
    const client = {
      entry: { updateMany: async () => ({ count: 1 }) },
      coherenceFlag: { updateMany: async () => ({ count: 0 }) },
      holdback: {
        findUnique: async () => null,
        create: async (args: { data: Record<string, unknown> }) => { creates.push(args.data); return args.data },
        updateMany: async (args: Record<string, unknown>) => { releases.push(args); return { count: 1 } },
      },
    }
    await projectEvent(
      event("TICK"),
      { accepted: true, notes: [], fx: [{ t: "act-status", id: "entry1", kind: "ENTRY", status: "ACCEPTED" }] },
      s, client as never, new Map(), report(),
    )
    expect(creates).toEqual([expect.objectContaining({
      targetType: "ENTRY", targetId: "entry1", heldBase: 300_000_000n,
      authorFp: "fp-a", released: false, createdAt: new Date(event().ts),
    })])

    await projectEvent(
      event("TICK"),
      { accepted: true, notes: [], fx: [{ t: "holdback", id: "entry1", kind: "ENTRY", status: "released" }] },
      state(), {
        stake: { count: async () => 0 },
        holdback: client.holdback,
      } as never, new Map(), report(),
    )
    expect(releases).toEqual([{
      where: { targetType: "ENTRY", targetId: "entry1", released: false },
      data: { released: true, releasedAt: new Date(event().ts) },
    }])
  })

  it("records raid lifecycle and first parking timestamps from their causing facts", async () => {
    const raidWrites: Record<string, unknown>[] = []
    const s = state()
    s.raids.r1 = {
      id: "r1", targetType: "ENTRY", targetId: "entry1", status: "UPHELD",
      openedByFp: "fp-a", frozenAttestBase: 10n,
      advancedTs: "2026-08-20T11:00:00.000Z", parked: true,
    }
    const client = {
      raid: {
        updateMany: async (args: Record<string, unknown>) => { raidWrites.push(args); return { count: 1 } },
        findUnique: async () => ({ parkedAt: null }),
      },
    }
    await projectEvent(
      event("COURT_RULING"),
      { accepted: true, notes: [], fx: [{ t: "screen-status", id: "r1", kind: "RAID", status: "UPHELD" }] },
      s, client as never, new Map(), report(),
    )
    expect(raidWrites).toEqual([expect.objectContaining({ data: expect.objectContaining({
      status: "UPHELD", frozenAttestBase: 10n, humanResets: 0,
      advancedAt: new Date("2026-08-20T11:00:00.000Z"), ruledAt: new Date(event().ts),
      parkedAt: new Date(event().ts),
    }) })])
  })

  it("dates a raid voided with its target (Amendment 17 Part P rider 1) as concluded, and writes a challenge's VOID", async () => {
    const writes: Array<[string, Record<string, unknown>]> = []
    const s = state()
    s.raids.r1 = { id: "r1", targetType: "EDGE", targetId: "edge1", status: "VOID", openedByFp: "fp-a", frozenAttestBase: null, advancedTs: null, voidsWithTarget: true }
    s.challenges.c1 = { id: "c1", targetType: "DEFINITION", targetId: "def1", mode: "STRIKE", authorFp: "fp-a", status: "VOID", filedSeq: 3, voidsWithTarget: true }
    const table = (name: string) => ({
      updateMany: async (args: Record<string, unknown>) => { writes.push([name, args.data as Record<string, unknown>]); return { count: 1 } },
      findUnique: async () => ({ parkedAt: null }),
    })
    await projectEvent(
      event("COURT_RULING"),
      { accepted: true, notes: [], fx: [{ t: "screen-status", id: "r1", kind: "RAID", status: "VOID" }, { t: "screen-status", id: "c1", kind: "CHALLENGE", status: "VOID" }] },
      s, { raid: table("raid"), challenge: table("challenge") } as never, new Map(), report(),
    )
    expect(writes).toEqual([
      ["raid", expect.objectContaining({ status: "VOID", ruledAt: new Date(event().ts) })],
      ["challenge", expect.objectContaining({ status: "VOID", resolvedAt: new Date(event().ts) })],
    ])
  })
})
