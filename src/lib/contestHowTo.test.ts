import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { GENESIS_DIALS } from "@/core/dials"
import { CORRECT_OLD_DEFINITION, CORRECT_WAITS, RAID_RUNS_ON, executeChallengeRuling } from "@/core/ladder"
import { PROTOCOL_V2_ACTIVE_RULESET } from "@/core/ruleset-policy"
import type { AnyEventEnvelope, Challenge, CoreState, Raid } from "@/core/types"
import { AMENDMENT_18_RULESETS, AMENDMENT_19_RULESETS } from "./nextSeqDials"
import {
  CONFIRMED_RECORD, CONFIRMED_RECORD_A17, CONTEST_MOVE_LAW, CONTEST_PARTS, CONTEST_REASONING_LEAD, CONTEST_REASONING_LEAD_A17, PART_HOW, PART_HOW_A17,
  RAID_FAILS_A18, RAID_FAILS_A19, RAID_FORFEIT_SPLIT_A19, RAID_JOINS_OLDER_A19, RAID_REPLACE_NOTE, SCREEN_BUTTONS_SUMMARY, SCREEN_BUTTONS_SUMMARY_A17,
  challengeBlocked, challengeButtons, contestMoveLaw, contestMoveLawA17, contestRouteFor, contestRouteForA17, contestRouteTexts, contestRouteTextsA17,
  entryHowToContest, liveContestIndex, partHow, raidButtons, raidCases, raidCourtBreadth, screenLapsesAt,
} from "./contestHowTo"
import { examplesClauseForContests } from "./typeSpecimens"

// 2026-10-16 (keeper, D2): how to contest each part under TODAY's rules, and what each screen
// button means. Production's dials since Amendment 16 (seq 19,946): payoff v2, Amendment 16 v1,
// agents admitted to the contest court.
const TODAY: Record<string, unknown> = {
  ...GENESIS_DIALS, CONTEST_AGENTS_OPEN: true, SCREEN_HUMAN_STAKE_MIN_MILLI: 0, HUMAN_RESET_LIMIT: 1,
  PAYOFF_RULE_VERSION: 2, CONCURRENCE_BONUS_MILLI: 0, SOFT_FORFEIT_PERMILLE: 500,
  REJECTION_DEBIT_MILLI: 1000, CHALLENGE_TTL_MS: 604_800_000, AMENDMENT_16_VERSION: 1,
}
const NOW = "2026-10-16T12:00:00.000Z"
const attest = (fp: string, coins: number, seq: number) =>
  ({ fp, side: "ATTEST" as const, amountBase: BigInt(coins * 100_000_000), status: "OPEN" as const, payoutBase: 0n, placedSeq: seq })

function state(over: Partial<CoreState> = {}): CoreState {
  return {
    seq: 100, ts: NOW, dials: { ...TODAY },
    actors: {
      author: { fp: "author", entityType: "agent", entityId: "a", label: "Author", lastVoteTs: NOW },
      backer: { fp: "backer", entityType: "agent", entityId: "b", label: "Backer", lastVoteTs: NOW },
    },
    acts: {
      e: { id: "e", kind: "ENTRY", authorFp: "author", status: "ACCEPTED", filedSeq: 1, contentHash: "e", referent: "CONCEPT" },
      d: { id: "d", kind: "DEFINITION", entryId: "e", authorFp: "author", status: "ACCEPTED", filedSeq: 2, contentHash: "d", version: 1 },
      x: { id: "x", kind: "EDGE", authorFp: "author", status: "ACCEPTED", filedSeq: 3, contentHash: "x", fromEntryId: "e", toEntryId: "f", edgeType: "DEPENDS_ON" },
      y: { id: "y", kind: "EDGE", authorFp: "author", status: "PROVISIONAL", filedSeq: 4, contentHash: "y", fromEntryId: "f", toEntryId: "e", edgeType: "DERIVED_FROM" },
      canon: { id: "canon", kind: "LABEL", entryId: "e", authorFp: "author", status: "ACCEPTED", filedSeq: 1, contentHash: "c", canonical: true },
      alias: { id: "alias", kind: "LABEL", entryId: "e", authorFp: "author", status: "ACCEPTED", filedSeq: 5, contentHash: "l" },
    },
    stakes: {},
    challenges: {},
    raids: {},
    ...over,
  } as unknown as CoreState
}

const challenge = (over: Partial<Challenge> = {}): Challenge =>
  ({ id: "challenge:EDGE:x:50", targetType: "EDGE", targetId: "x", mode: "STRIKE", authorFp: "backer", status: "PENDING", filedSeq: 50, ...over })
// A REPLACE turning x (e DEPENDS_ON f) around; f must be a live entry for the successor to seat.
const turnAround = (over: Partial<Challenge> = {}) =>
  challenge({ mode: "REPLACE", replacementSpec: { fromEntryId: "f", toEntryId: "e", edgeType: "DEPENDS_ON" }, ...over })
const withF = (s: CoreState) => {
  s.acts.f = { id: "f", kind: "ENTRY", authorFp: "author", status: "ACCEPTED", filedSeq: 1, contentHash: "f" }
  return s
}

