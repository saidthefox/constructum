import { describe, expect, it } from "vitest"
import { correctedDefinitionBody, partHash } from "../../core/corrections"
import { LogSim } from "../../core/sequencer"
import type { CoreState, EventEnvelope, Outcome } from "../../core/types"
import { DAY, GOOD, GOOD_A17, KEYS, T0, cand, inForce, world, type World } from "../../core/__tests__/a17world"
import { projectEvent } from "../../projector/projector"
import { memoryDb } from "../../projector/__tests__/memory-db"
import {
  diffIsClean,
  diffStates,
  type LiveView,
} from "../diff"
import {
  AUTHORITATIVE_PARITY_SPECS,
  AuthoritativeProjectionLedger,
  compareAuthoritativeProjectionRows,
  comparedFieldsForExpected,
  pairedComparedFields,
  partitionAuthoritativeProjectionRows,
  type AuthoritativeProjectionRows,
  type ProjectionRow,
} from "../authoritative-projection"
import { committedText } from "../projection-commitment"
import {
  authoritativeRemainderDigest,
  retainedAuthoritativeRemainderProfile,
} from "../retained-projection-baselines"

const ts = (seq: number) => `2026-09-13T00:00:${String(seq).padStart(2, "0")}.000Z`
const productionGenesis = "1a5bbf1d05ba66b8852ef746654a907428f6ad29a7ad8ccb018bd7df17b52a0b"

const event = (
  seq: number,
  kind: string,
  payload: Record<string, unknown>,
  actor = "fp-agent",
): EventEnvelope => ({
  seq, ts: ts(seq), kind, v: 1, actor, payload, sig: "sig",
  prev: "0".repeat(64), entityPrev: null, hash: String(seq % 10).repeat(64),
})

function state(): CoreState {
  return {
    seq: 0,
    ts: ts(0),
    dials: {},
    keys: { court: "court", governance: "governance", sequencer: "sequencer" },
    actors: {
      "fp-agent": {
        fp: "fp-agent", entityType: "agent", entityId: "agent-1", label: "Agent",
        publicKey: "key", repMilli: 2500n, balanceBase: 100n, openStakeMilli: 0n,
        lastVoteTs: null, filing: null,
      },
    },
    attestations: {}, houses: {}, lineages: {}, credentialToHouse: {}, revokedCredentials: {},
    acts: {
      "entry-1": {
        id: "entry-1", kind: "ENTRY", authorFp: "fp-agent", status: "PROVISIONAL",
        filedSeq: 1, contentHash: "a".repeat(64), nameNorm: "entry one",
      },
    },
    challenges: {}, raids: {}, amendments: {}, pendingActivations: [], laws: {}, burns: {},
    flags: {}, nudges: {}, gallery: {}, ingots: {}, names: {}, votes: {}, stakes: {},
    supply: {
      coinMintedBase: 100n, coinBurnedBase: 0n, escrowPoolBase: 0n,
      repMintedMilli: 2500n, repBurnedMilli: 0n,
    },
  }
}

const noEffects = (): Outcome => ({ accepted: true, notes: [] })

