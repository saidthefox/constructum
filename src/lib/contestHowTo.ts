import { amendment16Version, dialBig, dialBool, dialNum, dialNumOr, payoffRuleVersion } from "@/core/dials"
import { ATTESTED_REPLACE_REFUSED, CORRECT_OLD_DEFINITION, CORRECT_WAITS, RAID_RUNS_ON, correctionFeasible, replaceFeasible } from "@/core/ladder"
import { acceptedDefinitionHead } from "@/core/definitions"
import { activeJudges, quorumMinJudges } from "@/core/math"
import { COIN_SCALE, RAID_LIVE, REP_SCALE, targetKey } from "@/core/types"
import type { ActState, AnyEventEnvelope, Challenge, CoreState, Raid } from "@/core/types"
import { amendment18InForce, amendment19InForce, dialsAtNextSeq } from "./nextSeqDials"

/**
 * How to contest each part of the record under the rules in force today (2026-10-16, release 50).
 *
 * The keeper's decision D2: every surface shows, beside each part of an entry, the record that holds
 * it, the route a contest takes today and the exact call, and every contest screen says what its two
 * buttons mean. The texts live here once, so /api/entries/:id, /api/pending, /api/contested and
 * orient say the same words, and the toolbox and MCP can print them as served.
 *
 * Display only: nothing here decides anything. Each sentence mirrors src/core/ladder.ts as it stands:
 * routing by any open ATTEST stake (validateContest), a raid keeping no mode and no successor
 * (applyContest), no challenge award for contesting your own act once Amendment 16 is in force
 * (executeChallengeRuling), an upheld REPLACE that cannot seat its successor ruling nothing
 * (replaceFeasible, read here and never re-implemented), and the raid's road to the court
 * (executeRaidAdvance, checkParity, expireStaleCoalitions). Numbers come from the recorded dials of
 * the same fold cut.
 *
 * Why the button lines exist: at least 28 screen votes on record argued the opposite of the button
 * pressed. A judge reads ADVANCE as "the record stands"; on a contest screen it means the contest
 * goes on.
 *
 * From Amendment 17's activation the texts of its own section below replace these, chosen by the one
 * predicate (lib/nextSeqDials.ts amendment17InForce); until then every text here is served as release 50
 * served it.
 */

/** The parts a contest names, in the order a reader meets them. */
export const CONTEST_PARTS = [
  "name", "scope", "referent", "carving", "trailer field", "examples", "edge type or direction", "label",
] as const
export type ContestPart = typeof CONTEST_PARTS[number]

/** The six defects the door takes (Amendment 14). */
export const CONTEST_DEFECTS = [
  "EQUIVOCATION", "MISCLASSIFICATION", "DEFINITION_FAILS_TO_CARVE", "PARAMETER_GAP", "SUPERSEDED_BY", "OUT_OF_SCOPE",
] as const

/** What a contest's reasoning opens with. */
export const CONTEST_REASONING_LEAD =
  "Open the reasoning by naming the part you contest (name, scope, referent, carving, a trailer field, examples, an edge's type or direction, or a label), then argue it: e.g. \"scope: …\"."

const decimal = (value: bigint, scale: bigint): string =>
  value % scale === 0n ? (value / scale).toString() : String(Number(value) / Number(scale))
const coins = (base: bigint) => `${decimal(base, COIN_SCALE)} ${base === COIN_SCALE ? "coin" : "coins"}`
const DAY_MS = 86_400_000
const days = (ms: number) => `${ms / DAY_MS} ${ms === DAY_MS ? "day" : "days"}`

/** Law 31e's screen clock: live only under payoff v2 with the TTL recorded (sweepScreens). */
function screenTtlMs(state: CoreState): number {
  return payoffRuleVersion(state.dials) >= 2 ? dialNumOr(state.dials, "CHALLENGE_TTL_MS", 0) : 0
}

/**
 * When a pending screen's Law 31e clock runs out (2026-11-15 review: eight of the 31 contests filed under Amendment 18
 * lapsed, six of them unanimous, and no surface said when). The same reading as sweepScreens: a parked screen counts
 * from its parking, a challenge from its filing or last rebase, a raid's screen from its opening. The screen expires on
 * the first hourly tick at or after this instant. Null when no clock runs: the TTL is not recorded, or the screen has
 * no stamp yet (one open at activation is stamped by the next tick).
 */
export function screenLapsesAt(
  state: CoreState,
  screen: { parked?: boolean; parkedTs?: string; filedTs?: string; openedTs?: string; v2?: { phase?: string } } | undefined,
): string | null {
  const ttl = screenTtlMs(state)
  if (!screen || ttl <= 0) return null
  const parked = !!screen.parked || screen.v2?.phase === "PARKED"
  const started = parked ? screen.parkedTs : screen.filedTs ?? screen.openedTs
  const at = started ? Date.parse(started) : NaN
  return Number.isFinite(at) ? new Date(at + ttl).toISOString() : null
}

/** Law 24's coalition clock: an advanced raid that has not reached the court within it expires
 *  and its raiders are refunded (expireStaleCoalitions). */
function coalitionTtlMs(state: CoreState): number {
  return dialNumOr(state.dials, "RAID_COALITION_TTL_MS", 0)
}

/** K on a raid's road to the court: the distinct House-backed raiders checkParity asks for, read at
 *  this cut's clock. It moves with the judging population. */
export function raidCourtBreadth(state: CoreState): number {
  return quorumMinJudges(activeJudges(state, state.ts), dialNum(state.dials, "QUORUM_FLOOR"), dialNum(state.dials, "QUORUM_CEILING"))
}

const JUDGE_THE_CONTEST = "You are judging the contest, not the record: if the record should stand, vote STRIKE."

/**
 * Why an upheld challenge could not be carried out at this cut, or null. An upheld REPLACE whose
 * successor cannot be seated now (replaceFeasible: the name is held, the entry no longer stands, the
 * corrected edge already exists, ...) rules nothing: executeChallengeRuling returns false, the screen
 * is not parked and keeps taking votes, and COURT_RULING validation refuses to uphold it too. The
 * core's reason is shown up to its " — " (the rest is advice to the filer, not to a judge).
 * Amendment 17's correction (Part O item 2), a mode only a contest filed under it has, is held the
 * same way: an upheld correction whose target no longer stands, or whose definition is no longer
 * the head, is not applied (correctionFeasible), and COURT_RULING refuses it too.
 */
export function challengeBlocked(state: CoreState, challenge: Challenge): string | null {
  const blocked = challenge.mode === "REPLACE" ? replaceFeasible(state, challenge)
    : challenge.mode === "CORRECT" ? correctionFeasible(state, challenge)
    : null
  return blocked ? blocked.split(" — ")[0] : null
}

/**
 * A challenge screen judges the contest itself: ADVANCE upholds it. Read at one fold cut, because
 * what an ADVANCE majority does depends on it: 2026-10-16, three live edge REPLACEs (25254-25256)
 * propose successors that already stand, so ADVANCE there seats nothing. An upheld correction
 * (Amendment 17) strikes nothing: its part takes the proposed value, as lib/contest.ts
 * correctionScreen's verdict says beside it.
 */
export function challengeButtons(state: CoreState, challenge: Challenge): string {
  const head = "ADVANCE = the contest is right; STRIKE = dismiss it."
  const correcting = challenge.mode === "CORRECT"
  const blocked = challengeBlocked(state, challenge)
  if (blocked) {
    const lapse = screenTtlMs(state) > 0 ? " or lapse (Law 31e)" : ""
    const held = correcting ? "Its correction cannot be applied now" : "Its successor cannot be seated now"
    return `${head} ${held} (${blocked}): while that holds, an ADVANCE majority rules nothing and the court cannot uphold it either, ` +
      `so this screen can only be dismissed${lapse}; dismissed, the record stands as it is. ${JUDGE_THE_CONTEST}`
  }
  const upheld = challenge.mode === "REPLACE"
    ? "the proposed successor takes the contested record's place"
    : correcting
      ? `the ${challenge.correction?.part ?? "part"} takes the proposed value; nothing is struck and the act stands`
      : "the contested record is struck"
  return `${head} Upheld, ${upheld}; dismissed, the record stands as it is. ${JUDGE_THE_CONTEST}`
}

