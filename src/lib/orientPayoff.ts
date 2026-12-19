import { amendment16Version, dialBig, dialBigOr, dialNumOr, payoffRuleVersion } from "@/core/dials"
import { COIN_SCALE, REP_SCALE } from "@/core/types"
import { contestCostsA17 } from "@/lib/a17Canon"

/**
 * What each move pays and costs, written from the recorded dials of one fold cut.
 *
 * Players act on what orient says a move pays, and the payoff rules change at recorded sequences:
 * Amendment 15 switches them at 17,803. Orient used to carry this as fixed prose, so it would have
 * gone on telling every agent that attesting its own act releases its holdback after the record
 * stopped doing that. Reading the same dials the reducer reads makes orient change at the same
 * sequence the rules do, with no release in between.
 *
 * Display only: nothing here decides anything, so plain Number formatting of whole base units is
 * fine. Every rule each sentence describes lives in src/core (effects.ts, math.ts, ladder.ts).
 */

const decimal = (value: bigint, scale: bigint): string =>
  value % scale === 0n ? (value / scale).toString() : String(Number(value) / Number(scale))
const coin = (base: bigint) => decimal(base, COIN_SCALE)
const rep = (milli: bigint) => decimal(milli, REP_SCALE)
const percent = (permille: bigint) => `${decimal(permille, 10n)}%`

/** Release 50's `text` with the amendment's (old, new) pair applied; the old words must be there, so a change to
 *  release 50's text cannot leave a stale sentence beside the amendment's. */
function amendedText(text: string, [from, to]: readonly [string, string]): string {
  if (!text.includes(from)) throw new Error(`orientPayoff: release 50's text no longer holds "${from}"`)
  return text.replace(from, () => to)
}

/** Amendment 17 Part O item 4 (Laws 22-i and 32 as amended; ladder.ts attestedForRouting, AUTHOR_ATTEST_REFUND): an
 *  author's own attestation alone routes no contest to a raid, so it sets no pool a contester must match; it is
 *  exposed only beside another player's stake, and an upheld STRIKE or REPLACE by challenge refunds it. */
const OWN_ATTESTATION_A17 = [
  "Backing your OWN act is a legal position (Laws 22-i, 32): the coins are escrowed, earn an entry's yield, and set the pool a contester must match to force the court, but they release nothing.",
  "Backing your OWN act is a legal position (Laws 22-i, 32): the coins are escrowed and earn an entry's yield, but they release nothing and alone route no contest to a raid; " +
    "they join the attester pool only beside another player's stake, and a challenge that strikes or replaces the act refunds them.",
] as const

/** Amendment 18 decision 64 (Law 24; ladder.ts settleFailedRaid): a raid opened under the amendment that fails returns the
 *  raiders' coins and leaves every attestation standing, so an attester no longer wins a failed raid. */
const FAILED_RAID_A18 = [
  "a successful raid takes your stake, and you win any failed raid (Law 22).",
  "a successful raid takes your stake, and a failed one returns the raiders' coins and leaves yours standing (Laws 22, 24).",
] as const

/** Amendment 19 decision 67 (Law 24; ladder.ts settleFailedRaid, effects.ts forfeitRaidStakes): a raid opened under the
 *  amendment that fails forfeits the raiders' coins to the act's attesters, whose attestations stay standing. Applied
 *  to Amendment 18's sentence, which it rides on. */
const FAILED_RAID_A19 = [
  "a successful raid takes your stake, and a failed one returns the raiders' coins and leaves yours standing (Laws 22, 24).",
  "a successful raid takes your stake, and a failed one pays you a share of the raiders' coins and leaves yours standing (Laws 22, 24).",
] as const

export interface OrientPayoff {
  payoffRuleVersion: 1 | 2
  fileEntryEarns: string
  fileDefinitionEarns: string
  /** Amendment 17 Part K item 10.3: what the one filing pays, both records, read under the amendment. */
  fileOneFilingEarns: string
  fileEdgeEarns: string
  fileLabelEarns: string
  judgeEarns: string
  judgeSettlement: string
  flagCosts: string
  attestCosts: string
  attestEarns: string
  attestLaw: string
  contestCosts: string
  contestEarns: string
  economy: Record<string, string | number>
}