describe("authoritative live-parity companion projection", () => {
  it("carries a genesis-snapshot nudge into later lifecycle comparison", () => {
    const snapshot = state()
    snapshot.nudges["legacy-nudge"] = {
      id: "legacy-nudge", targetType: "ENTRY", targetId: "entry-1", identityFp: "private",
      snapshot: "PROVISIONAL|att:false", placedTs: "2026-08-01T00:00:00.000Z", status: "ACTIVE",
    }
    const ledger = new AuthoritativeProjectionLedger(snapshot)
    expect(ledger.finish(snapshot).nudge).toContainEqual(expect.objectContaining({
      id: "legacy-nudge", targetType: "ENTRY", targetId: "entry-1", status: "ACTIVE",
      createdAt: "2026-08-01T00:00:00.000Z",
    }))
  })

  it("compares expected keys and event-era rows and seals every pre-genesis row", () => {
    const empty = () => Object.fromEntries(
      Object.keys(AUTHORITATIVE_PARITY_SPECS).map(name => [name, []]),
    ) as unknown as AuthoritativeProjectionRows
    const expected = empty()
    expected.challenge.push({ id: "continued", status: "ACCEPTED" })
    const live = empty()
    const challenge = (id: string, createdAt: string) => ({
      id, targetType: "ENTRY", targetId: "entry", challengeType: "OUT_OF_SCOPE",
      reasoningCommitment: "a".repeat(64), proposedReplacementCommitment: "b".repeat(64),
      mode: "STRIKE", replacementSpecCommitment: "c".repeat(64), successorId: null,
      provenanceCommitment: "d".repeat(64), status: "ACCEPTED",
      resolutionCommitment: "e".repeat(64), contentHash: null, createdAt, resolvedAt: null,
      humanResets: 0, parkedAt: null, authorAgentId: "agent", authorUserId: null,
      authorFingerprint: "fp-agent",
    })
    live.challenge.push(
      challenge("continued", "2026-08-01T00:00:00.000Z"),
      challenge("legacy", "2026-08-01T00:00:00.000Z"),
      challenge("event", "2026-09-14T00:00:00.000Z"),
    )
    const partition = partitionAuthoritativeProjectionRows(
      live, expected, new Date("2026-09-13T00:00:00.000Z"),
    )
    expect(partition.compared.challenge.map(row => row.id)).toEqual(["continued", "event"])
    // Every pre-genesis row is sealed evidence, whether or not the record still names it.
    expect(partition.retainedRemainder.challenge.map(row => row.id)).toEqual(["continued", "legacy"])
    expect(() => partitionAuthoritativeProjectionRows({
      ...live,
      challenge: [challenge("invalid", "not-a-date")],
    }, expected, new Date("2026-09-13T00:00:00.000Z"))).toThrow(/non-canonical createdAt/)
  })

  it("compares only the genesis snapshot facts the record actually retained", () => {
    const snapshot = state()
    snapshot.acts["import-entry"] = {
      id: "import-entry", kind: "ENTRY", authorFp: "fp-agent", status: "ACCEPTED",
      filedSeq: 0, contentHash: "import:import-entry", nameNorm: "imported",
    }
    snapshot.acts["def-b"] = {
      id: "def-b", kind: "DEFINITION", authorFp: "fp-agent", status: "ACCEPTED",
      filedSeq: 0, contentHash: "b".repeat(64), entryId: "entry-1",
    }
    snapshot.acts["def-a"] = {
      id: "def-a", kind: "DEFINITION", authorFp: "fp-agent", status: "ACCEPTED",
      filedSeq: 0, contentHash: "import:def-a", entryId: "entry-1",
    }
    snapshot.flags["entry-1"] = { "fp-agent": { weightMilli: 5473690n, ts: ts(0) } }
    const rows = new AuthoritativeProjectionLedger(snapshot).finish(snapshot)

    // Genesis import kept neither pre-genesis definition numbers nor absent hashes.
    const definitions = rows.definition.filter(row => row.id === "def-a" || row.id === "def-b")
    for (const row of definitions) expect(comparedFieldsForExpected("definition", row)).not.toContain("version")
    expect(rows.definition.find(row => row.id === "def-a")?.contentHash).toBeNull()
    expect(rows.entry.find(row => row.id === "import-entry")?.contentHash).toBeNull()
    // A keyless chain-era actor has no directory row to expect.
    snapshot.actors["relic"] = { ...snapshot.actors["fp-agent"], fp: "relic", entityId: "relic-agent", publicKey: "" }
    expect(new AuthoritativeProjectionLedger(snapshot).finish(snapshot).agent.map(row => row.id)).toEqual(["agent-1"])
    // A snapshot flag's float weight was rounded and its time may be the export stamp.
    const flag = rows.coherenceFlag[0]
    expect(comparedFieldsForExpected("coherenceFlag", flag)).toEqual(["agentId", "userId", "status"])

    const refiled = new AuthoritativeProjectionLedger(snapshot)
    refiled.observe(event(1, "FLAG_FILED", { targetType: "ENTRY", targetId: "entry-1", reasoning: "again" }), noEffects(), snapshot)
    expect(comparedFieldsForExpected("coherenceFlag", refiled.finish(snapshot).coherenceFlag[0]))
      .toEqual(["agentId", "userId", "weight", "status", "reasoningCommitment"])
  })

  it("makes a declared model (Amendment 16, Part H) a compared column of a genesis agent row", () => {
    const snapshot = state()
    const genesisRow = new AuthoritativeProjectionLedger(snapshot).finish(snapshot).agent[0]
    expect(comparedFieldsForExpected("agent", genesisRow)).not.toContain("modelFamilyCommitment")

    const ledger = new AuthoritativeProjectionLedger(snapshot)
    const declared = structuredClone(snapshot)
    declared.actors["fp-agent"].model = { family: "qwen3.6", version: null, atSeq: 1 }
    ledger.observe(event(1, "AGENT_MODEL_DECLARED", { agentFp: "fp-agent", modelFamily: "qwen3.6" }, "governance"), noEffects(), declared)
    const row = ledger.finish(declared).agent[0]
    expect(comparedFieldsForExpected("agent", row)).toEqual(expect.arrayContaining(["modelFamilyCommitment", "modelVersionCommitment"]))
    const key: [string, string][] = [["id", "agent-1"]]
    expect(row.modelFamilyCommitment).toEqual(committedText("Agent", key, "modelFamily", "qwen3.6"))
    expect(row.modelVersionCommitment).toEqual(committedText("Agent", key, "modelVersion", null))

    // the ledger projects only what the fold recorded at that seq
    expect(() => new AuthoritativeProjectionLedger(snapshot).observe(
      event(2, "AGENT_MODEL_DECLARED", { agentFp: "fp-agent", modelFamily: "qwen3.6" }, "governance"), noEffects(), declared,
    )).toThrow("has no folded declaration")
  })

  it("leaves uncarried event provenance and pre-genesis upsert dates to history", () => {
    const folded = state()
    folded.acts["def-1"] = {
      id: "def-1", kind: "DEFINITION", authorFp: "fp-agent", status: "PROVISIONAL",
      filedSeq: 1, contentHash: "d".repeat(64), entryId: "entry-1", version: 1,
    }
    folded.acts["def-2"] = { ...folded.acts["def-1"], id: "def-2", filedSeq: 2, version: 2 }
    const ledger = new AuthoritativeProjectionLedger(state())
    ledger.observe(event(1, "ACT_FILED", {
      actKind: "DEFINITION", actId: "def-1", entryId: "entry-1", body: "old", contentHash: "d".repeat(64),
    }), noEffects(), folded)
    ledger.observe(event(2, "ACT_FILED", {
      actKind: "DEFINITION", actId: "def-2", entryId: "entry-1", body: "new", contentHash: "d".repeat(64),
      provenance: { agentLabel: "Agent" },
    }), noEffects(), folded)
    const rows = ledger.finish(folded)
    const byId = (id: string) => rows.definition.find(row => row.id === id)!
    expect(comparedFieldsForExpected("definition", byId("def-1"))).not.toContain("provenanceCommitment")
    expect(comparedFieldsForExpected("definition", byId("def-2"))).toContain("provenanceCommitment")
    const uncarried = rows.contribution.find(row => row.actId === "def-1")!
    expect(comparedFieldsForExpected("contribution", uncarried)).not.toContain("provenanceCommitment")

    const genesis = new Date("2026-09-13T00:00:00.000Z")
    const expectedVote = { targetType: "ENTRY", targetId: "entry-1", actor: "fp-agent", createdAt: ts(3) }
    const livePreGenesis = { ...expectedVote, createdAt: "2026-08-12T17:14:36.218Z" }
    expect(pairedComparedFields("judgeVote", livePreGenesis, expectedVote, genesis)).not.toContain("createdAt")
    expect(pairedComparedFields("judgeVote", { ...expectedVote, createdAt: ts(4) }, expectedVote, genesis)).toContain("createdAt")
    expect(pairedComparedFields("judgeVote", livePreGenesis, expectedVote)).toContain("createdAt")
  })

  it("projects a seated ENTRY successor's referent from the fold, THING where it carries none (Amendment 17 Part O item 5)", () => {
    const folded = state()
    for (const [cid, referent] of [["c-concept", "CONCEPT"], ["c-old", undefined]] as const) {
      folded.challenges[cid] = {
        id: cid, targetType: "ENTRY", targetId: "entry-1", mode: "REPLACE", authorFp: "fp-agent", status: "ACCEPTED", filedSeq: 1,
        // a referent key in the spec is never what the projection reads: the fold's seated act is
        replacementSpec: { canonicalName: `name ${cid}`, scopeJustification: "s", definitionBody: "b", referent: "WORD" },
        ...(referent ? { successorReferent: referent } : {}),
      }
      folded.acts[`succ:${cid}`] = {
        id: `succ:${cid}`, kind: "ENTRY", authorFp: "fp-agent", status: "ACCEPTED", filedSeq: 2,
        contentHash: `replace:${cid}`, nameNorm: `name ${cid}`, ...(referent ? { referent } : {}),
      }
    }
    const ledger = new AuthoritativeProjectionLedger(state())
    ledger.observe(event(2, "COURT_RULING", { targetType: "CHALLENGE", targetId: "c-concept", ruling: "ACCEPTED" }, "court"), {
      accepted: true, notes: [],
      fx: [
        { t: "act-status", id: "succ:c-concept", kind: "ENTRY", status: "ACCEPTED" },
        { t: "act-status", id: "succ:c-old", kind: "ENTRY", status: "ACCEPTED" },
      ],
    } as Outcome, folded)
    const rows = ledger.finish(folded)
    expect(rows.entry.find(row => row.id === "succ:c-concept")?.referent).toBe("CONCEPT")
    expect(rows.entry.find(row => row.id === "succ:c-old")?.referent).toBe("THING")
  })

  it("projects the one filing's definition and its contribution from the ENTRY fact that carried it (Amendment 17 Part K)", () => {
    const folded = state()
    folded.acts["entry-2"] = { id: "entry-2", kind: "ENTRY", authorFp: "fp-agent", status: "ACCEPTED", filedSeq: 2, contentHash: "e", nameNorm: "entry two", filingDefinitionId: "def-2" }
    folded.acts["def-2"] = { id: "def-2", kind: "DEFINITION", authorFp: "fp-agent", status: "ACCEPTED", filedSeq: 2, contentHash: "d", entryId: "entry-2", version: 1, filingParentId: "entry-2" }
    const ledger = new AuthoritativeProjectionLedger(state())
    ledger.observe(event(2, "ACT_FILED", {
      actKind: "ENTRY", actId: "entry-2", name: "entry two", scope: "s", contentHash: "e",
      definition: { actId: "def-2", contentHash: "d", body: "carves" },
    }), noEffects(), folded)
    const rows = ledger.finish(folded)
    expect(rows.definition).toEqual([expect.objectContaining({ id: "def-2", entryId: "entry-2", version: 1, contentHash: "d", status: "ACCEPTED", createdAt: ts(2) })])
    expect(rows.contribution.filter(row => row.actId === "entry-2" || row.actId === "def-2").map(row => [row.actType, row.actId]))
      .toEqual([["NEW_ENTRY", "entry-2"], ["DEFINITION", "def-2"]])
  })

  it("keeps a flag on the one filing's definition on its entry, as the fold counts it and the projector writes it (Amendment 17 Part K item 2)", () => {
    const folded = state()
    folded.acts["entry-3"] = { id: "entry-3", kind: "ENTRY", authorFp: "fp-other", status: "PROVISIONAL", filedSeq: 2, contentHash: "e", nameNorm: "entry three", filingDefinitionId: "def-3" }
    folded.acts["def-3"] = { id: "def-3", kind: "DEFINITION", authorFp: "fp-other", status: "PROVISIONAL", filedSeq: 2, contentHash: "d", entryId: "entry-3", version: 1, filingParentId: "entry-3" }
    folded.flags["entry-3"] = { "fp-agent": { weightMilli: 2500n, ts: ts(3) } }
    const ledger = new AuthoritativeProjectionLedger(state())
    ledger.observe(event(3, "FLAG_FILED", { targetType: "DEFINITION", targetId: "def-3", reasoning: "names nothing" }), noEffects(), folded)
    const rows = ledger.finish(folded)
    expect(rows.coherenceFlag.map(row => [row.targetType, row.targetId, row.status])).toEqual([["ENTRY", "entry-3", "OPEN"]])
  })

  it("shows an entry's corrected referent, and a never-corrected entry's as filed (Amendment 17 Part O item 2.5)", () => {
    const folded = state()
    const ledger = new AuthoritativeProjectionLedger(state())
    for (const id of ["e-a", "e-b"]) {
      folded.acts[id] = { id, kind: "ENTRY", authorFp: "fp-agent", status: "ACCEPTED", filedSeq: 2, contentHash: "e", nameNorm: id }
      ledger.observe(event(2, "ACT_FILED", { actKind: "ENTRY", actId: id, name: id, scope: "s", contentHash: "e" }), noEffects(), folded)
    }
    folded.acts["e-a"].referent = "WORD"
    folded.acts["e-a"].corrections = [{ challengeId: "c", part: "referent", valueHash: "x", replacedHash: "y", atSeq: 3 }]
    const rows = ledger.finish(folded)
    expect(rows.entry.filter(row => String(row.id).startsWith("e-")).map(row => [row.id, row.referent])).toEqual([["e-a", "WORD"], ["e-b", "THING"]])
  })

  it("retains every requested record-owned family, including closed judgment and stake state", () => {
    const folded = state()
    const ledger = new AuthoritativeProjectionLedger(folded)

    const filed = event(1, "ACT_FILED", {
      actKind: "ENTRY", actId: "entry-1", name: "Entry One", contentHash: "a".repeat(64),
    })
    ledger.observe(filed, noEffects(), folded)

    folded.votes["ENTRY:entry-1"] = {
      "fp-agent": { dir: "ADVANCE", stakeMilli: 1000n, ts: ts(2) },
    }
    ledger.observe(event(2, "VOTE_CAST", {
      targetType: "ENTRY", targetId: "entry-1", vote: "ADVANCE", stakeMilli: "1000",
      reasoning: "first reason",
    }), noEffects(), folded)
    folded.votes["ENTRY:entry-1"]["fp-agent"] = {
      dir: "STRIKE", stakeMilli: 2000n, ts: ts(3),
    }
    ledger.observe(event(3, "VOTE_CAST", {
      targetType: "ENTRY", targetId: "entry-1", vote: "STRIKE", stakeMilli: "2000",
      reasoning: "revised reason",
    }), noEffects(), folded)

    folded.stakes["ENTRY:entry-1"] = [{
      fp: "fp-agent", side: "ATTEST", amountBase: 10n,
      status: "OPEN", payoutBase: 0n, placedSeq: 4,
    }]
    ledger.observe(event(4, "STAKE_PLACED", {
      targetType: "ENTRY", targetId: "entry-1", side: "ATTEST", amountBase: "10",
    }), noEffects(), folded)

    folded.flags["entry-1"] = { "fp-agent": { weightMilli: 2500n, ts: ts(5) } }
    ledger.observe(event(5, "FLAG_FILED", {
      targetType: "ENTRY", targetId: "entry-1", reasoning: "incoherent",
    }), noEffects(), folded)

    folded.nudges["nudge:6"] = {
      id: "nudge:6", targetType: "ENTRY", targetId: "entry-1", identityFp: "human",
      snapshot: "PROVISIONAL|att:false|defs:0|edges:0", placedTs: ts(6), status: "ACTIVE",
    }
    ledger.observe(event(6, "NUDGE_PLACED", {
      targetType: "ENTRY", targetId: "entry-1", identityHash: "b".repeat(64),
    }), noEffects(), folded)

    ledger.observe(event(7, "GALLERY_VERDICT", {
      targetType: "ENTRY", targetId: "entry-1", identityHash: "c".repeat(64),
      verdict: "ADVANCE", reasoning: "initial gallery reason",
    }), noEffects(), folded)
    ledger.observe(event(8, "GALLERY_VERDICT", {
      targetType: "ENTRY", targetId: "entry-1", identityHash: "c".repeat(64),
      verdict: "STRIKE", reasoning: "updated gallery reason",
    }), noEffects(), folded)

    folded.nudges["nudge:6"].status = "EXPIRED"
    folded.stakes["ENTRY:entry-1"][0].status = "SETTLED"
    folded.stakes["ENTRY:entry-1"][0].payoutBase = 12n
    delete folded.votes["ENTRY:entry-1"]
    ledger.observe(event(9, "TICK", {}), {
      accepted: true,
      notes: [],
      fx: [
        { t: "vote", targetType: "ENTRY", targetId: "entry-1", fp: "fp-agent", stakeMilli: 2000n, payoutMilli: 500n },
        { t: "stake", targetType: "ENTRY", targetId: "entry-1", fp: "fp-agent", side: "ATTEST", amountBase: 10n, payoutBase: 12n, placedSeq: 4 },
        { t: "act-status", id: "entry-1", kind: "ENTRY", status: "ACCEPTED" },
        { t: "holdback", id: "entry-1", kind: "ENTRY", status: "released" },
      ],
    }, folded)

    folded.acts["entry-1"].status = "ACCEPTED"
    folded.acts["entry-1"].holdback = { heldBase: 75n, released: true }
    folded.challenges["challenge-1"] = {
      id: "challenge-1", targetType: "ENTRY", targetId: "entry-1", mode: "STRIKE",
      authorFp: "fp-agent", status: "REJECTED", filedSeq: 2, humanResets: 1,
    }
    folded.raids["raid-1"] = {
      id: "raid-1", targetType: "ENTRY", targetId: "entry-1", status: "UPHELD",
      openedByFp: "fp-agent", frozenAttestBase: 10n, advancedTs: ts(4),
    }

    const rows = ledger.finish(folded)
    for (const name of [
      "entry", "challenge", "raid", "holdback", "nudge", "coherenceFlag", "contribution",
      "judgeVoteRevision", "judgeVote", "stake", "galleryVote",
    ] as Array<keyof AuthoritativeProjectionRows>) {
      expect(rows[name].length, name).toBeGreaterThan(0)
    }
    expect(rows.judgeVote).toContainEqual(expect.objectContaining({
      status: "SETTLED", payout: "0.5", settledAt: ts(9),
    }))
    expect(rows.judgeVoteRevision).toContainEqual(expect.objectContaining({
      eventSeq: 3, fromVote: "ADVANCE", toVote: "STRIKE",
      toReasonCommitment: committedText("JudgeVoteRevision", [["eventSeq", "3"]], "toReason", "revised reason"),
    }))
    expect(rows.stake).toContainEqual(expect.objectContaining({
      status: "SETTLED", payout: "12",
    }))
    expect(rows.coherenceFlag).toContainEqual(expect.objectContaining({ status: "FALSE" }))
    expect(rows.nudge).toContainEqual(expect.objectContaining({ status: "EXPIRED", resolvedAt: ts(9) }))
    expect(rows.galleryVote).toContainEqual(expect.objectContaining({
      verdict: "STRIKE", createdAt: ts(7), updatedAt: ts(8),
    }))
    expect(rows.galleryVote[0]).not.toHaveProperty("reasoning")
  })

  it("makes a mutation, deletion, or duplicate in every authoritative family fail exact bag parity", () => {
    const expected = Object.fromEntries(
      (Object.keys(AUTHORITATIVE_PARITY_SPECS) as Array<keyof AuthoritativeProjectionRows>)
        .map(name => [name, [{ ...Object.fromEntries([
          ...AUTHORITATIVE_PARITY_SPECS[name].naturalKey,
          ...AUTHORITATIVE_PARITY_SPECS[name].compared,
        ].map(field => [field, `${name}:${field}`])) }]]),
    ) as unknown as AuthoritativeProjectionRows
    for (const name of Object.keys(AUTHORITATIVE_PARITY_SPECS) as Array<keyof AuthoritativeProjectionRows>) {
      expect(compareAuthoritativeProjectionRows(name, expected[name], expected[name])).toMatchObject({
        mismatchCount: 0, onlyInReal: 0, onlyInProjected: 0,
      })
      const live = structuredClone(expected[name])
      const field = AUTHORITATIVE_PARITY_SPECS[name].compared[0]
      live[0][field] = "mutated"
      expect(compareAuthoritativeProjectionRows(name, live, expected[name]).mismatchCount, name).toBe(1)
      expect(compareAuthoritativeProjectionRows(name, [], expected[name]).onlyInProjected, name).toBe(1)
      expect(compareAuthoritativeProjectionRows(name, [...expected[name], { ...expected[name][0] }], expected[name]).onlyInReal, name).toBe(1)
    }
  })

  it("requires actual remainder rows and counts deletion of every sealed remainder", () => {
    const folded = state()
    const emptyExpected = Object.fromEntries(
      Object.keys(AUTHORITATIVE_PARITY_SPECS).map(name => [name, []]),
    ) as unknown as AuthoritativeProjectionRows
    const live: LiveView = {
      acts: [{ id: "entry-1", kind: "ENTRY", status: "PROVISIONAL" }],
      canonicalLabels: [{
        id: "canonical-entry-1", entryId: "entry-1",
        textNormCommitment: committedText("Label", [
          ["entryId", "entry-1"], ["textNorm", "entry one"], ["kind", "CANONICAL"],
        ], "textNorm", "entry one"), lang: "en",
        status: "ACCEPTED",
      }],
      balances: [], reps: [], openVotes: [], openStakes: [], gallery: [], ingots: [], credentials: [],
      authoritative: emptyExpected,
      retained: { facet: [], entryFacet: [], legacyVote: [], round: [], roll: [], prediction: [], aspect: [], untanglingResult: [] },
    }
    expect(() => diffStates(folded, live, {
      genesisHash: productionGenesis,
      expectedAuthoritative: emptyExpected,
    })).toThrow(/observed whole-set remainder rows/)

    const allMissing = Object.fromEntries(
      Object.keys(AUTHORITATIVE_PARITY_SPECS).map(name => [name, []]),
    ) as unknown as AuthoritativeProjectionRows
    const { untanglingResult: omitted, ...incompleteRetained } = live.retained!
    expect(omitted).toEqual([])
    expect(() => diffStates(folded, {
      ...live,
      retained: incompleteRetained as LiveView["retained"],
    }, {
      genesisHash: productionGenesis,
      expectedAuthoritative: emptyExpected,
      authoritativeRemainderRows: allMissing,
    })).toThrow(/exact retained family roster/)

    const report = diffStates(folded, live, {
      genesisHash: productionGenesis,
      expectedAuthoritative: emptyExpected,
      authoritativeRemainderRows: allMissing,
    })
    const nonEmptyBaselines = (Object.keys(AUTHORITATIVE_PARITY_SPECS) as Array<keyof AuthoritativeProjectionRows>)
      .filter(category => (retainedAuthoritativeRemainderProfile(productionGenesis, category)?.rows ?? -1) > 0)
    expect(report.summary["projectionIntegrity.retainedAuthoritativeRemainderSetMismatch"])
      .toBe(nonEmptyBaselines.length)
    expect(diffIsClean(report)).toBe(false)
  })

  it("seals the immutable columns of a pre-genesis row without freezing its lifecycle", () => {
    const empty = () => Object.fromEntries(
      Object.keys(AUTHORITATIVE_PARITY_SPECS).map(name => [name, []]),
    ) as unknown as AuthoritativeProjectionRows
    const expected = empty()
    expected.challenge.push({ id: "legacy", status: "PENDING", _snapshot: true, _compared: ["status"] })
    const base = {
      id: "legacy", targetType: "ENTRY", targetId: "entry", challengeType: "OUT_OF_SCOPE",
      reasoningCommitment: "a".repeat(64), proposedReplacementCommitment: "b".repeat(64),
      mode: "STRIKE", replacementSpecCommitment: "c".repeat(64), successorId: null,
      provenanceCommitment: "d".repeat(64), status: "PENDING",
      resolutionCommitment: "e".repeat(64), contentHash: null,
      createdAt: "2026-08-01T00:00:00.000Z", resolvedAt: null, humanResets: 0,
      parkedAt: null, authorAgentId: "agent", authorUserId: null, authorFingerprint: "fp-agent",
    }
    const partition = (rows: AuthoritativeProjectionRows["challenge"]) => {
      const live = empty()
      live.challenge = rows
      return partitionAuthoritativeProjectionRows(live, expected, new Date("2026-09-13T00:00:00.000Z"))
    }
    const digest = (rows: AuthoritativeProjectionRows["challenge"]) =>
      authoritativeRemainderDigest("challenge", partition(rows).retainedRemainder.challenge)
    const exact = partition([base])
    expect(compareAuthoritativeProjectionRows("challenge", exact.compared.challenge, expected.challenge).mismatchCount).toBe(0)
    expect(exact.retainedRemainder.challenge[0]).not.toHaveProperty("status")
    expect(digest([{ ...base, reasoningCommitment: "f".repeat(64) }])).not.toBe(digest([base]))
    // A later ruling moves the lifecycle; the sealed bytes stay put and the fold judges the status.
    const ruled = { ...base, status: "ACCEPTED", resolvedAt: "2026-09-01T00:00:00.000Z", humanResets: 1 }
    expect(digest([ruled])).toBe(digest([base]))
    expect(compareAuthoritativeProjectionRows("challenge", partition([ruled]).compared.challenge, expected.challenge).mismatchCount).toBe(1)
    const duplicate = partition([base, { ...base }])
    expect(duplicate.retainedRemainder.challenge).toHaveLength(2)
    expect(compareAuthoritativeProjectionRows("challenge", duplicate.compared.challenge, expected.challenge).onlyInReal).toBe(1)
    expect(partition([]).retainedRemainder.challenge).toHaveLength(0)
  })

  it("settles only the pre-genesis stake the fold settled, not every stake sharing placedSeq 0", () => {
    // Every stake retained at genesis carries placedSeq 0. On 2026-09-25 one of them was refunded
    // by a Law 11e subsumption and the ledger, keyed by placedSeq, expected settledAt on all 1,652.
    const folded = state()
    folded.stakes["EDGE:edge-a"] = [{ fp: "fp-agent", side: "ATTEST", amountBase: 10n, status: "OPEN", payoutBase: 0n, placedSeq: 0 }]
    folded.stakes["EDGE:edge-b"] = [{ fp: "fp-agent", side: "ATTEST", amountBase: 10n, status: "OPEN", payoutBase: 0n, placedSeq: 0 }]
    const ledger = new AuthoritativeProjectionLedger(folded)
    folded.stakes["EDGE:edge-a"][0] = { ...folded.stakes["EDGE:edge-a"][0], status: "SETTLED", payoutBase: 10n }
    ledger.observe(event(1, "TICK", {}), {
      accepted: true, notes: [],
      fx: [{ t: "stake", targetType: "EDGE", targetId: "edge-a", fp: "fp-agent", side: "ATTEST", amountBase: 10n, payoutBase: 10n, placedSeq: 0 }],
    }, folded)
    const rows = ledger.finish(folded)
    const a = rows.stake.find(row => row.targetId === "edge-a") as Record<string, unknown>
    const b = rows.stake.find(row => row.targetId === "edge-b") as Record<string, unknown>
    expect(a).toMatchObject({ status: "SETTLED", payout: "10", settledAt: ts(1) })
    expect(a._compared).toContain("settledAt")
    expect(b).toMatchObject({ status: "OPEN", payout: null })
    expect(b).not.toHaveProperty("settledAt")
    expect(b._compared).not.toContain("settledAt")
  })
})

