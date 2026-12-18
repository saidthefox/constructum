import { describe, expect, it } from "vitest"
import { DAY, coinsConserved, inForce, world } from "./a17world"
import { rep, open, stalledMarket } from "./a18world"

describe("Decision 66 (Law 18a) — a sealed market has a round cap", () => {
  it("rounds with nobody committing end at the window; at MARKET_ROUND_CAP the market concludes without a verdict", () => {
    const w = world(); inForce(w, 18)
    const { a, b, c, author, target, key } = stalledMarket(w)
    const before = { a: rep(w, a), b: rep(w, b), c: rep(w, c), author: rep(w, author) }
    const r2 = w.tick(DAY)
    expect(r2.outcome!.notes.join()).toContain("every standing judge passed and no one committed in round 2 — the round ends on its standing positions")
    expect(w.sim.state.sealed![key]).toMatchObject({ phase: "COMMIT", round: 3, freshReveal: true })
    expect(w.sim.state.acts[target].status).toBe("PROVISIONAL")
    const r3 = w.tick(DAY)
    expect(r3.outcome!.notes.join()).toContain("the cap of 3 rounds is reached — no verdict (Law 18a; Amendment 18)")
    expect(r3.outcome!.notes.join()).toContain("concluded without a verdict after 3 rounds")
    expect(w.sim.state.acts[target]).toMatchObject({ status: "REJECTED", noVerdict: true, ruling: { status: "REJECTED", rule: "quorum.v1.sealed.no-verdict" } })
    expect(w.sim.state.sealed![key]).toBeUndefined()
    expect(w.sim.state.votes[key]).toBeUndefined()
    // every stake returned untouched; no Law 25a debit for the author
    for (const j of [a, b, c]) expect(open(w, j)).toBe(0n)
    expect([rep(w, a), rep(w, b), rep(w, c), rep(w, author)]).toEqual([before.a, before.b, before.c, before.author])
    expect(r3.outcome!.notes.join()).not.toContain("Law 25a")
    // the one filing's definition followed it, and the act is free to refile under the same name
    expect(w.sim.state.acts[`${target}-def`]).toMatchObject({ status: "REJECTED", noVerdict: true })
    const refiled = w.fileEntry(author, { name: "round-cap-probe" })
    expect(w.sim.state.acts[refiled].status).toBe("PROVISIONAL")
    expect(coinsConserved(w.sim.state)).toBe(true)
  })

  it("without the dial there is no cap: the market re-opens past three rounds", () => {
    const w = world(); inForce(w, 18, { AMENDMENT_18_VERSION: 1 })
    const { target, key } = stalledMarket(w)
    w.tick(DAY); w.tick(DAY); w.tick(DAY)
    expect(w.sim.state.acts[target].status).toBe("PROVISIONAL")
    expect(w.sim.state.sealed![key]).toMatchObject({ phase: "COMMIT", round: 5 })
  })
})