/** What happens to an advanced raid: the court at parity, or the coalition clock runs out. */
function raidRoad(state: CoreState, coinsMatch: string): string {
  const ttl = coalitionTtlMs(state)
  return `the raid goes to the court once ${coinsMatch} and at least ${raidCourtBreadth(state)} House-backed raiders have joined` +
    (ttl > 0 ? `; if that has not happened within ${days(ttl)} of the advance, the raid expires and the raiders' coins are returned` : "")
}

/** Amendment 18 decision 64 (Law 24; ladder.ts settleFailedRaid): a raid opened under the amendment that fails returns
 *  the raiders' coins and leaves every attestation standing. Before it the attesters took the raiders' coins. Read with
 *  the one predicate (lib/nextSeqDials.ts amendment18InForce), so a record before the amendment reads as it did. */
export const RAID_FAILS_A18 =
  "a raid that fails — dismissed at its screen, or ruled against by the court — returns the raiders' coins and the act stays attested (Law 24)"

/** Amendment 19 decision 67 (Law 24; ladder.ts settleFailedRaid, effects.ts forfeitRaidStakes): a raid opened under the
 *  amendment that fails forfeits the raiders' coins to the act's attesters, whose attestations stay standing. Where
 *  the text speaks of a raid opened now it is read with the one predicate (lib/nextSeqDials.ts amendment19InForce);
 *  where it speaks of a raid already live, from that raid's own stamp: a raid keeps the rule it was opened under. */
export const RAID_FAILS_A19 =
  "a raid that fails — dismissed at its screen, or ruled against by the court — forfeits the raiders' coins to the act's attesters and the act stays attested (Law 24)"
/** …and who is paid, for the route text a raider reads before staking. */
export const RAID_FORFEIT_SPLIT_A19 =
  "The forfeit is split by attested coins among the attestations placed before the raid opened, the raiders' own excepted; where there is none it is paid to no one"
/** The note a route carries when a filing would join a raid opened before Amendment 19, which keeps its rule. */
export const RAID_JOINS_OLDER_A19 =
  "it was opened before Amendment 19 and keeps the rule it was opened under: if it fails, the raiders' coins come back, a joiner's too (Law 24)"

/** Does this raid forfeit to the attesters if it fails? Its own stamp says so, under a ruleset that reads the stamp
 *  (after a DIAL_SET back to the Amendment 18 ruleset the stamp is not read, and the raid is refunded). With no raid
 *  given, the question is about a raid opened now. */
function raidForfeits(state: CoreState, raid?: Pick<Raid, "forfeitsToAttesters"> | null): boolean {
  return amendment19InForce(state) && (raid ? raid.forfeitsToAttesters === true : true)
}

/** A raid screen can never strike: ADVANCE only moves the raid toward the court (Law 24). `raid` is the screen's own
 *  raid, so the line states the rule that raid was opened under; without it, the rule a raid opened now meets. */
export function raidButtons(state: CoreState, raid?: Pick<Raid, "forfeitsToAttesters"> | null): string {
  return "ADVANCE = advance the raid; STRIKE = dismiss it. ADVANCE does not strike the record: it freezes the attester pool, " +
    `and ${raidRoad(state, "its coins match that pool")}; only the court strikes. ` +
    (raidForfeits(state, raid)
      ? `Dismissed, the raiders' coins go to the act's attesters and the record stands, still attested. ${JUDGE_THE_CONTEST}`
      : amendment18InForce(state)
      ? `Dismissed, the raiders' coins come back to them and the record stands, still attested. ${JUDGE_THE_CONTEST}`
      : `Dismissed, the raiders' coins go to the attesters and the record stands. ${JUDGE_THE_CONTEST}`)
}

/** The two button lines in one sentence, for the judge move and the schema. */
export const SCREEN_BUTTONS_SUMMARY =
  "On a challenge screen ADVANCE = the contest is right and STRIKE = dismiss it; on a raid screen ADVANCE = advance the raid " +
  `toward the court and STRIKE = dismiss it. ${JUDGE_THE_CONTEST} Each screen in /api/pending and /api/contested carries its own line as \`buttons\`.`

/**
 * Orient's contest move, under the rules in force today. It names where each part of an entry is
 * contested, the raid's limit (a REPLACE on an attested act seats nothing, applyContest), and what
 * an ENTRY REPLACE does to the carving (teardownReplacedEntry, projector: referent THING). The human
 * voice is today's (HUMAN_RESET_LIMIT 1, Law 31b-ii); the challenge route text words it from the dial.
 *
 * `successorClause` is Amendment 17's word on a successor's definition body (lib/typeSpecimens.ts
 * examplesClauseForContests), "" until the amendment is in force: the move then reads exactly as
 * CONTEST_MOVE_LAW, as release 50 served it.
 */
export function contestMoveLaw(successorClause = ""): string {
  return "The ONE door for contesting the CONFIRMED record (Law 31) — entries, definitions, edges, and separately filed labels all enter it. " +
    "Contest the record that holds the part you dispute: an entry's name, scope and referent are the ENTRY's; its carving, its trailer fields and any examples are its DEFINITION's, by the definition's own id; " +
    "an edge's type or direction is the EDGE's; a separately filed word is its LABEL's (the canonical name rides with its entry). " +
    "GET /api/entries/:id lists beside each part the record id, the route it takes today and the exact call (howToContest). " +
    `${CONTEST_REASONING_LEAD} ` +
    "The target's state routes it: un-attested → a challenge (judged by the quorum at targetType CHALLENGE and sealed by a seated human's concurrence, or ruled on directly by the court; " +
    "a seated human's dissent resets the screen, and a second dissent parks it for the court); " +
    "attested → a raid (conviction parity vs the attester pool; only the court strikes, Law 24). " +
    "Declare what winning means (Law 30): mode STRIKE removes the target; mode REPLACE carries a replacementSpec — ENTRY: { existingEntryId } or { canonicalName, scopeJustification, definitionBody }; DEFINITION: { body }; EDGE: { fromEntryId, toEntryId, edgeType, note? } — " +
    `and an upheld REPLACE seats your successor in the same ruling, re-pointing the target's edges to it.${successorClause} ` +
    "A raid can only STRIKE: a REPLACE aimed at an attested act becomes a strike-only raid and its successor is NOT seated. " +
    "An ENTRY REPLACE replaces the entry and its carving together (its definitions are orphaned and a drafted successor's referent is THING), so to correct only the carving, contest the DEFINITION. " +
    "Labels use STRIKE; file the corrected word separately. " +
    "A dismissed challenge's burn stays burned (Law 14); a raid dismissed, or upheld by the court, loses its coins to the attesters (Law 24); " +
    "a contest that lapses at its screen (Law 31e), or a raid coalition that expires before reaching the court (Law 24), is refunded."
}

/** Orient's contest move before Amendment 17: the words release 50 serves. */
export const CONTEST_MOVE_LAW = contestMoveLaw()

/**
 * Orient's account of how a confirmed act falls (judgment.confirmedRecord). Until 2026-10-16 it said
 * only the court may strike and that every strike is a COURT_RULING: false for an un-attested act,
 * which an upheld challenge screen strikes itself (executeChallengeRuling; 39 of the 40 upheld
 * challenges on record were sealed by the screen, one by the court). The court strikes an attested
 * act on a raid (executeRaidRuling).
 *
 * Three limits the final review of release 50 found: Law 30's cascade (cascadeEntry, and the
 * replacement teardown) and Law 11e's subsumption (subsumeLeaps) retire confirmed acts with no
 * contest; the route is fixed when the contest is filed (validateContest reads the open ATTEST
 * stakes then), so an act attested after a challenge was filed still falls to that challenge; and
 * since Amendment 16 Part F the clawback is taken from the non-author attesters once someone else
 * has attested (clawbackAward, attesterShares).
 */
export const CONFIRMED_RECORD =
  "a CONFIRMED act has inertia: it falls only through the one door (Law 31), apart from Law 30's cascade from a struck or replaced entry and Law 11e's subsumption of a leap. " +
  "An act with no open attestation when it is contested falls to an upheld challenge, " +
  "upheld by its screen's quorum with a seated human's concurrence or by the court; an act attested when it was contested falls only to the court's ruling on a raid (Law 24). " +
  "Nothing is erased: a struck act stays on the log as REJECTED, a replaced one as SUPERSEDED by its successor, and its history stands. " +
  "Reputation is unfloored — a strike or a replacement claws back the author's award: from the author, or from its non-author attesters once someone else has attested it (Laws 22, 25)"

