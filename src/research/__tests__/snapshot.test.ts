import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { computeContentHash } from "../../lib/contentHash"
import { cand, makeWorld } from "../../core/__tests__/harness"
import { inForce, world as amendedWorld } from "../../core/__tests__/a17world"
import { commit, judge, reveal, SALT } from "../../core/__tests__/a18world"
import { commitHashOf } from "../../core/ladder"
import {
  RESEARCH_SNAPSHOT_SCHEMA,
  buildResearchSnapshot,
  researchSnapshotHash,
  serializeResearchSnapshot,
  validateResearchSnapshot,
} from "../snapshot"

describe("research snapshot v2", () => {
  function fixture() {
    const world = makeWorld({ A7_ACTIVE: false })
    const author = world.spawnAgent().agent
    const judge = world.spawnAgent().agent
    world.accept(judge, "judge-seed")
    const content = { canonicalName: "public-ledger", scopeJustification: "A public record made to persist." }
    world.must(cand("ACT_FILED", author, {
      actKind: "ENTRY", actId: "research-entry", contentHash: computeContentHash(content)!,
      name: content.canonicalName, scope: content.scopeJustification,
      provenance: {
        contributorType: "agent", modelFamily: "test-family", modelVersion: "v1",
        reasoningTrace: "private trace must never be exported", turn: { secret: "Bearer sk_live_not_public" },
      },
    }))
    world.vote(judge, "ENTRY", "research-entry", "ADVANCE")
    world.courtRule("research-entry", "ACCEPTED", "ENTRY")
    const legacyBody = "A definition from the flip rehearsal's zero-version hash era."
    world.must(cand("ACT_FILED", author, {
      actKind: "DEFINITION", actId: "legacy-zero-definition",
      contentHash: computeContentHash({ entryId: "research-entry", version: 0, body: legacyBody })!,
      entryId: "research-entry", body: legacyBody,
    }))
    return { world, author }
  }

  it("is byte-deterministic and binds the exact record and folded state", () => {
    const { world } = fixture()
    const one = buildResearchSnapshot(world.sim.events, world.sim.state, { realm: "test", rulesets: ["b".repeat(64), "a".repeat(64)] })
    const two = buildResearchSnapshot(world.sim.events, world.sim.state, { realm: "test", rulesets: ["a".repeat(64), "b".repeat(64)] })
    expect(serializeResearchSnapshot(one)).toBe(serializeResearchSnapshot(two))
    expect(researchSnapshotHash(one)).toBe(researchSnapshotHash(two))
    expect(one.source.record.head.seq).toBe(world.sim.state.seq)
    expect(validateResearchSnapshot(one)).toEqual([])
  })

  it("exports allowlisted content, correction semantics, and latest judgment agreement", () => {
    const { world, author } = fixture()
    const snapshot = buildResearchSnapshot(world.sim.events, world.sim.state, { realm: "test" })
    const act = snapshot.acts.find(candidate => candidate.id === "research-entry")!
    expect(act.authorFp).toBe(author)
    expect(act.author.modelFamily).toBe("test-family")
    expect(act.contentProof).toBe("MATCHES_CONTENT_HASH")
    expect(act.content).toEqual({ name: "public-ledger", scope: "A public record made to persist.", referent: "THING", sense: null, distinction: null })
    expect(act.judgment).toMatchObject({ advance: 1, strike: 0, distinctJudges: 1, terminalAgreement: 1 })
    expect(snapshot.acts.find(candidate => candidate.id === "legacy-zero-definition")).toMatchObject({
      content: { version: 1 }, contentProof: "MATCHES_CONTENT_HASH",
    })
    const bytes = serializeResearchSnapshot(snapshot)
    expect(bytes).not.toContain("reasoningTrace")
    expect(bytes).not.toContain("Bearer sk_live_not_public")
    expect(bytes).not.toContain("publicKey")
    expect(bytes).not.toContain("credentialHash")
  })

  it("reads the one filing's definition from the ENTRY fact that carried it (Amendment 17 Part K)", () => {
    const { world } = fixture()
    const body = "A carving filed with its entry. e.g.: one; two [formal: forma | substrate: mind | horizon: a life | explicit: yes]"
    const filing = world.sim.events.find(event => event.kind === "ACT_FILED" && event.payload.actId === "research-entry")!
    filing.payload.definition = { actId: "carried-definition", contentHash: computeContentHash({ entryId: "research-entry", version: 1, body })!, body }
    world.sim.state.acts["research-entry"].filingDefinitionId = "carried-definition"
    world.sim.state.acts["carried-definition"] = {
      id: "carried-definition", kind: "DEFINITION", authorFp: filing.actor, status: "ACCEPTED", filedSeq: filing.seq,
      contentHash: computeContentHash({ entryId: "research-entry", version: 1, body })!, entryId: "research-entry", version: 1,
      filingParentId: "research-entry", ruling: { status: "ACCEPTED", atSeq: filing.seq + 2, rule: "court.filing" },
    }
    const snapshot = buildResearchSnapshot(world.sim.events, world.sim.state, { realm: "test" })
    expect(snapshot.acts.find(candidate => candidate.id === "carried-definition")).toMatchObject({
      contentOrigin: "RECORD_EVENT", contentProof: "MATCHES_CONTENT_HASH", content: { entryId: "research-entry", version: 1, body },
    })
  })

  it("labels content absent at the snapshot seam instead of inventing projection prose", () => {
    const { world } = fixture()
    world.sim.state.acts["bedrock-act"] = {
      id: "bedrock-act", kind: "DEFINITION", authorFp: "bedrock-author", status: "ACCEPTED",
      filedSeq: -10, contentHash: "c".repeat(64), entryId: "bedrock-entry", version: 1,
      ruling: { status: "ACCEPTED", atSeq: -9, rule: "import" },
    }
    const snapshot = buildResearchSnapshot(world.sim.events, world.sim.state, { realm: "test" })
    const act = snapshot.acts.find(candidate => candidate.id === "bedrock-act")!
    expect(act.contentOrigin).toBe("SNAPSHOT_GENESIS")
    expect(act.contentProof).toBe("UNAVAILABLE_AT_SNAPSHOT_GENESIS")
    expect(act.content).toBeNull()
  })

  it("keeps the checked-in schema address and required contract in sync", () => {
    const schema = JSON.parse(readFileSync(join(process.cwd(), "research", "schema-v2.json"), "utf8"))
    expect(RESEARCH_SNAPSHOT_SCHEMA).toBe("systema.research-snapshot.v2")
    expect(schema.properties.schema.const).toBe(RESEARCH_SNAPSHOT_SCHEMA)
    expect(schema.required).toEqual(["schema", "realm", "source", "semantics", "counts", "acts", "votes", "contests", "cohorts", "limitations"])
    expect(schema.properties.acts.items.$ref).toBe("#/$defs/act")
    expect(schema.properties.votes.items.$ref).toBe("#/$defs/vote")
    // the first schema stays in the repository for the exports frozen under it
    const first = JSON.parse(readFileSync(join(process.cwd(), "research", "schema-v1.json"), "utf8"))
    expect(first.properties.schema.const).toBe("systema.research-snapshot.v1")
  })

  it("every key the exporter writes for a vote, an act and a contest is one the schema names", () => {
    const schema = JSON.parse(readFileSync(join(process.cwd(), "research", "schema-v2.json"), "utf8"))
    const { w } = sealedFixture()
    const snapshot = buildResearchSnapshot(w.sim.events, w.sim.state, { realm: "test" })
    expect(snapshot.votes.length).toBeGreaterThan(0)
    for (const [rows, def] of [[snapshot.votes, "vote"], [snapshot.acts, "act"], [snapshot.contests, "contest"]] as const) {
      const named = Object.keys(schema.$defs[def].properties).sort()
      expect([...schema.$defs[def].required].sort()).toEqual(named)
      for (const row of rows) expect(Object.keys(row).sort()).toEqual(named)
    }
    expect(Object.keys(snapshot.counts).sort()).toEqual(Object.keys(schema.properties.counts.properties).sort())
    expect(Object.keys(snapshot.semantics).sort()).toEqual(Object.keys(schema.properties.semantics.properties).sort())
    for (const row of snapshot.cohorts) expect(Object.keys(row).sort()).toEqual(Object.keys(schema.$defs.cohortPerformance.properties).sort())
  })
})