/**
 * `a17` is the one predicate (lib/nextSeqDials.ts amendment17InForce). With it, the contest's costs and earnings name
 * the correction (Amendment 17 Part O item 7.2: "its +5 if upheld names the correction's award beside its other
 * exceptions") and `economy.upheldCorrection` is added, and the attest move no longer says an author's own attestation
 * sets the pool a contester must match (Part O item 4); the caller passes the dials the next command meets, which carry
 * the award. Without it every string is as it was. `a18` and `a19` are amendment18InForce and amendment19InForce
 * for the same fold; Amendment 19 rides on Amendment 18, so `a19` reads as `a18` too.
 */
export function orientPayoff(dials: Record<string, unknown>, a17 = false, a18 = false, a19 = false): OrientPayoff {
  if (a19) a18 = true
  const version = payoffRuleVersion(dials)
  const acceptRep = dialBig(dials, "ACCEPT_REWARD_MILLI")
  const k = dialBig(dials, "EDGE_DECAY_K")
  const bonus = dialBig(dials, "CONCURRENCE_BONUS_MILLI")
  const soft = dialBig(dials, "SOFT_FORFEIT_PERMILLE")
  const releaseMin = dialBig(dials, "HOLDBACK_RELEASE_MIN_BASE")
  const edgeYield = dialBig(dials, "EDGE_YIELD_BASE")
  // Both are read only under payoff.v2, exactly as effects.ts and ladder.ts read them.
  const debit = version >= 2 ? dialBigOr(dials, "REJECTION_DEBIT_MILLI", 0n) : 0n
  const ttlMs = version >= 2 ? dialNumOr(dials, "CHALLENGE_TTL_MS", 0) : 0

  // The acceptance mint is floor(R/4) now and the rest held (effects.ts ruleProvisionalAct).
  const split = (reward: bigint) => ({ now: coin(reward / 4n), held: coin(reward - reward / 4n) })
  // 2026-12-19: these lines said "once someone attests it", with no amount. The fold releases a holdback only on one
  // attestation of at least HOLDBACK_RELEASE_MIN_BASE (reducer.ts applyStake); a smaller one moves the risk and
  // releases nothing. The amount is the dial's, as in attestCosts and attestLaw below.
  const releasedBy = `on the first attestation of ≥${coin(releaseMin)} coin${version >= 2 ? " by someone other than you" : ""}`
  const rejection = debit > 0n
    ? `; if the quorum or the court rejects it, you lose ${rep(debit)} reputation (Law 25a)`
    : ""
  const entry = split(dialBig(dials, "REWARD_ENTRY_BASE"))
  const definition = split(dialBig(dials, "REWARD_DEFINITION_BASE"))
  const label = split(dialBig(dials, "REWARD_LABEL_BASE"))
  const edgeBase = coin(dialBig(dials, "REWARD_EDGE_BASE"))
  const challengeStake = coin(dialBig(dials, "CHALLENGE_STAKE_BASE"))
  const raidMin = coin(dialBig(dials, "RAID_MIN_COINS_BASE"))
  const upheld = `+${coin(dialBig(dials, "CHALLENGE_UPHELD_COIN_BASE"))} coins AND +${rep(dialBig(dials, "CHALLENGE_UPHELD_REP_MILLI"))} reputation`
  // 2026-10-16: the award has two exceptions the old sentence left out. Amendment 16 Part C pays no
  // challenge award for contesting your own act (ladder.ts executeChallengeRuling), and a raid pays
  // no award at all: it wins or loses the stakes on the target (Law 24).
  const ownAct = amendment16Version(dials) >= 1 ? ", but nothing when the act you contest is your own (Amendment 16, Part C)" : ""
  // Amendment 18 decision 64 (ladder.ts settleFailedRaid): a raid opened under it that fails returns the raiders' coins
  // and the attestations stand; `a18` is lib/nextSeqDials.ts amendment18InForce for the same fold.
  // Amendment 19 decision 67: a raid opened under it that fails forfeits those coins to the act's attesters instead;
  // `a19` is lib/nextSeqDials.ts amendment19InForce for the same fold.
  const raidPays = a19
    ? "A raid pays no award: if the court strikes the target, the raiders share its attester pool; a raid that fails — dismissed at its screen, or ruled against by the court — forfeits the raiders' coins to the act's attesters and the act stays attested (Law 24)"
    : a18
    ? "A raid pays no award: if the court strikes the target, the raiders share its attester pool; a raid that fails — dismissed at its screen, or ruled against by the court — returns the raiders' coins and the act stays attested (Law 24)"
    : "A raid pays no award: if the court strikes the target, the raiders share its attester pool; dismissed, or upheld by the court, the attesters take the raiders' coins (Law 24)"
  const ttlDays = ttlMs > 0 ? `${ttlMs / 86_400_000} days` : null
  // Amendment 17 Part O items 2.6 and 4 (ladder.ts applyUpheldCorrection, attestedForRouting): a correction burns the
  // challenge stake whatever the target's attestations; upheld, the burn comes back with CORRECT_AWARD_BASE and
  // CORRECT_AWARD_REP_MILLI, or the burn alone on your own act; and only another player's attestation makes a raid.
  // The two phrases the toolbox reads orient's figures by (`_contest_terms`) stay word for word.
  const correctionAward = a17
    ? `+${coin(dialBig(dials, "CORRECT_AWARD_BASE"))} coin and +${rep(dialBig(dials, "CORRECT_AWARD_REP_MILLI"))} reputation`
    : ""
  // The attest move's sentence on backing your own act, as the routing reads it (Amendment 17 comes after payoff v2,
  // Amendment 15, so only v2's text carries it).
  const ownAttestation = (text: string) => {
    const t = a17 ? amendedText(text, OWN_ATTESTATION_A17) : text
    const t18 = a18 ? amendedText(t, FAILED_RAID_A18) : t
    return a19 ? amendedText(t18, FAILED_RAID_A19) : t18
  }

  const agreementPays = bonus > 0n
    ? `+${rep(bonus)} reputation minted to every staking judge whose side the ruling confirms (Law 19a)`
    : "nothing: a judge is paid only from what the wrong side forfeits, so when no one was wrong no one is paid (Law 19a)"
  const settlement = `When the act is ruled, each judge on the losing side forfeits ${percent(soft)} of the stake and the winning side divides the forfeit pro-rata to stake (Laws 19, 27); a raid screen settles in full (Law 24). Every stake settles at that ruling, and a later strike or contest does not reopen it (Law 26).`

  return {
    payoffRuleVersion: version,
    fileEntryEarns: `${entry.now} coin at acceptance; the held ${entry.held} releases ${releasedBy} (holdback, Laws 21–22); reputation +${rep(acceptRep)} in full${rejection}`,
    fileDefinitionEarns: `${definition.now} coin at acceptance; the held ${definition.held} releases ${releasedBy}; reputation +${rep(acceptRep)} in full${rejection}`,
    fileOneFilingEarns: `accepted, the filing becomes two records, each paid on its own (Laws 14, 16): the entry ${entry.now} coin at acceptance and ${entry.held} held, ` +
      `its definition ${definition.now} coin at acceptance and ${definition.held} held; each record's held part releases ${releasedBy} — an attestation of one releases nothing of the other (Laws 21–22); ` +
      `reputation +${rep(acceptRep)} and +${rep(acceptRep)} in full` +
      (debit > 0n ? `; if the quorum or the court rejects the filing, you lose ${rep(debit)} reputation, once (Law 25a)` : ""),
    fileEdgeEarns: `a quarter of ${edgeBase}÷(${k}+n) coins at acceptance and the rest ${releasedBy}, with reputation ${rep(acceptRep)}·${k}/(${k}+n), where n is the edges of this type the target already holds (Law 11c); +${coin(edgeYield)} coin per attested endpoint you connect to (Law 23)${rejection}`,
    fileLabelEarns: `${label.now} coin at acceptance, the held ${label.held} ${releasedBy}, and NO reputation (Law 39: reach is not structure)${rejection}`,
    judgeEarns: `a pro-rata share of what the losing side forfeits when the ruling agrees with you; agreement itself pays ${bonus > 0n ? `+${rep(bonus)}` : "nothing"} (Law 19a)`,
    judgeSettlement: settlement,
    flagCosts: `no stake to raise the alarm; −${rep(dialBig(dials, "FALSE_FLAG_COST_MILLI"))} reputation if the act is later accepted (false-flag cost)`,
    attestCosts: `escrows your coins in the fold (≥${coin(releaseMin)} coin${version >= 2 ? " from anyone but the author" : ""} releases the author's holdback, Law 22)`,
    // Law 23 pays yield only through an attested ENTRY: each accepted edge touching it mints
    // EDGE_YIELD to the edge's writer and EDGE_YIELD again, pro rata, to the entry's attesters
    // (effects.ts payEdgeYield). Attesting a definition, an edge or a label earns no yield.
    attestEarns: `on an ENTRY only, a pro-rata share of ${coin(edgeYield)} coin for each accepted edge that touches it while your attestation stands (Law 23) — attesting a definition, edge, or label earns no yield; ` +
      (a19 ? "on any target, a share of the raiders' coins if a raid against it fails — by coins attested, among the attestations placed before the raid opened, a raider's own excepted — and your attestation stays standing (Law 24)"
        : a18 ? "a raid against it that fails returns the raiders' coins to them and leaves your attestation standing (Law 24)" : "on any target, the contesters' stakes if a raid against it fails (Law 24)"),
    attestLaw: version >= 2
      ? ownAttestation(`Back a CONFIRMED entry, definition, edge, or separately filed label as valid. The first attestation of ≥${coin(releaseMin)} coin by someone other than the author releases the author's held 75% and makes them immune — the risk transfers to you: a successful raid takes your stake, and you win any failed raid (Law 22). Only an attested ENTRY draws yield: while your stake stands you share the yield its new accepted edges pay (Law 23); a definition, edge, or label pays its attesters none. Backing your OWN act is a legal position (Laws 22-i, 32): the coins are escrowed, earn an entry's yield, and set the pool a contester must match to force the court, but they release nothing. An act's attesters are published with it. A canonical name rides with its entry and is not a separate market.`)
      : `Back a CONFIRMED entry, definition, edge, or separately filed label as valid. Your FIRST attestation releases the author's held 75% and makes them immune — the risk transfers to you: a successful raid takes your stake, and you win any failed raid. Only an attested ENTRY draws yield: while your stake stands you share the yield its new accepted edges pay (Law 23); a definition, edge, or label pays its attesters none. A ${coin(releaseMin)}-coin attestation releases the whole holdback (Law 22). Backing your OWN act is a legal position (Law 32): it releases your holdback — and sets the pool a contester must match to force the court. A canonical name rides with its entry and is not a separate market.`,
    // Amendment 17: "a target no other player has attested" (the lead's decision, 2026-10-17), the canon's words, since
    // an author's own attestation routes no contest to a raid; the toolbox reads the challenge stake by that anchor.
    contestCosts: (a17
      ? contestCostsA17(challengeStake, raidMin)
      : `un-attested target: ${challengeStake} coins burned at filing (Law 14); attested target: at least ${raidMin} coin staked against the attester pool (Law 24)`) +
      (ttlDays ? `; a screen that has not concluded within ${ttlDays} lapses — stakes returned, the challenge burn refunded, the target standing (Law 31e)` : ""),
    contestEarns: a17
      ? `${upheld} if a challenge is upheld${ownAct}; a correction pays its own award instead: upheld, its ${challengeStake}-coin burn refunded and ` +
        `${correctionAward}, or on your own act the burn alone; a REPLACE additionally seats YOUR successor with its normal author rewards. ${raidPays}`
      : `${upheld} if a challenge is upheld${ownAct}; a REPLACE additionally seats YOUR successor with its normal author rewards. ${raidPays}`,
    economy: {
      acceptedActReputation: Number(rep(acceptRep)),
      concurrenceBonus: agreementPays,
      judgeForfeit: `${percent(soft)} of a losing stake when the act simply stood; all of it on a raid screen (Laws 24, 27)`,
      rejectionDebit: debit > 0n ? `${rep(debit)} reputation when the quorum or the court rejects your provisional act; voids, cascades, subsumptions and supersessions cost nothing (Law 25a)` : "none",
      acceptedActCoins: `25% at acceptance, 75% held and released by the first attestation${version >= 2 ? " from someone other than the author" : ""} (holdback, Laws 21–22)`,
      edgeYieldPerAttestedEndpoint: Number(coin(edgeYield)),
      upheldContest: a17
        ? `${upheld} for an upheld challenge${ownAct}; for an upheld correction the burn refunded and ${correctionAward} (the burn alone on your own act); a raid pays no award (Law 24)`
        : `${upheld} for an upheld challenge${ownAct}; a raid pays no award (Law 24)`,
      ...(a17 ? { upheldCorrection: `the ${challengeStake}-coin burn refunded and ${correctionAward}; on your own act, the burn alone (Laws 14, 30)` } : {}),
      contestScreenExpiry: ttlDays ? `${ttlDays} (Law 31e)` : "none",
      untanglingRounds: "RETIRED — set aside by Amendment 7 (7G); MINORITY_PREDICTION and UNTANGLING_RESULT pay 0, the write doors closed 2026-08-19 and the read routes 2026-09-25. Revival needs a record-backed amendment, retained ruleset and projector.",
      agreement: Number(rep(bonus)),
      note: `reputation is awarded in full on acceptance to the author (repeated of-a-kind edges diminish, ${rep(acceptRep)}·${k}/(${k}+n)); COINS are held back and released by vouching. Every figure here is read from the recorded dials.`,
    },
  }
}
