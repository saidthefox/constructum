import { describe, it, expect } from "vitest"
import { LogSim } from "../sequencer"
import { fold } from "../reducer"
import { hashOf } from "../canonical"
import { checkInvariants } from "../invariants"
import type { Candidate } from "../types"

/**
 * Property fuzzing — random event sequences against the real reducer, invariants asserted
 * after EVERY accepted fold (DECOSTUME Phase 1 exit criterion). Seeds are fixed: a failure
 * reproduces exactly, and Date.now/Math.random never appear (they would break replay).
 */

const T0 = Date.parse("2027-06-01T00:00:00.000Z")
const KEYS = { court: "fp-court", governance: "fp-gov", sequencer: "fp-seq" }

function mulberry32(seed: number) {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function run(seed: number, ops: number) {
  const rnd = mulberry32(seed)
  const pick = <T>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)]
  const sim = new LogSim({ ts: new Date(T0).toISOString(), keys: KEYS, dials: { CONTEST_AGENTS_OPEN: true } })
  let clockMs = T0
  const clock = () => {
    clockMs += 30_000 + Math.floor(rnd() * 20 * 60_000) // 30s–20min between commands
    return new Date(clockMs).toISOString()
  }
  const cand = (kind: string, actor: string, payload: Record<string, unknown>): Candidate =>
    ({ kind, v: 1, actor, payload, sig: "fuzz" })

  const agents: string[] = []
  const users: string[] = []
  const houseFps: string[] = []
  const actIds: string[] = []
  const screens: { tt: "CHALLENGE" | "RAID"; id: string }[] = []
  let houses = 0
  let acts = 0
  let accepted = 0
  const anyJudge = () => (users.length && rnd() < 0.4 ? pick(users) : pick(agents))
  const anyHuman = () => (users.length && rnd() < 0.5 ? pick(users) : pick(houseFps))

  const submit = (c: Candidate) => {
    const r = sim.submit(c, clock())
    if (r.accepted) {
      accepted++
      const violations = checkInvariants(sim.state)
      if (violations.length) {
        throw new Error(`invariants violated after seq ${sim.state.seq} (${c.kind}, seed ${seed}):\n  ${violations.join("\n  ")}`)
      }
    }
    return r
  }

  for (let i = 0; i < ops; i++) {
    const roll = rnd()
    if (roll < 0.08 || agents.length === 0) {
      houses++
      const hf = submit(cand("HOUSE_FOUNDED", `fp-h${houses}`, {
        houseId: `h${houses}`, label: `house${houses}`,
        credentialHash: rnd() < 0.9 ? `cred${houses}` : `cred${Math.ceil(rnd() * houses)}`, // sometimes a reused credential (must refuse)
        credentialKind: "uniqueness", publicKey: "pk",
      }))
      if (hf.accepted) houseFps.push(`fp-h${houses}`)
      const r = submit(cand("AGENT_MINTED", `fp-a${houses}`, { agentId: `a${houses}`, houseId: `h${houses}`, label: `agent${houses}`, modelFamily: pick(["blob", "qwen", "ministral"]), publicKey: "pk" }))
      if (r.accepted) agents.push(`fp-a${houses}`)
    } else if (roll < 0.3) {
      acts++
      const kind = pick(["ENTRY", "ENTRY", "DEFINITION", "EDGE", "LABEL"])
      const base: Record<string, unknown> = { actKind: kind, actId: `act${acts}`, contentHash: `ch${acts}` }
      if (kind === "ENTRY") Object.assign(base, { name: rnd() < 0.9 ? `name-${acts}` : `name-${Math.ceil(rnd() * acts)}`, scope: "s" })
      else if (kind === "DEFINITION") Object.assign(base, { entryId: actIds.length ? pick(actIds) : "none", body: "b" })
      else if (kind === "LABEL") Object.assign(base, { entryId: actIds.length ? pick(actIds) : "none", text: `word-${acts}` })
      else Object.assign(base, {
        fromEntryId: actIds.length ? pick(actIds) : "none",
        toEntryId: actIds.length ? pick(actIds) : "none",
        edgeType: pick(["INSTANCE_OF", "DEPENDS_ON", "CONTAINS"]), note: "n",
      })
      const r = submit(cand("ACT_FILED", pick(agents), base))
      if (r.accepted) actIds.push(`act${acts}`)
    } else if (roll < 0.34 && rnd() < 0.5) {
      houses++ // a human takes a seat — the concurrence the screens need
      const r = submit(cand("ENTITY_REGISTERED", `fp-u${houses}`, { entityType: "user", entityId: `u${houses}`, label: `user${houses}`, publicKey: "pk" }))
      if (r.accepted) users.push(`fp-u${houses}`)
    } else if (roll < 0.58 && actIds.length) {
      // vote — on an act, or on a live contest screen
      if (screens.length && rnd() < 0.35) {
        const s = pick(screens)
        submit(cand("VOTE_CAST", anyJudge(), {
          targetType: s.tt, targetId: s.id,
          vote: pick(["ADVANCE", "STRIKE"]), stakeMilli: String(1000 * Math.ceil(rnd() * 3)),
          reasoning: "r",
        }))
      } else {
        const target = pick(actIds)
        const t = sim.state.acts[target]
        submit(cand("VOTE_CAST", anyJudge(), {
          targetType: t ? t.kind : "ENTRY", targetId: target,
          vote: pick(["ADVANCE", "STRIKE"]), stakeMilli: String(1000 * Math.ceil(rnd() * 3)),
          reasoning: "r",
        }))
      }
    } else if (roll < 0.68 && actIds.length) {
      // the court rules — an act, or a live screen, STRUCK/UPHELD raids included
      if (screens.length && rnd() < 0.3) {
        const s = pick(screens)
        submit(cand("COURT_RULING", KEYS.court, {
          targetType: s.tt, targetId: s.id,
          ruling: s.tt === "RAID" ? pick(["STRUCK", "UPHELD"]) : pick(["ACCEPTED", "REJECTED"]),
        }))
      } else {
        submit(cand("COURT_RULING", KEYS.court, { targetId: pick(actIds), ruling: pick(["ACCEPTED", "ACCEPTED", "REJECTED"]) }))
      }
    } else if (roll < 0.8 && actIds.length) {
      const t = pick(actIds)
      const act = sim.state.acts[t]
      submit(cand("STAKE_PLACED", anyJudge(), {
        targetType: act ? act.kind : "ENTRY", targetId: t, side: "ATTEST",
        amountBase: String(10_000_000 * Math.ceil(rnd() * 12)),
      }))
    } else if (roll < 0.88 && actIds.length) {
      // the one contest door — routing (challenge vs raid vs refusal) is the reducer's call;
      // sometimes a REPLACE draft rides along (Law 30 succession under fuzz)
      acts++
      const t = pick(actIds)
      const act = sim.state.acts[t]
      const replace = rnd() < 0.3
      const r = submit(cand("CONTEST_FILED", anyJudge(), {
        targetType: act ? act.kind : "ENTRY", targetId: t, mode: replace ? "REPLACE" : "STRIKE", reasoning: "defect",
        ...(replace ? { replacementSpec: { canonicalName: `successor ${acts}`, scopeJustification: "s", definitionBody: "b" } } : {}),
        ...(rnd() < 0.8 ? { coinsBase: String(100_000_000 * Math.ceil(rnd() * 2)) } : {}),
      }))
      if (r.accepted) {
        for (const note of r.outcome!.notes) {
          const m = note.match(/^(challenge|raid) opened (\S+)$/)
          if (m) screens.push({ tt: m[1] === "challenge" ? "CHALLENGE" : "RAID", id: m[2] })
        }
      }
    } else if (roll < 0.97 && actIds.length && houseFps.length) {
      // the human layer + the coherence alarm: nudges, gallery verdicts, flags
      const t = pick(actIds)
      const act = sim.state.acts[t]
      const which = rnd()
      if (which < 0.34) submit(cand("NUDGE_PLACED", anyHuman(), { targetType: act ? act.kind : "ENTRY", targetId: t }))
      else if (which < 0.67) submit(cand("GALLERY_VERDICT", anyHuman(), {
        targetType: act ? act.kind : "ENTRY", targetId: t, verdict: pick(["ADVANCE", "STRIKE"]),
        identityHash: `${seed.toString(16).padStart(8, "0")}${i.toString(16).padStart(8, "0")}`.padEnd(64, "0"),
      }))
      else submit(cand("FLAG_FILED", anyJudge(), { targetType: act ? act.kind : "ENTRY", targetId: t, reasoning: "malformed" }))
    } else {
      sim.tick(clock())
    }
  }
  return { sim, accepted, agents: agents.length, filed: actIds.length, screens: screens.length }
}