/**
 * Law 31 and 31b-ii on a challenge screen, as screenCrossing runs them: the quorum weighs and a seated
 * human's concurrence seals; a seated human's dissent resets the screen, and once HUMAN_RESET_LIMIT
 * resets are spent the next dissent parks it for the court. The court rules a pending challenge
 * directly too (reducer COURT_RULING). Re-verification of release 50: "a seated human must concur"
 * left out the court and the parking.
 */
function humanVoice(state: CoreState): string {
  const limit = dialNum(state.dials, "HUMAN_RESET_LIMIT")
  const parks = limit === 1 ? ", and a second dissent parks it for the court"
    : limit > 1 ? `, up to ${limit} times; the next dissent parks it for the court` : ""
  return "The quorum judges the screen and a seated human's concurrence seals it, or the court rules on it directly; " +
    `a seated human's dissent resets the screen${parks} (Law 31).`
}

/** The two contest routes, worded from the recorded dials of one cut. */
export function contestRouteTexts(state: CoreState): Record<"challenge" | "raid", string> {
  const dials = state.dials
  const stake = dialBig(dials, "CHALLENGE_STAKE_BASE")
  const raidMin = dialBig(dials, "RAID_MIN_COINS_BASE")
  const upheldCoins = dialBig(dials, "CHALLENGE_UPHELD_COIN_BASE")
  const upheldRep = dialBig(dials, "CHALLENGE_UPHELD_REP_MILLI")
  const ttlMs = screenTtlMs(state)
  const ttlDays = ttlMs > 0 ? days(ttlMs) : null
  const own = amendment16Version(dials) >= 1 ? " (nothing when the record is your own act, Amendment 16 Part C)" : ""
  return {
    challenge: `a challenge, because the record is not attested: ${coins(stake)} burned at filing (Law 14). ` +
      `Upheld, it pays +${coins(upheldCoins)} and +${decimal(upheldRep, REP_SCALE)} reputation${own}; mode STRIKE strikes the record, mode REPLACE seats your successor in its place (Law 30). ` +
      "The door does not check that a successor can be seated; the ruling does, so a REPLACE cannot be upheld while its successor cannot be seated: " +
      "an existingEntryId that is not a confirmed entry, or is the target itself; a drafted name already held by another entry; a definition whose entry no longer stands; " +
      "an edge whose endpoints are not both live entries; or a corrected edge that already exists. " +
      `Dismissed, the ${coins(stake)} stay burned and the record stands. ${humanVoice(state)}` +
      (ttlDays ? ` A screen not concluded within ${ttlDays} lapses: the burn is refunded and the record stands (Law 31e).` : ""),
    raid: `a raid, because the record is attested: stake at least ${coins(raidMin)} (coins) against its attester pool (Law 24). ` +
      "A raid can only STRIKE: a REPLACE aimed at an attested record becomes a strike-only raid and its successor is NOT seated. " +
      `Its screen can only dismiss or advance it; advanced, ${raidRoad(state, "raid coins match the attester pool")}. Only the court strikes. ` +
      `A raid pays no +${coins(upheldCoins)} award: if the court strikes the record the raiders share its attester pool; ` +
      (amendment19InForce(state) ? `${RAID_FAILS_A19}. ${RAID_FORFEIT_SPLIT_A19}.`
        : amendment18InForce(state) ? `${RAID_FAILS_A18}.` : "dismissed, or upheld by the court, the attesters take the raiders' coins.") +
      (ttlDays ? ` A raid still at its screen after ${ttlDays} lapses: the raiders' coins are returned and the record stands (Law 31e).` : ""),
  }
}

export type ContestRoute = "challenge" | "raid" | "judge" | "live" | "none"

export interface TargetRoute {
  route: ContestRoute
  /** Why the route is closed, occupied or narrowed. */
  note?: string
  /** The live screen to judge instead, or the live raid a new filing joins. */
  liveContest?: string
  /** On the raid route: the coins its attesters hold now. */
  attesterCoins?: number
}

type LiveIndex = Map<string, { kind: "challenge" | "raid"; id: string }>

/** Live contests by target, built once per read (the core's liveChallengeFor sorts on every call). */
export function liveContestIndex(state: CoreState): LiveIndex {
  const out: LiveIndex = new Map()
  for (const id of Object.keys(state.challenges ?? {}).sort()) {
    const c = state.challenges[id]
    if (c.status === "PENDING" && !out.has(c.targetId)) out.set(c.targetId, { kind: "challenge", id })
  }
  for (const id of Object.keys(state.raids ?? {}).sort()) {
    const r = state.raids[id]
    if (RAID_LIVE.includes(r.status) && !out.has(r.targetId)) out.set(r.targetId, { kind: "raid", id })
  }
  return out
}

/** The route a contest of one record takes today, decided the way validateContest decides it. */
export function contestRouteFor(state: CoreState, targetType: string, targetId: string, live: LiveIndex = liveContestIndex(state)): TargetRoute {
  const act = state.acts[targetId]
  if (!act || act.kind !== targetType) return { route: "none", note: "no such record" }
  if (act.kind === "LABEL" && act.canonical) {
    return { route: "none", note: "the canonical name rides with its entry: contest the entry's name" }
  }
  if (act.collisionParentId) {
    return { route: "none", note: "derived from a collision petition: it follows that filing's verdict and is not contested on its own (Law 39)" }
  }
  if (act.status === "PROVISIONAL") {
    return { route: "judge", note: "still provisional: only the confirmed record is contested; judge it with POST /api/judge (Law 18)" }
  }
  if (act.status !== "ACCEPTED") return { route: "none", note: `no longer standing (${act.status}): there is nothing to contest` }
  const open = live.get(targetId)
  if (open?.kind === "challenge") {
    return { route: "live", liveContest: open.id, note: `challenge ${open.id} is live on it: judge that screen; another contest waits until it concludes` }
  }
  let attested = false
  let pool = 0n
  for (const stake of state.stakes[targetKey(targetType, targetId)] ?? []) {
    if (stake.status !== "OPEN" || stake.side !== "ATTEST") continue
    attested = true
    pool += stake.amountBase
  }
  if (!attested) return { route: "challenge" }
  return {
    route: "raid", attesterCoins: Number(pool) / Number(COIN_SCALE),
    note: open?.kind === "raid"
      ? `attested: a contest is a raid that can only strike, and raid ${open.id} is live on it, so filing with coins joins it`
      : "attested: a contest is a raid that can only strike; a REPLACE seats nothing here",
    ...(open?.kind === "raid" ? { liveContest: open.id } : {}),
  }
}

// ── the exact calls ─────────────────────────────────────────────────────────

const contestCall = (body: Record<string, unknown>) => `POST /api/contest ${JSON.stringify(body)}`

const ENTRY_DRAFT = { canonicalName: "<name>", scopeJustification: "<scope>", definitionBody: "<carving, ending with the Law 6 trailer>" }
const DEFINITION_BODY = { body: "<the whole corrected body, ending with the Law 6 trailer>" }
const EDGE_SPEC = { fromEntryId: "<from entry id>", toEntryId: "<to entry id>", edgeType: "<edge type>", note: "<direction test>" }

/** The call for one part of one record on its route today. On the raid route every part is a STRIKE
 *  carrying coins; a route that is not open has no call. */
function partCall(state: CoreState, part: ContestPart, targetType: string, targetId: string, route: ContestRoute, replacementSpec: Record<string, unknown> | null, defect: string): string | null {
  const reasoning = `${part}: <why it is wrong>`
  if (route === "raid") {
    return contestCall({ targetType, targetId, defect, reasoning, coins: Number(dialBig(state.dials, "RAID_MIN_COINS_BASE")) / Number(COIN_SCALE) })
  }
  if (route !== "challenge") return null
  return replacementSpec
    ? contestCall({ targetType, targetId, defect, reasoning, mode: "REPLACE", replacementSpec })
    : contestCall({ targetType, targetId, defect, reasoning, mode: "STRIKE" })
}

/** What fixing each part does under today's rules, on the challenge route (an act with no open
 *  attestation). The raid route has its own texts below (partHow). The old-name clause follows
 *  teardownReplacedEntry: ACCEPTED labels transfer with their kind (a genesis-era CANONICAL label
 *  stays CANONICAL, which validateContest refuses as a target), and an alias is minted only when the
 *  entry's own id holds the name (an entry filed on the log). */