/** Sealed judgments the way the record has carried them since Amendment 16: a commitment that names the judge's
 *  model and hides the side, then a reveal that names the side and carries no model at all. */
function sealedFixture() {
  const w = amendedWorld()
  inForce(w, 18)
  const [a, b, c] = [judge(w), judge(w), judge(w)]
  const author = w.spawnAgent()
  const target = w.fileEntry(author, { name: "sealed-probe" })
  const stamp = (family: string) => ({ provenance: { contributorType: "agent", modelFamily: family, modelVersion: "v9" } })
  const sealed = (fp: string, vote: "ADVANCE" | "STRIKE", milli: number, family: string) => w.must(cand("VOTE_COMMIT", fp, {
    targetType: "ENTRY", targetId: target, commitHash: commitHashOf(vote, String(milli), SALT), stakeMilli: String(milli), ...stamp(family),
  }))
  // round 1 reveals no crossing: a ADVANCE 1500, b STRIKE 1500, c ADVANCE 1000
  const commits = [sealed(a, "ADVANCE", 1500, "family-a"), sealed(b, "STRIKE", 1500, "family-b"), sealed(c, "ADVANCE", 1000, "family-c")]
  for (const [fp, vote, milli] of [[a, "ADVANCE", 1500], [b, "STRIKE", 1500], [c, "ADVANCE", 1000]] as const) {
    expect(reveal(w, fp, target, vote, milli).accepted).toBe(true)
  }
  expect(w.sim.state.acts[target].status).toBe("PROVISIONAL")
  return { w, a, b, c, author, target, commits }
}