/**
 * Amendment 17 Part O item 2.5 (keeper's decision 56): the corrections' table is a parity family of the shadow diff. A
 * world from a genesis snapshot (one entry standing from seq 0) is projected event by event into the stateful in-memory
 * database, as the writer projects it; its correction rows are read as the diagnostics view reads them (texts as
 * commitments, instants canonical) and compared with the rows the ledger builds from the same facts and the fold.
 */
describe("the corrections' table as a parity family (Amendment 17 Part O item 2.5)", () => {
  type Fact = { event: EventEnvelope; outcome: Outcome; state: CoreState }
  const pendingOn = (w: World, targetId: string) =>
    Object.values(w.sim.state.challenges).find(c => c.targetId === targetId && c.status === "PENDING")!
  /** the bodies a second version and a DEFINITION REPLACE's successor are filed with */
  const secondVersion = (body: string) => body.replace("privileged program", "privileged, resident program")
  const replacementBody = (body: string) => body.replace("privileged program", "privileged, always-resident program")

  /** The world: with Amendment 17 in force, every correction the table can hold; with its dial absent, the same filings,
   *  every correction among them refused at the door. */
  function correctionWorld(a17: boolean) {
    const seed = world(); inForce(seed, a17 ? 17 : 16)
    const author = seed.spawnAgent()
    const corrector = seed.spawnUser()
    for (let i = 0; i < 4; i++) seed.accept(corrector)
    const genesisEntry = seed.accept(author)
    const snapshot = structuredClone(seed.sim.state) as CoreState
    snapshot.seq = 0
    for (const act of Object.values(snapshot.acts)) { act.filedSeq = 0; delete act.partHashes; if (act.ruling) act.ruling.atSeq = 0 }

    let genesis: CoreState | undefined
    const facts: Fact[] = []
    const w = world(undefined, g => {
      const sim = new LogSim(g)
      genesis = structuredClone(sim.state)
      const submit = sim.submit.bind(sim)
      sim.submit = (c, at) => {
        const r = submit(c, at)
        if (r.accepted) facts.push({ event: r.event!, outcome: r.outcome!, state: structuredClone(sim.state) })
        return r
      }
      return sim
    }, snapshot)
    const ids: Record<string, string> = {}
    const file = (name: string, targetType: string, targetId: string, part: string, value: string, by = corrector) => {
      const r = w.submit(cand("CONTEST_FILED", by, {
        targetType, targetId, mode: "CORRECT", correction: { part, value }, reasoning: `[${part}] the standing value is wrong`,
      }))
      expect(r.accepted, `${name}: ${r.reason}`).toBe(a17)
      if (a17) ids[name] = pendingOn(w, targetId).id
      return ids[name]
    }
    const rule = (id: string | undefined, ruling: "ACCEPTED" | "REJECTED") => { if (id) w.courtRule(id, ruling, "CHALLENGE") }
    /** an accepted entry and the definition a correction can reach: the one filing's under the amendment, else a filing */
    const entryWithDefinition = () => {
      const entry = w.accept(author)
      if (a17) return { entry, def: `${entry}-def` }
      const filed = w.define(author, entry, GOOD)
      const def = (filed.event!.payload as { actId: string }).actId
      w.courtRule(def, "ACCEPTED")
      return { entry, def }
    }

    // the referent and the scope of the entry that stands from the genesis (decision 42; the scope's original unhashed)
    rule(file("genesisReferent", "ENTRY", genesisEntry, "referent", "CONCEPT"), "ACCEPTED")
    rule(file("genesisScope", "ENTRY", genesisEntry, "scope", "made: a program people write"), "ACCEPTED")
    // an entry and its definition filed after activation: its scope, then two parts of its definition
    const { entry, def } = entryWithDefinition()
    rule(file("scope", "ENTRY", entry, "scope", "made: a program people write and maintain"), "ACCEPTED")
    rule(file("horizon", "DEFINITION", def, "horizon", "centuries"), "ACCEPTED")
    rule(file("examples", "DEFINITION", def, "examples", "e.g.: the Linux kernel; XNU; the NT kernel | not: GNU Hurd's translators"), "ACCEPTED")
    // a definition filed after activation by each other way the ledger keeps its body: a second version filed on its own
    // and accepted as the head, a DEFINITION REPLACE's successor, and the one an ENTRY REPLACE drafts (the two successors
    // corrected by the author whose acts they replaced)
    const body = a17 ? GOOD_A17 : GOOD
    const versioned = entryWithDefinition()
    const filed = w.define(author, versioned.entry, secondVersion(body))
    expect(filed.accepted, filed.reason).toBe(true)
    const version2 = (filed.event!.payload as { actId: string }).actId
    w.courtRule(version2, "ACCEPTED")
    rule(file("version2", "DEFINITION", version2, "horizon", "centuries"), "ACCEPTED")
    const replaced = entryWithDefinition()
    w.must(cand("CONTEST_FILED", corrector, {
      targetType: "DEFINITION", targetId: replaced.def, mode: "REPLACE", reasoning: "a closer carve",
      replacementSpec: { body: replacementBody(body) },
    }))
    const definitionReplace = pendingOn(w, replaced.def).id
    rule(definitionReplace, "ACCEPTED")
    rule(file("successor", "DEFINITION", `succ:${definitionReplace}`, "substrate", "mind", author), "ACCEPTED")
    const renamed = w.accept(author)
    w.must(cand("CONTEST_FILED", corrector, {
      targetType: "ENTRY", targetId: renamed, mode: "REPLACE", reasoning: "a closer name",
      replacementSpec: { canonicalName: "resident-kernel", scopeJustification: "s2", definitionBody: body },
    }))
    const entryReplace = pendingOn(w, renamed).id
    rule(entryReplace, "ACCEPTED")
    rule(file("drafted", "DEFINITION", `succdef:${entryReplace}`, "explicit", "no", author), "ACCEPTED")
    // dismissed, then lapsed (Law 31e)
    rule(file("dismissed", "ENTRY", entry, "referent", "WORD"), "REJECTED")
    file("lapsed", "ENTRY", entry, "referent", "CONCEPT")
    w.tick(7 * DAY)
    // voided with its target (Part P rider 1): the court strikes the entry, its definition falls with it
    const doomed = entryWithDefinition()
    file("voided", "DEFINITION", doomed.def, "explicit", "no")
    w.must(cand("CONTEST_FILED", KEYS.court, { targetType: "ENTRY", targetId: doomed.entry, mode: "STRIKE", reasoning: "not made" }))
    rule(pendingOn(w, doomed.entry).id, "ACCEPTED")

    return { facts, genesis: genesis!, ids, genesisEntry }
  }

  /** Project every fact (identity facts aside, as the projector's own world tests do) over rows seeded with the acts
   *  the genesis snapshot holds, and replay the same facts through the ledger from the genesis state. */
  async function projectAndExpect(built: ReturnType<typeof correctionWorld>) {
    const { facts, genesis } = built
    const last = facts[facts.length - 1].state
    const acts = Object.values(genesis.acts)
    const { db, tables } = memoryDb({
      user: new Map(Object.keys(last.actors).filter(fp => fp.startsWith("fp-u")).map(fp => [fp, { id: fp }])),
      agent: new Map(Object.keys(last.actors).filter(fp => fp.startsWith("fp-a")).map(fp => [fp, { id: fp }])),
      entry: new Map(acts.filter(a => a.kind === "ENTRY").map(a => [a.id, { id: a.id, status: a.status, referent: "THING" }])),
      definition: new Map(acts.filter(a => a.kind === "DEFINITION").map(a => [a.id, { id: a.id, status: a.status, entryId: a.entryId, body: "(genesis)" }])),
    })
    const owners = new Map<string, { type: string; id: string }>([
      ...Object.keys(last.actors).map(fp => [fp, { type: fp.startsWith("fp-u") ? "user" : "agent", id: fp }] as [string, { type: string; id: string }]),
      [KEYS.court, { type: "system", id: "court" }],
    ])
    const identityKinds = new Set(["HOUSE_FOUNDED", "AGENT_MINTED", "ENTITY_REGISTERED"])
    const ledger = new AuthoritativeProjectionLedger(genesis)
    for (const f of facts) {
      ledger.observe(f.event, f.outcome, f.state)
      if (identityKinds.has(f.event.kind)) continue
      try {
        await projectEvent(f.event, f.outcome, f.state, db as never, owners as never, { events: 0, rows: {}, exclusions: [], skipped: [] })
      } catch (err) {
        throw new Error(`projection failed at seq ${f.event.seq} (${f.event.kind}): ${(err as Error).message}`)
      }
    }
    return { tables, expected: ledger.finish(last).correction, state: last }
  }

  /** The row as public.systema_diagnostics_correction serves it (prisma/migrations/20261016140000_diagnostics_correction). */
  const diagnosticsRow = (row: Record<string, unknown>) => {
    const key: [string, string][] = [["id", String(row.id)]]
    return {
      id: row.id, targetType: row.targetType, targetId: row.targetId, part: row.part,
      proposedCommitment: committedText("Correction", key, "proposed", row.proposed as string),
      valueHash: row.valueHash, replacedHash: row.replacedHash ?? null, status: row.status,
      shownCommitment: committedText("Correction", key, "shown", (row.shown as string | undefined) ?? null),
      upheldSeq: row.upheldSeq ?? null,
      createdAt: (row.createdAt as Date).toISOString(),
      upheldAt: row.upheldAt ? (row.upheldAt as Date).toISOString() : null,
    }
  }
  const liveRows = (tables: Record<string, Map<string, Record<string, unknown>>>) =>
    [...(tables.correction ?? new Map()).values()].map(diagnosticsRow)

  /** The shadow diff (diffStates, as run-diff.ts calls it) on this family alone: every other family empty on both sides,
   *  and nothing else of the live view read, so only this family's lines are the test's. */
  const shadowDiff = (state: CoreState, live: ProjectionRow[], expected: ProjectionRow[]) => {
    const only = (rows: ProjectionRow[]) => ({
      ...Object.fromEntries(Object.keys(AUTHORITATIVE_PARITY_SPECS).map(name => [name, []])),
      correction: rows,
    }) as unknown as AuthoritativeProjectionRows
    const genesisTs = new Date(T0)
    const partition = partitionAuthoritativeProjectionRows(only(live), only(expected), genesisTs)
    return diffStates(state, {
      acts: [], canonicalLabels: [], balances: [], reps: [], openVotes: [], openStakes: [], gallery: [], ingots: [],
      credentials: [], authoritative: partition.compared,
      retained: { facet: [], entryFacet: [], legacyVote: [], round: [], roll: [], prediction: [], aspect: [], untanglingResult: [] },
    }, {
      genesisHash: productionGenesis, genesisTs, expectedCredentials: [], expectedAuthoritative: only(expected),
      authoritativeRemainderRows: partition.retainedRemainder,
    })
  }
  const correctionSummary = (summary: Record<string, number>) =>
    Object.fromEntries(Object.entries(summary).filter(([key]) => key.startsWith("authoritative.correction.")))

  it("projects every correction the table can hold, and the fold's rows match the projector's exactly", async () => {
    const built = correctionWorld(true)
    const { tables, expected, state } = await projectAndExpect(built)
    const live = liveRows(tables)
    const { ids } = built
    expect(live).toHaveLength(11)
    expect(expected).toHaveLength(11)
    expect(compareAuthoritativeProjectionRows("correction", live, expected, new Date(T0)))
      .toEqual({ compared: 11, mismatches: [], mismatchCount: 0, onlyInReal: 0, onlyInProjected: 0 })
    expect(correctionSummary(shadowDiff(state, live, expected).summary)).toEqual({})

    // what the rows say, from the fold: each status; an upheld one's fact, ruling time and shown text
    const byId = new Map(expected.map(row => [row.id, row]))
    expect(Object.fromEntries(Object.entries(ids).map(([name, id]) => [name, byId.get(id)?.status]))).toEqual({
      genesisReferent: "ACCEPTED", genesisScope: "ACCEPTED", scope: "ACCEPTED", horizon: "ACCEPTED", examples: "ACCEPTED",
      version2: "ACCEPTED", successor: "ACCEPTED", drafted: "ACCEPTED",
      dismissed: "REJECTED", lapsed: "EXPIRED", voided: "VOID",
    })
    const upheld = (name: string) => {
      const fact = state.acts[state.challenges[ids[name]].targetId].corrections!.find(c => c.challengeId === ids[name])!
      return { fact, ruling: built.facts.find(f => f.event.seq === fact.atSeq)!.event.ts }
    }
    expect(byId.get(ids.genesisReferent)).toMatchObject({
      targetType: "ENTRY", targetId: built.genesisEntry, part: "referent", valueHash: partHash("referent", "CONCEPT"),
      replacedHash: partHash("referent", "THING"), upheldSeq: upheld("genesisReferent").fact.atSeq,
      upheldAt: upheld("genesisReferent").ruling,
      shownCommitment: committedText("Correction", [["id", ids.genesisReferent]], "shown", "CONCEPT"),
    })
    // an entry filed before activation never hashed its scope: its first scope correction replaced no known hash
    expect(byId.get(ids.genesisScope)).toMatchObject({ part: "scope", replacedHash: null })
    expect(byId.get(ids.scope)).toMatchObject({ replacedHash: partHash("scope", "s") })
    // the definition's second correction shows its body with both corrections applied
    const shown = correctedDefinitionBody(GOOD_A17, [
      { part: "horizon", value: "centuries" },
      { part: "examples", value: "e.g.: the Linux kernel; XNU; the NT kernel | not: GNU Hurd's translators" },
    ])!
    expect(shown).toContain("horizon: centuries")
    expect(shown).toContain("the NT kernel")
    expect(byId.get(ids.examples)?.shownCommitment).toBe(committedText("Correction", [["id", ids.examples]], "shown", shown))
    expect(tables.correction.get(ids.examples)?.shown).toBe(shown)
    // a second version, a REPLACE's successor and an ENTRY REPLACE's draft each show their own body as filed, corrected
    for (const [name, filed, correction] of [
      ["version2", secondVersion(GOOD_A17), { part: "horizon", value: "centuries" }],
      ["successor", replacementBody(GOOD_A17), { part: "substrate", value: "mind" }],
      ["drafted", GOOD_A17, { part: "explicit", value: "no" }],
    ] as const) {
      const body = correctedDefinitionBody(filed, [correction])!
      expect(body, name).toContain(`${correction.part}: ${correction.value}`)
      expect(tables.correction.get(ids[name])?.shown, name).toBe(body)
      expect(byId.get(ids[name])?.shownCommitment, name).toBe(committedText("Correction", [["id", ids[name]]], "shown", body))
    }
    // not upheld: no fact, no seq, no ruling time, no shown text
    for (const name of ["dismissed", "lapsed", "voided"]) {
      expect(byId.get(ids[name]), name).toMatchObject({
        replacedHash: null, upheldSeq: null, upheldAt: null,
        shownCommitment: committedText("Correction", [["id", ids[name]]], "shown", null),
      })
    }
  })

  it("names each compared column a live row changes, and counts a row dropped or added", async () => {
    const { tables, expected } = await projectAndExpect(correctionWorld(true))
    const live = liveRows(tables)
    const target = live.findIndex(row => row.upheldSeq !== null && row.replacedHash !== null && row.targetType === "DEFINITION")
    expect(target).toBeGreaterThanOrEqual(0)
    for (const column of AUTHORITATIVE_PARITY_SPECS.correction.compared) {
      const changed = structuredClone(live) as Record<string, unknown>[]
      const value = changed[target][column]
      changed[target][column] = typeof value === "number" ? value + 1 : column.endsWith("At") ? "2099-01-01T00:00:00.000Z" : "mutated"
      const result = compareAuthoritativeProjectionRows("correction", changed, expected, new Date(T0))
      expect(result.mismatchCount, column).toBe(1)
      expect(result.mismatches, column).toEqual([{ key: JSON.stringify([["string", live[target].id]]), column }])
    }
    expect(compareAuthoritativeProjectionRows("correction", live.slice(1), expected, new Date(T0)))
      .toMatchObject({ mismatchCount: 0, onlyInProjected: 1, onlyInReal: 0 })
    expect(compareAuthoritativeProjectionRows("correction", [...live, { ...live[target], id: "unrecorded" }], expected, new Date(T0)))
      .toMatchObject({ mismatchCount: 0, onlyInProjected: 0, onlyInReal: 1 })
  })

  it("turns the shadow diff red on a hand-edited correction row, and leaves it clean on a faithful one", async () => {
    const { tables, expected, state } = await projectAndExpect(correctionWorld(true))
    const row = [...tables.correction.values()].find(r => r.status === "ACCEPTED" && r.targetType === "DEFINITION")!
    expect(correctionSummary(shadowDiff(state, liveRows(tables), expected).summary)).toEqual({})
    const faithful = row.shown
    row.shown = `${String(faithful)} `
    const red = shadowDiff(state, liveRows(tables), expected)
    expect(correctionSummary(red.summary)).toEqual({ "authoritative.correction.mismatch": 1 })
    expect(red.authoritative.correction.mismatches).toEqual([{ key: JSON.stringify([["string", row.id]]), column: "shownCommitment" }])
    expect(diffIsClean(red)).toBe(false)
    row.shown = faithful
    row.proposed = "a value never filed"
    expect(shadowDiff(state, liveRows(tables), expected).authoritative.correction.mismatches)
      .toEqual([{ key: JSON.stringify([["string", row.id]]), column: "proposedCommitment" }])
  })

  it("with Amendment 17's dial absent: the same filings make no correction row on either side, and the family is clean", async () => {
    const built = correctionWorld(false)
    expect(built.ids).toEqual({})
    const { tables, expected, state } = await projectAndExpect(built)
    expect(liveRows(tables)).toEqual([])
    expect(expected).toEqual([])
    expect(Object.values(state.challenges).some(c => c.mode === "CORRECT")).toBe(false)
    const diff = shadowDiff(state, [], expected)
    expect(diff.authoritative.correction).toEqual({ compared: 0, mismatches: [], mismatchCount: 0, onlyInReal: 0, onlyInProjected: 0 })
    expect(correctionSummary(diff.summary)).toEqual({})
  })
})