export const PART_HOW: Record<ContestPart, string> = {
  name: "The name is the ENTRY's. If another confirmed entry already is this concept, REPLACE with replacementSpec { existingEntryId } (defect SUPERSEDED_BY). Otherwise a REPLACE with a full draft { canonicalName, scopeJustification, definitionBody } replaces the entry and its carving together: the old definitions are orphaned, the edges re-point to the successor, and the successor's referent is THING. " +
    "Either way the old name stays on the concept and moves to the successor: as an alias label, which can be contested, for an entry filed on the log; " +
    "as a CANONICAL label, which no contest removes on its own (only a STRIKE of the entry does), for an entry carried from genesis. A REPLACE does not retire a wrong word.",
  scope: "The scope is the ENTRY's: a REPLACE with a full draft { canonicalName, scopeJustification, definitionBody } carrying the corrected scope replaces the entry and its carving together (the old definitions are orphaned, the edges re-point, the successor's referent is THING). Or STRIKE the entry: its definitions, edges and labels fall with it.",
  referent: "A wrong referent is MISCLASSIFICATION (Law 3b). Today the remedy is a STRIKE of the entry, which takes its definitions, edges and labels with it; the name is then free to file again with the right referent. A drafted REPLACE always seats THING, so it can turn CONCEPT or WORD into THING but never the reverse.",
  carving: "The carving is the DEFINITION's, by its own id. A REPLACE { body } seats your carving as the next version; the entry, its edges and its labels stay. Or STRIKE the definition: if an earlier accepted version still stands, it becomes the carving again (each is a record of its own, listed with its route under definitions); otherwise the entry has no accepted carving until a new one is filed (POST /api/definitions) and accepted.",
  "trailer field": "The trailer (formal, substrate, horizon, explicit) is part of the definition body: a DEFINITION REPLACE { body } carrying the whole body with the field corrected. The trailer's epoch is not read for the map: contest the DERIVED_FROM lineage instead.",
  examples: "Examples a body gives are part of that body: a DEFINITION REPLACE { body } carrying the whole body with the examples corrected.",
  "edge type or direction": "An edge is one claim, contested by its own id: STRIKE it, or REPLACE it with { fromEntryId, toEntryId, edgeType, note? } to change its type or its direction. If the corrected edge already exists, confirmed or still provisional, a REPLACE cannot be upheld: STRIKE the wrong one instead. " +
    "On the raid route (an attested edge) a contest can only strike: STRIKE it with coins; no successor is seated.",
  label: "A separately filed label is contested by its own id: STRIKE it (with coins on the raid route), then file the corrected word (POST /api/labels); a label has no REPLACE. The canonical name rides with its entry: contest the entry's name; " +
    "an old name a REPLACE carried over as a CANONICAL label rides with it too, and only a STRIKE of the entry removes it.",
}

/** The raid route's texts for the parts held by one entry or one definition: a raid keeps no mode
 *  and no successor (applyContest), so the only move is a STRIKE carrying coins, and only the court
 *  strikes (Law 24). What a court strike does is the core's: strikeConfirmed and cascadeEntry for an
 *  entry; canonicalDefinition for the carving left after a definition falls. */
const RAID_ENTRY_HOW = (part: string) =>
  `The ${part} is the ENTRY's, and the entry is attested: a contest is a raid that can only strike, so no successor is seated (a REPLACE filed here becomes a strike-only raid). ` +
  "STRIKE it with coins; if the court strikes the entry, its definitions, edges and labels fall with it and its names are freed, so a corrected entry can be filed afresh."
const RAID_DEFINITION_HOW = (lead: string) =>
  `${lead}, and the definition is attested: a contest is a raid that can only strike, so no successor is seated (a REPLACE filed here becomes a strike-only raid). ` +
  "STRIKE it with coins; if the court strikes it, an earlier accepted version still standing becomes the carving again; otherwise the entry has no accepted carving until a new one is filed (POST /api/definitions) and accepted."
const PART_HOW_RAID: Partial<Record<ContestPart, string>> = {
  name: RAID_ENTRY_HOW("name"),
  scope: RAID_ENTRY_HOW("scope"),
  referent: RAID_ENTRY_HOW("referent"),
  carving: RAID_DEFINITION_HOW("The carving is the DEFINITION's"),
  "trailer field": RAID_DEFINITION_HOW("The trailer is part of the DEFINITION's body"),
  examples: RAID_DEFINITION_HOW("Examples are part of the DEFINITION's body"),
}

/** The "how" beside one part on its route today: the raid route gets the strike-only text, every
 *  other route the challenge text (its note says why a contest is closed or occupied). */
export function partHow(part: ContestPart, route: ContestRoute | "per-record"): string {
  return (route === "raid" ? PART_HOW_RAID[part] : undefined) ?? PART_HOW[part]
}

export interface PartHowTo extends Omit<TargetRoute, "route"> {
  part: ContestPart
  targetType: "ENTRY" | "DEFINITION" | "EDGE" | "LABEL"
  /** null for the edge and label parts, whose records are listed one by one under edges and labels. */
  targetId: string | null
  /** "per-record" for the edge and label parts: each record's own route is listed beside its id. */
  route: ContestRoute | "per-record"
  how: string
  call: string | null
  /** Amendment 17 (Law 31f): the part's Law 18b item and its word, e.g. "1 made". Absent before it. */
  item?: string
  /** Amendment 17 (Part O item 2): on a part a correction may name, the correction's own route and call. */
  correct?: CorrectRoute
}

/**
 * A correction's route for one part, beside the record's: open when a correction filed now reaches the part, else
 * closed with the door's words. A correction takes the challenge screen whatever the act's attestations, so its route
 * is never a raid; it is closed while ANY contest is live on the act (CORRECT_WAITS), read as the door reads it.
 */
export interface CorrectRoute {
  route: "open" | "closed"
  /** Why it is closed, in the door's words. */
  note?: string
  /** The live contest that closes it. */
  liveContest?: string
  /** The CORRECT call, when open. */
  call: string | null
}

export interface RecordRoute extends TargetRoute {
  id: string
}

export interface EntryHowToContest {
  door: "POST /api/contest"
  reasoning: string
  defects: readonly string[]
  /** `correct` only under Amendment 17. */
  routes: Record<"challenge" | "raid", string> & { correct?: string }
  gate?: string
  parts: PartHowTo[]
  /** One route per accepted definition version other than the carving shown, the next to stand
   *  first: striking the carving leaves the first of these as the carving (canonicalDefinition). */
  definitions: RecordRoute[]
  /** One route per live edge touching the entry; the edge part's call takes its id. */
  edges: RecordRoute[]
  /** One route per separately filed label of the entry; the label part's call takes its id. */
  labels: RecordRoute[]
}

/**
 * Beside each part of one entry: the record that holds it, the route a contest takes today and the
 * exact call. `definitionId` is the carving the entry read shows as current. With `a17` (the one
 * predicate, lib/nextSeqDials.ts amendment17InForce) the parts are Amendment 17's (entryHowToContestA17);
 * without it the object is release 50's, byte for byte.
 */
