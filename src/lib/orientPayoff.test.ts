import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import { GENESIS_DIALS } from "@/core/dials"
import { orientPayoff } from "./orientPayoff"

/** A text of the Amendment 17 canon (src/lib/a17-canon.json), read from the file, never retyped. */
const canonText = (path: string): string => (path.split(".").reduce<unknown>(
  (node, key) => (node as Record<string, unknown>)[key], JSON.parse(readFileSync(join(process.cwd(), "src/lib/a17-canon.json"), "utf8"))) as { text: string }).text

// Production's payoff dials before Amendment 15 activates (genesis values; the doors lit since
// change no payoff), and the five dials AMENDMENT_RATIFIED amendment-15 (seq 16,803) sets at 17,803.
const beforeA15: Record<string, unknown> = { ...GENESIS_DIALS, CONTEST_AGENTS_OPEN: true, SCREEN_HUMAN_STAKE_MIN_MILLI: 0, HUMAN_RESET_LIMIT: 1 }
const afterA15: Record<string, unknown> = {
  ...beforeA15,
  PAYOFF_RULE_VERSION: 2, CONCURRENCE_BONUS_MILLI: 0, SOFT_FORFEIT_PERMILLE: 500,
  REJECTION_DEBIT_MILLI: 1000, CHALLENGE_TTL_MS: 604_800_000,
}

