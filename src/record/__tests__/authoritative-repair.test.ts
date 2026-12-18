import { describe, expect, it } from "vitest"
import { AUTHORITATIVE_PARITY_SPECS, type AuthoritativeProjectionRows, type ProjectionRow } from "../authoritative-projection"
import { applyAuthoritativeRepair, planAuthoritativeRepair } from "../authoritative-repair"
import { committedJson, projectionFieldCommitment, withProjectionCommitmentSources } from "../projection-commitment"

const GENESIS = new Date("2026-08-16T17:13:50.190Z")

const empty = (): AuthoritativeProjectionRows =>
  Object.fromEntries(Object.keys(AUTHORITATIVE_PARITY_SPECS).map(name => [name, []])) as unknown as AuthoritativeProjectionRows

const holdback = (overrides: ProjectionRow = {}): ProjectionRow => ({
  targetType: "ENTRY", targetId: "e1", heldBase: "75000000", authorFp: "fp-author", released: false,
  createdAt: "2026-09-13T20:55:26.274Z", releasedAt: null, ...overrides,
})

describe("authoritative projection repair plan", () => {
  it("inserts a missing record-backed holdback and updates stale scalar columns", () => {
    const live = empty()
    const expected = empty()
    expected.holdback.push(holdback())
    expected.holdback.push(holdback({ targetId: "e2", released: true, releasedAt: "2026-09-14T09:01:42.892Z" }))
    live.holdback.push(holdback({ targetId: "e2", released: true, releasedAt: "2026-09-14T09:02:00.000Z", createdAt: "2026-09-13T21:00:00.000Z" }))

    const plan = planAuthoritativeRepair(live, expected, new Map(), GENESIS)
    expect(plan.blocked).toEqual([])
    expect(plan.inserts).toHaveLength(1)
    expect(plan.inserts[0].values).toMatchObject({
      target_id: { value: "e1" }, held_base: { value: "75000000", cast: "bigint" }, released: { value: false },
    })
    expect(plan.updates).toHaveLength(1)
    expect(plan.updates[0]).toMatchObject({
      family: "holdback",
      fields: ["createdAt", "releasedAt"],
      where: { target_type: { value: "ENTRY" }, target_id: { value: "e2" } },
      set: { created_at: { value: "2026-09-13T20:55:26.274Z" }, released_at: { value: "2026-09-14T09:01:42.892Z" } },
    })
    expect(plan.counts).toMatchObject({ "holdback.insert": 1, "holdback.update.createdAt": 1, "holdback.update.releasedAt": 1 })
    expect(planAuthoritativeRepair(live, expected, new Map(), GENESIS).digest).toBe(plan.digest)
  })

  it("restores prose-bearing columns only from the recorded commitment source", async () => {
    const key = [["id", "d1"]] as const
    const { result: expectedCommitment, sources } = await withProjectionCommitmentSources(async () =>
      committedJson("Definition", key, "provenance", { contributorId: "a1" }))
    const staleCommitment = committedJson("Definition", key, "provenance", { contributorId: "stale" })
    const row = (provenanceCommitment: string): ProjectionRow => ({
      id: "d1", entryId: "e1", version: 1, bodyCommitment: "b", provenanceCommitment, status: "ACCEPTED",
      contentHash: "c", createdAt: "2026-09-13T20:55:26.274Z",
    })
    const live = empty()
    const expected = empty()
    live.definition.push(row(staleCommitment))
    expected.definition.push(row(expectedCommitment))

    const plan = planAuthoritativeRepair(live, expected, sources, GENESIS)
    expect(plan.updates[0].set.provenance).toEqual({ value: '{"contributorId":"a1"}', cast: "jsonb" })
    const withoutSources = planAuthoritativeRepair(live, expected, new Map(), GENESIS)
    expect(withoutSources.updates).toEqual([])
    expect(withoutSources.blocked[0].reason).toContain("source is unavailable")
  })

  it("blocks unreviewed columns, unbacked live rows, and families without a reviewed insert", () => {
    const live = empty()
    const expected = empty()
    expected.holdback.push(holdback())
    live.holdback.push(holdback({ authorFp: "fp-author" }), holdback())
    const entry = { id: "e9", canonicalNameCommitment: "n", status: "ACCEPTED", referent: "THING", scopeJustificationCommitment: "s", contentHash: "h", createdAt: "2026-09-13T20:55:26.274Z" }
    live.entry.push({ ...entry, status: "REJECTED" })
    expected.entry.push(entry)
    expected.agent.push({ id: "a9", labelCommitment: "l", modelFamilyCommitment: "m", modelVersionCommitment: "v", houseId: "h", lineageId: null, admissionBasisCommitment: "b", createdAt: "2026-09-13T20:55:26.274Z" })

    const plan = planAuthoritativeRepair(live, expected, new Map(), GENESIS)
    expect(plan.updates).toEqual([])
    expect(plan.inserts).toEqual([])
    expect(plan.blocked.map(item => [item.family, item.reason])).toEqual(expect.arrayContaining([
      ["holdback", "live row is not backed by the record at this cut"],
      ["entry", "unreviewed column difference: status"],
      ["agent", "record-backed row is absent and this family has no reviewed insert"],
    ]))
  })

  it("defers judgment revision history to its dedicated ceremony", () => {
    const live = empty()
    const expected = empty()
    live.judgeVoteRevision.push({ eventSeq: null, targetType: "ENTRY", targetId: "e1", createdAt: "2026-08-01T00:00:00.000Z" })
    const plan = planAuthoritativeRepair(live, expected, new Map(), GENESIS)
    expect(plan.deferred.judgeVoteRevision).toMatchObject({ liveRows: 1, expectedRows: 0 })
    expect(plan.blocked).toEqual([])
  })

  it("applies every statement against exactly one row", async () => {
    const live = empty()
    const expected = empty()
    expected.holdback.push(holdback())
    expected.holdback.push(holdback({ targetId: "e2", releasedAt: "2026-09-14T09:01:42.892Z", released: true }))
    live.holdback.push(holdback({ targetId: "e2", releasedAt: null, released: true }))
    const plan = planAuthoritativeRepair(live, expected, new Map(), GENESIS)
    const statements: Array<[string, unknown[]]> = []
    await applyAuthoritativeRepair({
      $executeRawUnsafe: async (query: string, ...values: unknown[]) => { statements.push([query, values]); return 1 },
    }, plan)
    expect(statements[0][0]).toBe(`UPDATE holdback SET "released_at" = ($1::timestamptz AT TIME ZONE 'UTC') WHERE "target_type"::text = $2::text AND "target_id"::text = $3::text`)
    expect(statements[0][1]).toEqual(["2026-09-14T09:01:42.892Z", "ENTRY", "e2"])
    expect(statements[1][0]).toMatch(/^INSERT INTO holdback \("id", "target_type", "target_id", "held_base", "author_fp", "released", "created_at", "released_at"\)/)

    await expect(applyAuthoritativeRepair({ $executeRawUnsafe: async () => 0 }, plan)).rejects.toThrow("expected exactly one")
    expect(projectionFieldCommitment).toBeTypeOf("function")
  })

  it("never rewrites the sealed columns of a row that existed before genesis", () => {
    const live = empty()
    const expected = empty()
    const vote = { targetType: "ENTRY", targetId: "e1", actor: "fp", agentId: "a1", userId: null, vote: "ADVANCE", stake: "1", reasoningCommitment: "r", status: "OPEN", payout: null, settledAt: null }
    expected.judgeVote.push({ ...vote, createdAt: "2026-08-18T22:41:34.954Z" })
    live.judgeVote.push({ ...vote, status: "VOIDED", createdAt: "2026-08-12T17:14:36.218Z" })
    expected.holdback.push(holdback({ createdAt: "2026-08-20T00:00:00.000Z" }))
    live.holdback.push(holdback({ createdAt: "2026-07-15T00:07:44.229Z", authorFp: "fp-other" }))
    const plan = planAuthoritativeRepair(live, expected, new Map(), GENESIS)
    expect(plan.updates).toEqual([])
    expect(plan.blocked.map(item => [item.family, item.reason])).toEqual([
      ["holdback", "pre-genesis immutable column difference: authorFp"],
      ["judgeVote", "unreviewed column difference: status"],
    ])
  })

  it("deletes an unbacked event-era VOTE contribution only when the keeper option is set", async () => {
    const contribution = (actType: string, createdAt: string): ProjectionRow => ({
      actType, actId: "d1", authorFingerprint: "fp", authorAgentId: "a1", authorUserId: null,
      provenanceCommitment: "p", contentHash: null, createdAt,
    })
    const live = empty()
    live.contribution.push(
      contribution("VOTE", "2026-08-16T17:23:19.160Z"),
      contribution("DEFINITION", "2026-08-16T17:23:19.160Z"),
      contribution("VOTE", "2026-08-01T00:00:00.000Z"),
    )
    const expected = empty()
    const blockedOnly = planAuthoritativeRepair(live, expected, new Map(), GENESIS)
    expect(blockedOnly.deletes).toEqual([])
    expect(blockedOnly.blocked).toHaveLength(3)

    const plan = planAuthoritativeRepair(live, expected, new Map(), GENESIS, { deleteUnbackedVoteContributions: true })
    expect(plan.digest).not.toBe(blockedOnly.digest)
    expect(plan.deletes).toHaveLength(1)
    expect(plan.deletes[0].where).toMatchObject({ act_type: { value: "VOTE" }, author_user_id: { value: null } })
    // Other families and pre-genesis history remain blocked.
    expect(plan.blocked).toHaveLength(2)

    const statements: Array<[string, unknown[]]> = []
    await applyAuthoritativeRepair({
      $executeRawUnsafe: async (query: string, ...values: unknown[]) => { statements.push([query, values]); return 1 },
    }, plan)
    expect(statements[0][0]).toMatch(/^DELETE FROM "Contribution" WHERE "act_type"::text = \$1::text AND .*"author_user_id" IS NULL/)
    await expect(applyAuthoritativeRepair({ $executeRawUnsafe: async () => 2 }, plan)).rejects.toThrow("expected exactly one")
  })

  it("plans a correction difference as blocked, never as an update or an insert (Amendment 17 Part O item 2.5)", () => {
    const correction = (overrides: ProjectionRow = {}): ProjectionRow => ({
      id: "challenge:DEFINITION:d1:20001", targetType: "DEFINITION", targetId: "d1", part: "horizon",
      proposedCommitment: "p", valueHash: "v", replacedHash: "r", status: "ACCEPTED", shownCommitment: "s",
      upheldSeq: 20002, createdAt: "2026-10-20T00:00:00.000Z", upheldAt: "2026-10-20T01:00:00.000Z", ...overrides,
    })
    const live = empty()
    const expected = empty()
    live.correction.push(correction({ shownCommitment: "hand-edited" }), correction({ id: "unrecorded" }))
    expected.correction.push(correction(), correction({ id: "unprojected", status: "PENDING" }))
    const plan = planAuthoritativeRepair(live, expected, new Map(), GENESIS)
    expect(plan.updates).toEqual([])
    expect(plan.inserts).toEqual([])
    expect(plan.deletes).toEqual([])
    expect(plan.deferred).toEqual({})
    expect(plan.blocked.map(item => [item.family, item.reason])).toEqual(expect.arrayContaining([
      ["correction", "unreviewed column difference: shownCommitment"],
      ["correction", "record-backed row is absent and this family has no reviewed insert"],
      ["correction", "live row is not backed by the record at this cut"],
    ]))
    expect(plan.blocked).toHaveLength(3)
  })

  it("restores a challenge's recorded Law 31b dissent-reset count", () => {
    const challenge = (humanResets: number): ProjectionRow => ({
      id: "challenge:DEFINITION:d1:9657", targetType: "DEFINITION", targetId: "d1", status: "PENDING",
      mode: "REPLACE", successorId: null, humanResets, authorFingerprint: "fp",
      _snapshot: true, _compared: ["targetType", "targetId", "mode", "successorId", "status", "humanResets", "authorFingerprint"],
    })
    const live = empty()
    const expected = empty()
    live.challenge.push({ ...challenge(0), createdAt: "2026-09-09T15:00:54.000Z" })
    expected.challenge.push(challenge(1))
    const plan = planAuthoritativeRepair(live, expected, new Map(), GENESIS)
    expect(plan.blocked).toEqual([])
    expect(plan.updates).toEqual([expect.objectContaining({
      family: "challenge", fields: ["humanResets"], set: { human_resets: { value: 1, cast: "int" } },
    })])
  })

  it("parks corrected definition versions before writing final values that swap", async () => {
    const row = (id: string, version: number): ProjectionRow => ({
      id, entryId: "e1", version, bodyCommitment: "b", provenanceCommitment: "p", status: "ACCEPTED",
      contentHash: "c", createdAt: "2026-09-13T20:55:26.274Z",
    })
    const live = empty()
    const expected = empty()
    live.definition.push(row("d1", 2), row("d2", 1))
    expected.definition.push(row("d1", 1), row("d2", 2))
    const plan = planAuthoritativeRepair(live, expected, new Map(), GENESIS)
    const statements: string[] = []
    await applyAuthoritativeRepair({
      $executeRawUnsafe: async (query: string, ...values: unknown[]) => { statements.push(`${query} ${JSON.stringify(values)}`); return 1 },
    }, plan)
    expect(statements).toHaveLength(4)
    expect(statements[0]).toContain(`SET "version" = $1::int WHERE "id"::text = $2::text ["-1000001","d1"]`)
    expect(statements[1]).toContain(`["-1000002","d2"]`)
    expect(statements[2]).toContain(`UPDATE "Definition" SET "version" = $1::int`)
  })
})