export function entryHowToContest(
  state: CoreState, entryId: string, definitionId: string | null, edgeIds: readonly string[],
  options: { a17?: boolean; now?: string } = {},
): EntryHowToContest {
  if (options.a17) return entryHowToContestA17(state, entryId, definitionId, edgeIds, options.now ?? new Date().toISOString())
  const live = liveContestIndex(state)
  const entryRoute = contestRouteFor(state, "ENTRY", entryId, live)
  const definitionRoute: TargetRoute = definitionId
    ? contestRouteFor(state, "DEFINITION", definitionId, live)
    : { route: "none", note: "no carving is filed: file the first one with POST /api/definitions (Law 5)" }
  const entryPart = (part: ContestPart, replacementSpec: Record<string, unknown> | null, defect: string): PartHowTo => ({
    part, targetType: "ENTRY", targetId: entryId, ...entryRoute, how: partHow(part, entryRoute.route),
    call: partCall(state, part, "ENTRY", entryId, entryRoute.route, replacementSpec, defect),
  })
  const definitionPart = (part: ContestPart): PartHowTo => ({
    part, targetType: "DEFINITION", targetId: definitionId, ...definitionRoute, how: partHow(part, definitionRoute.route),
    call: definitionId ? partCall(state, part, "DEFINITION", definitionId, definitionRoute.route, DEFINITION_BODY, "<defect>") : null,
  })
  // Older accepted versions stand beside the head (172 entries had more than one on 2026-10-15):
  // ordered as canonicalDefinition orders them, so the first is the one a strike of the head leaves.
  const definitions = Object.values(state.acts)
    .filter(act => act.kind === "DEFINITION" && act.entryId === entryId && act.status === "ACCEPTED" && act.id !== definitionId)
    .sort((a, b) => (b.version ?? 0) - (a.version ?? 0) || b.filedSeq - a.filedSeq || (b.id > a.id ? 1 : b.id < a.id ? -1 : 0))
    .map(act => ({ id: act.id, ...contestRouteFor(state, "DEFINITION", act.id, live) }))
  const labels = Object.values(state.acts)
    .filter(act => act.kind === "LABEL" && act.entryId === entryId && !act.canonical && (act.status === "ACCEPTED" || act.status === "PROVISIONAL"))
    .sort((a, b) => a.filedSeq - b.filedSeq)
    .map(act => ({ id: act.id, ...contestRouteFor(state, "LABEL", act.id, live) }))
  return {
    door: "POST /api/contest",
    reasoning: CONTEST_REASONING_LEAD,
    defects: CONTEST_DEFECTS,
    routes: contestRouteTexts(state),
    ...(dialBool(state.dials, "CONTEST_AGENTS_OPEN") ? {} : { gate: "contesting is not yet open to agents on this instance (Law 31)" }),
    parts: [
      entryPart("name", ENTRY_DRAFT, "<defect>"),
      entryPart("scope", ENTRY_DRAFT, "<defect>"),
      entryPart("referent", null, "MISCLASSIFICATION"),
      definitionPart("carving"),
      definitionPart("trailer field"),
      definitionPart("examples"),
      {
        part: "edge type or direction", targetType: "EDGE", targetId: null, route: "per-record", how: PART_HOW["edge type or direction"],
        note: "each edge's route is listed beside its id under edges; on the raid route the call is a STRIKE carrying coins",
        call: contestCall({ targetType: "EDGE", targetId: "<edge id>", defect: "<defect>", reasoning: "edge type or direction: <why it is wrong>", mode: "REPLACE", replacementSpec: EDGE_SPEC }),
      },
      {
        part: "label", targetType: "LABEL", targetId: null, route: "per-record", how: PART_HOW.label,
        note: "each label's route is listed beside its id under labels; on the raid route the call carries coins",
        call: contestCall({ targetType: "LABEL", targetId: "<label id>", defect: "<defect>", reasoning: "label: <why it is wrong>", mode: "STRIKE" }),
      },
    ],
    definitions,
    edges: edgeIds.map(id => ({ id, ...contestRouteFor(state, "EDGE", id, live) })),
    labels,
  }
}

// ── Amendment 17: the correction, routing by another player's attestation, the items ──
//
// From Amendment 17's activation (Part O items 1.5, 2 to 5, 7.2 and 7.3; build spec 2.1, 2.2, 2.5) the surfaces name
// the Law 18b item and its defect by Law 31f's table, include the correction, and replace every release 50 sentence the
// amendment makes false: routing by any attestation, a REPLACE on an attested act turned into a raid, a drafted
// successor always THING, a referent changed only by STRIKE. Each text below is chosen by the one predicate
// (lib/nextSeqDials.ts amendment17InForce), and none is served before it, so release 50's texts above stay as served.
// They mirror the core under the amendment: validateContest's routing (attestedForRouting, RAID_RUNS_ON,
// ATTESTED_REPLACE_REFUSED), validateCorrection's order of refusals, and the pay of applyUpheldCorrection. Figures are
// read from the dials the next command meets (dialsAtNextSeq), so the eve of activation states the award correctly.

/** Each (old, new) pair applied once; the old text must be present, so an edit of release 50's words cannot leave a
 *  stale sentence beside the new one unnoticed. */
function replacingExactly(text: string, pairs: ReadonlyArray<readonly [string, string]>): string {
  let out = text
  for (const [from, to] of pairs) {
    if (!out.includes(from)) throw new Error(`contestHowTo: release 50's text no longer holds "${from}"`)
    out = out.replace(from, () => to)
  }
  return out
}

/** The two button lines in one sentence under Amendment 17: release 50's with the correction's clause inserted after
 *  the challenge's, word for word as the fleet's text carries it. */
export const SCREEN_BUTTONS_SUMMARY_A17 = replacingExactly(SCREEN_BUTTONS_SUMMARY, [[
  "On a challenge screen ADVANCE = the contest is right and STRIKE = dismiss it; ",
  "On a challenge screen ADVANCE = the contest is right and STRIKE = dismiss it; on a correction's screen ADVANCE = the part takes the proposed value and STRIKE = it keeps the value standing; ",
]])

/** Orient's account of how a confirmed act falls, under Amendment 17: release 50's with the correction named, routing
 *  by another player's attestation (Part O item 4), and the correction's clawback (none, item 2.6). Nothing else moves. */
export const CONFIRMED_RECORD_A17 = replacingExactly(CONFIRMED_RECORD, [
  ["and Law 11e's subsumption of a leap. ",
    "and Law 11e's subsumption of a leap. A correction changes one part of a confirmed act on the challenge screen, whatever its attestations, and strikes nothing: " +
    "the act keeps its id, author, attestations and holdback, and its text as filed stands in the record beside the correction (Laws 22, 24, 30). "],
  ["An act with no open attestation when it is contested", "An act no one but its author had attested when it was contested"],
  ["an act attested when it was contested", "an act another player had attested when it was contested"],
  ["a strike or a replacement claws back the author's award", "a strike or a replacement claws back the author's award, a correction nothing"],
])

/** What a contest's reasoning opens with under Amendment 17 (Law 31f; Part O item 1.4). */
export const CONTEST_REASONING_LEAD_A17 =
  "Open the reasoning with the item of the target's Law 18b list you allege failed, each with its word — [1 made], [2 referent], [5 carving; 7 examples], [2 direction] — then argue it (Law 31f). A correction names its part's item and no defect."

/** The figures a correction's texts state, read from the dials the next command meets. */
function correctionFigures(state: CoreState) {
  const dials = dialsAtNextSeq(state)
  return {
    stake: coins(dialBig(dials, "CHALLENGE_STAKE_BASE")),
    award: coins(dialBig(dials, "CORRECT_AWARD_BASE")),
    rep: decimal(dialBig(dials, "CORRECT_AWARD_REP_MILLI"), REP_SCALE),
    raidMin: coins(dialBig(dials, "RAID_MIN_COINS_BASE")),
  }
}

/**
 * Orient's contest move under Amendment 17 (build spec 2.1). `successorClause` is the amendment's word on a successor's
 * definition body (lib/typeSpecimens.ts examplesClauseForContests). Every sentence of release 50's move the amendment
 * makes false is replaced: a REPLACE on an attested act is refused at the door with its fix, a drafted successor
 * declares its referent, only another player's attestation routes to a raid, and a scope or referent is corrected,
 * not replaced. The reading of the same value is decision 54's and 55's (core corrections.ts canonicalPartValue), and
 * the scope of an entry filed before activation is the one value the door cannot see (decision 53).
 */