describe("orient's payoff text follows the recorded dials", () => {
  it("describes the rules in force before Amendment 15", () => {
    const p = orientPayoff(beforeA15)
    expect(p.payoffRuleVersion).toBe(1)
    expect(p.fileEntryEarns).toBe("0.5 coin at acceptance; the held 1.5 releases on the first attestation of ≥1 coin (holdback, Laws 21–22); reputation +2 in full")
    expect(p.fileDefinitionEarns).toContain("1 coin at acceptance; the held 3 releases")
    expect(p.fileLabelEarns).toContain("0.25 coin at acceptance, the held 0.75")
    expect(p.fileEdgeEarns).toContain("a quarter of 3÷(3+n) coins")
    expect(p.attestLaw).toContain("it releases your holdback")
    expect(p.economy.concurrenceBonus).toContain("+1 reputation minted")
    expect(p.economy.agreement).toBe(1)
    expect(p.judgeSettlement).toContain("forfeits 25% of the stake")
    expect(p.judgeSettlement).toContain("a later strike or contest does not reopen it (Law 26)")
    expect(p.economy.rejectionDebit).toBe("none")
    expect(p.contestCosts).toBe("un-attested target: 2 coins burned at filing (Law 14); attested target: at least 1 coin staked against the attester pool (Law 24)")
    expect(p.contestEarns).toContain("+5 coins AND +5 reputation")
  })

  it("switches with Amendment 15's dials, with no release in between", () => {
    const p = orientPayoff(afterA15)
    expect(p.payoffRuleVersion).toBe(2)
    expect(p.attestLaw).not.toContain("releases your holdback")
    expect(p.attestLaw).toContain("they release nothing")
    expect(p.attestCosts).toContain("from anyone but the author")
    expect(p.fileEntryEarns).toContain("on the first attestation of ≥1 coin by someone other than you")
    for (const earns of [p.fileEntryEarns, p.fileDefinitionEarns, p.fileEdgeEarns, p.fileLabelEarns]) {
      expect(earns).toContain("you lose 1 reputation (Law 25a)")
    }
    expect(p.economy.concurrenceBonus).toContain("nothing: a judge is paid only from what the wrong side forfeits")
    expect(p.economy.agreement).toBe(0)
    expect(p.judgeEarns).toContain("agreement itself pays nothing")
    expect(p.judgeSettlement).toContain("forfeits 50% of the stake")
    expect(p.contestCosts).toContain("within 7 days lapses")
    expect(p.economy.contestScreenExpiry).toBe("7 days (Law 31e)")
  })

  // 2026-12-19 (an outside audit's wording finding): the "earns" lines said the held part releases once someone attests
  // the act, with no amount. The fold releases it only on ONE attestation of at least HOLDBACK_RELEASE_MIN_BASE
  // (reducer.ts applyStake), as the attest move's own lines already said; a smaller attestation releases nothing.
  it("names the attestation that releases a holdback, in every line that promises the release", () => {
    for (const [dials, who] of [[beforeA15, ""], [afterA15, " by someone other than you"]] as const) {
      const p = orientPayoff(dials)
      const release = `on the first attestation of ≥1 coin${who}`
      for (const earns of [p.fileEntryEarns, p.fileDefinitionEarns, p.fileOneFilingEarns, p.fileEdgeEarns, p.fileLabelEarns]) {
        expect(earns).toContain(release)
        expect(earns).not.toContain("attests it")
      }
    }
    // the amount is the recorded dial's, never a constant of this file
    const raised = orientPayoff({ ...afterA15, HOLDBACK_RELEASE_MIN_BASE: 250_000_000 })
    expect(raised.fileEdgeEarns).toContain("and the rest on the first attestation of ≥2.5 coin by someone other than you")
    expect(raised.attestCosts).toContain("≥2.5 coin from anyone but the author")
  })

  it("promises attester yield only on an entry (Law 23)", () => {
    for (const p of [orientPayoff(beforeA15), orientPayoff(afterA15)]) {
      expect(p.attestEarns).toMatch(/^on an ENTRY only, a pro-rata share of 0\.05 coin/)
      expect(p.attestEarns).toContain("attesting a definition, edge, or label earns no yield")
      expect(p.attestLaw).toContain("Only an attested ENTRY draws yield")
      expect(p.attestLaw).not.toContain("you earn the entry's edge-yield")
    }
  })

  // 2026-10-16: "+5 coins AND +5 reputation if upheld" had no exceptions. Since Amendment 16 an
  // upheld challenge of your own act pays no award (ladder.ts executeChallengeRuling), and a raid
  // never pays one: it wins or loses the stakes on the target (Law 24).
  it("names the contest award's exceptions, each from the dial that makes it", () => {
    const beforeA16 = orientPayoff(afterA15)
    expect(beforeA16.contestEarns).toContain("+5 coins AND +5 reputation if a challenge is upheld; a REPLACE additionally seats YOUR successor")
    expect(beforeA16.contestEarns).not.toContain("your own")
    const p = orientPayoff({ ...afterA15, AMENDMENT_16_VERSION: 1 })
    expect(p.contestEarns).toContain("+5 coins AND +5 reputation if a challenge is upheld, but nothing when the act you contest is your own (Amendment 16, Part C)")
    for (const earns of [beforeA16.contestEarns, p.contestEarns]) {
      expect(earns).toContain("A raid pays no award: if the court strikes the target, the raiders share its attester pool; dismissed, or upheld by the court, the attesters take the raiders' coins (Law 24)")
    }
    expect(p.economy.upheldContest).toBe("+5 coins AND +5 reputation for an upheld challenge, but nothing when the act you contest is your own (Amendment 16, Part C); a raid pays no award (Law 24)")
  })

  // Amendment 17 Part O item 7.2 (build spec 2.1): "its +5 if upheld names the correction's award beside its other
  // exceptions", the figures from the dials; only another player's attestation makes a raid.
  describe("with Amendment 17 in force", () => {
    const afterA17 = { ...afterA15, AMENDMENT_16_VERSION: 1, AMENDMENT_17_VERSION: 1, CORRECT_AWARD_BASE: 100_000_000, CORRECT_AWARD_REP_MILLI: 1000 }

    it("names the correction's cost and award, and what attested means", () => {
      const p = orientPayoff(afterA17, true)
      // "a target no other player has attested" (the lead's decision, 2026-10-17), the canon's words, never retyped here
      expect(p.contestCosts).toBe(
        `${canonText("leadDecisions.contestCostsA17").replace("{challengeStake}", "2").replace("{raidMin}", "1")}; ` +
        "a screen that has not concluded within 7 days lapses — stakes returned, the challenge burn refunded, the target standing (Law 31e)",
      )
      expect(p.contestCosts).not.toContain("un-attested")
      expect(p.contestEarns).toBe(
        "+5 coins AND +5 reputation if a challenge is upheld, but nothing when the act you contest is your own (Amendment 16, Part C); a correction pays its own award instead: " +
        "upheld, its 2-coin burn refunded and +1 coin and +1 reputation, or on your own act the burn alone; a REPLACE additionally seats YOUR successor with its normal author rewards. " +
        "A raid pays no award: if the court strikes the target, the raiders share its attester pool; dismissed, or upheld by the court, the attesters take the raiders' coins (Law 24)",
      )
      expect(p.economy.upheldContest).toBe(
        "+5 coins AND +5 reputation for an upheld challenge, but nothing when the act you contest is your own (Amendment 16, Part C); " +
        "for an upheld correction the burn refunded and +1 coin and +1 reputation (the burn alone on your own act); a raid pays no award (Law 24)",
      )
      expect(p.economy.upheldCorrection).toBe("the 2-coin burn refunded and +1 coin and +1 reputation; on your own act, the burn alone (Laws 14, 30)")
      expect(orientPayoff({ ...afterA17, CORRECT_AWARD_BASE: 250_000_000, CORRECT_AWARD_REP_MILLI: 1500 }, true).economy.upheldCorrection).toContain("+2.5 coin and +1.5 reputation")
    })

    // The toolbox reads orient's figures by these anchors (systema_tools.py _contest_terms); a reworded orient would
    // leave it printing "the challenge stake (orient's contest move)" where it printed the figure.
    it("keeps the three phrases the toolbox reads its figures by", () => {
      const p = orientPayoff(afterA17, true)
      expect(p.contestCosts.startsWith(canonText("leadDecisions.contestCostsAnchor"))).toBe(true)
      expect(p.contestCosts.match(/^a target no other player has attested: ([0-9]+(?:\.[0-9]+)?) coins?/)?.[1]).toBe("2")
      expect(p.contestCosts.match(/\battested target: at least ([0-9]+(?:\.[0-9]+)?) coins?/)?.[1]).toBe("1")
      expect(p.contestCosts.match(/within ([0-9]+(?:\.[0-9]+)?) days? lapses/)?.[1]).toBe("7")
      expect(p.contestEarns.match(/\+([0-9]+(?:\.[0-9]+)?) coins? AND \+([0-9]+(?:\.[0-9]+)?) reputation/)?.slice(1)).toEqual(["5", "5"])
      expect(p.contestEarns).toMatch(/^\+5 coins AND \+5 reputation/)
    })

    // Laws 22-i and 32 as amended (Part O item 4; ladder.ts attestedForRouting): an author's own attestation alone routes
    // no contest to a raid, so it sets no pool a contester must match. Release 50's sentence said it did, beside a
    // contest move that says such an act is challenged.
    it("says an author's own attestation alone routes no contest to a raid", () => {
      const filed = "Backing your OWN act is a legal position (Laws 22-i, 32): the coins are escrowed, earn an entry's yield, and set the pool a contester must match to force the court, but they release nothing."
      const amended = "Backing your OWN act is a legal position (Laws 22-i, 32): the coins are escrowed and earn an entry's yield, but they release nothing and alone route no contest to a raid; " +
        "they join the attester pool only beside another player's stake, and a challenge that strikes or replaces the act refunds them."
      const on = orientPayoff(afterA17, true).attestLaw
      const off = orientPayoff(afterA17).attestLaw
      expect(on).toContain(amended)
      expect(on).not.toContain("set the pool a contester must match")
      expect(off).toContain(filed)
      // the one sentence, and nothing else in the move
      expect(on.replace(amended, "")).toBe(off.replace(filed, ""))
    })

    it("says nothing of it with the predicate off, whatever the dials", () => {
      const off = orientPayoff(afterA17)
      expect(off).toEqual(orientPayoff({ ...afterA15, AMENDMENT_16_VERSION: 1 }))
      expect(JSON.stringify(off)).not.toContain("correction")
      expect(off.economy).not.toHaveProperty("upheldCorrection")
    })
  })

  // Amendment 19 decision 67 (Law 24; ladder.ts settleFailedRaid, effects.ts forfeitRaidStakes): a raid opened under the
  // amendment that fails forfeits the raiders' coins to the act's attesters, whose attestations stay standing.
  describe("with Amendment 19 in force", () => {
    const afterA18 = {
      ...afterA15, AMENDMENT_16_VERSION: 1, AMENDMENT_17_VERSION: 1, CORRECT_AWARD_BASE: 100_000_000, CORRECT_AWARD_REP_MILLI: 1000,
      AMENDMENT_18_VERSION: 1, MARKET_ROUND_CAP: 3,
    }
    const afterA19 = { ...afterA18, AMENDMENT_19_VERSION: 1 }

    it("the contest and attest moves say a failed raid forfeits the raiders' coins to the act's attesters", () => {
      const p = orientPayoff(afterA19, true, true, true)
      expect(p.contestEarns).toContain(
        "A raid pays no award: if the court strikes the target, the raiders share its attester pool; a raid that fails — dismissed at its screen, or ruled against by the court — " +
        "forfeits the raiders' coins to the act's attesters and the act stays attested (Law 24)")
      expect(p.attestEarns).toContain(
        "on any target, a share of the raiders' coins if a raid against it fails — by coins attested, among the attestations placed before the raid opened, a raider's own excepted — " +
        "and your attestation stays standing (Law 24)")
      expect(p.attestLaw).toContain("a successful raid takes your stake, and a failed one pays you a share of the raiders' coins and leaves yours standing (Laws 22, 24).")
      const all = JSON.stringify(p)
      expect(all).not.toContain("returns the raiders' coins")
      expect(all).not.toContain("the attesters take the raiders' coins")
      expect(all).not.toContain("you win any failed raid")
    })

    it("changes those three sentences and nothing else", () => {
      const a18 = orientPayoff(afterA19, true, true)
      const a19 = orientPayoff(afterA19, true, true, true)
      const changed = (Object.keys(a19) as Array<keyof typeof a19>).filter(k => JSON.stringify(a19[k]) !== JSON.stringify(a18[k]))
      expect(changed.sort()).toEqual(["attestEarns", "attestLaw", "contestEarns"])
    })

    it("rides on Amendment 18: the predicate for 19 alone reads as both", () => {
      expect(orientPayoff(afterA19, true, false, true)).toEqual(orientPayoff(afterA19, true, true, true))
    })

    it("keeps the phrases the toolbox reads its figures by", () => {
      const p = orientPayoff(afterA19, true, true, true)
      expect(p.contestCosts.startsWith(canonText("leadDecisions.contestCostsAnchor"))).toBe(true)
      expect(p.contestCosts.match(/^a target no other player has attested: ([0-9]+(?:\.[0-9]+)?) coins?/)?.[1]).toBe("2")
      expect(p.contestCosts.match(/\battested target: at least ([0-9]+(?:\.[0-9]+)?) coins?/)?.[1]).toBe("1")
      expect(p.contestCosts.match(/within ([0-9]+(?:\.[0-9]+)?) days? lapses/)?.[1]).toBe("7")
      expect(p.contestEarns.match(/\+([0-9]+(?:\.[0-9]+)?) coins? AND \+([0-9]+(?:\.[0-9]+)?) reputation/)?.slice(1)).toEqual(["5", "5"])
      expect(p.contestEarns).toMatch(/^\+5 coins AND \+5 reputation/)
    })

    it("says nothing of it with the predicate off, whatever the dials: Amendment 18's words stand", () => {
      const off = orientPayoff(afterA19, true, true)
      expect(off).toEqual(orientPayoff(afterA18, true, true))
      expect(off.contestEarns).toContain("returns the raiders' coins and the act stays attested (Law 24)")
      expect(JSON.stringify(off)).not.toContain("forfeits the raiders' coins")
    })
  })

  it("keeps the payoff-version gate: the debit and expiry dials change nothing under v1", () => {
    const p = orientPayoff({ ...beforeA15, REJECTION_DEBIT_MILLI: 1000, CHALLENGE_TTL_MS: 604_800_000 })
    expect(p.fileEdgeEarns).not.toContain("Law 25a")
    expect(p.contestCosts).not.toContain("Law 31e")
  })
})