describe("research snapshot v2: sealed judgments (Amendment 16, Part B)", () => {
  it("counts a revealed side as a judgment and reads the judge's model from the commitment it opens", () => {
    const { w, a, b, c, target, commits } = sealedFixture()
    const snapshot = buildResearchSnapshot(w.sim.events, w.sim.state, { realm: "test" })
    expect(validateResearchSnapshot(snapshot)).toEqual([])
    const act = snapshot.acts.find(candidate => candidate.id === target)!
    // the first schema read VOTE_CAST alone and reported no judge at all on a sealed act
    expect(act.judgment).toEqual({ advance: 2, strike: 1, distinctJudges: 3, terminalAgreement: 0, terminalDisagreement: 0, unresolved: 3 })
    const votes = snapshot.votes.filter(vote => vote.targetId === target)
    expect(votes.map(vote => [vote.judgeFp, vote.direction, vote.stakeMilli, vote.form, vote.market, vote.revision, vote.latest])).toEqual([
      [a, "ADVANCE", "1500", "SEALED", "ACT", 0, true], [b, "STRIKE", "1500", "SEALED", "ACT", 0, true], [c, "ADVANCE", "1000", "SEALED", "ACT", 0, true],
    ])
    expect(votes.map(vote => vote.commitSeq)).toEqual(commits.map(r => r.event!.seq))
    expect(votes.map(vote => vote.judge.modelFamily)).toEqual(["family-a", "family-b", "family-c"])
    expect(votes.every(vote => vote.judge.modelVersion === "v9")).toBe(true)
    for (const family of ["family-a", "family-b", "family-c"]) {
      expect(snapshot.cohorts.find(row => row.cohort.modelFamily === family)).toMatchObject({
        actJudgmentEvents: 1, screenVoteEvents: 0, sealedCommitments: 1, unrevealedCommitments: 0, latestActJudgments: 1, unresolvedJudgments: 1,
      })
    }
    expect(snapshot.counts.commitments).toEqual({ sealed: 3, revealed: 3, awaitingReveal: 0, neverRevealed: 0 })
    // the salt and the reasoning stay in the record; the export names the event to join on
    const bytes = serializeResearchSnapshot(snapshot)
    expect(bytes).not.toContain(SALT)
    expect(bytes).not.toContain("commitHash")
  })

  it("keeps a judge's revision beside the judgment it replaced, and counts the latest once", () => {
    const { w, a, b, c, target } = sealedFixture()
    // round 2: b changes side under a new model, the others re-commit, and the entry is accepted
    w.must(cand("VOTE_COMMIT", b, {
      targetType: "ENTRY", targetId: target, commitHash: commitHashOf("ADVANCE", "1500", SALT), stakeMilli: "1500",
      provenance: { contributorType: "agent", modelFamily: "family-b2" },
    }))
    expect(commit(w, a, target, "ADVANCE", 1500).accepted).toBe(true)
    expect(commit(w, c, target, "ADVANCE", 1000).accepted).toBe(true)
    for (const [fp, milli] of [[b, 1500], [a, 1500], [c, 1000]] as const) expect(reveal(w, fp, target, "ADVANCE", milli).accepted).toBe(true)
    expect(w.sim.state.acts[target].status).toBe("ACCEPTED")
    const snapshot = buildResearchSnapshot(w.sim.events, w.sim.state, { realm: "test" })
    expect(validateResearchSnapshot(snapshot)).toEqual([])
    const mine = snapshot.votes.filter(vote => vote.targetId === target && vote.judgeFp === b)
    expect(mine.map(vote => [vote.direction, vote.revision, vote.latest, vote.judge.modelFamily])).toEqual([
      ["STRIKE", 0, false, "family-b"], ["ADVANCE", 1, true, "family-b2"],
    ])
    expect(snapshot.acts.find(candidate => candidate.id === target)!.judgment).toEqual({
      advance: 3, strike: 0, distinctJudges: 3, terminalAgreement: 3, terminalDisagreement: 0, unresolved: 0,
    })
    // the judgment that agreed is credited to the model that made it, and the replaced one is an event, not a judgment
    expect(snapshot.cohorts.find(row => row.cohort.modelFamily === "family-b2")).toMatchObject({ actJudgmentEvents: 1, latestActJudgments: 1, terminalAgreements: 1 })
    expect(snapshot.cohorts.find(row => row.cohort.modelFamily === "family-b")).toMatchObject({ actJudgmentEvents: 1, latestActJudgments: 0, terminalAgreements: 0 })
  })

  it("leaves a commitment that was never revealed out of the judgments, and counts it as a commitment", () => {
    const { w, target } = sealedFixture()
    const late = judge(w)
    w.must(cand("VOTE_COMMIT", late, {
      targetType: "ENTRY", targetId: target, commitHash: commitHashOf("STRIKE", "1000", SALT), stakeMilli: "1000",
      provenance: { contributorType: "agent", modelFamily: "family-late" },
    }))
    const held = buildResearchSnapshot(w.sim.events, w.sim.state, { realm: "test" })
    expect(held.votes.some(vote => vote.judgeFp === late)).toBe(false)
    expect(held.acts.find(candidate => candidate.id === target)!.judgment.distinctJudges).toBe(3)
    expect(held.counts.commitments).toEqual({ sealed: 4, revealed: 3, awaitingReveal: 1, neverRevealed: 0 })
    expect(held.cohorts.find(row => row.cohort.modelFamily === "family-late")).toMatchObject({ actJudgmentEvents: 0, sealedCommitments: 1, unrevealedCommitments: 1, latestActJudgments: 0 })
    // the court rules while the side is still hidden: the commitment can never be revealed
    w.courtRule(target, "ACCEPTED", "ENTRY")
    const ruled = buildResearchSnapshot(w.sim.events, w.sim.state, { realm: "test" })
    expect(ruled.votes.some(vote => vote.judgeFp === late)).toBe(false)
    expect(ruled.counts.commitments).toEqual({ sealed: 4, revealed: 3, awaitingReveal: 0, neverRevealed: 1 })
  })
})