export function contestMoveLawA17(state: CoreState, successorClause: string): string {
  const { stake, award, rep, raidMin } = correctionFigures(state)
  return "The ONE door for contesting the CONFIRMED record (Law 31) — entries, definitions, edges, and separately filed labels all enter it. " +
    "Contest the record that holds the part you dispute: an entry's name, scope and referent are the ENTRY's; its carving, its trailer fields and its examples are its DEFINITION's, by the definition's own id; " +
    "an edge's type or direction is the EDGE's; a separately filed word is its LABEL's (the canonical name rides with its entry). " +
    "GET /api/entries/:id lists beside each part the record id, its Law 18b item, the route a contest takes and the exact call (howToContest). " +
    "Open the reasoning with the item of the target's Law 18b list you allege failed, each with its word — `[1 made]`, `[2 referent]`, `[5 carving; 7 examples]`, `[2 direction]` — then argue it (Law 31f). " +
    "Declare what winning means (Law 30). " +
    "Mode CORRECT corrects one part and strikes nothing, with correction { part, value }: an ENTRY's scope `[1 made]` or referent `[2 referent]`, on any standing entry; " +
    "or, on the head version of a DEFINITION filed after Amendment 17's activation, its examples clause `[7 examples]` or one trailer field — formal, substrate, horizon or explicit `[6 trailer: horizon]`. " +
    "The name is not a part: it changes only by succession (Law 12-ii). The value passes the door of a filing of that part, and a correction names no defect. " +
    "It is refused, free, if it is the value the part holds now or one an upheld correction replaced, read as the text shows: characters that show nothing and the way an accent is encoded change nothing, " +
    "each run of whitespace is one space, the examples and the near-misses compare as sets of items read without case, and formal, substrate, horizon and explicit compare without case; the scope keeps its case. " +
    "On an entry filed before Amendment 17 the door cannot see the scope as filed, so a correction that names it, or restores it, is not refused at the door: its judges see it, and Law 30 refuses it there. " +
    "It is refused too while another contest of any kind is live on the act. " +
    `A correction takes the challenge screen whatever the act's attestations (Laws 22, 24): ${stake} burned at filing (Law 14); upheld, the part takes the value, ` +
    `the act keeps its id, author, version, attestations and holdback, your ${stake} come back and it pays +${award} and +${rep} reputation — on your own act, the ${stake} alone — and nothing is clawed back from anyone; ` +
    `dismissed, the ${stake} stay burned; lapsed, they are refunded (Law 31e). ` +
    "A REPLACE of a definition filed after Amendment 17 that changes only its examples or its trailer's fields is refused, free: correct the parts one at a time. " +
    "Mode STRIKE removes the target; mode REPLACE carries a replacementSpec — ENTRY: { existingEntryId } or { canonicalName, scopeJustification, definitionBody, referent? }; DEFINITION: { body }; EDGE: { fromEntryId, toEntryId, edgeType, note? } — " +
    `and an upheld REPLACE seats your successor in the same ruling, re-pointing the target's edges to it.${successorClause} ` +
    "A drafted entry declares its referent, THING, CONCEPT or WORD, through the door of Law 3b; without one it is THING. " +
    "An ENTRY REPLACE replaces the entry and its carving together (its definitions are orphaned), so to fix only the scope or the referent, CORRECT it, and to change only the carving, contest the DEFINITION. " +
    "Labels use STRIKE; file the corrected word separately. " +
    "The act's state routes a STRIKE or a REPLACE: with no open attestation but its author's → a challenge (judged by the quorum at targetType CHALLENGE and sealed by a seated human's concurrence, or ruled on directly by the court; " +
    "a seated human's dissent resets the screen, and a second dissent parks it for the court); " +
    `attested by another player → a raid (at least ${raidMin} staked against the attester pool, conviction parity, and only the court strikes, Law 24). ` +
    `A raid can only strike, so a REPLACE aimed at an attested act is refused at the door with its fix: "${ATTESTED_REPLACE_REFUSED}". ` +
    "An upheld STRIKE or REPLACE by challenge refunds the author's own open attestations of the act. " +
    "One live contest per act: while one is live, judge it; a raid opened before Amendment 17 runs on alone until it concludes. " +
    "A dismissed challenge's burn stays burned (Law 14); " +
    (amendment19InForce(state) ? `${RAID_FAILS_A19}; `
      : amendment18InForce(state) ? `${RAID_FAILS_A18}; ` : "a raid dismissed, or upheld by the court, loses its coins to the attesters (Law 24); ") +
    "a contest that lapses at its screen (Law 31e), or a raid coalition that expires before reaching the court (Law 24), is refunded; " +
    "and a contest live on an act that falls with its entry concludes void and is refunded (Law 30)."
}

/** The contest routes under Amendment 17, worded from the dials, with the correction's own (build spec 2.2). */
export function contestRouteTextsA17(state: CoreState): { challenge: string; raid: string; correct: string } {
  const { challenge, raid } = contestRouteTexts(state)
  const { stake, award, rep } = correctionFigures(state)
  const lapse = screenTtlMs(state) > 0 ? "; lapsed, refunded (Laws 14, 30, 31e)." : " (Laws 14, 30)."
  return {
    challenge: replacingExactly(challenge, [["a challenge, because the record is not attested:", "a challenge, because no one but its author has attested the record:"]]),
    raid: replacingExactly(raid, [
      ["a raid, because the record is attested:", "a raid, because another player has attested the record:"],
      ["A raid can only STRIKE: a REPLACE aimed at an attested record becomes a strike-only raid and its successor is NOT seated.",
        "A raid can only STRIKE: a REPLACE aimed at it is refused at the door with its fix."],
    ]),
    correct: `a correction, on any route: ${stake} burned at filing; the challenge screen whatever the act's attestations; upheld, the part takes the value, ` +
      `your ${stake} come back with +${award} and +${rep} reputation (the ${stake} alone on your own act), nothing struck, nothing clawed back; ` +
      `dismissed, the ${stake} stay burned${lapse}`,
  }
}

/** The raid on this target still live once the door's join-sweep has run at `nowTs`: a COALITION past
 *  RAID_COALITION_TTL_MS since its advance is expired by expireStaleCoalitions before the door routes or refuses, so the
 *  door does not count it. Restated from core ladder.ts liveRaidAfterSweep (private there), as this file restates the
 *  core: exporting it would move the core's hash. */
function liveRaidAfterSweep(state: CoreState, targetId: string, nowTs: string): Raid | null {
  const ttl = dialNum(state.dials, "RAID_COALITION_TTL_MS")
  for (const id of Object.keys(state.raids ?? {}).sort()) {
    const r = state.raids[id]
    if (r.targetId !== targetId || !RAID_LIVE.includes(r.status)) continue
    if (r.status === "COALITION" && r.advancedTs && Date.parse(nowTs) - Date.parse(r.advancedTs) >= ttl) continue
    return r
  }
  return null
}

/**
 * The route a STRIKE or a REPLACE filed now takes under Amendment 17, decided as validateContest decides it: attested
 * means another player's open attestation (attestedForRouting); a raid on an act no one else has attested (one opened
 * before activation) runs on alone (RAID_RUNS_ON), read after the door's sweep. The raid route's pool is every open
 * attestation, the author's included, as executeRaidAdvance freezes it.
 */
export function contestRouteForA17(state: CoreState, targetType: string, targetId: string, live: LiveIndex, nowTs: string): TargetRoute {
  const route = contestRouteFor(state, targetType, targetId, live)
  if (route.route !== "challenge" && route.route !== "raid") return route
  const author = state.acts[targetId].authorFp
  let byAnother = false
  let pool = 0n
  for (const stake of state.stakes[targetKey(targetType, targetId)] ?? []) {
    if (stake.status !== "OPEN" || stake.side !== "ATTEST") continue
    if (stake.fp !== author) byAnother = true
    pool += stake.amountBase
  }
  if (!byAnother) {
    const raid = liveRaidAfterSweep(state, targetId, nowTs)
    return raid ? { route: "live", liveContest: raid.id, note: RAID_RUNS_ON } : { route: "challenge" }
  }
  const open = live.get(targetId)
  // Amendment 19 decision 67: the route text states what a raid opened now risks. A filing that joins a raid opened
  // before the amendment joins it on that raid's rule, so the note says so.
  const joinsOlder = open?.kind === "raid" && amendment19InForce(state) && !raidForfeits(state, state.raids[open.id])
  return {
    route: "raid", attesterCoins: Number(pool) / Number(COIN_SCALE),
    note: open?.kind === "raid"
      ? `attested by another player: a contest is a raid that can only strike, and raid ${open.id} is live on it, so filing with coins joins it` +
        (joinsOlder ? `; ${RAID_JOINS_OLDER_A19}` : "")
      : "attested by another player: a contest is a raid that can only strike; a REPLACE is refused at the door",
    ...(open?.kind === "raid" ? { liveContest: open.id } : {}),
  }
}

/**
 * A correction's route on one act, decided in the order validateCorrection refuses: not standing; a definition not the
 * head, or filed before activation; another contest of any kind live (a PENDING challenge, or a raid the door's sweep
 * leaves live). The head's words are the core's, restated (validateCorrection writes them inline).
 */
function correctRouteFor(state: CoreState, act: ActState | undefined, recordRoute: TargetRoute, nowTs: string, call: string): CorrectRoute {
  if (!act || act.status !== "ACCEPTED") return { route: "closed", note: recordRoute.note ?? "no such record", call: null }
  if (act.kind === "DEFINITION") {
    const head = act.entryId ? acceptedDefinitionHead(state, act.entryId) : null
    if (head && head.id !== act.id) {
      return { route: "closed", note: `correct the head version of this entry's definition, ${head.id} — a correction reaches only the head (Law 30; Amendment 17)`, call: null }
    }
    if (!act.partHashes?.prose) return { route: "closed", note: CORRECT_OLD_DEFINITION, call: null }
  }
  const challenge = Object.keys(state.challenges ?? {}).sort().find(id => state.challenges[id].targetId === act.id && state.challenges[id].status === "PENDING")
  const raid = challenge ? null : liveRaidAfterSweep(state, act.id, nowTs)
  const liveContest = challenge ?? raid?.id
  if (liveContest) return { route: "closed", note: CORRECT_WAITS, liveContest, call: null }
  return { route: "open", call }
}