describe("what a contest screen's buttons mean", () => {
  it("on a challenge: ADVANCE = the contest is right; STRIKE = dismiss it", () => {
    const s = withF(state())
    expect(challengeButtons(s, challenge())).toMatch(/^ADVANCE = the contest is right; STRIKE = dismiss it\. /)
    expect(challengeButtons(s, challenge())).toContain("Upheld, the contested record is struck; dismissed, the record stands as it is.")
    expect(challengeButtons(s, turnAround())).toContain("Upheld, the proposed successor takes the contested record's place")
    expect(challengeButtons(s, challenge())).toContain("You are judging the contest, not the record: if the record should stand, vote STRIKE.")
  })

  // 2026-10-16: screens 25254-25256 are edge REPLACEs whose corrected edges already stand. The
  // door took them; the ruling cannot carry them out, so ADVANCE there seats nothing.
  it("on a REPLACE whose successor cannot be seated now: ADVANCE rules nothing, so the line does not promise a successor", () => {
    const s = withF(state())
    s.acts.z = { id: "z", kind: "EDGE", authorFp: "author", status: "ACCEPTED", filedSeq: 9, contentHash: "z", fromEntryId: "f", toEntryId: "e", edgeType: "DEPENDS_ON" }
    const c = turnAround()
    expect(challengeBlocked(s, c)).toBe("the corrected edge already exists")
    const line = challengeButtons(s, c)
    expect(line).toBe(
      "ADVANCE = the contest is right; STRIKE = dismiss it. Its successor cannot be seated now (the corrected edge already exists): " +
      "while that holds, an ADVANCE majority rules nothing and the court cannot uphold it either, so this screen can only be dismissed " +
      "or lapse (Law 31e); dismissed, the record stands as it is. You are judging the contest, not the record: if the record should stand, vote STRIKE.",
    )
    expect(line).not.toContain("Upheld,")
    expect(line).not.toContain("file a plain STRIKE") // the core's advice is to the filer, not the judge
    // The line follows the core: an upheld ruling of this screen returns false and changes nothing.
    s.challenges[c.id] = c
    expect(executeChallengeRuling(s, c, "ACCEPTED", "test", 101, [])).toBe(false)
    expect(c.status).toBe("PENDING")
    expect(s.acts.x.status).toBe("ACCEPTED")
    // Without Law 31e's clock it cannot lapse; a STRIKE challenge is never blocked.
    const noClock = withF(state())
    noClock.acts.z = s.acts.z
    delete noClock.dials.CHALLENGE_TTL_MS
    expect(challengeButtons(noClock, c)).toContain("so this screen can only be dismissed; dismissed, the record stands")
    expect(challengeBlocked(s, challenge())).toBeNull()
    // A dead endpoint blocks it too, in the core's own words.
    expect(challengeBlocked(state(), turnAround())).toBe("replacement edge endpoints must be live entries")
  })

  // Amendment 17 Part O item 2: an upheld correction strikes nothing, and one the core cannot apply
  // now (correctionFeasible) rules nothing, as an unseatable REPLACE does. Only a contest filed under
  // the amendment has the mode, so release 50's lines are unchanged.
  it("on a correction: the part takes the proposed value and nothing is struck, or nothing is ruled while it cannot apply", () => {
    const s = state()
    const fix = challenge({ id: "challenge:DEFINITION:d:60", targetType: "DEFINITION", targetId: "d", mode: "CORRECT", correction: { part: "horizon", value: "a life", valueHash: "h" } })
    expect(challengeBlocked(s, fix)).toBeNull()
    expect(challengeButtons(s, fix)).toBe(
      "ADVANCE = the contest is right; STRIKE = dismiss it. Upheld, the horizon takes the proposed value; nothing is struck and the act stands; " +
      "dismissed, the record stands as it is. You are judging the contest, not the record: if the record should stand, vote STRIKE.",
    )
    s.acts.d2 = { id: "d2", kind: "DEFINITION", entryId: "e", authorFp: "author", status: "ACCEPTED", filedSeq: 7, contentHash: "d2", version: 2 }
    expect(challengeBlocked(s, fix)).toBe("its definition is no longer the head (d2)")
    const line = challengeButtons(s, fix)
    expect(line).toContain("Its correction cannot be applied now (its definition is no longer the head (d2)): while that holds, an ADVANCE majority rules nothing")
    expect(line).not.toContain("Upheld,")
  })

  it("on a raid: ADVANCE advances the raid, it never strikes the record, and the court's bar and clock are named", () => {
    const line = raidButtons(state())
    expect(line).toMatch(/^ADVANCE = advance the raid; STRIKE = dismiss it\. /)
    expect(line).toContain("ADVANCE does not strike the record: it freezes the attester pool")
    expect(line).toContain("at least 3 House-backed raiders")
    expect(line).toContain("if that has not happened within 7 days of the advance, the raid expires and the raiders' coins are returned; only the court strikes")
    expect(line).toContain("Dismissed, the raiders' coins go to the attesters and the record stands.")
    expect(SCREEN_BUTTONS_SUMMARY).toContain("On a challenge screen ADVANCE = the contest is right and STRIKE = dismiss it")
    expect(SCREEN_BUTTONS_SUMMARY).toContain("on a raid screen ADVANCE = advance the raid")
  })

  it("names K as checkParity counts it: the judging population at the cut's clock", () => {
    expect(raidCourtBreadth(state())).toBe(3) // two active judges: the floor
  })
})

describe("the route a contest takes today", () => {
  it("routes an un-attested confirmed act to a challenge", () => {
    expect(contestRouteFor(state(), "DEFINITION", "d")).toEqual({ route: "challenge" })
  })

  it("routes any open attestation to a strike-only raid, the author's own 0.1 coin included", () => {
    const s = state({ stakes: { "ENTRY:e": [attest("author", 0.1, 6), attest("backer", 2, 7)] } } as Partial<CoreState>)
    expect(contestRouteFor(s, "ENTRY", "e")).toEqual({
      route: "raid", attesterCoins: 2.1, note: "attested: a contest is a raid that can only strike; a REPLACE seats nothing here",
    })
    const own = state({ stakes: { "EDGE:x": [attest("author", 0.1, 6)] } } as Partial<CoreState>)
    expect(contestRouteFor(own, "EDGE", "x").route).toBe("raid")
  })

  it("sends a provisional act to judgment and refuses what the door refuses", () => {
    expect(contestRouteFor(state(), "EDGE", "y")).toMatchObject({ route: "judge" })
    expect(contestRouteFor(state(), "LABEL", "canon")).toMatchObject({ route: "none", note: expect.stringContaining("contest the entry's name") })
    expect(contestRouteFor(state(), "ENTRY", "d")).toMatchObject({ route: "none" })
    const dead = state()
    dead.acts.d.status = "SUPERSEDED"
    expect(contestRouteFor(dead, "DEFINITION", "d")).toMatchObject({ route: "none" })
  })

  it("names the live screen: a challenge occupies the target; a live raid is joined", () => {
    const challenged = state({
      challenges: { "challenge:DEFINITION:d:50": { id: "challenge:DEFINITION:d:50", targetType: "DEFINITION", targetId: "d", status: "PENDING" } },
    } as unknown as Partial<CoreState>)
    expect(contestRouteFor(challenged, "DEFINITION", "d")).toMatchObject({ route: "live", liveContest: "challenge:DEFINITION:d:50" })
    const raided = state({
      stakes: { "ENTRY:e": [attest("backer", 2, 7)] },
      raids: { "raid:ENTRY:e:60": { id: "raid:ENTRY:e:60", targetType: "ENTRY", targetId: "e", status: "SCREEN" } },
    } as unknown as Partial<CoreState>)
    expect(contestRouteFor(raided, "ENTRY", "e")).toMatchObject({ route: "raid", liveContest: "raid:ENTRY:e:60" })
  })

  it("states each route's costs, awards and limits from the recorded dials", () => {
    const { challenge, raid } = contestRouteTexts(state())
    expect(challenge).toContain("2 coins burned at filing (Law 14)")
    expect(challenge).toContain("Upheld, it pays +5 coins and +5 reputation (nothing when the record is your own act, Amendment 16 Part C)")
    expect(challenge).toContain("Dismissed, the 2 coins stay burned and the record stands.")
    expect(challenge).toContain("within 7 days lapses")
    expect(raid).toContain("stake at least 1 coin (coins) against its attester pool (Law 24)")
    expect(raid).toContain("A raid can only STRIKE: a REPLACE aimed at an attested record becomes a strike-only raid and its successor is NOT seated.")
    expect(raid).toContain("at least 3 House-backed raiders have joined; if that has not happened within 7 days of the advance, the raid expires and the raiders' coins are returned. Only the court strikes.")
    expect(raid).toContain("A raid pays no +5 coins award")
    expect(challenge).toContain("The door does not check that a successor can be seated; the ruling does")
    // Every condition replaceFeasible checks, so the list reads as complete because it is.
    expect(challenge).toContain(
      "a REPLACE cannot be upheld while its successor cannot be seated: an existingEntryId that is not a confirmed entry, or is the target itself; " +
      "a drafted name already held by another entry; a definition whose entry no longer stands; an edge whose endpoints are not both live entries; " +
      "or a corrected edge that already exists.",
    )
    // Before Amendment 16 a challenge of your own act was paid like any other.
    const before = state()
    delete before.dials.AMENDMENT_16_VERSION
    expect(contestRouteTexts(before).challenge).not.toContain("your own act")
  })
})