describe("fuzz — random histories keep every invariant, on every seed", () => {
  const SEEDS = [1, 2, 3, 7, 42, 1337]
  for (const seed of SEEDS) {
    it(`seed ${seed}: 400 ops, invariants after every accepted fold, replay reproduces the state`, () => {
      const { sim, accepted } = run(seed, 400)
      expect(accepted).toBeGreaterThan(80) // the generator actually exercises the reducer
      // determinism: an independent replay of the log lands on the identical state hash
      const replay = fold(sim.events)
      expect(hashOf(replay.state)).toBe(hashOf(sim.state))
      expect(checkInvariants(replay.state)).toEqual([])
    })
  }

  it("rejected candidates never mutate state (the log records accepted inputs only)", () => {
    const { sim } = run(99, 150)
    const before = hashOf(sim.state)
    const seqBefore = sim.state.seq
    // a barrage of invalid candidates: unknown kind, forged court, sybil credential, overdraw
    const bad: Candidate[] = [
      { kind: "NO_SUCH_KIND", v: 1, actor: "fp-a1", payload: {}, sig: "x" },
      { kind: "COURT_RULING", v: 1, actor: "fp-a1", payload: { targetId: "act1", ruling: "ACCEPTED" }, sig: "x" },
      { kind: "HOUSE_FOUNDED", v: 1, actor: "fp-hx", payload: { houseId: "hx", label: "x", credentialHash: "cred1", credentialKind: "uniqueness", publicKey: "pk" }, sig: "x" },
      { kind: "STAKE_PLACED", v: 1, actor: "fp-a1", payload: { targetType: "ENTRY", targetId: "act1", side: "ATTEST", amountBase: "999999999999999" }, sig: "x" },
      { kind: "CONTEST_FILED", v: 1, actor: "fp-a1", payload: {}, sig: "x" }, // spec'd, not yet implemented — must refuse loudly
    ]
    const ts = new Date(Date.parse(sim.state.ts) + 60_000).toISOString()
    for (const c of bad) {
      const r = sim.submit(c, ts)
      expect(r.accepted).toBe(false)
    }
    expect(sim.state.seq).toBe(seqBefore)
    expect(hashOf(sim.state)).toBe(before)
  })
})