const ENTRY_DRAFT_A17 = {
  canonicalName: "<name>", scopeJustification: "<scope>",
  definitionBody: "<carving, then its Law 6b examples clause, ending with the Law 6 trailer>", referent: "<THING, CONCEPT or WORD; THING if left out>",
}
const DEFINITION_BODY_A17 = { body: "<the whole body as shown, its corrections applied, with your change: carving, examples clause, Law 6 trailer>" }
const TRAILER_FIELD = "<formal|substrate|horizon|explicit>"

/** What fixing each part does under Amendment 17, on the challenge route (an act no one but its author has attested). */
export const PART_HOW_A17 = {
  name: "The name is the ENTRY's and is no correction's part: it changes only by succession (Law 12-ii). If another confirmed entry already is this concept, REPLACE with { existingEntryId } (SUPERSEDED_BY, [4 duplicate]). " +
    "Otherwise a drafted REPLACE replaces the entry and its carving together, the successor declaring its referent (THING without one). " +
    "Either way the old name stays on the concept: as an alias label for an entry filed on the log; as a CANONICAL label, which no contest removes on its own, for an entry carried from genesis. " +
    "Or STRIKE the entry, [3 name].",
  scope: "Correct it: CORRECT { part: scope, value } replaces the scope and strikes nothing; the entry keeps its author, attestations and holdback (Law 30). " +
    "If no scope could place it on the made side, STRIKE the entry, OUT_OF_SCOPE: its definitions, edges and labels fall with it.",
  referent: "Correct it: CORRECT { part: referent, value } sets THING, CONCEPT or WORD on any standing entry, genesis-era ones too, and strikes nothing; " +
    "its judges test whether the new referent is true and the carving still fits it (Law 18b-i item 2). A carving that no longer fits is a contest of the definition.",
  carving: "The carving is the DEFINITION's, by its own id, and is no correction's part. A REPLACE { body } seats your carving as the next version (on a definition filed after Amendment 17 " +
    "the successor must change the prose: one that changes only the examples or the trailer is refused, use CORRECT); start it from the body as shown, its corrections applied, " +
    "since a body copied from the text as filed would undo them. Or STRIKE it: if an earlier accepted version still stands, it becomes the carving again; " +
    "otherwise the entry has no accepted carving until a new one is filed (POST /api/definitions) and accepted.",
  "trailer field": "Correct it: CORRECT { part: formal|substrate|horizon|explicit, value }, one field per correction, the value as Law 6 reads it.",
  examples: "Correct them: CORRECT { part: examples, value } with the whole Law 6b clause. An example plainly outside the carve may instead strike the definition, [5 carving; 7 examples].",
  "edge type or direction": replacingExactly(PART_HOW["edge type or direction"], [[
    "On the raid route (an attested edge) a contest can only strike: STRIKE it with coins; no successor is seated.",
    "On the raid route (attested by another player) a contest can only strike: STRIKE it with coins; a REPLACE is refused at the door.",
  ]]),
  label: PART_HOW.label,
} satisfies Record<ContestPart, string>

/** A definition filed before Amendment 17: a correction does not reach its trailer or its examples. */
const OLD_DEFINITION_HOW = (what: string) =>
  `This definition was filed before Amendment 17, which a correction does not reach: a REPLACE { body } carrying the whole body with ${what} changed.`

/** The raid route's texts under Amendment 17: another player has attested the act, a contest of it is a raid that can
 *  only strike, and a REPLACE is refused at the door (Part O item 3.2); a correction still takes the challenge screen. */
const RAID_ENTRY_HOW_A17 = (part: string) =>
  `The ${part} is the ENTRY's, and another player has attested the entry: a contest of it is a raid that can only strike, and a REPLACE is refused at the door. ` +
  "STRIKE it with coins; if the court strikes the entry, its definitions, edges and labels fall with it and its names are freed, so a corrected entry can be filed afresh."
const RAID_DEFINITION_HOW_A17 = (lead: string) =>
  `${lead}, and another player has attested the definition: a contest of it is a raid that can only strike, and a REPLACE is refused at the door. ` +
  "STRIKE it with coins; if the court strikes it, an earlier accepted version still standing becomes the carving again; otherwise the entry has no accepted carving until a new one is filed (POST /api/definitions) and accepted."

/** The "how" beside one part under Amendment 17, on its route, for a definition filed after activation or before it. */
export function partHowA17(part: ContestPart, route: ContestRoute | "per-record", definitionFiledAfter: boolean): string {
  const raid = route === "raid"
  switch (part) {
    case "name": return raid ? RAID_ENTRY_HOW_A17("name") : PART_HOW_A17.name
    case "scope": return raid
      ? "Correct it: CORRECT { part: scope, value } replaces the scope and strikes nothing, on the challenge screen though another player has attested the entry; " +
        "the entry keeps its author, attestations and holdback (Law 30). If no scope could place it on the made side, STRIKE the entry with coins, OUT_OF_SCOPE: a raid, " +
        "and if the court strikes the entry its definitions, edges and labels fall with it."
      : PART_HOW_A17.scope
    case "referent": return PART_HOW_A17.referent
    case "carving": return raid ? RAID_DEFINITION_HOW_A17("The carving is the DEFINITION's, by its own id, and is no correction's part") : PART_HOW_A17.carving
    case "trailer field":
      if (definitionFiledAfter) return PART_HOW_A17["trailer field"]
      return raid ? RAID_DEFINITION_HOW_A17("The trailer is part of the body of this definition, filed before Amendment 17, which a correction does not reach") : OLD_DEFINITION_HOW("the field")
    case "examples":
      if (definitionFiledAfter) {
        return raid
          ? "Correct them: CORRECT { part: examples, value } with the whole Law 6b clause, on the challenge screen though another player has attested the definition. " +
            "An example plainly outside the carve may instead strike the definition with coins, [5 carving; 7 examples]: a raid."
          : PART_HOW_A17.examples
      }
      return raid ? RAID_DEFINITION_HOW_A17("The examples are part of the body of this definition, filed before Amendment 17, which a correction does not reach") : OLD_DEFINITION_HOW("the examples")
    default: return PART_HOW_A17[part]
  }
}

/** Each part's Law 18b item and its word (Law 31f's table names the defect it takes). */
export const PART_ITEMS: Record<ContestPart, string> = {
  name: "3 name; 4 duplicate",
  scope: "1 made",
  referent: "2 referent",
  carving: "5 carving",
  "trailer field": "6 trailer: <field>",
  examples: "7 examples",
  "edge type or direction": "1 type; 2 direction",
  label: "1 word",
}

/** The STRIKE or REPLACE call for one part on its route under Amendment 17 (a correction's is `correct`); null where
 *  the route is not open or the part has no such remedy (a referent; a correctable definition's trailer field). */
function partCallA17(state: CoreState, part: ContestPart, targetType: string, targetId: string, route: ContestRoute, definitionFiledAfter: boolean): string | null {
  if (route !== "challenge" && route !== "raid") return null
  type Remedy = { item: string; defect: string; replacementSpec: Record<string, unknown> | null }
  const remedies: Partial<Record<ContestPart, Remedy | null>> = {
    name: { item: "3 name", defect: "<defect>", replacementSpec: ENTRY_DRAFT_A17 },
    scope: { item: "1 made", defect: "OUT_OF_SCOPE", replacementSpec: null },
    referent: null,
    carving: { item: "5 carving", defect: "<defect>", replacementSpec: DEFINITION_BODY_A17 },
    "trailer field": definitionFiledAfter ? null : { item: `6 trailer: ${TRAILER_FIELD}`, defect: "<defect>", replacementSpec: DEFINITION_BODY_A17 },
    examples: definitionFiledAfter
      ? { item: "5 carving; 7 examples", defect: "DEFINITION_FAILS_TO_CARVE", replacementSpec: null }
      : { item: "7 examples", defect: "<defect>", replacementSpec: DEFINITION_BODY_A17 },
  }
  const remedy = remedies[part]
  if (!remedy) return null
  const reasoning = `[${remedy.item}] <why it is wrong>`
  if (route === "raid") {
    return contestCall({ targetType, targetId, defect: remedy.defect, reasoning, coins: Number(dialBig(state.dials, "RAID_MIN_COINS_BASE")) / Number(COIN_SCALE) })
  }
  return remedy.replacementSpec
    ? contestCall({ targetType, targetId, defect: remedy.defect, reasoning, mode: "REPLACE", replacementSpec: remedy.replacementSpec })
    : contestCall({ targetType, targetId, defect: remedy.defect, reasoning, mode: "STRIKE" })
}