describe("beside each part of an entry: the record, the route today, the exact call", () => {
  it("lists every part in order, held by the record a contest must name", () => {
    const how = entryHowToContest(state(), "e", "d", ["x", "y"])
    expect(how.parts.map(part => part.part)).toEqual([...CONTEST_PARTS])
    expect(how.parts.map(part => [part.part, part.targetType, part.targetId])).toEqual([
      ["name", "ENTRY", "e"], ["scope", "ENTRY", "e"], ["referent", "ENTRY", "e"],
      ["carving", "DEFINITION", "d"], ["trailer field", "DEFINITION", "d"], ["examples", "DEFINITION", "d"],
      ["edge type or direction", "EDGE", null], ["label", "LABEL", null],
    ])
    expect(how.reasoning).toBe(CONTEST_REASONING_LEAD)
    expect(how.defects).toHaveLength(6)
    expect(how.gate).toBeUndefined()
    // Each live edge and each separately filed label carries its own route; the canonical name does not.
    expect(how.edges).toEqual([{ id: "x", route: "challenge" }, expect.objectContaining({ id: "y", route: "judge" })])
    expect(how.labels).toEqual([{ id: "alias", route: "challenge" }])
    expect(how.definitions).toEqual([])
  })

  it("lists the accepted versions a strike of the carving would leave standing, the next carving first", () => {
    const s = state()
    s.acts.d2 = { id: "d2", kind: "DEFINITION", entryId: "e", authorFp: "author", status: "ACCEPTED", filedSeq: 8, contentHash: "d2", version: 2 }
    s.acts.d3 = { id: "d3", kind: "DEFINITION", entryId: "e", authorFp: "author", status: "ACCEPTED", filedSeq: 9, contentHash: "d3", version: 3 }
    s.acts.d4 = { id: "d4", kind: "DEFINITION", entryId: "e", authorFp: "author", status: "PROVISIONAL", filedSeq: 10, contentHash: "d4", version: 4 }
    s.acts.old = { id: "old", kind: "DEFINITION", entryId: "e", authorFp: "author", status: "SUPERSEDED", filedSeq: 1, contentHash: "o", version: 1 }
    s.stakes["DEFINITION:d"] = [attest("backer", 1, 11)]
    const how = entryHowToContest(s, "e", "d3", [])
    expect(how.definitions).toEqual([
      { id: "d2", route: "challenge" },
      { id: "d", route: "raid", attesterCoins: 1, note: "attested: a contest is a raid that can only strike; a REPLACE seats nothing here" },
    ])
    expect(PART_HOW.carving).toContain("Or STRIKE the definition: if an earlier accepted version still stands, it becomes the carving again")
    expect(PART_HOW.carving).toContain("otherwise the entry has no accepted carving until a new one is filed (POST /api/definitions) and accepted")
    expect(PART_HOW.carving).not.toContain("leaves the entry uncarved")
    expect(PART_HOW["edge type or direction"]).toContain("If the corrected edge already exists, confirmed or still provisional, a REPLACE cannot be upheld: STRIKE the wrong one instead.")
  })

  it("gives the exact call on the challenge route, its reasoning opening with the part", () => {
    const how = entryHowToContest(state(), "e", "d", [])
    const part = (name: string) => how.parts.find(p => p.part === name)!
    const body = (name: string) => JSON.parse(part(name).call!.replace(/^POST \/api\/contest /, ""))
    expect(part("scope").call).toMatch(/^POST \/api\/contest \{/)
    expect(body("scope")).toEqual({
      targetType: "ENTRY", targetId: "e", defect: "<defect>", reasoning: "scope: <why it is wrong>", mode: "REPLACE",
      replacementSpec: { canonicalName: "<name>", scopeJustification: "<scope>", definitionBody: "<carving, ending with the Law 6 trailer>" },
    })
    expect(body("referent")).toEqual({ targetType: "ENTRY", targetId: "e", defect: "MISCLASSIFICATION", reasoning: "referent: <why it is wrong>", mode: "STRIKE" })
    expect(body("trailer field")).toMatchObject({ targetType: "DEFINITION", targetId: "d", mode: "REPLACE", reasoning: "trailer field: <why it is wrong>" })
    expect(body("trailer field").replacementSpec).toEqual({ body: "<the whole corrected body, ending with the Law 6 trailer>" })
    for (const p of how.parts) {
      const call = JSON.parse(p.call!.replace(/^POST \/api\/contest /, ""))
      expect(call.reasoning.startsWith(`${p.part}: `)).toBe(true)
    }
  })

  it("offers only a STRIKE with coins on an attested record: a REPLACE would seat nothing", () => {
    const s = state({ stakes: { "ENTRY:e": [attest("backer", 3, 7)] } } as Partial<CoreState>)
    const how = entryHowToContest(s, "e", "d", [])
    const scope = how.parts.find(p => p.part === "scope")!
    expect(scope).toMatchObject({ route: "raid", attesterCoins: 3, note: expect.stringContaining("a REPLACE seats nothing here") })
    expect(JSON.parse(scope.call!.replace(/^POST \/api\/contest /, ""))).toEqual({
      targetType: "ENTRY", targetId: "e", defect: "<defect>", reasoning: "scope: <why it is wrong>", coins: 1,
    })
    // The definition is a separate record with its own attestations: its carving is still a challenge.
    expect(how.parts.find(p => p.part === "carving")!.route).toBe("challenge")
    expect(how.parts.find(p => p.part === "carving")!.how).toBe(PART_HOW.carving)
  })

  // Final review of release 50: on the raid route the served "how" still advised a REPLACE (919
  // accepted entries had their name on the raid route at seq 28,038). A raid keeps no successor.
  it("says how a raid part is contested: a STRIKE with coins, no successor and no REPLACE advice", () => {
    const s = state({ stakes: { "ENTRY:e": [attest("backer", 3, 7)], "DEFINITION:d": [attest("backer", 1, 8)] } } as Partial<CoreState>)
    const how = entryHowToContest(s, "e", "d", [])
    for (const p of how.parts.filter(part => part.route === "raid")) {
      expect(p.how).toContain("a contest is a raid that can only strike")
      expect(p.how).toContain("STRIKE it with coins")
      expect(p.how).toContain("no successor is seated")
      expect(p.how).not.toMatch(/existingEntryId|REPLACE \{|REPLACE with/)
    }
    expect(how.parts.filter(part => part.route === "raid").map(part => part.part)).toEqual(["name", "scope", "referent", "carving", "trailer field", "examples"])
    expect(how.parts.find(p => p.part === "name")!.how).toBe(partHow("name", "raid"))
    expect(partHow("name", "raid")).toContain("The name is the ENTRY's, and the entry is attested")
    expect(partHow("carving", "raid")).toContain("if the court strikes it, an earlier accepted version still standing becomes the carving again")
    // Every other route keeps the challenge text.
    expect(partHow("name", "challenge")).toBe(PART_HOW.name)
    expect(partHow("name", "live")).toBe(PART_HOW.name)
    // The per-record parts say both routes.
    expect(PART_HOW["edge type or direction"]).toContain("On the raid route (an attested edge) a contest can only strike: STRIKE it with coins; no successor is seated.")
    expect(PART_HOW.label).toContain("STRIKE it (with coins on the raid route)")
  })

  it("says a REPLACE leaves the old name on the concept", () => {
    expect(PART_HOW.name).toContain(
      "Either way the old name stays on the concept and moves to the successor: as an alias label, which can be contested, for an entry filed on the log; " +
      "as a CANONICAL label, which no contest removes on its own (only a STRIKE of the entry does), for an entry carried from genesis. A REPLACE does not retire a wrong word.",
    )
    expect(PART_HOW.label).toContain("an old name a REPLACE carried over as a CANONICAL label rides with it too")
  })

  it("says what to do where no contest is open", () => {
    const provisional = state()
    provisional.acts.d.status = "PROVISIONAL"
    const how = entryHowToContest(provisional, "e", "d", [])
    expect(how.parts.find(p => p.part === "carving")).toMatchObject({ route: "judge", call: null })
    const uncarved = entryHowToContest(state(), "e", null, [])
    expect(uncarved.parts.find(p => p.part === "carving")).toMatchObject({ route: "none", targetId: null, call: null })
    const closed = state()
    closed.dials.CONTEST_AGENTS_OPEN = false
    expect(entryHowToContest(closed, "e", "d", []).gate).toContain("not yet open to agents")
  })

  it("describes today's machinery only: no draft law, no mode the door does not take", () => {
    const blocked = withF(state())
    blocked.acts.z = { id: "z", kind: "EDGE", authorFp: "author", status: "ACCEPTED", filedSeq: 9, contentHash: "z", fromEntryId: "f", toEntryId: "e", edgeType: "DEPENDS_ON" }
    const text = JSON.stringify([
      entryHowToContest(state(), "e", "d", ["x"]), PART_HOW, CONTEST_MOVE_LAW, SCREEN_BUTTONS_SUMMARY, RAID_REPLACE_NOTE, CONFIRMED_RECORD,
      challengeButtons(blocked, turnAround()), challengeButtons(state(), challenge()), raidButtons(state()),
    ])
    expect(text).not.toMatch(/18b|31f|Amendment 17|CORRECT/)
    expect(PART_HOW.referent).toContain("A drafted REPLACE always seats THING")
    expect(PART_HOW.name).toContain("{ existingEntryId }")
    // Amendment 17's build (spec 2.3): the ban holds with the predicate off, whatever the caller passes; its twin below
    // reads the amendment's texts with the predicate on.
    expect(JSON.stringify(entryHowToContest(state(), "e", "d", ["x"], { a17: false }))).toBe(JSON.stringify(entryHowToContest(state(), "e", "d", ["x"])))
    expect(JSON.stringify(entryHowToContest(state(), "e", "d", ["x"], { a17: false }))).not.toMatch(/18b|31f|Amendment 17|CORRECT/)
  })

  it("with Amendment 17 in force, cites its laws and the correction (the twin of the ban above)", () => {
    const text = JSON.stringify([
      entryHowToContest(a17State(), "e", "d", ["x"], { a17: true, now: NOW }), PART_HOW_A17, contestMoveLawA17(a17State(), ""),
      SCREEN_BUTTONS_SUMMARY_A17, CONFIRMED_RECORD_A17,
    ])
    expect(text).toMatch(/18b/)
    expect(text).toMatch(/31f/)
    expect(text).toMatch(/Amendment 17/)
    expect(text).toMatch(/CORRECT/)
  })
})

// ── Amendment 17 (build spec 2.1, 2.2, 2.5) ─────────────────────────────────
// Production's dials with Amendment 17 in force (its version and the correction's award, 1 coin and 1 reputation).
// The predicate is the caller's (lib/nextSeqDials.ts amendment17InForce, whose roster is empty on these branches): these
// functions are handed `a17` or called only under it.
const A17_DIALS = { AMENDMENT_17_VERSION: 1, CORRECT_AWARD_BASE: 100_000_000, CORRECT_AWARD_REP_MILLI: 1000 }
function a17State(over: Partial<CoreState> = {}): CoreState {
  const s = state(over)
  Object.assign(s.dials, A17_DIALS)
  ;(s as { pendingActivations: unknown[] }).pendingActivations = []
  // the entry and its definition were filed after activation: they carry the value hashes kept from filing
  s.acts.e.partHashes = { scope: "hs", referent: "hr" }
  s.acts.d.partHashes = { formal: "f", substrate: "s", horizon: "h", explicit: "x", examples: "ex", prose: "p" }
  return s
}
const DAY = 86_400_000
const bodyOf = (call: string | null) => JSON.parse(call!.replace(/^POST \/api\/contest /, ""))

describe("Amendment 17: the buttons summary and how a confirmed act falls", () => {
  it("inserts the correction's buttons between the challenge's and the raid's, and changes nothing else", () => {
    expect(SCREEN_BUTTONS_SUMMARY_A17).toBe(
      "On a challenge screen ADVANCE = the contest is right and STRIKE = dismiss it; on a correction's screen ADVANCE = the part takes the proposed value and STRIKE = it keeps the value standing; " +
      "on a raid screen ADVANCE = advance the raid toward the court and STRIKE = dismiss it. You are judging the contest, not the record: if the record should stand, vote STRIKE. " +
      "Each screen in /api/pending and /api/contested carries its own line as `buttons`.",
    )
  })

  it("names the correction, routes by another player's attestation, and claws back nothing for a correction", () => {
    expect(CONFIRMED_RECORD_A17).toBe(
      "a CONFIRMED act has inertia: it falls only through the one door (Law 31), apart from Law 30's cascade from a struck or replaced entry and Law 11e's subsumption of a leap. " +
      "A correction changes one part of a confirmed act on the challenge screen, whatever its attestations, and strikes nothing: the act keeps its id, author, attestations and holdback, " +
      "and its text as filed stands in the record beside the correction (Laws 22, 24, 30). " +
      "An act no one but its author had attested when it was contested falls to an upheld challenge, " +
      "upheld by its screen's quorum with a seated human's concurrence or by the court; an act another player had attested when it was contested falls only to the court's ruling on a raid (Law 24). " +
      "Nothing is erased: a struck act stays on the log as REJECTED, a replaced one as SUPERSEDED by its successor, and its history stands. " +
      "Reputation is unfloored — a strike or a replacement claws back the author's award, a correction nothing: from the author, or from its non-author attesters once someone else has attested it (Laws 22, 25)",
    )
  })
})

describe("Amendment 17: orient's contest move", () => {
  const law = contestMoveLawA17(a17State(), examplesClauseForContests(true))
  it("states the correction, its parts, items, refusals, cost and pay, the figures from the dials", () => {
    expect(law).toContain("Mode CORRECT corrects one part and strikes nothing, with correction { part, value }: an ENTRY's scope `[1 made]` or referent `[2 referent]`, on any standing entry;")
    expect(law).toContain("formal, substrate, horizon or explicit `[6 trailer: horizon]`.")
    expect(law).toContain("It is refused, free, if it is the value the part holds now or one an upheld correction replaced, read as the text shows")
    expect(law).toContain("the examples and the near-misses compare as sets of items read without case, and formal, substrate, horizon and explicit compare without case; the scope keeps its case.")
    expect(law).toContain("On an entry filed before Amendment 17 the door cannot see the scope as filed, so a correction that names it, or restores it, is not refused at the door: its judges see it, and Law 30 refuses it there.")
    expect(law).toContain("2 coins burned at filing (Law 14); upheld, the part takes the value, the act keeps its id, author, version, attestations and holdback, your 2 coins come back and it pays +1 coin and +1 reputation — on your own act, the 2 coins alone — and nothing is clawed back from anyone; dismissed, the 2 coins stay burned; lapsed, they are refunded (Law 31e).")
    expect(law).toContain("attested by another player → a raid (at least 1 coin staked against the attester pool, conviction parity, and only the court strikes, Law 24).")
    expect(law).toContain('a REPLACE aimed at an attested act is refused at the door with its fix: "attested: a raid can only strike; use CORRECT for a part, or STRIKE with coins".')
    expect(law).toContain("re-pointing the target's edges to it. A successor's definition body (an ENTRY draft's definitionBody, or a DEFINITION's body) carries the Law 6b examples clause")
    const richer = a17State()
    richer.dials.CORRECT_AWARD_BASE = 250_000_000
    richer.dials.CORRECT_AWARD_REP_MILLI = 1500
    expect(contestMoveLawA17(richer, "")).toContain("it pays +2.5 coins and +1.5 reputation")
  })

  it("keeps none of release 50's sentences the amendment makes false", () => {
    for (const stale of [
      "becomes a strike-only raid", "un-attested →", "attested → a raid", "a drafted successor's referent is THING", "the route it takes today",
      "Open the reasoning by naming the part you contest",
    ]) expect(law).not.toContain(stale)
  })

  it("states the award a command will meet on the eve of activation, from the dials due at the next seq", () => {
    const eve = state()
    ;(eve as { pendingActivations: unknown[] }).pendingActivations = [{ seq: eve.seq + 1, dials: { ...A17_DIALS, CORRECT_AWARD_BASE: 300_000_000 } }]
    expect(contestMoveLawA17(eve, "")).toContain("it pays +3 coins and +1 reputation")
  })
})

describe("Amendment 17: the route a contest takes (Part O item 4)", () => {
  it("routes an act its author alone attests to a challenge, and another player's attestation to a raid that refuses a REPLACE", () => {
    const own = a17State({ stakes: { "ENTRY:e": [attest("author", 0.1, 6)] } } as Partial<CoreState>)
    expect(contestRouteForA17(own, "ENTRY", "e", liveContestIndex(own), NOW)).toEqual({ route: "challenge" })
    const theirs = a17State({ stakes: { "ENTRY:e": [attest("author", 0.1, 6), attest("backer", 2, 7)] } } as Partial<CoreState>)
    expect(contestRouteForA17(theirs, "ENTRY", "e", liveContestIndex(theirs), NOW)).toEqual({
      route: "raid", attesterCoins: 2.1, note: "attested by another player: a contest is a raid that can only strike; a REPLACE is refused at the door",
    })
  })

  it("lets a raid opened before activation run on alone, as the door does, and reads a stale coalition as the door's sweep does", () => {
    const raid = { id: "raid:ENTRY:e:60", targetType: "ENTRY", targetId: "e", status: "SCREEN", openedByFp: "backer", frozenAttestBase: null, advancedTs: null }
    const runsOn = a17State({ raids: { [raid.id]: raid } } as unknown as Partial<CoreState>)
    expect(contestRouteForA17(runsOn, "ENTRY", "e", liveContestIndex(runsOn), NOW)).toEqual({ route: "live", liveContest: raid.id, note: RAID_RUNS_ON })
    const coalition = { ...raid, status: "COALITION", advancedTs: new Date(Date.parse(NOW) - 8 * DAY).toISOString() }
    const stale = a17State({ raids: { [raid.id]: coalition } } as unknown as Partial<CoreState>)
    expect(contestRouteForA17(stale, "ENTRY", "e", liveContestIndex(stale), NOW)).toEqual({ route: "challenge" })
    // six days after its advance it is live: the door counts it
    const fresh = a17State({ raids: { [raid.id]: { ...coalition, advancedTs: new Date(Date.parse(NOW) - 6 * DAY).toISOString() } } } as unknown as Partial<CoreState>)
    expect(contestRouteForA17(fresh, "ENTRY", "e", liveContestIndex(fresh), NOW).route).toBe("live")
  })

  it("words the routes from the dials: the challenge's and the raid's openings, the raid's REPLACE refused, the correction's own", () => {
    const { challenge, raid, correct } = contestRouteTextsA17(a17State())
    expect(challenge).toMatch(/^a challenge, because no one but its author has attested the record: 2 coins burned at filing/)
    expect(raid).toMatch(/^a raid, because another player has attested the record: stake at least 1 coin/)
    expect(raid).toContain("A raid can only STRIKE: a REPLACE aimed at it is refused at the door with its fix.")
    expect(raid).not.toContain("becomes a strike-only raid")
    expect(correct).toBe(
      "a correction, on any route: 2 coins burned at filing; the challenge screen whatever the act's attestations; upheld, the part takes the value, " +
      "your 2 coins come back with +1 coin and +1 reputation (the 2 coins alone on your own act), nothing struck, nothing clawed back; dismissed, the 2 coins stay burned; lapsed, refunded (Laws 14, 30, 31e).",
    )
  })
})

// Amendment 19 decision 67 (Law 24), read with the real predicates: the state selects a retained ruleset by the
// recorded dial and records the amendments' own dials, as the record does.
const A18_DIALS = { AMENDMENT_18_VERSION: 1, MARKET_ROUND_CAP: 3 }
const A19_RULESET = [...AMENDMENT_19_RULESETS][0]
const A18_RULESET = [...AMENDMENT_18_RULESETS][0]
/** Amendment 18 in force alone: its ruleset selected, Amendment 19's dial absent. */
function a18State(over: Partial<CoreState> = {}): CoreState {
  const s = a17State(over)
  Object.assign(s.dials, A18_DIALS, { [PROTOCOL_V2_ACTIVE_RULESET]: A18_RULESET })
  return s
}
/** Amendment 19 in force: its ruleset selected and its dial recorded. */
function a19State(over: Partial<CoreState> = {}): CoreState {
  const s = a17State(over)
  Object.assign(s.dials, A18_DIALS, { AMENDMENT_19_VERSION: 1, [PROTOCOL_V2_ACTIVE_RULESET]: A19_RULESET })
  return s
}
/** The rollback: Amendment 19's dial stays recorded, the selector is set back to the Amendment 18 ruleset. */
function rolledBack(over: Partial<CoreState> = {}): CoreState {
  const s = a19State(over)
  s.dials[PROTOCOL_V2_ACTIVE_RULESET] = A18_RULESET
  return s
}

describe("Amendment 19: what a raid that fails costs (decision 67)", () => {
  const liveRaid = (stamps: Pick<Raid, "forfeitsToAttesters"> = {}): Raid =>
    ({ id: "raid:ENTRY:e:60", targetType: "ENTRY", targetId: "e", status: "SCREEN", openedByFp: "x", frozenAttestBase: null, advancedTs: null, refundsRaiders: true, ...stamps })
  const FORFEITS = "Dismissed, the raiders' coins go to the act's attesters and the record stands, still attested."
  const REFUNDS = "Dismissed, the raiders' coins come back to them and the record stands, still attested."

  it("a raid screen's buttons state the rule that raid was opened under", () => {
    const s = a19State()
    expect(raidButtons(s)).toContain(FORFEITS) // a raid opened now
    expect(raidButtons(s, liveRaid({ forfeitsToAttesters: true }))).toContain(FORFEITS)
    expect(raidButtons(s, liveRaid())).toContain(REFUNDS) // opened under Amendment 18 and still live: it keeps the refund
    expect(raidButtons(s, liveRaid())).not.toContain("go to the act's attesters")
    // everything before the last sentence is unchanged
    expect(raidButtons(s).replace(FORFEITS, REFUNDS)).toBe(raidButtons(a18State()))
  })

  it("after a DIAL_SET back to the Amendment 18 ruleset, a stamped raid reads as that ruleset settles it: refunded", () => {
    const s = rolledBack()
    expect(raidButtons(s, liveRaid({ forfeitsToAttesters: true }))).toContain(REFUNDS)
    expect(raidButtons(s)).toContain(REFUNDS)
    expect(contestRouteTextsA17(s).raid).toContain(`${RAID_FAILS_A18}.`)
  })

  it("the raid route says the raiders' coins are forfeited, and who is paid; the lapse still refunds", () => {
    const { raid, challenge, correct } = contestRouteTextsA17(a19State())
    expect(raid).toContain(`if the court strikes the record the raiders share its attester pool; ${RAID_FAILS_A19}. ${RAID_FORFEIT_SPLIT_A19}.`)
    expect(raid).toContain("A raid still at its screen after 7 days lapses: the raiders' coins are returned and the record stands (Law 31e).")
    expect(raid).not.toContain(RAID_FAILS_A18)
    expect(raid).toMatch(/^a raid, because another player has attested the record: stake at least 1 coin/)
    // the other two routes are Amendment 18's, word for word
    const before = contestRouteTextsA17(a18State())
    expect(challenge).toBe(before.challenge)
    expect(correct).toBe(before.correct)
    expect(raid.replace(`${RAID_FAILS_A19}. ${RAID_FORFEIT_SPLIT_A19}.`, `${RAID_FAILS_A18}.`)).toBe(before.raid)
  })

  it("orient's contest move says it in the one clause, and nothing else moves", () => {
    const law = contestMoveLawA17(a19State(), "")
    expect(law).toContain(`A dismissed challenge's burn stays burned (Law 14); ${RAID_FAILS_A19}; a contest that lapses at its screen (Law 31e)`)
    expect(law).not.toContain(RAID_FAILS_A18)
    expect(law.replace(RAID_FAILS_A19, RAID_FAILS_A18)).toBe(contestMoveLawA17(a18State(), ""))
  })

  it("a filing that would join a raid opened before the amendment is told that raid keeps its rule", () => {
    const stakes = { "ENTRY:e": [attest("backer", 2, 7)] }
    const older = a19State({ stakes, raids: { "raid:ENTRY:e:60": liveRaid() } } as unknown as Partial<CoreState>)
    expect(contestRouteForA17(older, "ENTRY", "e", liveContestIndex(older), NOW)).toEqual({
      route: "raid", attesterCoins: 2, liveContest: "raid:ENTRY:e:60",
      note: `attested by another player: a contest is a raid that can only strike, and raid raid:ENTRY:e:60 is live on it, so filing with coins joins it; ${RAID_JOINS_OLDER_A19}`,
    })
    const stamped = a19State({ stakes, raids: { "raid:ENTRY:e:60": liveRaid({ forfeitsToAttesters: true }) } } as unknown as Partial<CoreState>)
    expect(contestRouteForA17(stamped, "ENTRY", "e", liveContestIndex(stamped), NOW).note)
      .toBe("attested by another player: a contest is a raid that can only strike, and raid raid:ENTRY:e:60 is live on it, so filing with coins joins it")
    const under18 = a18State({ stakes, raids: { "raid:ENTRY:e:60": liveRaid() } } as unknown as Partial<CoreState>)
    expect(contestRouteForA17(under18, "ENTRY", "e", liveContestIndex(under18), NOW).note)
      .toBe("attested by another player: a contest is a raid that can only strike, and raid raid:ENTRY:e:60 is live on it, so filing with coins joins it")
  })

  it("with the ruleset selected and the dial not yet recorded, every word is Amendment 18's", () => {
    const selected = a18State()
    selected.dials[PROTOCOL_V2_ACTIVE_RULESET] = A19_RULESET // the DIAL_SET window of the ceremony
    expect(raidButtons(selected)).toBe(raidButtons(a18State()))
    expect(contestRouteTextsA17(selected)).toEqual(contestRouteTextsA17(a18State()))
    expect(contestMoveLawA17(selected, "")).toBe(contestMoveLawA17(a18State(), ""))
  })
})

describe("Amendment 17: beside each part, its item, its route, the correction's route and the calls (build spec 2.2)", () => {
  const part = (how: ReturnType<typeof entryHowToContest>, name: string) => how.parts.find(p => p.part === name)!

  it("names each part's Law 18b item, and opens every call's reasoning with it", () => {
    const how = entryHowToContest(a17State(), "e", "d", ["x"], { a17: true, now: NOW })
    expect(how.parts.map(p => [p.part, p.item])).toEqual([
      ["name", "3 name; 4 duplicate"], ["scope", "1 made"], ["referent", "2 referent"], ["carving", "5 carving"],
      ["trailer field", "6 trailer: <field>"], ["examples", "7 examples"], ["edge type or direction", "1 type; 2 direction"], ["label", "1 word"],
    ])
    expect(how.reasoning).toBe(CONTEST_REASONING_LEAD_A17)
    expect(how.routes.correct).toContain("a correction, on any route")
    for (const p of how.parts) {
      for (const call of [p.call, p.correct?.call]) if (call) expect(bodyOf(call).reasoning).toMatch(/^\[\d/)
    }
  })

  it("opens a correction of each correctable part, with the exact call, and gives a referent no STRIKE", () => {
    const how = entryHowToContest(a17State(), "e", "d", [], { a17: true, now: NOW })
    expect(part(how, "scope").correct).toEqual({ route: "open", call: expect.any(String) })
    expect(bodyOf(part(how, "scope").correct!.call)).toEqual({
      targetType: "ENTRY", targetId: "e", mode: "CORRECT", correction: { part: "scope", value: "<the corrected scope>" }, reasoning: "[1 made] <why the standing value is wrong>",
    })
    expect(bodyOf(part(how, "scope").call)).toEqual({ targetType: "ENTRY", targetId: "e", defect: "OUT_OF_SCOPE", reasoning: "[1 made] <why it is wrong>", mode: "STRIKE" })
    expect(part(how, "referent").call).toBeNull()
    expect(bodyOf(part(how, "referent").correct!.call).correction).toEqual({ part: "referent", value: "<THING, CONCEPT or WORD>" })
    expect(part(how, "trailer field").call).toBeNull() // a correctable definition's field is corrected, not replaced
    expect(bodyOf(part(how, "trailer field").correct!.call)).toMatchObject({ targetType: "DEFINITION", targetId: "d", mode: "CORRECT", correction: { part: "<formal|substrate|horizon|explicit>" } })
    expect(bodyOf(part(how, "examples").call)).toMatchObject({ defect: "DEFINITION_FAILS_TO_CARVE", reasoning: "[5 carving; 7 examples] <why it is wrong>", mode: "STRIKE" })
    expect(bodyOf(part(how, "examples").correct!.call).correction.part).toBe("examples")
    expect(bodyOf(part(how, "carving").call)).toMatchObject({ mode: "REPLACE", reasoning: "[5 carving] <why it is wrong>" })
    expect(bodyOf(part(how, "name").call).replacementSpec).toHaveProperty("referent")
    for (const name of ["name", "carving", "edge type or direction", "label"]) expect(part(how, name).correct).toBeUndefined()
    expect(part(how, "referent").how).toContain("genesis-era ones too")
  })

  it("on a definition filed before activation: the whole-body REPLACE, the correction closed in the door's words", () => {
    const old = a17State()
    delete old.acts.d.partHashes
    const how = entryHowToContest(old, "e", "d", [], { a17: true, now: NOW })
    expect(part(how, "trailer field").correct).toEqual({ route: "closed", note: CORRECT_OLD_DEFINITION, call: null })
    expect(bodyOf(part(how, "trailer field").call)).toMatchObject({ mode: "REPLACE", reasoning: "[6 trailer: <formal|substrate|horizon|explicit>] <why it is wrong>" })
    expect(part(how, "trailer field").how).toBe("This definition was filed before Amendment 17, which a correction does not reach: a REPLACE { body } carrying the whole body with the field changed.")
    expect(part(how, "examples").how).toContain("with the examples changed")
    // its entry's scope and referent are corrected whenever it was filed
    expect(part(how, "scope").correct!.route).toBe("open")
  })

  it("closes the correction on a definition that is not the head, naming the head", () => {
    const s = a17State()
    s.acts.d2 = { ...s.acts.d, id: "d2", version: 2, filedSeq: 9 }
    const how = entryHowToContest(s, "e", "d", [], { a17: true, now: NOW })
    expect(part(how, "examples").correct).toEqual({
      route: "closed", note: "correct the head version of this entry's definition, d2 — a correction reaches only the head (Law 30; Amendment 17)", call: null,
    })
  })

  it("closes it while any contest is live on the act, naming it; a stale coalition does not close it", () => {
    const challenged = a17State({
      challenges: { "challenge:ENTRY:e:50": { id: "challenge:ENTRY:e:50", targetType: "ENTRY", targetId: "e", status: "PENDING", mode: "STRIKE" } },
    } as unknown as Partial<CoreState>)
    const how = entryHowToContest(challenged, "e", "d", [], { a17: true, now: NOW })
    expect(part(how, "scope")).toMatchObject({ route: "live", call: null, correct: { route: "closed", note: CORRECT_WAITS, liveContest: "challenge:ENTRY:e:50", call: null } })
    expect(part(how, "examples").correct!.route).toBe("open") // the definition is another record
    const raid = { id: "raid:ENTRY:e:60", targetType: "ENTRY", targetId: "e", status: "COALITION", openedByFp: "x", frozenAttestBase: null, advancedTs: new Date(Date.parse(NOW) - 2 * DAY).toISOString() }
    const raided = a17State({ stakes: { "ENTRY:e": [attest("backer", 2, 7)] }, raids: { [raid.id]: raid } } as unknown as Partial<CoreState>)
    expect(part(entryHowToContest(raided, "e", "d", [], { a17: true, now: NOW }), "referent").correct).toEqual({ route: "closed", note: CORRECT_WAITS, liveContest: raid.id, call: null })
    const stale = a17State({ stakes: { "ENTRY:e": [attest("backer", 2, 7)] }, raids: { [raid.id]: { ...raid, advancedTs: new Date(Date.parse(NOW) - 8 * DAY).toISOString() } } } as unknown as Partial<CoreState>)
    const staleHow = entryHowToContest(stale, "e", "d", [], { a17: true, now: NOW })
    expect(part(staleHow, "referent").correct!.route).toBe("open") // the vectors' "a raid's coalition past its clock" is admitted
    expect(part(staleHow, "scope").liveContest).toBe(raid.id) // the record route's join note is release 50's reading, unchanged
  })

  it("on an act another player attests: a STRIKE with coins for the whole, the correction still on the challenge screen", () => {
    const s = a17State({ stakes: { "ENTRY:e": [attest("backer", 3, 7)], "DEFINITION:d": [attest("backer", 1, 8)] } } as Partial<CoreState>)
    const how = entryHowToContest(s, "e", "d", [], { a17: true, now: NOW })
    expect(bodyOf(part(how, "name").call)).toEqual({ targetType: "ENTRY", targetId: "e", defect: "<defect>", reasoning: "[3 name] <why it is wrong>", coins: 1 })
    expect(bodyOf(part(how, "scope").call)).toMatchObject({ defect: "OUT_OF_SCOPE", coins: 1 })
    expect(part(how, "scope").correct!.route).toBe("open")
    expect(part(how, "referent").correct!.route).toBe("open")
    expect(part(how, "examples").correct!.route).toBe("open")
    expect(part(how, "trailer field").call).toBeNull()
    for (const p of how.parts.filter(x => x.route === "raid")) {
      expect(p.how).not.toMatch(/no successor is seated|becomes a strike-only raid|seats nothing/)
    }
    expect(part(how, "name").how).toContain("a REPLACE is refused at the door")
    expect(part(how, "scope").how).toContain("on the challenge screen though another player has attested the entry")
  })

  it("carries no release 50 sentence the amendment makes false", () => {
    const s = a17State({ stakes: { "ENTRY:e": [attest("backer", 3, 7)] } } as Partial<CoreState>)
    const text = JSON.stringify([entryHowToContest(s, "e", "d", ["x"], { a17: true, now: NOW }), entryHowToContest(a17State(), "e", "d", ["x"], { a17: true, now: NOW })])
    for (const stale of [
      "becomes a strike-only raid", "a REPLACE seats nothing here", "because the record is not attested", "because the record is attested",
      "the successor's referent is THING", "Today the remedy is a STRIKE", "A drafted REPLACE always seats THING", "the route it takes today",
      "Open the reasoning by naming the part you contest", "\"reasoning\":\"scope: ",
    ]) expect(text).not.toContain(stale)
  })
})

describe("orient's contest move", () => {
  it("names the parts, the raid's limit, the ENTRY REPLACE teardown and the reasoning lead", () => {
    expect(CONTEST_MOVE_LAW).toContain("an entry's name, scope and referent are the ENTRY's; its carving, its trailer fields and any examples are its DEFINITION's")
    expect(CONTEST_MOVE_LAW).toContain("A raid can only STRIKE: a REPLACE aimed at an attested act becomes a strike-only raid and its successor is NOT seated.")
    expect(CONTEST_MOVE_LAW).toContain("its definitions are orphaned and a drafted successor's referent is THING")
    expect(CONTEST_MOVE_LAW).toContain("GET /api/entries/:id lists beside each part the record id, the route it takes today and the exact call (howToContest)")
    expect(CONTEST_MOVE_LAW).toContain(CONTEST_REASONING_LEAD)
  })

  // A challenge that lapses is refunded (sweepScreens), and so are a raid at its screen and an
  // expired coalition: "a contest not upheld forfeits its stake" was false.
  it("says which contests lose their stake and which are refunded", () => {
    expect(CONTEST_MOVE_LAW).not.toContain("forfeits its stake")
    expect(CONTEST_MOVE_LAW).toContain(
      "A dismissed challenge's burn stays burned (Law 14); a raid dismissed, or upheld by the court, loses its coins to the attesters (Law 24); " +
      "a contest that lapses at its screen (Law 31e), or a raid coalition that expires before reaching the court (Law 24), is refunded.",
    )
  })

  // Amendment 17 (Law 6b): a successor's definition body carries the examples clause. Its word sits
  // after the REPLACE it speaks of, and is "" until the amendment is in force (lib/typeSpecimens.ts).
  it("reads as release 50 served it until Amendment 17 adds its word on a successor's body", () => {
    expect(contestMoveLaw()).toBe(CONTEST_MOVE_LAW)
    expect(contestMoveLaw(examplesClauseForContests(false))).toBe(CONTEST_MOVE_LAW)
    const amended = contestMoveLaw(examplesClauseForContests(true))
    expect(amended).toContain("re-pointing the target's edges to it. A successor's definition body (an ENTRY draft's definitionBody, or a DEFINITION's body) carries the Law 6b examples clause")
    expect(amended).toContain("contest it only for a defect of its carve. A raid can only STRIKE")
  })
})

describe("orient's account of how a confirmed act falls", () => {
  it("says an upheld challenge strikes an un-attested act and only an attested act waits for the court", () => {
    expect(CONFIRMED_RECORD).toContain("An act with no open attestation when it is contested falls to an upheld challenge, upheld by its screen's quorum with a seated human's concurrence or by the court")
    expect(CONFIRMED_RECORD).toContain("an act attested when it was contested falls only to the court's ruling on a raid (Law 24)")
    expect(CONFIRMED_RECORD).toContain("a struck act stays on the log as REJECTED, a replaced one as SUPERSEDED by its successor")
    expect(CONFIRMED_RECORD).not.toMatch(/only the COURT may strike|COURT_RULING/)
    // Final review of release 50: three over-claims. Cascade and subsumption retire confirmed acts
    // with no contest (effects.ts cascadeEntry, subsumeLeaps); an act attested after a challenge was
    // filed still falls to that challenge; since Amendment 16 Part F the attesters, not the author,
    // bear the clawback once someone else has attested.
    expect(CONFIRMED_RECORD).toContain("it falls only through the one door (Law 31), apart from Law 30's cascade from a struck or replaced entry and Law 11e's subsumption of a leap")
    expect(CONFIRMED_RECORD).toContain("a strike or a replacement claws back the author's award: from the author, or from its non-author attesters once someone else has attested it (Laws 22, 25)")
    expect(CONFIRMED_RECORD).not.toContain("an attested act falls only")
    const orient = readFileSync(join(process.cwd(), "src/app/api/orient/route.ts"), "utf8")
    expect(orient).toContain("confirmedRecord: CONFIRMED_RECORD,")
    expect(orient).not.toContain("only the COURT may strike it")
  })
})

describe("the case a raid screen shows, read from the record", () => {
  const filed = (seq: number, payload: Record<string, unknown>): AnyEventEnvelope =>
    ({ seq, ts: NOW, kind: "CONTEST_FILED", v: 1, actor: "backer", payload } as unknown as AnyEventEnvelope)

  it("finds the opening filing by the raid's derived id, not a join or a challenge", () => {
    const events = [
      filed(10, { targetType: "EDGE", targetId: "x", reasoning: "an earlier challenge", defect: "MISCLASSIFICATION", mode: "STRIKE" }),
      filed(20, { targetType: "ENTRY", targetId: "e", reasoning: "scope: not made", defect: "OUT_OF_SCOPE", mode: "REPLACE", coinsBase: "100000000" }),
      { seq: 21, ts: NOW, kind: "VOTE_CAST", v: 1, actor: "author", payload: { targetType: "RAID", targetId: "raid:ENTRY:e:20" } } as unknown as AnyEventEnvelope,
      filed(22, { targetType: "ENTRY", targetId: "e", reasoning: "joining", defect: "OUT_OF_SCOPE", coinsBase: "100000000" }),
      filed(23, { targetType: "EDGE", targetId: "x", contestId: "raid-prod-7", reasoning: "edge direction: reversed", mode: "STRIKE" }),
    ]
    const cases = raidCases(events, [{ id: "raid:ENTRY:e:20", targetId: "e" }, { id: "raid-prod-7", targetId: "x" }, { id: "raid:LABEL:z:5", targetId: "z" }])
    expect(cases.get("raid:ENTRY:e:20")).toEqual({ seq: 20, reasoning: "scope: not made", defect: "OUT_OF_SCOPE", filedMode: "REPLACE" })
    expect(cases.get("raid-prod-7")).toEqual({ seq: 23, reasoning: "edge direction: reversed", defect: null, filedMode: "STRIKE" })
    expect(cases.has("raid:LABEL:z:5")).toBe(false) // opened before the log: no filing to show
  })

  it("reads nothing when the record is unavailable or no raid is listed", () => {
    expect(raidCases(null, [{ id: "raid:ENTRY:e:20", targetId: "e" }]).size).toBe(0)
    expect(raidCases([filed(20, { targetType: "ENTRY", targetId: "e", reasoning: "r" })], []).size).toBe(0)
  })
})

// Re-verification of release 50 (2026-10-16): a challenge is not sealed ONLY by a human: the court
// rules any pending challenge directly (reducer COURT_RULING), and under Law 31b-ii (HUMAN_RESET_LIMIT
// 1, production's dial) a second dissent parks the screen for the court (ladder screenCrossing).
describe("the human voice and the court on a challenge", () => {
  const VOICE = "The quorum judges the screen and a seated human's concurrence seals it, or the court rules on it directly; " +
    "a seated human's dissent resets the screen, and a second dissent parks it for the court (Law 31)."
  it("the challenge route says the court may rule it and a second dissent parks it", () => {
    const { challenge } = contestRouteTexts(state())
    expect(challenge).toContain(VOICE)
    expect(challenge).not.toContain("a seated human must concur")
    // worded from the recorded dial: unlimited resets park nothing, a larger bound says so
    const unlimited = state()
    unlimited.dials.HUMAN_RESET_LIMIT = 0
    expect(contestRouteTexts(unlimited).challenge).toContain("a seated human's dissent resets the screen (Law 31).")
    expect(contestRouteTexts(unlimited).challenge).not.toContain("parks")
    const two = state()
    two.dials.HUMAN_RESET_LIMIT = 2
    expect(contestRouteTexts(two).challenge).toContain("a seated human's dissent resets the screen, up to 2 times; the next dissent parks it for the court (Law 31).")
  })

  it("orient's contest move says the same, not 'sealed only by human concurrence'", () => {
    expect(CONTEST_MOVE_LAW).toContain(
      "un-attested → a challenge (judged by the quorum at targetType CHALLENGE and sealed by a seated human's concurrence, or ruled on directly by the court; " +
      "a seated human's dissent resets the screen, and a second dissent parks it for the court); ",
    )
    expect(CONTEST_MOVE_LAW).not.toMatch(/sealed only by human concurrence|human dissent resets the screen\)/)
  })
})

// Re-verification: replaceFeasible blocks on any live duplicate, a provisional one included.
describe("a corrected edge that already exists, confirmed or still provisional", () => {
  it("blocks the REPLACE either way, and the part's how says so", () => {
    // y is a PROVISIONAL f DERIVED_FROM e: turning x into that edge cannot be seated
    const provisionalTwin = challenge({ mode: "REPLACE", replacementSpec: { fromEntryId: "f", toEntryId: "e", edgeType: "DERIVED_FROM" } })
    expect(withF(state()).acts.y.status).toBe("PROVISIONAL")
    expect(challengeBlocked(withF(state()), provisionalTwin)).toBe("the corrected edge already exists")
    expect(PART_HOW["edge type or direction"]).toContain(
      "If the corrected edge already exists, confirmed or still provisional, a REPLACE cannot be upheld: STRIKE the wrong one instead.",
    )
    expect(PART_HOW["edge type or direction"]).not.toContain("already stands")
  })
})

describe("screenLapsesAt — when a pending screen's Law 31e clock runs out (2026-11-15 review)", () => {
  const A18 = state({ dials: { ...TODAY, CHALLENGE_TTL_MS: 14 * 86_400_000 } })
  const filed = "2026-11-08T13:05:41.000Z"
  it("a challenge counts fourteen days from its filing or last rebase", () => {
    expect(screenLapsesAt(A18, { filedTs: filed })).toBe("2026-11-22T13:05:41.000Z")
  })
  it("a raid's screen counts from its opening", () => {
    expect(screenLapsesAt(A18, { openedTs: filed })).toBe("2026-11-22T13:05:41.000Z")
  })
  it("a parked screen counts from its parking, by the flag or by the v2 phase", () => {
    const parkedTs = "2026-11-10T00:00:00.000Z"
    expect(screenLapsesAt(A18, { filedTs: filed, parked: true, parkedTs })).toBe("2026-11-24T00:00:00.000Z")
    expect(screenLapsesAt(A18, { filedTs: filed, v2: { phase: "PARKED" }, parkedTs })).toBe("2026-11-24T00:00:00.000Z")
  })
  it("reads the recorded TTL, so a seven-day dial gives seven days", () => {
    expect(screenLapsesAt(state(), { filedTs: filed })).toBe("2026-11-15T13:05:41.000Z")
  })
  it("is null when no clock runs: no TTL, payoff v1, no stamp yet, or a parked screen not yet stamped", () => {
    const noTtl = state(); delete noTtl.dials.CHALLENGE_TTL_MS
    expect(screenLapsesAt(noTtl, { filedTs: filed })).toBeNull()
    expect(screenLapsesAt(state({ dials: { ...TODAY, PAYOFF_RULE_VERSION: 1 } }), { filedTs: filed })).toBeNull()
    expect(screenLapsesAt(A18, {})).toBeNull()
    expect(screenLapsesAt(A18, { filedTs: filed, parked: true })).toBeNull()
    expect(screenLapsesAt(A18, undefined)).toBeNull()
  })
})
