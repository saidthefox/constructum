import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { computeContentHash } from "../../lib/contentHash"
import { cand, makeWorld } from "../../core/__tests__/harness"
import {
  RESEARCH_SNAPSHOT_SCHEMA,
  buildResearchSnapshot,
  researchSnapshotHash,
  serializeResearchSnapshot,
  validateResearchSnapshot,
} from "../snapshot"

describe("research snapshot v1", () => {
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
    expect(act.content).toEqual({ name: "public-ledger", scope: "A public record made to persist.", referent: "THING", sense: null })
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
    const schema = JSON.parse(readFileSync(join(process.cwd(), "research", "schema-v1.json"), "utf8"))
    expect(schema.properties.schema.const).toBe(RESEARCH_SNAPSHOT_SCHEMA)
    expect(schema.required).toEqual(["schema", "realm", "source", "semantics", "counts", "acts", "contests", "cohorts", "limitations"])
    expect(schema.properties.acts.items.$ref).toBe("#/$defs/act")
  })
})