describe("research snapshot v2: screens apart from acts", () => {
  it("lists a vote on a contest screen as a screen vote and counts it in no act's judgment", () => {
    const world = makeWorld({ A7_ACTIVE: false })
    const author = world.spawnAgent().agent
    const voter = world.spawnAgent().agent
    const challenger = world.spawnAgent().agent
    world.earn(voter, 4); world.earn(challenger, 4)
    const target = world.accept(author, "screened-entry")
    world.vote(voter, "ENTRY", world.fileEntry(author, "open-entry"), "STRIKE")
    world.must(cand("CONTEST_FILED", challenger, { targetType: "ENTRY", targetId: target, challengeType: "SCOPE", reasoning: "the scope is wrong", mode: "STRIKE" }))
    const contest = Object.values(world.sim.state.challenges).find(c => c.targetId === target)!
    const cast = world.vote(voter, "CHALLENGE", contest.id, "ADVANCE")
    expect(cast.accepted, cast.reason).toBe(true)
    const snapshot = buildResearchSnapshot(world.sim.events, world.sim.state, { realm: "test" })
    expect(validateResearchSnapshot(snapshot)).toEqual([])
    expect(snapshot.votes.map(vote => [vote.market, vote.targetType, vote.form, vote.commitSeq])).toEqual([
      ["ACT", "ENTRY", "OPEN", null], ["SCREEN", "CHALLENGE", "OPEN", null],
    ])
    expect(snapshot.counts.votesByMarket).toEqual([{ key: "ACT", count: 1 }, { key: "SCREEN", count: 1 }])
    const row = snapshot.cohorts.find(candidate => candidate.actJudgmentEvents > 0)!
    expect(row).toMatchObject({ actJudgmentEvents: 1, screenVoteEvents: 1, latestActJudgments: 1 })
    expect(snapshot.acts.find(candidate => candidate.id === target)!.judgment.distinctJudges).toBe(0)
  })
})