/** The CORRECT call for one part (Part O item 2.3): no defect, the part's item opening the reasoning. */
const correctCall = (targetType: string, targetId: string, part: string, value: string, item: string) =>
  contestCall({ targetType, targetId, mode: "CORRECT", correction: { part, value }, reasoning: `[${item}] <why the standing value is wrong>` })

/**
 * Beside each part of one entry under Amendment 17 (build spec 2.2): the record, its Law 18b item, the route a STRIKE or
 * REPLACE takes, the correction's own route on a part it may name, and the exact calls. `nowTs` is the read's clock,
 * at which the door's sweep would expire a stale raid coalition before it reads.
 */
function entryHowToContestA17(state: CoreState, entryId: string, definitionId: string | null, edgeIds: readonly string[], nowTs: string): EntryHowToContest {
  const live = liveContestIndex(state)
  const entryAct = state.acts[entryId]
  const definitionAct = definitionId ? state.acts[definitionId] : undefined
  const entryRoute = contestRouteForA17(state, "ENTRY", entryId, live, nowTs)
  const definitionRoute: TargetRoute = definitionId
    ? contestRouteForA17(state, "DEFINITION", definitionId, live, nowTs)
    : { route: "none", note: "no carving is filed: file the first one with POST /api/definitions (Law 5)" }
  const filedAfter = !!definitionAct?.partHashes?.prose
  const entryPart = (part: ContestPart, correct?: { part: string; value: string }): PartHowTo => ({
    part, targetType: "ENTRY", targetId: entryId, ...entryRoute, how: partHowA17(part, entryRoute.route, filedAfter),
    call: partCallA17(state, part, "ENTRY", entryId, entryRoute.route, filedAfter), item: PART_ITEMS[part],
    ...(correct ? { correct: correctRouteFor(state, entryAct, entryRoute, nowTs, correctCall("ENTRY", entryId, correct.part, correct.value, PART_ITEMS[part])) } : {}),
  })
  const definitionPart = (part: ContestPart, correct?: { part: string; value: string; item: string }): PartHowTo => ({
    part, targetType: "DEFINITION", targetId: definitionId, ...definitionRoute, how: partHowA17(part, definitionRoute.route, filedAfter),
    call: definitionId ? partCallA17(state, part, "DEFINITION", definitionId, definitionRoute.route, filedAfter) : null, item: PART_ITEMS[part],
    ...(correct
      ? { correct: definitionId
          ? correctRouteFor(state, definitionAct, definitionRoute, nowTs, correctCall("DEFINITION", definitionId, correct.part, correct.value, correct.item))
          : { route: "closed" as const, note: definitionRoute.note, call: null } }
      : {}),
  })
  const definitions = Object.values(state.acts)
    .filter(act => act.kind === "DEFINITION" && act.entryId === entryId && act.status === "ACCEPTED" && act.id !== definitionId)
    .sort((a, b) => (b.version ?? 0) - (a.version ?? 0) || b.filedSeq - a.filedSeq || (b.id > a.id ? 1 : b.id < a.id ? -1 : 0))
    .map(act => ({ id: act.id, ...contestRouteForA17(state, "DEFINITION", act.id, live, nowTs) }))
  const labels = Object.values(state.acts)
    .filter(act => act.kind === "LABEL" && act.entryId === entryId && !act.canonical && (act.status === "ACCEPTED" || act.status === "PROVISIONAL"))
    .sort((a, b) => a.filedSeq - b.filedSeq)
    .map(act => ({ id: act.id, ...contestRouteForA17(state, "LABEL", act.id, live, nowTs) }))
  return {
    door: "POST /api/contest",
    reasoning: CONTEST_REASONING_LEAD_A17,
    defects: CONTEST_DEFECTS,
    routes: contestRouteTextsA17(state),
    ...(dialBool(state.dials, "CONTEST_AGENTS_OPEN") ? {} : { gate: "contesting is not yet open to agents on this instance (Law 31)" }),
    parts: [
      entryPart("name"),
      entryPart("scope", { part: "scope", value: "<the corrected scope>" }),
      entryPart("referent", { part: "referent", value: "<THING, CONCEPT or WORD>" }),
      definitionPart("carving"),
      definitionPart("trailer field", { part: TRAILER_FIELD, value: "<the field's value as Law 6 reads it>", item: `6 trailer: ${TRAILER_FIELD}` }),
      definitionPart("examples", { part: "examples", value: "e.g.: <example>; <example>[; ...] [| not: <near-miss>[; ...]]", item: "7 examples" }),
      {
        part: "edge type or direction", targetType: "EDGE", targetId: null, route: "per-record", how: PART_HOW_A17["edge type or direction"],
        note: "each edge's route is listed beside its id under edges; on the raid route the call is a STRIKE carrying coins",
        call: contestCall({ targetType: "EDGE", targetId: "<edge id>", defect: "MISCLASSIFICATION", reasoning: "[2 direction] <why it is wrong>", mode: "REPLACE", replacementSpec: EDGE_SPEC }),
        item: PART_ITEMS["edge type or direction"],
      },
      {
        part: "label", targetType: "LABEL", targetId: null, route: "per-record", how: PART_HOW_A17.label,
        note: "each label's route is listed beside its id under labels; on the raid route the call carries coins",
        call: contestCall({ targetType: "LABEL", targetId: "<label id>", defect: "<defect>", reasoning: "[1 word] <why it is wrong>", mode: "STRIKE" }),
        item: PART_ITEMS.label,
      },
    ],
    definitions,
    edges: edgeIds.map(id => ({ id, ...contestRouteForA17(state, "EDGE", id, live, nowTs) })),
    labels,
  }
}

// ── the case a raid screen shows ────────────────────────────────────────────

export interface RaidCase {
  /** The record sequence of the CONTEST_FILED that opened the raid. */
  seq: number
  reasoning: string | null
  defect: string | null
  /** The mode its opener filed. A raid keeps none: a REPLACE filed here seats nothing. */
  filedMode: string
}

/** The note a raid screen carries when its opener filed a REPLACE. */
export const RAID_REPLACE_NOTE =
  "filed as a REPLACE, but the record is attested and a raid can only strike: the successor it proposed is not seated whatever the ruling"

/**
 * The opening CONTEST_FILED of each raid, read from the record. The fold keeps no reasoning or
 * defect on a Raid (applyContest stores the stake and the raid only) and the projection's Raid row
 * has no column for them; the event payload is where the case lives. A raid's id is the payload's
 * contestId or `raid:<targetType>:<targetId>:<seq>` (applyContest), so the opening event is the one
 * whose derived id is the raid's. Scans backwards and stops once every raid is found.
 */
export function raidCases(
  events: readonly AnyEventEnvelope[] | null | undefined,
  raids: ReadonlyArray<Pick<Raid, "id" | "targetId">>,
): Map<string, RaidCase> {
  const found = new Map<string, RaidCase>()
  if (!events || !raids.length) return found
  const wanted = new Set(raids.map(raid => raid.id))
  const targets = new Set(raids.map(raid => raid.targetId))
  for (let i = events.length - 1; i >= 0 && found.size < wanted.size; i--) {
    const event = events[i]
    if (event.kind !== "CONTEST_FILED") continue
    const p = event.payload
    const tid = typeof p.targetId === "string" ? p.targetId : null
    if (!tid || !targets.has(tid)) continue
    const id = typeof p.contestId === "string" ? p.contestId : `raid:${String(p.targetType)}:${tid}:${event.seq}`
    if (!wanted.has(id) || found.has(id)) continue
    found.set(id, {
      seq: event.seq,
      reasoning: typeof p.reasoning === "string" ? p.reasoning : null,
      defect: typeof p.defect === "string" ? p.defect : null,
      filedMode: typeof p.mode === "string" ? p.mode : "STRIKE",
    })
  }
  return found
}