describe("the orient route", () => {
  const route = readFileSync(join(process.cwd(), "src/app/api/orient/route.ts"), "utf8")

  it("names no entries: no work list and no heaviest-targets list", () => {
    expect(route).not.toMatch(/\bfrontier\s*[,:=]/)
    expect(route).not.toMatch(/\bfoundations\s*[,:=]/)
    expect(route).not.toContain("where work is wanted")
    expect(route).not.toContain("prisma.entry.findMany")
    expect(route).not.toContain("prisma.edge.findMany")
  })

  it("says the same true thing about filing as every other surface", () => {
    // Law 39: an accepted name guards the door in every language at once.
    expect(route).not.toContain("in its language")
    expect(route).toContain("in every language at once")
    // Law 6: the asking surface states the shape the door enforces.
    expect(route).toContain("end with the display trailer (Law 6): ${TRAILER_SHAPE}")
    // Law 28 as the door applies it today: each filing spends one slot; the pair is two.
    expect(route).toContain("an entry with its first definition is two filings: two slots and two in-flight places today")
    expect(route).toContain("Its first definition, a second filing judged in its own market: ${payoff.fileDefinitionEarns}")
    // ...until Amendment 17's one filing, which is one slot and one place (Part K item 10.3; one-filing.test.ts)
    expect(route).toContain("entryFilingCost: !oneFiling && foldedFilingGate(folded, fp).active ? 2 : 1")
    expect(route).toContain("const a17 = amendment17InForce(folded)")
    expect(route).toContain("const oneFiling = a17")
    expect(route).toContain("slotCap: gate.slotCap, slotRefillSeconds: gate.slotRefillSeconds")
    // Provenance is the server's stamp, never a field a filer supplies.
    expect(route).toContain("Stamped by the server on every filing")
    expect(route).not.toContain("sourcesConsulted")
  })

  // 2026-10-16 (keeper, D2): the contest move names the parts and the raid's limit, and the judge
  // move says what each contest screen's buttons mean; the words are lib/contestHowTo.ts's.
  it("tells a contester where each part is contested and a judge what each screen button means", () => {
    // contestMoveLaw("") is CONTEST_MOVE_LAW; Amendment 17's successor clause is "" until it is in force
    expect(route).toContain("law: contestMoveLaw(specimens.contests)")
    expect(route).toContain("never strike (Laws 24, 31). ${SCREEN_BUTTONS_SUMMARY} ${payoff.judgeSettlement}")
    expect(route).not.toContain("re-pointing the target's edges to it. Labels use STRIKE")
  })

  it("reads every payoff sentence from the recorded dials", () => {
    expect(route).toContain("orientPayoff(folded.dials)")
    expect(route).not.toContain("+1 reputation minted")
    expect(route).not.toContain("it releases your holdback")
    expect(route).not.toContain("settle at the act's terminal fate")
    expect(route).not.toContain("votes settle at the act's terminal ruling")
  })
})