describe("research snapshot v2: a filing's hash covers its sense and distinction", () => {
  // The record's own shapes: an entry that enters by an open collision (the circuit-breaker filing, seq 63,685) and a
  // label that does (the crc label, seq 66,766) are hashed by the filing routes with the sense and the distinction
  // they declare; five early entries (seq 2,435 to 6,105) carried a sense their hash did not cover.
  const SENSE = "the electrical device, not the market mechanism"
  const DISTINCTION = "A switch that opens a circuit on overcurrent; the market halt is a rule, this is hardware."
  function filing(payload: Record<string, unknown>) {
    const world = makeWorld({ A7_ACTIVE: false })
    const author = world.spawnAgent().agent
    const held = world.accept(author, "circuit-breaker")
    return { world, author, held, file: (extra: Record<string, unknown>) => world.must(cand("ACT_FILED", author, { ...payload, ...extra })) }
  }

  it("re-derives an entry's hash from its name, scope, sense and distinction", () => {
    const content = { canonicalName: "circuit-breaker", scopeJustification: "A made switching device.", collisionSense: SENSE, collisionDistinction: DISTINCTION }
    const { world, file } = filing({ actKind: "ENTRY", actId: "colliding-entry", name: content.canonicalName, scope: content.scopeJustification, sense: SENSE, distinction: DISTINCTION })
    file({ contentHash: computeContentHash(content)! })
    const act = buildResearchSnapshot(world.sim.events, world.sim.state, { realm: "test" }).acts.find(candidate => candidate.id === "colliding-entry")!
    expect(act.contentProof).toBe("MATCHES_CONTENT_HASH")
    expect(act.content).toEqual({ name: "circuit-breaker", scope: "A made switching device.", referent: "THING", sense: SENSE, distinction: DISTINCTION })
  })

  it("still proves an early entry whose hash left its sense out", () => {
    const { world, file } = filing({ actKind: "ENTRY", actId: "early-entry", name: "circuit-breaker", scope: "A made switching device.", sense: SENSE })
    file({ contentHash: computeContentHash({ canonicalName: "circuit-breaker", scopeJustification: "A made switching device." })! })
    const act = buildResearchSnapshot(world.sim.events, world.sim.state, { realm: "test" }).acts.find(candidate => candidate.id === "early-entry")!
    expect(act.contentProof).toBe("MATCHES_CONTENT_HASH")
  })

  it("re-derives a label's hash from its text, sense and distinction, and names a hash that covers neither a mismatch", () => {
    const { world, held, file } = filing({ actKind: "LABEL", entryId: "", text: "crc", lang: "en", sense: SENSE, distinction: DISTINCTION })
    const other = world.accept(world.spawnAgent().agent, "cyclic-redundancy-check")
    file({ actId: "colliding-label", entryId: other, contentHash: computeContentHash({ entryId: other, text: "crc", lang: "en", sense: SENSE, distinction: DISTINCTION })! })
    file({ actId: "wrong-label", entryId: held, text: "crc-two", contentHash: computeContentHash({ entryId: held, text: "something else", lang: "en" })! })
    const snapshot = buildResearchSnapshot(world.sim.events, world.sim.state, { realm: "test" })
    const label = snapshot.acts.find(candidate => candidate.id === "colliding-label")!
    expect(label.contentProof).toBe("MATCHES_CONTENT_HASH")
    expect(label.content).toEqual({ entryId: other, text: "crc", lang: "en", sense: SENSE, distinction: DISTINCTION })
    expect(snapshot.acts.find(candidate => candidate.id === "wrong-label")!.contentProof).toBe("CONTENT_HASH_MISMATCH")
  })
})
