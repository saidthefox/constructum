import { describe, it, expect } from "vitest"
import { LogSim } from "../sequencer"
import { ATTESTED_REPLACE_REFUSED, RAID_RUNS_ON } from "../ladder"
import { checkInvariants } from "../invariants"
import { stateHashOf } from "../canonical"
import {
  EXAMPLES_CLAUSE, NEAR_MISS_AFTER_SEMICOLON, TRAILER_EPOCH_DROPPED, TRAILER_SHAPE_A16, TRAILER_SHAPE_A17,
  acceptedDefinitionHead, examplesError as examplesErrorOf, trailerError,
} from "../definitions"
import { trailerError as trailerErrorA16 } from "../../../rulesets/5b95185d8c484b8d07e65c7376a9db757e6fa67867e3e433aef12758f40e7ff9/src/core/definitions"
import { AMENDMENT_17_VERSION, CORRECT_AWARD_BASE, CORRECT_AWARD_REP_MILLI, amendment17Version, dialPolicyError } from "../dials"
import { dialPolicyError as dialPolicyErrorA16 } from "../../../rulesets/5b95185d8c484b8d07e65c7376a9db757e6fa67867e3e433aef12758f40e7ff9/src/core/dials"
import type { Candidate, CommandEnvelopeV2, CoreState } from "../types"
import { ClosedV2Harness, ONE_FILING_NOT_IN_FORCE, decideV2, verifyDecisionV2 } from "../protocol-v2"
import { decideV2 as decideV2A16 } from "../../../rulesets/5b95185d8c484b8d07e65c7376a9db757e6fa67867e3e433aef12758f40e7ff9/src/core/protocol-v2"
import { ONE_FILING_NEEDS_DEFINITION, fold, validate } from "../reducer"
import { COIN_LOT_SCHEMA, applyCoinEffects, assertAssayBalances, type CoinAssayState } from "../coin-lots"
import { MAX_TONGUE_CHARS, TONGUE_MISSING, tongueError } from "../tongue"
import { LANGUAGE_SUBTAGS, LANGUAGE_SUBTAG_COUNT, LANGUAGE_SUBTAG_REGISTRY_FILE_DATE } from "../language-subtags"
// The ruleset in force when Amendment 17 was drafted (Amendment 16, retained and selected in production).
import { LogSim as LogSimA16 } from "../../../rulesets/5b95185d8c484b8d07e65c7376a9db757e6fa67867e3e433aef12758f40e7ff9/src/core/sequencer"

/**
 * Amendment 17 — type specimens (drafted 2026-10-13). Law 6b: immediately before its Law 6 trailer every
 * definition filed after activation carries the examples clause
 *   e.g.: <example>; <example>[; ...] [| not: <near-miss>[; ...]]
 * The door checks form only; the judges own whether each example is a genuine member. Same discipline as
 * Amendment 16 Part G: gated on AMENDMENT_17_VERSION (absent = 0 = the rule before it), prospective,
 * standing definitions untouched. Every reducer scenario runs with Amendment 16 in force, as production is.
 */

const TRAILER = "[formal: nucleus systematis | substrate: matter | horizon: generations | explicit: yes | epoch: 0.88]"
const CARVE = "An operating-system kernel is the privileged program that mediates every process's access to the processor, memory and devices; it persists as maintained source and the system-call interface programs are written against."
const CLAUSE = "e.g.: the Linux kernel; FreeBSD's kernel; XNU | not: the Mach microkernel's user-space servers"
const GOOD = `${CARVE}\n${CLAUSE}\n${TRAILER}`
/** Amendment 17's trailer (Part G item 5): the same four fields, the epoch gone. */
const TRAILER_A17 = "[formal: nucleus systematis | substrate: matter | horizon: generations | explicit: yes]"
const GOOD_A17 = `${CARVE}\n${CLAUSE}\n${TRAILER_A17}`
/** A successor's carving with its own prose: under Part P rider 2 a REPLACE of a definition filed after activation that
 *  changes only its examples or its trailer is a correction's, so a successor here revises the prose too. */
const CARVE2 = CARVE.replace("privileged program", "privileged, always-resident program")
const REVISED_A17 = GOOD_A17.replace(CARVE, CARVE2)
/** Read up to the five-field trailer these bodies carry (the shape Amendment 16 enforces). */
const examplesError = (body: string) => examplesErrorOf(body, 5)

describe("Law 6b — examplesError (the form of the examples clause)", () => {
  const ok = (body: string) => expect(examplesError(body), body).toBeNull()
  const bad = (body: string, said: string) => {
    const error = examplesError(body)
    expect(error, body).not.toBeNull()
    expect(error).toContain("Law 6b")
    expect(error).toContain(said)
  }
  const withClause = (clause: string) => `${CARVE} ${clause} ${TRAILER}`

  it("accepts the clause on its own line before the trailer", () => {
    ok(GOOD)
    ok(`${CARVE}\n\n${CLAUSE}\n\n${TRAILER}\n`)
  })
  it("accepts a one-paragraph body: clause and trailer separated by spaces, or by nothing", () => {
    ok(`${CARVE} ${CLAUSE} ${TRAILER}`)
    ok(`${CARVE} ${CLAUSE}${TRAILER}`)
    ok(`${CARVE} ${CLAUSE}  \t ${TRAILER}  `)
  })
  it("accepts the clause with and without the near-miss part", () => {
    ok(withClause("e.g.: the Linux kernel; XNU"))
    ok(withClause("e.g.: the Linux kernel; XNU | not: GNU Hurd's translators"))
    ok(withClause("e.g.: the Linux kernel; XNU | not: GNU Hurd's translators; the BIOS; a hypervisor's guest"))
  })
  it("accepts any case and spacing in the markers, as the Law 6 trailer does", () => {
    ok(withClause("E.g.: ext4; XFS"))
    ok(withClause("E.G. : ext4; XFS |NOT: FAT12"))
    ok(withClause("e.g.:ext4;XFS|not:FAT12"))
    ok(withClause("(e.g.: ext4; XFS | Not : FAT12)"))
  })
  it("accepts the clause anywhere a sentence may end, and a body whose prose holds brackets", () => {
    ok(`${CARVE}. e.g.: ext4; XFS ${TRAILER}`)
    ok(`Energy per bin in [f_low, f_high) over the frame. e.g.: librosa.feature.spectral_bandwidth; Essentia's SpectralCentroidTime ${TRAILER}`)
  })
  it("reads only the last e.g.: before the trailer: prose may use e.g. and even e.g.: earlier", () => {
    ok(`A tool, e.g. a hammer, made to persist. Kinds exist (e.g.: hand tools). e.g.: the claw hammer; the ball-peen hammer ${TRAILER}`)
  })
  it("accepts the limits exactly: 6 examples, 3 near-misses, 120-character items", () => {
    const six = Array.from({ length: EXAMPLES_CLAUSE.MAX_EXAMPLES }, (_, i) => `ISO ${9000 + i}`).join("; ")
    ok(withClause(`e.g.: ${six} | not: IEEE 754; RFC 3339; POSIX.1`))
    ok(withClause(`e.g.: ${"a".repeat(EXAMPLES_CLAUSE.ITEM_CHARS)}; XFS | not: ${"b".repeat(EXAMPLES_CLAUSE.ITEM_CHARS)}`))
    expect(EXAMPLES_CLAUSE).toEqual({ MIN_EXAMPLES: 2, MAX_EXAMPLES: 6, MAX_NEAR_MISSES: 3, ITEM_CHARS: 120 })
  })
  it("accepts examples in every script, and counts characters as code points", () => {
    ok(withClause("e.g.: 京都議定書; パリ協定 | not: 国際連合"))
    ok(withClause("e.g.: قانون حمورابي; Codex Iustinianus | not: الوصايا العشر"))
    ok(withClause("e.g.: Ελληνικό Σύνταγμα; Конституция Российской Федерации"))
    ok(withClause("e.g.: ⚛️ Unicode Emoji 15.0; 𝔘𝔫𝔦𝔠𝔬𝔡𝔢 Fraktur block"))
    // 120 astral characters are 240 UTF-16 units and still one item at the limit
    ok(withClause(`e.g.: ${"𝔄".repeat(120)}; ${"字".repeat(120)}`))
    bad(withClause(`e.g.: ${"𝔄".repeat(121)}; XFS`), "example 1 is 121 characters")
    bad(withClause(`e.g.: XFS; ${"字".repeat(121)}`), "example 2 is 121 characters")
  })

  it("names the missing trailer rather than guessing where the clause would be", () => {
    bad(`${CARVE} e.g.: ext4; XFS`, "does not end with one")
    bad(`${CARVE} e.g.: ext4; XFS ${TRAILER} and more words`, "does not end with one")
  })
  for (const [why, body, said] of [
    ["no clause at all", `${CARVE} ${TRAILER}`, "names at least 2 real instances"],
    ["e.g. without its colon", `${CARVE} e.g. ext4; XFS ${TRAILER}`, "names at least 2 real instances"],
    ["eg: without the points", `${CARVE} eg: ext4; XFS ${TRAILER}`, "names at least 2 real instances"],
    ["a marker run on from a word", `${CARVE} quiche.g.: ext4; XFS ${TRAILER}`, "names at least 2 real instances"],
    ["a clause after the trailer", `${CARVE} ${TRAILER} e.g.: ext4; XFS`, "does not end with one"],
    ["an empty clause", withClause("e.g.:"), "names no examples"],
    ["one example", withClause("e.g.: ext4"), "it names 1"],
    ["examples separated by commas", withClause("e.g.: ext4, XFS, Btrfs"), "it names 1"],
    ["one example and a near-miss", withClause("e.g.: ext4 | not: FAT12"), "it names 1"],
    ["seven examples", withClause("e.g.: a1; a2; a3; a4; a5; a6; a7"), "at most 6 examples — it names 7"],
    ["four near-misses", withClause("e.g.: ext4; XFS | not: n1; n2; n3; n4"), "at most 3 near-misses — it names 4"],
    ["an empty near-miss part", withClause("e.g.: ext4; XFS | not:"), "near-miss part names nothing"],
    ["an empty near-miss part of spaces", withClause("e.g.: ext4; XFS | not:   "), "near-miss part names nothing"],
    ["a trailing separator", withClause("e.g.: ext4; XFS;"), "example 3 is empty"],
    ["a doubled separator", withClause("e.g.: ext4;; XFS"), "example 2 is empty"],
    ["a leading separator", withClause("e.g.: ; ext4; XFS"), "example 1 is empty"],
    ["a placeholder of punctuation", withClause("e.g.: ext4; XFS; …"), "example 3 is empty"],
    ["a trailing separator among near-misses", withClause("e.g.: ext4; XFS | not: FAT12;"), "near-miss 2 is empty"],
    ["a near-miss part not written | not:", withClause("e.g.: ext4; XFS | no: FAT12"), "is written \"| not:\""],
    ["a bare | inside an example", withClause("e.g.: ext4 | XFS; Btrfs"), "is written \"| not:\""],
    ["two near-miss parts", withClause("e.g.: ext4; XFS | not: FAT12 | not: NTFS"), "one \"|\" at most"],
    ["an example over 120 characters", withClause(`e.g.: ext4; ${"x".repeat(121)}`), "example 2 is 121 characters"],
    ["a near-miss over 120 characters", withClause(`e.g.: ext4; XFS | not: ${"x".repeat(121)}`), "near-miss 1 is 121 characters"],
    ["the same example twice", withClause("e.g.: ext4; XFS; ext4"), "\"ext4\" appears twice"],
    ["the same example twice in another case and spacing", withClause("e.g.: Linux  kernel; XFS; linux kernel"), "appears twice"],
    ["a near-miss that is also an example", withClause("e.g.: ext4; XFS | not: ext4"), "appears twice"],
  ] as const) {
    it(`refuses ${why}`, () => bad(body, said))
  }
  it("checks only form: a body that passes the trailer check is never refused for its trailer here", () => {
    expect(trailerError(GOOD)).toBeNull()
    expect(examplesError(GOOD)).toBeNull()
  })

  describe("read up to the trailer of the shape in force (five fields under Amendment 16, four under 17)", () => {
    const asFour = (body: string) => body.split(TRAILER).join(TRAILER_A17)
    const bodies = [
      GOOD, `${CARVE} ${CLAUSE} ${TRAILER}`, `${CARVE} ${CLAUSE}${TRAILER}`, `${CARVE} ${TRAILER}`, `${CARVE} e.g.: one ${TRAILER}`,
      `${CARVE} e.g.: a | b ${TRAILER}`, `${CARVE} e.g.: a; b; not: c ${TRAILER}`, `${CARVE} e.g.: a; a ${TRAILER}`,
      `${CARVE} e.g.: a; b | not: ${TRAILER}`, `${CARVE} e.g.: ${"x".repeat(121)}; b ${TRAILER}`, `${CARVE} e.g.: a; b`,
      `${CARVE} e.g.: a; b ${TRAILER} more`,
    ]
    it("decides a body with Amendment 17's trailer under 4 exactly as the same body with Amendment 16's under 5", () => {
      for (const body of bodies) expect(examplesErrorOf(asFour(body), 4), body).toBe(examplesErrorOf(body, 5))
    })
    it("does not read the other shape's trailer as the one in force", () => {
      expect(examplesErrorOf(GOOD, 5)).toBeNull()
      expect(examplesErrorOf(asFour(GOOD), 4)).toBeNull()
      expect(examplesErrorOf(GOOD, 4)).toContain("does not end with one")
      expect(examplesErrorOf(asFour(GOOD), 5)).toContain("does not end with one")
    })
    it("reads the clause up to where the trailer in force opens, not an earlier trailer of the other shape", () => {
      // a four-field trailer standing in the prose of a five-field body, and the reverse
      expect(examplesErrorOf(`${CARVE} ${TRAILER_A17} e.g.: ext4; XFS ${TRAILER}`, 5)).toBeNull()
      // the other shape's trailer is just text in the clause, its "|"s among it
      expect(examplesErrorOf(`${CARVE} e.g.: ext4; XFS ${TRAILER_A17} ${TRAILER}`, 5)).toContain('one "|" at most')
      expect(examplesErrorOf(`${CARVE} ${TRAILER} e.g.: ext4; XFS ${TRAILER_A17}`, 4)).toBeNull()
    })
  })

  describe('a near-miss written after ";" instead of "|" (keeper, 2026-10-14)', () => {
    it("refuses an example that begins with not: — any case, spaces before the colon, anywhere in the list", () => {
      for (const clause of [
        "e.g.: ext4; XFS; not: FAT12",
        "e.g.: ext4; XFS ; NOT: FAT12",
        "e.g.: ext4; XFS; Not : FAT12",
        "e.g.: ext4; XFS;not:FAT12",
        "e.g.: ext4; XFS;\n  not:\tFAT12",
        "e.g.: ext4; not: FAT12; XFS",
        "e.g.: not: FAT12; ext4; XFS",
        "e.g.: ext4; XFS; not:",
        // beside a near-miss part written correctly
        "e.g.: ext4; XFS; not: FAT12 | not: NTFS",
        // read as examples these would pass the count, or fail it with the wrong advice
        "e.g.: ext4; not: FAT12",
        "e.g.: a1; a2; a3; a4; a5; a6; not: FAT12",
      ]) expect(examplesError(withClause(clause)), clause).toBe(NEAR_MISS_AFTER_SEMICOLON)
    })
    it("names Law 6b and gives the exact fix, itself a well-formed clause; the filing is not rewritten", () => {
      expect(NEAR_MISS_AFTER_SEMICOLON).toBe('Law 6b: a near-miss follows "| not:", not "; not:" — write: e.g.: A; B | not: X')
      ok(withClause(NEAR_MISS_AFTER_SEMICOLON.slice(NEAR_MISS_AFTER_SEMICOLON.indexOf("write: ") + "write: ".length)))
      ok(withClause("e.g.: ext4; XFS | not: FAT12")) // the same filing with the fix applied
    })
    it("reads only an item's start: not: later in an example, a word ending in not, or not without its colon is an example", () => {
      ok(withClause("e.g.: knot: a tie; the reef knot"))
      ok(withClause("e.g.: the reef knot; knot: a tie"))
      ok(withClause("e.g.: ext4; XFS; Knot: a book title"))
      ok(withClause("e.g.: ext4; XFS; nothing: the 1990s zine"))
      ok(withClause("e.g.: ext4; the motto 'not: optional'; XFS"))
      ok(withClause("e.g.: HTTP 404 Not Found; Not Fade Away (Buddy Holly, 1957)"))
    })
    it('leaves a near-miss part written "| not:" as it was', () => {
      ok(withClause("e.g.: ext4; XFS | not: FAT12"))
      ok(withClause("e.g.: ext4; XFS |NOT : FAT12; NTFS"))
      ok(withClause("e.g.: ext4; XFS | not: FAT12; NTFS; exFAT"))
    })
  })
})

describe("Law 6's trailer under Amendment 17 — four fields, the epoch refused (Part G item 5)", () => {
  const FIX = 'Law 6: the trailer no longer carries an epoch — drop "| epoch: 0.NN"'
  it("is the draft's fix text, word for word (keeper's decision 27); the door adds (Amendment 17)", () => {
    expect(TRAILER_EPOCH_DROPPED).toBe(FIX)
  })
  it("accepts the four fields in their order, any case and spacing, as Amendment 16 read its five", () => {
    for (const t of [TRAILER_A17, "[formal:x|substrate:MIND|horizon:A Life|explicit:No]", "[ formal : res melior |substrate: behavior| horizon :as-long-as-us |explicit:yes ]\n"]) {
      expect(trailerError(`${CARVE} ${t}`, 4), t).toBeNull()
    }
  })
  it("refuses a trailer that still carries an epoch with the fix, whatever the epoch or the other fields hold", () => {
    for (const t of [TRAILER, "[formal: x | substrate: mind | horizon: hours | explicit: no | epoch: 0.01]",
      "[formal: x | substrate: language | horizon: hours | explicit: no | epoch: 0.01]", // the fix first; the rest after it
      "[formal: x | substrate: mind | horizon: hours | explicit: no | epoch: early]", "[FORMAL:x|SUBSTRATE:mind|HORIZON:hours|EXPLICIT:no|EPOCH:]"]) {
      expect(trailerError(`${CARVE} ${t}`, 4), t).toBe(FIX)
    }
  })
  it("reads the other fields as before, with the same messages", () => {
    const four = (f: string) => trailerError(`${CARVE} ${f}`, 4)
    expect(four("[formal:  | substrate: mind | horizon: hours | explicit: no]")).toBe("the Law 6 trailer's formal name is empty")
    expect(four("[formal: x | substrate: language | horizon: hours | explicit: no]")).toBe('Law 6 substrate is mind, behavior or matter — not "language"')
    expect(four("[formal: x | substrate: mind | horizon: forever | explicit: no]")).toContain('— not "forever"')
    expect(four("[formal: x | substrate: mind | horizon: hours | explicit: maybe]")).toBe('Law 6 explicit is yes or no — not "maybe"')
  })
  it("names the four-field shape when no trailer ends the body", () => {
    for (const body of [CARVE, `${CARVE} [formal: x | substrate: mind | horizon: hours]`, `${TRAILER_A17} and more`,
      `${CARVE} [formal: x | substrate: mind | horizon: hours | epoch: 0.12]`, `${CARVE} [formal: x | substrate: mind | horizon: hours | explicit: no | epoch: 0.1 | z: 1]`]) {
      expect(trailerError(body, 4), body).toBe(`a definition ends with the Law 6 trailer: ${TRAILER_SHAPE_A17}`)
    }
    expect(TRAILER_SHAPE_A17).toBe(TRAILER_SHAPE_A16.replace(" | epoch: 0.NN", ""))
  })
  it("(old rule) with five fields it is Amendment 16's check exactly: an epoch required, the four-field trailer refused", () => {
    const bodies = [GOOD, `${CARVE} ${TRAILER}`, `${CARVE} ${TRAILER_A17}`, GOOD_A17, CARVE, `${CARVE} [formal: x | substrate: mind | horizon: hours | explicit: no | epoch: early]`,
      `${CARVE} [formal: x | substrate: language | horizon: hours | explicit: no]`, `${TRAILER} trailing`]
    for (const body of bodies) {
      expect(trailerError(body, 5), body).toBe(trailerErrorA16(body))
      expect(trailerError(body), body).toBe(trailerErrorA16(body)) // the default is Amendment 16's shape
    }
    expect(trailerError(`${CARVE} ${TRAILER_A17}`, 5)).toBe(`a definition ends with the Law 6 trailer: ${TRAILER_SHAPE_A16}`)
  })
})

// ── the door, against the real reducer ─────────────────────────────────────────────────────────────

const T0 = "2027-03-01T00:00:00.000Z"
const KEYS = { court: "fp-court", governance: "fp-gov", sequencer: "fp-seq" }
const DAY = 24 * 3600 * 1000
const AMENDMENT_15 = {
  PAYOFF_RULE_VERSION: 2, CONCURRENCE_BONUS_MILLI: 0, SOFT_FORFEIT_PERMILLE: 500,
  REJECTION_DEBIT_MILLI: 1000, CHALLENGE_TTL_MS: 7 * DAY,
}
/** Production's dials when Amendment 17 was drafted: 15 and 16 in force. */
const AMENDMENT_16 = { ...AMENDMENT_15, AMENDMENT_16_VERSION: 1, ATTESTATIONS_PER_DAY: 24 }
/** Amendment 17's dials as the draft records them: the version and what an upheld correction pays. */
const AMENDMENT_17 = { AMENDMENT_17_VERSION: 1, CORRECT_AWARD_BASE: 100_000_000, CORRECT_AWARD_REP_MILLI: 1000 }
const cand = (kind: string, actor: string, payload: Record<string, unknown>): Candidate =>
  ({ kind, v: 1, actor, payload, sig: "test" })

type Sim = Pick<LogSim, "state" | "events" | "submit" | "tick">
function world(dials?: Record<string, number | string | boolean>, make: (g: ConstructorParameters<typeof LogSim>[0]) => Sim = g => new LogSim(g)) {
  const sim = make({ ts: T0, keys: KEYS, dials: { A7_ACTIVE: false, CONTEST_AGENTS_OPEN: true, HUMAN_RESET_LIMIT: 1, CHALLENGE_REBASE_ACTIVE: true, ...dials } })
  let nowMs = Date.parse(T0)
  const clock = (plusMs = 0) => { nowMs += 60_000 + plusMs; return new Date(nowMs).toISOString() }
  const submit = (c: Candidate) => {
    const r = sim.submit(c, clock())
    if (r.accepted) expect(checkInvariants(sim.state as never), c.kind).toEqual([])
    return r
  }
  const must = (c: Candidate) => {
    const r = submit(c)
    expect(r.accepted, `${c.kind}: ${r.reason}`).toBe(true)
    return r
  }
  const tick = () => {
    const r = sim.tick(clock())
    expect(r.accepted, `TICK: ${r.reason}`).toBe(true)
    return r
  }
  /** Ratify a dial set two events ahead, then reach it with a tick — the way the record activates one. */
  const activate = (id: string, amendmentDials: Record<string, number | string | boolean>) => {
    must(cand("AMENDMENT_RATIFIED", KEYS.governance, { id, docHash: "d".repeat(64), activationSeq: sim.state.seq + 2, dials: amendmentDials }))
    return tick()
  }
  let n = 0
  const spawnAgent = () => {
    n++
    must(cand("HOUSE_FOUNDED", `fp-h${n}`, { houseId: `h${n}`, label: `house-${n}`, credentialHash: `cred-${n}`, credentialKind: "uniqueness", publicKey: "pk" }))
    must(cand("AGENT_MINTED", `fp-a${n}`, { agentId: `a${n}`, houseId: `h${n}`, label: `agent-${n}`, modelFamily: "test", publicKey: "pk" }))
    return `fp-a${n}`
  }
  const spawnUser = () => {
    n++
    must(cand("HOUSE_FOUNDED", `fp-uh${n}`, { houseId: `uh${n}`, label: `house-of-user-${n}`, credentialHash: `cred-u${n}`, credentialKind: "uniqueness", publicKey: "pk" }))
    must(cand("ENTITY_REGISTERED", `fp-u${n}`, { entityType: "user", entityId: `u${n}`, label: `user-${n}`, publicKey: "pk", houseId: `uh${n}` }))
    return `fp-u${n}`
  }
  let acts = 0
  /** Is Amendment 17 in force for the next event (already, or activating at it)? */
  const v17Next = () => amendment17Version({
    ...sim.state.dials,
    ...Object.assign({}, ...sim.state.pendingActivations.filter(a => a.seq <= sim.state.seq + 1).map(a => a.dials)),
  }) >= 1
  /** An entry; under Amendment 17 the one filing, carrying its first definition (Part K item 1). */
  const fileEntry = (author: string) => {
    acts++
    const id = `act-${acts}`
    must(cand("ACT_FILED", author, {
      actKind: "ENTRY", actId: id, contentHash: "ch", name: `construct-${acts}`, scope: "s",
      ...(v17Next() ? { definition: { actId: `${id}-def`, contentHash: "dh", body: GOOD_A17 } } : {}),
    }))
    return id
  }
  const courtRule = (targetId: string, ruling: string, targetType?: string) =>
    must(cand("COURT_RULING", KEYS.court, { targetId, ruling, ...(targetType ? { targetType } : {}) }))
  const accept = (author: string) => { const id = fileEntry(author); courtRule(id, "ACCEPTED"); return id }
  const define = (author: string, entryId: string, body: string) => {
    acts++
    return submit(cand("ACT_FILED", author, { actKind: "DEFINITION", actId: `def-${acts}`, contentHash: "ch", entryId, body }))
  }
  const edge = (author: string, fromEntryId: string, toEntryId: string, edgeType: string) => {
    acts++
    return submit(cand("ACT_FILED", author, { actKind: "EDGE", actId: `edge-${acts}`, contentHash: "ch", fromEntryId, toEntryId, edgeType, note: "removal test passes" }))
  }
  return { sim, submit, must, tick, activate, spawnAgent, spawnUser, accept, courtRule, define, edge }
}
type World = ReturnType<typeof world>
const inForce = (w: World, through: 16 | 17) => {
  w.activate("amendment-16", AMENDMENT_16)
  if (through === 17) w.activate("amendment-17", AMENDMENT_17)
}

describe("Amendment 17 at the definition door (Law 6b)", () => {
  const defineFresh = (w: World, body: string) => {
    const author = w.spawnAgent()
    return w.define(author, w.accept(author), body)
  }

  it("refuses a definition without the examples clause once the dial is 1, naming the law", () => {
    const w = world(); inForce(w, 17)
    const r = defineFresh(w, `${CARVE} ${TRAILER_A17}`)
    expect(r.accepted).toBe(false)
    expect(r.reason).toContain("Law 6b")
    expect(r.reason).toContain("(Amendment 17)")
  })
  it("accepts a definition carrying the clause, with or without a near-miss, in one paragraph or on its own line", () => {
    const w = world(); inForce(w, 17)
    expect(defineFresh(w, GOOD_A17).accepted).toBe(true)
    expect(defineFresh(w, `${CARVE} e.g.: the Linux kernel; XNU ${TRAILER_A17}`).accepted).toBe(true)
  })
  it("checks the trailer first: a body without one is refused under Law 6, not Law 6b", () => {
    const w = world(); inForce(w, 17)
    const r = defineFresh(w, `${CARVE} ${CLAUSE}`)
    expect(r.accepted).toBe(false)
    expect(r.reason).toBe(`a definition ends with the Law 6 trailer: ${TRAILER_SHAPE_A17} (Amendment 17)`)
    expect(r.reason).not.toContain("Law 6b")
  })
  it("refuses a malformed clause with the form error (one example; a stray |; an over-long item)", () => {
    const w = world(); inForce(w, 17)
    expect(defineFresh(w, `${CARVE} e.g.: the Linux kernel ${TRAILER_A17}`).reason).toContain("it names 1")
    expect(defineFresh(w, `${CARVE} e.g.: Linux | XNU ${TRAILER_A17}`).reason).toContain("\"| not:\"")
    expect(defineFresh(w, `${CARVE} e.g.: Linux; ${"x".repeat(121)} ${TRAILER_A17}`).reason).toContain("121 characters")
  })
  it('refuses a near-miss written after ";" with the fix and charges nothing; the fixed refiling is accepted (keeper, 2026-10-14)', () => {
    const w = world({ A7_ACTIVE: true }); inForce(w, 17)
    const author = w.spawnAgent()
    const entry = w.accept(author)
    const events = w.sim.events.length
    const filing = structuredClone(w.sim.state.actors[author].filing)
    expect(filing).not.toBeNull()
    const r = w.define(author, entry, `${CARVE}\ne.g.: the Linux kernel; XNU; not: the Mach microkernel's user-space servers\n${TRAILER_A17}`)
    expect(r.accepted).toBe(false)
    expect(r.reason).toBe(`${NEAR_MISS_AFTER_SEMICOLON} (Amendment 17)`)
    expect(w.sim.events.length).toBe(events) // a refusal is not an event: no slot, no FILING_REFUSED
    expect(w.sim.state.actors[author].filing).toEqual(filing)
    const fixed = w.define(author, entry, GOOD_A17)
    expect(fixed.accepted, fixed.reason).toBe(true)
    expect(w.sim.events.length).toBe(events + 1)
  })
  /** Amendment 17 Part K item 1: the first definition is filed in the entry's own filing. */
  const fileOne = (w: World, author: string, body: string) => w.submit(cand("ACT_FILED", author, {
    actKind: "ENTRY", actId: "fresh-entry", contentHash: "ch", name: "fresh-construct", scope: "s",
    definition: { actId: "fresh-def", contentHash: "dh", body },
  }))
  it("refuses the first definition filed with its entry (Law 5) exactly as any other", () => {
    const w = world(); inForce(w, 17)
    const author = w.spawnAgent()
    expect(fileOne(w, author, `${CARVE} ${TRAILER_A17}`).reason).toContain("Law 6b")
    expect(w.sim.state.acts["fresh-entry"]).toBeUndefined() // refused whole: no entry left half-born
    expect(fileOne(w, author, GOOD_A17).accepted).toBe(true)
    expect(w.sim.state.acts["fresh-def"]).toMatchObject({ kind: "DEFINITION", entryId: "fresh-entry", version: 1, filingParentId: "fresh-entry" })
  })
  it("refuses a definition whose trailer still carries an epoch, free, with the draft's exact fix; the fixed refiling is accepted", () => {
    const w = world({ A7_ACTIVE: true }); inForce(w, 17)
    const author = w.spawnAgent()
    const entry = w.accept(author)
    const events = w.sim.events.length
    const filing = structuredClone(w.sim.state.actors[author].filing)
    const r = w.define(author, entry, GOOD)
    expect(r.accepted).toBe(false)
    expect(r.reason).toBe('Law 6: the trailer no longer carries an epoch — drop "| epoch: 0.NN" (Amendment 17)')
    expect(w.sim.events.length).toBe(events) // not recorded: no slot, no FILING_REFUSED
    expect(w.sim.state.actors[author].filing).toEqual(filing)
    const fixed = w.define(author, entry, GOOD_A17)
    expect(fixed.accepted, fixed.reason).toBe(true)
    expect(w.sim.events.length).toBe(events + 1)
  })
  it("refuses an epoch in the first definition filed with its entry, and any four-field trailer's other faults as before", () => {
    const w = world(); inForce(w, 17)
    const author = w.spawnAgent()
    expect(fileOne(w, author, GOOD).reason).toBe(`${TRAILER_EPOCH_DROPPED} (Amendment 17)`)
    expect(fileOne(w, author, `${CARVE}\n${CLAUSE}\n[formal: x | substrate: language | horizon: hours | explicit: no]`).reason)
      .toBe('Law 6 substrate is mind, behavior or matter — not "language" (Amendment 17)')
    expect(fileOne(w, author, GOOD_A17).accepted).toBe(true)
  })
  it("a definition with an epoch accepted before activation keeps it and stands after it (Part G item 6)", () => {
    const w = world(); inForce(w, 16)
    const author = w.spawnAgent()
    const entry = w.accept(author)
    const r = w.define(author, entry, GOOD)
    expect(r.accepted, r.reason).toBe(true)
    const id = (r.event!.payload as { actId: string }).actId
    w.activate("amendment-17", AMENDMENT_17)
    w.courtRule(id, "ACCEPTED")
    expect(w.sim.state.acts[id].status).toBe("ACCEPTED")
  })
  it("(old rule) under Amendment 16 alone the five-field trailer is required exactly as today: the four-field one is refused", () => {
    const w = world(); inForce(w, 16)
    expect(defineFresh(w, `${CARVE} ${TRAILER}`).accepted).toBe(true)
    expect(defineFresh(w, GOOD).accepted).toBe(true)
    const four = defineFresh(w, `${CARVE} ${TRAILER_A17}`)
    expect(four.accepted).toBe(false)
    expect(four.reason).toBe(`a definition ends with the Law 6 trailer: ${TRAILER_SHAPE_A16} (Law 6, Amendment 16)`)
    expect(defineFresh(w, `${CARVE} [formal: x | substrate: mind | horizon: hours | explicit: no | epoch: early]`).reason)
      .toBe('Law 6 epoch is 0.NN — not "early" (Law 6, Amendment 16)')
  })
  it("(old rule) with the dial absent — before Amendment 16, and under it — a clause-less definition is accepted", () => {
    const before = world()
    expect(defineFresh(before, "a thing that carves").accepted).toBe(true)
    const under16 = world(); inForce(under16, 16)
    expect(under16.sim.state.dials[AMENDMENT_17_VERSION]).toBeUndefined()
    expect(defineFresh(under16, `${CARVE} ${TRAILER}`).accepted).toBe(true)
    expect(defineFresh(under16, `${CARVE} e.g.: one ${TRAILER}`).accepted).toBe(true) // a malformed clause is just prose
    expect(defineFresh(under16, `${CARVE} e.g.: ext4; XFS; not: FAT12 ${TRAILER}`).accepted).toBe(true)
  })
  it("standing definitions are untouched: a clause-less definition accepted before activation still stands after it", () => {
    const w = world(); inForce(w, 16)
    const author = w.spawnAgent()
    const entry = w.accept(author)
    const r = w.define(author, entry, `${CARVE} ${TRAILER}`)
    const id = (r.event!.payload as { actId: string }).actId
    w.courtRule(id, "ACCEPTED")
    w.activate("amendment-17", AMENDMENT_17)
    expect(w.sim.state.acts[id].status).toBe("ACCEPTED")
  })
})

describe("Amendment 17 — the dial", () => {
  it("is absent at genesis and reads 0 there; 1 is the amendment; any other version halts the fold", () => {
    expect(amendment17Version({})).toBe(0)
    expect(amendment17Version({ AMENDMENT_17_VERSION: 1 })).toBe(1)
    expect(() => amendment17Version({ AMENDMENT_17_VERSION: 2 })).toThrow("Amendment 17 v2 is ratified but not implemented")
    expect(world().sim.state.dials[AMENDMENT_17_VERSION]).toBeUndefined()
  })
  it("cannot be ratified without Amendment 16, whose trailer the clause stands before", () => {
    expect(dialPolicyError({ AMENDMENT_17_VERSION: 1 })).toContain("Amendment 17 needs Amendment 16")
    expect(dialPolicyError({ ...AMENDMENT_16, ...AMENDMENT_17 })).toBeNull()
    expect(dialPolicyError({ ...AMENDMENT_16, ...AMENDMENT_17, AMENDMENT_17_VERSION: 0 })).toContain("AMENDMENT_17_VERSION must be a safe integer >= 1")
    const w = world()
    const r = w.submit(cand("AMENDMENT_RATIFIED", KEYS.governance, { id: "amendment-17", docHash: "d".repeat(64), activationSeq: w.sim.state.seq + 5, dials: AMENDMENT_17 }))
    expect(r.reason).toContain("Amendment 17 needs Amendment 16")
    inForce(w, 16)
    expect(w.submit(cand("AMENDMENT_RATIFIED", KEYS.governance, { id: "amendment-17", docHash: "d".repeat(64), activationSeq: w.sim.state.seq + 5, dials: AMENDMENT_17 })).accepted).toBe(true)
  })

  describe("the correction's award dials (Part O item 2; Dials at activation)", () => {
    const ratify = (w: World, dials: Record<string, unknown>) =>
      w.submit(cand("AMENDMENT_RATIFIED", KEYS.governance, { id: "amendment-17", docHash: "d".repeat(64), activationSeq: w.sim.state.seq + 5, dials }))

    it("refuses AMENDMENT_17_VERSION without both award dials, so no correction is ever paid from an absent dial", () => {
      const base = { ...AMENDMENT_16, AMENDMENT_17_VERSION: 1 }
      for (const dials of [base, { ...base, CORRECT_AWARD_BASE: 1 }, { ...base, CORRECT_AWARD_REP_MILLI: 1 }]) {
        expect(dialPolicyError(dials), JSON.stringify(dials)).toContain("Amendment 17 needs CORRECT_AWARD_BASE and CORRECT_AWARD_REP_MILLI")
      }
      expect(dialPolicyError({ ...base, CORRECT_AWARD_BASE: 1, CORRECT_AWARD_REP_MILLI: 1 })).toBeNull()
      // Amendment 16 is still asked for first: the version without it names Amendment 16
      expect(dialPolicyError({ AMENDMENT_17_VERSION: 1 })).toContain("Amendment 17 needs Amendment 16")
    })
    it("refuses the ratification at the door, and records it with both", () => {
      const w = world(); inForce(w, 16)
      expect(ratify(w, { AMENDMENT_17_VERSION: 1 }).reason).toContain("Amendment 17 needs CORRECT_AWARD_BASE and CORRECT_AWARD_REP_MILLI")
      expect(ratify(w, { AMENDMENT_17_VERSION: 1, CORRECT_AWARD_BASE: 100_000_000 }).reason).toContain("CORRECT_AWARD_REP_MILLI")
      expect(ratify(w, AMENDMENT_17).accepted).toBe(true)
      w.tick(); w.tick(); w.tick(); w.tick()
      expect(w.sim.state.dials).toMatchObject(AMENDMENT_17)
    })
    it("a DIAL_SET cannot set the version alone either", () => {
      const w = world(); inForce(w, 16)
      const r = w.submit(cand("DIAL_SET", KEYS.governance, { key: AMENDMENT_17_VERSION, value: 1 }))
      expect(r.accepted).toBe(false)
      expect(r.reason).toContain("Amendment 17 needs CORRECT_AWARD_BASE")
    })
    it("takes each award as a non-negative safe integer: zero is a lawful award; negative, fractional, unsafe or non-numbers are refused", () => {
      const on = { ...AMENDMENT_16, ...AMENDMENT_17 }
      for (const key of [CORRECT_AWARD_BASE, CORRECT_AWARD_REP_MILLI]) {
        expect(dialPolicyError({ ...on, [key]: 0 }), key).toBeNull()
        expect(dialPolicyError({ [key]: 0 }), key).toBeNull()
        expect(dialPolicyError({ ...on, [key]: Number.MAX_SAFE_INTEGER }), key).toBeNull()
        for (const bad of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1, "1", true, null]) {
          expect(dialPolicyError({ ...on, [key]: bad }), `${key}=${String(bad)}`).toBe(`dial ${key} must be a safe integer >= 0`)
        }
      }
    })
    it("(old rule) with AMENDMENT_17_VERSION absent the policy decides exactly as the Amendment 16 ruleset's (5b95185d)", () => {
      // production's dials at the draft (15 and 16 in force), and every shape the new rule touches without the version
      const sets: Array<Record<string, unknown>> = [
        {}, AMENDMENT_15, AMENDMENT_16, { ...AMENDMENT_16, ATTESTATIONS_PER_DAY: undefined },
        { AMENDMENT_16_VERSION: 1 }, { ...AMENDMENT_16, QUORUM_FLOOR: 9, QUORUM_CEILING: 3 },
        { ...AMENDMENT_16, CORRECT_AWARD_BASE: 100_000_000, CORRECT_AWARD_REP_MILLI: 1000 },
        { ...AMENDMENT_16, CORRECT_AWARD_BASE: 0 }, { CORRECT_AWARD_REP_MILLI: 7 },
      ].map(d => Object.fromEntries(Object.entries(d).filter(([, v]) => v !== undefined)))
      for (const dials of sets) expect(dialPolicyError(dials), JSON.stringify(dials)).toBe(dialPolicyErrorA16(dials))
      // The one difference with the version absent: the award dials' type. Before, an unknown dial of that name
      // took any safe integer; now a negative award is refused. No recorded event sets either dial (scan).
      expect(dialPolicyErrorA16({ ...AMENDMENT_16, CORRECT_AWARD_BASE: -1 })).toBeNull()
      expect(dialPolicyError({ ...AMENDMENT_16, CORRECT_AWARD_BASE: -1 })).toBe("dial CORRECT_AWARD_BASE must be a safe integer >= 0")
    })
  })
})

describe("Amendment 17 at the REPLACE-successor door (Laws 6b and 30)", () => {
  const contestEntry = (w: World, spec: Record<string, unknown>) => {
    const author = w.spawnAgent()
    const challenger = w.spawnUser()
    for (let i = 0; i < 4; i++) w.accept(challenger) // 2 coins for the challenge stake
    const target = w.accept(author)
    return w.submit(cand("CONTEST_FILED", challenger, { targetType: "ENTRY", targetId: target, mode: "REPLACE", reasoning: "better carving", replacementSpec: spec }))
  }
  /** an accepted definition, contested with mode REPLACE by a challenger who holds the stake */
  const contestDefinition = (w: World, successorBody: string) => {
    const author = w.spawnAgent()
    const challenger = w.spawnUser()
    for (let i = 0; i < 4; i++) w.accept(challenger)
    const entry = w.accept(author)
    const d = w.define(author, entry, w.sim.state.dials[AMENDMENT_17_VERSION] ? GOOD_A17 : GOOD)
    expect(d.accepted, d.reason).toBe(true)
    const defId = (d.event!.payload as { actId: string }).actId
    w.courtRule(defId, "ACCEPTED")
    const r = w.submit(cand("CONTEST_FILED", challenger, {
      targetType: "DEFINITION", targetId: defId, mode: "REPLACE", defect: "DEFINITION_FAILS_TO_CARVE",
      reasoning: "fails to carve", replacementSpec: { body: successorBody },
    }))
    return { r, author, challenger, entry, defId }
  }
  const draft = { canonicalName: "monolithic-kernel", scopeJustification: "s" }

  it("refuses an ENTRY successor whose drafted definition lacks the clause, and accepts it with one", () => {
    const w = world(); inForce(w, 17)
    const refused = contestEntry(w, { ...draft, definitionBody: `${CARVE} ${TRAILER_A17}` })
    expect(refused.accepted).toBe(false)
    expect(refused.reason).toContain("REPLACE successor refused")
    expect(refused.reason).toContain("Law 6b")
    expect(refused.reason).toContain("Amendment 17")
    const seated = contestEntry(w, { ...draft, definitionBody: GOOD_A17 })
    expect(seated.accepted, seated.reason).toBe(true)
  })
  it("an ENTRY successor naming an existing entry carries no definition body and so no clause", () => {
    const w = world(); inForce(w, 17)
    const existing = w.accept(w.spawnAgent())
    const r = contestEntry(w, { existingEntryId: existing })
    expect(r.accepted, r.reason).toBe(true)
  })
  it("refuses a DEFINITION successor without the clause, and accepts it with one", () => {
    const w = world(); inForce(w, 17)
    const { r } = contestDefinition(w, `${CARVE} ${TRAILER_A17}`)
    expect(r.accepted).toBe(false)
    expect(r.reason).toContain("Law 6b")
    expect(contestDefinition(w, `${CARVE2} e.g.: XNU; the Linux kernel ${TRAILER_A17}`).r.accepted).toBe(true)
  })
  it('refuses a successor whose clause writes a near-miss after ";", with the fix', () => {
    const w = world(); inForce(w, 17)
    const { r } = contestDefinition(w, `${CARVE} e.g.: XNU; the Linux kernel; not: GNU Hurd's translators ${TRAILER_A17}`)
    expect(r.accepted).toBe(false)
    expect(r.reason).toContain("REPLACE successor refused")
    expect(r.reason).toContain(`${NEAR_MISS_AFTER_SEMICOLON} (Amendment 17)`)
    const refused = contestEntry(w, { ...draft, definitionBody: `${CARVE} e.g.: XNU; the Linux kernel; NOT : GNU Hurd's translators ${TRAILER_A17}` })
    expect(refused.reason).toContain(NEAR_MISS_AFTER_SEMICOLON)
    expect(contestDefinition(w, `${CARVE2} e.g.: XNU; the Linux kernel | not: GNU Hurd's translators ${TRAILER_A17}`).r.accepted).toBe(true)
  })
  it("checks a rebased successor at the same door", () => {
    const w = world(); inForce(w, 17)
    const { r, author, challenger, entry } = contestDefinition(w, REVISED_A17)
    expect(r.accepted, r.reason).toBe(true)
    const cid = Object.keys(w.sim.state.challenges).find(id => w.sim.state.challenges[id].authorFp === challenger)!
    const newer = w.define(author, entry, `${CARVE} e.g.: XNU; FreeBSD's kernel ${TRAILER_A17}`)
    expect(newer.accepted, newer.reason).toBe(true)
    const newerId = (newer.event!.payload as { actId: string }).actId
    w.courtRule(newerId, "ACCEPTED")
    const rebase = (body: string) => w.submit(cand("CONTEST_REBASED", challenger, {
      challengeId: cid, targetId: newerId, defect: "DEFINITION_FAILS_TO_CARVE", reasoning: "still fails", replacementSpec: { body },
    }))
    const refused = rebase(`${CARVE} ${TRAILER_A17}`)
    expect(refused.accepted).toBe(false)
    expect(refused.reason).toContain("Law 6b")
    expect(rebase(REVISED_A17).accepted).toBe(true)
  })
  it("refuses a successor whose trailer carries an epoch — an ENTRY draft, a DEFINITION, a rebase — free, with the fix", () => {
    const w = world(); inForce(w, 17)
    const fix = `REPLACE successor refused: ${TRAILER_EPOCH_DROPPED} (Amendment 17)`
    const entryDraft = contestEntry(w, { ...draft, definitionBody: GOOD })
    expect(entryDraft.accepted).toBe(false)
    expect(entryDraft.reason).toContain(fix)
    const events = w.sim.events.length
    const { r, author, challenger, entry } = contestDefinition(w, GOOD)
    expect(r.accepted).toBe(false)
    expect(r.reason).toContain(fix)
    expect(w.sim.events.length).toBeGreaterThan(events) // the setup's own events, and no contest among them
    expect(Object.values(w.sim.state.challenges).some(c => c.authorFp === challenger)).toBe(false)
    // the four-field successor files; a rebase onto a newer head meets the same door
    const head = acceptedDefinitionHead(w.sim.state, entry)!
    const filed = w.submit(cand("CONTEST_FILED", challenger, {
      targetType: "DEFINITION", targetId: head.id, mode: "REPLACE", defect: "DEFINITION_FAILS_TO_CARVE",
      reasoning: "fails to carve", replacementSpec: { body: REVISED_A17 },
    }))
    expect(filed.accepted, filed.reason).toBe(true)
    const cid = Object.keys(w.sim.state.challenges).find(id => w.sim.state.challenges[id].authorFp === challenger)!
    const newer = w.define(author, entry, `${CARVE} e.g.: XNU; FreeBSD's kernel ${TRAILER_A17}`)
    expect(newer.accepted, newer.reason).toBe(true)
    const newerId = (newer.event!.payload as { actId: string }).actId
    w.courtRule(newerId, "ACCEPTED")
    const rebase = (body: string) => w.submit(cand("CONTEST_REBASED", challenger, {
      challengeId: cid, targetId: newerId, defect: "DEFINITION_FAILS_TO_CARVE", reasoning: "still fails", replacementSpec: { body },
    }))
    expect(rebase(GOOD).reason).toContain(fix)
    expect(rebase(REVISED_A17).accepted).toBe(true)
    expect(contestEntry(w, { ...draft, canonicalName: "another-kernel", definitionBody: GOOD_A17 }).accepted).toBe(true)
  })
  it("a REPLACE filed before activation with Amendment 16's trailer seats its successor as filed after it", () => {
    const w = world(); inForce(w, 16)
    const { r, defId } = contestDefinition(w, `${CARVE} ${TRAILER}`)
    expect(r.accepted, r.reason).toBe(true)
    const cid = Object.keys(w.sim.state.challenges).find(id => w.sim.state.challenges[id].targetId === defId)!
    w.activate("amendment-17", AMENDMENT_17)
    expect(w.sim.state.dials[AMENDMENT_17_VERSION]).toBe(1)
    w.courtRule(cid, "ACCEPTED", "CHALLENGE") // upheld
    expect(w.sim.state.challenges[cid].status).toBe("ACCEPTED")
    expect(w.sim.state.acts[`succ:${cid}`]?.status).toBe("ACCEPTED")
  })
  it("(old rule) under Amendment 16 alone a successor's trailer is Amendment 16's: the four-field one refused, as today", () => {
    const w = world(); inForce(w, 16)
    const four = contestEntry(w, { ...draft, definitionBody: `${CARVE} ${TRAILER_A17}` })
    expect(four.reason).toBe(`REPLACE successor refused: a definition ends with the Law 6 trailer: ${TRAILER_SHAPE_A16} — a successor passes the same door as any filing (Amendment 16, Part D)`)
    expect(contestDefinition(w, `${CARVE} ${TRAILER_A17}`).r.reason).toContain(TRAILER_SHAPE_A16)
    expect(contestDefinition(w, GOOD).r.accepted).toBe(true)
  })
  it("(old rule) under Amendment 16 alone a successor without the clause is accepted for judgment", () => {
    const w = world(); inForce(w, 16)
    expect(contestEntry(w, { ...draft, definitionBody: `${CARVE} ${TRAILER}` }).accepted).toBe(true)
    expect(contestDefinition(w, `${CARVE} ${TRAILER}`).r.accepted).toBe(true)
  })
})

describe("Amendment 17 — EXPLICIT_FORM_OF and SUPERSEDES retired for new edges (Part N item 5)", () => {
  const RETIRED = ["EXPLICIT_FORM_OF", "SUPERSEDES"] as const
  const LAWFUL = ["DERIVED_FROM", "DEPENDS_ON", "SERVES", "INSTANCE_OF", "CONTAINS", "NAME_COLLISION_WITH", "SAME_CONSTRUCT_AS"] as const
  const fix = (t: string) => `edge type ${t} is retired: no law defines it (Section III) — file one of the types the laws define: ${LAWFUL.join(", ")}`
  /** an accepted edge of `edgeType`, contested REPLACE by a challenger holding the stake with a successor of `successorType` */
  const contestEdge = (w: World, edgeType: string, successorType: string, before?: () => void) => {
    const author = w.spawnAgent()
    const challenger = w.spawnUser()
    for (let i = 0; i < 4; i++) w.accept(challenger)
    const [a, b, c] = [w.accept(author), w.accept(author), w.accept(author)]
    const filed = w.edge(author, a, b, edgeType)
    expect(filed.accepted, filed.reason).toBe(true)
    const id = (filed.event!.payload as { actId: string }).actId
    w.courtRule(id, "ACCEPTED")
    before?.()
    const r = w.submit(cand("CONTEST_FILED", challenger, {
      targetType: "EDGE", targetId: id, mode: "REPLACE", defect: "MISCLASSIFICATION", reasoning: "wrong type",
      replacementSpec: { fromEntryId: a, toEntryId: c, edgeType: successorType, note: "removal test passes" },
    }))
    return { r, id }
  }

  it("refuses a new edge of either type, free, naming the types the laws define; every lawful type files", () => {
    const w = world(); inForce(w, 17)
    const author = w.spawnAgent()
    const [a, b] = [w.accept(author), w.accept(author)]
    for (const t of RETIRED) {
      const events = w.sim.events.length
      const filing = structuredClone(w.sim.state.actors[author].filing)
      const r = w.edge(author, a, b, t)
      expect(r.accepted).toBe(false)
      expect(r.reason).toBe(`${fix(t)} (Amendment 17)`)
      expect(w.sim.events.length).toBe(events) // not recorded: no FILING_REFUSED, no slot
      expect(w.sim.state.actors[author].filing).toEqual(filing)
    }
    for (const t of ["DERIVED_FROM", "DEPENDS_ON", "SERVES", "CONTAINS"]) expect(w.edge(author, a, b, t).accepted, t).toBe(true)
  })
  it("refuses a REPLACE whose successor edge takes either type, with its challenge; a lawful successor files", () => {
    for (const t of RETIRED) {
      const w = world(); inForce(w, 17)
      const { r } = contestEdge(w, "DEPENDS_ON", t)
      expect(r.accepted).toBe(false)
      expect(r.reason).toBe(`REPLACE successor refused: ${fix(t)} (Amendment 17) — a successor passes the same door as any filing (Amendment 16, Part D)`)
      expect(Object.keys(w.sim.state.challenges)).toEqual([])
    }
    const w = world(); inForce(w, 17)
    expect(contestEdge(w, "DEPENDS_ON", "DERIVED_FROM").r.accepted).toBe(true)
  })
  it("standing edges are untouched: one filed before activation stands, folds and can be replaced by a lawful type after it", () => {
    const w = world(); inForce(w, 16)
    const { r, id } = contestEdge(w, "EXPLICIT_FORM_OF", "DERIVED_FROM", () => w.activate("amendment-17", AMENDMENT_17))
    expect(w.sim.state.dials[AMENDMENT_17_VERSION]).toBe(1)
    expect(w.sim.state.acts[id]).toMatchObject({ edgeType: "EXPLICIT_FORM_OF", status: "ACCEPTED" })
    expect(r.accepted, r.reason).toBe(true)
    const cid = Object.keys(w.sim.state.challenges)[0]
    w.courtRule(cid, "ACCEPTED", "CHALLENGE")
    expect(w.sim.state.acts[`succ:${cid}`]).toMatchObject({ edgeType: "DERIVED_FROM", status: "ACCEPTED" })
  })
  it("(old rule) with the dial absent — before Amendment 16, and under it — both types file, are accepted and seat as successors", () => {
    for (const with16 of [false, true]) {
      const w = world(); if (with16) inForce(w, 16)
      expect(w.sim.state.dials[AMENDMENT_17_VERSION]).toBeUndefined()
      for (const t of RETIRED) {
        const author = w.spawnAgent()
        const r = w.edge(author, w.accept(author), w.accept(author), t)
        expect(r.accepted, r.reason).toBe(true)
        w.courtRule((r.event!.payload as { actId: string }).actId, "ACCEPTED")
        const { r: contest } = contestEdge(w, "DEPENDS_ON", t)
        expect(contest.accepted, contest.reason).toBe(true)
        const cid = Object.keys(w.sim.state.challenges).find(id => w.sim.state.challenges[id].status === "PENDING")!
        w.courtRule(cid, "ACCEPTED", "CHALLENGE")
        expect(w.sim.state.acts[`succ:${cid}`]).toMatchObject({ edgeType: t, status: "ACCEPTED" })
      }
    }
  })
})

describe("Amendment 17 — a REPLACE aimed at an attested act refused at the door (Part O item 3.2)", () => {
  const COIN = 100_000_000n
  /** an accepted entry another player attests, and a challenger holding coins for a raid or a challenge */
  const attested = (w: World) => {
    const author = w.spawnAgent()
    const attester = w.spawnAgent()
    const challenger = w.spawnUser()
    for (let i = 0; i < 4; i++) { w.accept(attester); w.accept(challenger) } // 2 coins each
    const target = w.accept(author)
    w.must(cand("STAKE_PLACED", attester, { targetType: "ENTRY", targetId: target, side: "ATTEST", amountBase: COIN.toString() }))
    return { author, attester, challenger, target }
  }
  const spec = (body: string) => ({ canonicalName: "monolithic-kernel", scopeJustification: "s", definitionBody: body })
  const replace = (w: World, fp: string, target: string, body: string, coins = COIN) => w.submit(cand("CONTEST_FILED", fp, {
    targetType: "ENTRY", targetId: target, mode: "REPLACE", reasoning: "better carving", coinsBase: coins.toString(), replacementSpec: spec(body),
  }))
  const strike = (w: World, fp: string, target: string) => w.submit(cand("CONTEST_FILED", fp, {
    targetType: "ENTRY", targetId: target, mode: "STRIKE", reasoning: "fails", coinsBase: COIN.toString(),
  }))

  it("is the draft's fix text, word for word", () => {
    expect(ATTESTED_REPLACE_REFUSED).toBe("attested: a raid can only strike; use CORRECT for a part, or STRIKE with coins")
  })
  it("refuses it, free: nothing recorded, no coins moved, no raid opened; a STRIKE with coins opens the raid", () => {
    const w = world(); inForce(w, 17)
    const { challenger, target } = attested(w)
    const events = w.sim.events.length
    const balance = w.sim.state.actors[challenger].balanceBase
    const r = replace(w, challenger, target, GOOD_A17)
    expect(r.accepted).toBe(false)
    expect(r.reason).toBe(ATTESTED_REPLACE_REFUSED)
    expect(w.sim.events.length).toBe(events)
    expect(w.sim.state.actors[challenger].balanceBase).toBe(balance)
    expect(Object.keys(w.sim.state.raids)).toEqual([])
    expect(Object.keys(w.sim.state.challenges)).toEqual([])
    const s = strike(w, challenger, target)
    expect(s.accepted, s.reason).toBe(true)
    expect(Object.values(w.sim.state.raids).map(x => x.targetId)).toEqual([target])
  })
  it("refuses it whoever files it, an office included, and while a raid is already live", () => {
    const w = world(); inForce(w, 17)
    const { challenger, target } = attested(w)
    expect(strike(w, challenger, target).accepted).toBe(true)
    const other = w.spawnUser()
    for (let i = 0; i < 4; i++) w.accept(other)
    expect(replace(w, other, target, GOOD_A17).reason).toBe(ATTESTED_REPLACE_REFUSED)
    expect(w.submit(cand("CONTEST_FILED", KEYS.court, { targetType: "ENTRY", targetId: target, mode: "REPLACE", reasoning: "r", replacementSpec: spec(GOOD_A17) })).reason)
      .toBe(ATTESTED_REPLACE_REFUSED)
  })
  it("leaves a REPLACE on an act no one attests on the challenge screen, as before", () => {
    const w = world(); inForce(w, 17)
    const author = w.spawnAgent()
    const challenger = w.spawnUser()
    for (let i = 0; i < 4; i++) w.accept(challenger)
    const target = w.accept(author)
    const r = w.submit(cand("CONTEST_FILED", challenger, { targetType: "ENTRY", targetId: target, mode: "REPLACE", reasoning: "r", replacementSpec: spec(GOOD_A17) }))
    expect(r.accepted, r.reason).toBe(true)
    expect(Object.values(w.sim.state.challenges).map(c => [c.targetId, c.mode])).toEqual([[target, "REPLACE"]])
    expect(Object.keys(w.sim.state.raids)).toEqual([])
  })
  it("(old rule) with the dial absent it is validated and turned into a raid that can only strike, its successor dropped", () => {
    const w = world(); inForce(w, 16)
    const { challenger, target } = attested(w)
    const balance = w.sim.state.actors[challenger].balanceBase
    const r = replace(w, challenger, target, GOOD)
    expect(r.accepted, r.reason).toBe(true)
    expect(Object.keys(w.sim.state.challenges)).toEqual([])
    const raids = Object.values(w.sim.state.raids)
    expect(raids.map(x => [x.targetId, x.status])).toEqual([[target, "SCREEN"]])
    expect(JSON.stringify(raids[0])).not.toContain("monolithic-kernel") // the successor is not kept anywhere
    expect(w.sim.state.actors[challenger].balanceBase).toBe(balance - COIN)
    // and before Amendment 16, the same
    const before = world()
    const b = attested(before)
    expect(replace(before, b.challenger, b.target, "x").accepted).toBe(true)
    expect(Object.values(before.sim.state.raids).map(x => x.targetId)).toEqual([b.target])
  })
})

describe("Amendment 17 — a REPLACE rebased onto an attested head refused (Part O item 3.2; Prospective effect)", () => {
  const COIN = 100_000_000n
  const actIdOf = (r: { event?: { payload: unknown } }) => (r.event!.payload as { actId: string }).actId
  /** a REPLACE challenge on an unattested accepted definition, then a newer accepted head of the same entry */
  const stale = (w: World) => {
    const a17 = w.sim.state.dials[AMENDMENT_17_VERSION] === 1
    const author = w.spawnAgent()
    const challenger = w.spawnUser()
    const attester = w.spawnAgent()
    for (let i = 0; i < 4; i++) { w.accept(challenger); w.accept(attester); w.accept(author) } // 2 coins each
    const entry = w.accept(author)
    const d = w.define(author, entry, a17 ? GOOD_A17 : GOOD)
    expect(d.accepted, d.reason).toBe(true)
    const defId = actIdOf(d)
    w.courtRule(defId, "ACCEPTED")
    w.must(cand("CONTEST_FILED", challenger, {
      targetType: "DEFINITION", targetId: defId, mode: "REPLACE", defect: "DEFINITION_FAILS_TO_CARVE",
      reasoning: "fails to carve", replacementSpec: { body: a17 ? REVISED_A17 : GOOD },
    }))
    const cid = Object.keys(w.sim.state.challenges).find(id => w.sim.state.challenges[id].authorFp === challenger)!
    return { author, challenger, attester, entry, defId, cid }
  }
  const newerHead = (w: World, author: string, entry: string) => {
    const a17 = w.sim.state.dials[AMENDMENT_17_VERSION] === 1
    const d = w.define(author, entry, `${CARVE} e.g.: XNU; FreeBSD's kernel ${a17 ? TRAILER_A17 : TRAILER}`)
    expect(d.accepted, d.reason).toBe(true)
    w.courtRule(actIdOf(d), "ACCEPTED")
    return actIdOf(d)
  }
  const attest = (w: World, fp: string, defId: string) =>
    w.must(cand("STAKE_PLACED", fp, { targetType: "DEFINITION", targetId: defId, side: "ATTEST", amountBase: COIN.toString() }))
  const rebase = (w: World, fp: string, cid: string, targetId: string) => w.submit(cand("CONTEST_REBASED", fp, {
    challengeId: cid, targetId, defect: "DEFINITION_FAILS_TO_CARVE", reasoning: "still fails",
    replacementSpec: { body: w.sim.state.dials[AMENDMENT_17_VERSION] === 1 ? REVISED_A17 : GOOD },
  }))

  it("refuses the rebase onto a head another player attests, free: nothing recorded, the challenge as it stood", () => {
    const w = world(); inForce(w, 17)
    const { author, challenger, attester, entry, defId, cid } = stale(w)
    const head = newerHead(w, author, entry)
    attest(w, attester, head)
    const events = w.sim.events.length
    const balances = [challenger, attester].map(fp => w.sim.state.actors[fp].balanceBase)
    const before = JSON.stringify(w.sim.state.challenges[cid])
    const r = rebase(w, challenger, cid, head)
    expect(r.accepted).toBe(false)
    expect(r.reason).toBe(ATTESTED_REPLACE_REFUSED)
    expect(w.sim.events.length).toBe(events)
    expect([challenger, attester].map(fp => w.sim.state.actors[fp].balanceBase)).toEqual(balances)
    expect(JSON.stringify(w.sim.state.challenges[cid])).toBe(before)
    expect(w.sim.state.challenges[cid].targetId).toBe(defId)
    // the court may still rebase nothing over it either: the refusal is the act's, not the filer's
    expect(rebase(w, KEYS.court, cid, head).reason).toBe(ATTESTED_REPLACE_REFUSED)
  })
  it("admits the rebase onto a head only its author attests (the author's own attestation does not shield)", () => {
    const w = world(); inForce(w, 17)
    const { author, challenger, entry, cid } = stale(w)
    const head = newerHead(w, author, entry)
    attest(w, author, head)
    const r = rebase(w, challenger, cid, head)
    expect(r.accepted, r.reason).toBe(true)
    expect(w.sim.state.challenges[cid]).toMatchObject({ targetId: head, basisHeadId: head, rebaseCount: 1, status: "PENDING" })
    expect(Object.keys(w.sim.state.raids)).toEqual([])
  })
  it("a challenge filed before activation, rebased after it onto an attested head, meets the door then in force", () => {
    const w = world(); inForce(w, 16)
    const { author, challenger, attester, entry, cid } = stale(w)
    w.activate("amendment-17", AMENDMENT_17)
    const head = newerHead(w, author, entry)
    attest(w, attester, head)
    expect(rebase(w, challenger, cid, head).reason).toBe(ATTESTED_REPLACE_REFUSED)
  })
  it("(old rule) with the dial absent the rebase onto an attested head is admitted, as release 49 admits it", () => {
    for (const with16 of [false, true]) {
      const w = world(); if (with16) inForce(w, 16)
      const { author, challenger, attester, entry, cid } = stale(w)
      const head = newerHead(w, author, entry)
      attest(w, attester, head)
      const r = rebase(w, challenger, cid, head)
      expect(r.accepted, r.reason).toBe(true)
      expect(w.sim.state.challenges[cid]).toMatchObject({ targetId: head, basisHeadId: head, rebaseCount: 1, status: "PENDING" })
      expect(Object.keys(w.sim.state.raids)).toEqual([])
    }
  })
})

describe("Amendment 17 — a drafted ENTRY successor carries a referent (Part O item 5)", () => {
  const draft = (extra: Record<string, unknown>) => ({ canonicalName: "monolithic-kernel", scopeJustification: "s", definitionBody: GOOD_A17, ...extra })
  /** an accepted, unattested entry contested REPLACE by a challenger holding the stake */
  const contest = (w: World, spec: Record<string, unknown>) => {
    const author = w.spawnAgent()
    const challenger = w.spawnUser()
    for (let i = 0; i < 4; i++) w.accept(challenger)
    const target = w.accept(author)
    const r = w.submit(cand("CONTEST_FILED", challenger, { targetType: "ENTRY", targetId: target, mode: "REPLACE", reasoning: "r", replacementSpec: spec }))
    const cid = Object.keys(w.sim.state.challenges).find(id => w.sim.state.challenges[id].targetId === target)
    return { r, cid, target }
  }
  const uphold = (w: World, cid: string) => { w.courtRule(cid, "ACCEPTED", "CHALLENGE"); return w.sim.state.acts[`succ:${cid}`] }

  for (const referent of ["CONCEPT", "WORD"] as const) {
    it(`seats a ${referent} successor: stamped on the challenge at filing, set on the seated entry`, () => {
      const w = world(); inForce(w, 17)
      const { r, cid } = contest(w, draft({ referent }))
      expect(r.accepted, r.reason).toBe(true)
      expect(w.sim.state.challenges[cid!].successorReferent).toBe(referent)
      expect(w.sim.state.challenges[cid!].replacementSpec).toEqual(draft({ referent })) // the spec as filed
      expect(uphold(w, cid!)).toMatchObject({ kind: "ENTRY", status: "ACCEPTED", referent })
    })
  }
  it("THING, or no referent, is THING as today: nothing stamped, nothing set", () => {
    for (const extra of [{ referent: "THING" }, {}, { referent: "" }, { referent: 5 }, { referent: null }]) {
      const w = world(); inForce(w, 17)
      const { r, cid } = contest(w, draft(extra))
      expect(r.accepted, `${JSON.stringify(extra)}: ${r.reason}`).toBe(true)
      expect("successorReferent" in w.sim.state.challenges[cid!]).toBe(false)
      expect("referent" in uphold(w, cid!)).toBe(false)
    }
  })
  it("refuses a referent the entry door refuses (Law 3b), free", () => {
    for (const referent of ["concept", "PLACE", "THING "]) {
      const w = world(); inForce(w, 17)
      const events = w.sim.events.length
      const { r } = contest(w, draft({ referent }))
      expect(r.accepted).toBe(false)
      expect(r.reason).toBe("ENTRY replacementSpec referent must be THING, CONCEPT, or WORD (Law 3b) — a drafted successor's referent passes a filing's door (Amendment 17)")
      expect(w.sim.events.length).toBeGreaterThan(events) // the setup's own facts; no contest among them
      expect(Object.keys(w.sim.state.challenges)).toEqual([])
    }
  })
  it("leaves a successor naming an existing entry as it is: no referent read", () => {
    const w = world(); inForce(w, 17)
    const existing = w.accept(w.spawnAgent())
    const { r, cid } = contest(w, { existingEntryId: existing, referent: "WORD" })
    expect(r.accepted, r.reason).toBe(true)
    expect("successorReferent" in w.sim.state.challenges[cid!]).toBe(false)
    w.courtRule(cid!, "ACCEPTED", "CHALLENGE")
    expect("referent" in w.sim.state.acts[existing]).toBe(false)
  })
  it("a REPLACE filed before activation carrying a referent key seats THING after it, as filed", () => {
    const w = world(); inForce(w, 16)
    const { r, cid } = contest(w, draft({ referent: "CONCEPT", definitionBody: GOOD }))
    expect(r.accepted, r.reason).toBe(true)
    w.activate("amendment-17", AMENDMENT_17)
    expect("successorReferent" in w.sim.state.challenges[cid!]).toBe(false)
    expect("referent" in uphold(w, cid!)).toBe(false)
  })
  it("(old rule) with the dial absent a referent key is not read, whatever it holds: kept in the spec, the successor THING", () => {
    for (const with16 of [false, true]) {
      for (const referent of ["CONCEPT", "WORD", "BANANA", 7]) {
        const w = world(); if (with16) inForce(w, 16)
        const { r, cid } = contest(w, draft({ referent, definitionBody: GOOD }))
        expect(r.accepted, r.reason).toBe(true)
        expect(w.sim.state.challenges[cid!].replacementSpec).toMatchObject({ referent })
        expect("successorReferent" in w.sim.state.challenges[cid!]).toBe(false)
        expect("referent" in uphold(w, cid!)).toBe(false)
      }
    }
  })
})

describe("Amendment 17 — a label's tongue (Part M items 1 and 4; decisions 21 and 36)", () => {
  const FIX = "give the label's language code, e.g. `en`"
  const subtag = (code: string) => `a label's tongue is the language alone, without a region or a script (Law 39): write the language alone: \`${code}\``
  const unlisted = (shown: string) => `${shown} is not a language code the IANA Language Subtag Registry lists (File-Date 2024-05-16); a label's tongue is the primary language subtag of BCP 47, two or three letters (Law 39): ${FIX}`

  it("reads the registry copy pinned in the ruleset by its File-Date", () => {
    expect(LANGUAGE_SUBTAG_REGISTRY_FILE_DATE).toBe("2024-05-16")
    expect(LANGUAGE_SUBTAGS.join(" ").split(" ").length).toBe(LANGUAGE_SUBTAG_COUNT)
    expect(LANGUAGE_SUBTAG_COUNT).toBe(8262)
    for (const listed of ["en", "la", "pt", "zh", "haw", "sla", "zxx", "und"]) expect(LANGUAGE_SUBTAGS.join(" ").split(" ")).toContain(listed)
  })
  it("admits a listed primary subtag, two or three letters, its case folded (ISO 639-1, -2, -3 and -5 alike)", () => {
    for (const lang of ["en", "la", "EN", "La", "pt", "zh", "ar", "haw", "yue", "sla", "he", "apc"]) expect(tongueError(lang), lang).toBeNull()
  })
  it("refuses a missing tongue with its fix", () => {
    for (const lang of [undefined, null, "", 7, ["en"], { en: true }]) expect(tongueError(lang)).toBe(TONGUE_MISSING)
    expect(TONGUE_MISSING).toBe(`a separately filed label declares its tongue (Law 39): ${FIX}`)
  })
  it("refuses a region or a script subtag with its fix, never cutting", () => {
    for (const [lang, code] of [["pt-BR", "pt"], ["zh-Hant", "zh"], ["zh-Hant-TW", "zh"], ["EN-us", "en"], ["en_GB", "en"], ["en-", "en"], ["haw-US", "haw"]]) {
      expect(tongueError(lang)).toBe(subtag(code))
    }
  })
  it("refuses the codes for no language, several, an undetermined and an uncoded one, and the private-use range", () => {
    for (const [code, what] of [["zxx", "no linguistic content"], ["mul", "several languages"], ["und", "an undetermined language"], ["mis", "an uncoded language"]]) {
      expect(tongueError(code)).toBe(`\`${code}\` is the registry's code for ${what}, and a label binds a word in one real tongue (Law 39): ${FIX}`)
      expect(tongueError(code.toUpperCase())).toBe(tongueError(code))
      expect(tongueError(`${code}-Latn`)).toBe(tongueError(code)) // no fix that names a refused code
    }
    for (const code of ["qaa", "qab", "qtz", "QMx", "qta"]) {
      expect(tongueError(code)).toBe(`\`${code.toLowerCase()}\` is a private-use code (qaa–qtz), and a label binds a word in one real tongue (Law 39): ${FIX}`)
    }
    expect(tongueError("qu")).toBeNull() // Quechua, beside the range
  })
  it("refuses whatever the registry does not list, naming short values and never echoing long ones", () => {
    for (const lang of ["xx", "eng", "e", "english", "e1", " en", "en ", "é", "i-default", "x-private", "--"]) {
      expect(tongueError(lang), lang).toBe(unlisted(lang.length <= 16 && /^[\x21-\x7e]+$/.test(lang) ? `\`${lang}\`` : "the tongue"))
    }
    expect(tongueError("xx-YY")).toBe(unlisted("`xx-YY`"))
    expect(tongueError("a".repeat(17))).toBe(unlisted("the tongue"))
  })
  describe("the fixes follow BCP 47's canonical forms (RFC 5646 section 4.5; implementation notes, 2026-10-16)", () => {
    const extlang = (code: string) => `a label's tongue is the language alone, and BCP 47 writes an extended language subtag as its own language (Law 39): write the language alone: \`${code}\``
    const deprecated = (code: string, preferred: string) => `\`${code}\` is deprecated in the IANA Language Subtag Registry (File-Date 2024-05-16), which prefers \`${preferred}\` (Law 39): write the language alone: \`${preferred}\``
    const replaced = (tag: string, code: string) => `\`${tag}\` is a tag the IANA Language Subtag Registry (File-Date 2024-05-16) replaces with \`${code}\` (Law 39): write the language alone: \`${code}\``
    it("an extended language subtag is refused with its own primary code, not its prefix", () => {
      for (const [lang, code] of [["zh-yue", "yue"], ["ZH-Yue", "yue"], ["zh_yue", "yue"], ["zh-yue-HK", "yue"], ["zh-cmn-Hans", "cmn"], ["ar-arz", "arz"], ["sgn-ase", "ase"], ["ms-zsm", "zsm"]]) {
        expect(tongueError(lang), lang).toBe(extlang(code))
        expect(tongueError(code), code).toBeNull() // and the fix files
      }
      // an extlang the registry marks deprecated takes its Preferred-Value: ar-ajp → ajp → apc
      expect(tongueError("ar-ajp")).toBe(extlang("apc"))
      // a three-letter subtag that is not an extlang of this prefix is a region-or-script-like extra: the language alone
      for (const [lang, code] of [["en-yue", "en"], ["zh-arz", "zh"], ["zh-419", "zh"]]) expect(tongueError(lang), lang).toBe(`a label's tongue is the language alone, without a region or a script (Law 39): write the language alone: \`${code}\``)
    })
    it("a deprecated code is refused with its Preferred-Value, alone or with a region or a script", () => {
      for (const [lang, code, preferred] of [["iw", "iw", "he"], ["IW", "iw", "he"], ["in", "in", "id"], ["ji", "ji", "yi"], ["jw", "jw", "jv"], ["mo", "mo", "ro"], ["iw-IL", "iw", "he"], ["ajp", "ajp", "apc"], ["drh", "drh", "khk"]]) {
        expect(tongueError(lang), lang).toBe(deprecated(code, preferred))
        expect(tongueError(preferred), preferred).toBeNull()
      }
      // a deprecated code with no Preferred-Value is its own canonical form, and files as BCP 47 leaves it
      for (const lang of ["agp", "ais", "baz"]) expect(tongueError(lang), lang).toBeNull()
    })
    it("a grandfathered or redundant tag the registry replaces is refused with its Preferred-Value's language", () => {
      for (const [lang, code] of [["i-klingon", "tlh"], ["I-Klingon", "tlh"], ["art-lojban", "jbo"], ["zh-min-nan", "nan"], ["zh-guoyu", "cmn"], ["no-bok", "nb"], ["sgn-BE-FR", "sfb"], ["en-GB-oed", "en"], ["sgn-US", "ase"]]) {
        expect(tongueError(lang), lang).toBe(replaced(lang.toLowerCase(), code))
        expect(tongueError(code), code).toBeNull()
      }
      // a grandfathered tag with no Preferred-Value is read as any other value
      expect(tongueError("zh-min")).toBe(`a label's tongue is the language alone, without a region or a script (Law 39): write the language alone: \`zh\``)
    })
    it("every fix it gives is a tongue the door admits", () => {
      const fixOf = (error: string) => /write the language alone: `([a-z]{2,3})`$/.exec(error)?.[1]
      let n = 0
      for (const lang of ["zh-yue", "ar-ajp", "iw", "in-ID", "i-klingon", "zh-min-nan", "sgn-BE-FR", "en-GB-oed", "pt-BR", "zh-Hant-TW"]) {
        const fix = fixOf(tongueError(lang)!)
        expect(fix, lang).toBeDefined()
        expect(tongueError(fix), `${lang} → ${fix}`).toBeNull()
        n++
      }
      expect(n).toBe(10)
    })
  })
  it("is linear and bounded: a megabyte of tongue is refused at once, read no further than its limit", () => {
    const t = Date.now()
    for (const lang of ["e".repeat(1 << 20), `en${"-".repeat(1 << 20)}`, `${"a".repeat(MAX_TONGUE_CHARS)}`, "en-" + "x".repeat(MAX_TONGUE_CHARS)]) {
      expect(tongueError(lang)).toBe(unlisted("the tongue"))
    }
    expect(Date.now() - t).toBeLessThan(1000)
  })

  const label = (w: World, author: string, entryId: string, lang: unknown, text = "kernel-word", extra: Record<string, unknown> = {}) =>
    w.submit(cand("ACT_FILED", author, { actKind: "LABEL", actId: `lbl-${w.sim.events.length}`, contentHash: "ch", entryId, text, ...(lang === undefined ? {} : { lang }), ...extra }))

  it("at the door: a listed code files; every refusal is free — nothing recorded, no slot spent — and carries its fix", () => {
    const w = world({ A7_ACTIVE: true }); inForce(w, 17)
    const author = w.spawnAgent()
    const entry = w.accept(author)
    const before = { events: w.sim.events.length, filing: structuredClone(w.sim.state.actors[author].filing) }
    for (const [lang, said] of [
      [undefined, TONGUE_MISSING], ["", TONGUE_MISSING], ["pt-BR", subtag("pt")], ["und", "registry's code for an undetermined language"],
      ["qaa", "private-use code"], ["xx", unlisted("`xx`")], ["x".repeat(40), unlisted("the tongue")],
    ] as const) {
      const r = label(w, author, entry, lang)
      expect(r.accepted, String(lang)).toBe(false)
      expect(r.reason).toContain(said)
      expect(r.reason!.endsWith(" (Amendment 17)")).toBe(true)
      expect(r.reason).not.toMatch(/already holds|word already held/) // never the charged refusal (protocol-v2 chargedRefusal)
    }
    expect(w.sim.events.length).toBe(before.events)
    expect(w.sim.state.actors[author].filing).toEqual(before.filing)
    for (const lang of ["en", "LA"]) {
      const r = label(w, author, entry, lang, `kernel-${lang.toLowerCase()}`)
      expect(r.accepted, r.reason).toBe(true)
    }
  })
  it("checks the tongue before the word's holder: a held word with a bad tongue is refused free, not charged", () => {
    const w = world({ COLLISION_PETITION_V2: true }); inForce(w, 17)
    const author = w.spawnAgent()
    const [mine, theirs] = [w.accept(author), w.accept(author)]
    const held = (w.sim.state.acts[theirs].nameNorm)!
    const r = label(w, author, mine, "pt-BR", held)
    expect(r.reason).toBe(`${subtag("pt")} (Amendment 17)`)
    const ok = label(w, author, mine, "pt", held)
    expect(ok.reason).toContain("word already held") // the charged refusal, reached only with a lawful tongue
  })
  it("(old rule) with the dial absent the tongue is read as recorded: missing, cut-worthy, regional and non-language codes all file", () => {
    for (const with16 of [false, true]) {
      const w = world(); if (with16) inForce(w, 16)
      const author = w.spawnAgent()
      const entry = w.accept(author)
      let i = 0
      for (const lang of [undefined, "", "pt-br", "und", "zxx", "qaa", "xx", "x".repeat(12), 7, "iw", "zh-yue", "i-klingon"]) {
        const r = label(w, author, entry, lang, `kernel-${i++}`)
        expect(r.accepted, `${String(lang)}: ${r.reason}`).toBe(true)
      }
    }
  })
})

describe("Amendment 17 — a label may be flagged INCOHERENT (Part M item 3; Laws 36, 39)", () => {
  /** an entry, a provisional label on it, and three flaggers with standing (two accepted entries each) */
  const setup = (w: World, dials: "16" | "17", collision = false) => {
    inForce(w, dials === "17" ? 17 : 16)
    const author = w.spawnAgent()
    const entry = w.accept(author)
    const other = w.accept(w.spawnAgent())
    const flaggers = [w.spawnAgent(), w.spawnAgent(), w.spawnAgent()]
    for (const f of flaggers) { w.accept(f); w.accept(f) } // standing above the judging median
    const text = collision ? w.sim.state.acts[other].nameNorm! : "kernel-word"
    const r = w.must(cand("ACT_FILED", author, {
      actKind: "LABEL", actId: "lbl-1", contentHash: "ch", entryId: entry, text, lang: "en",
      ...(collision ? { sense: "the OS core", distinction: "the other names a seed's core" } : {}),
    }))
    return { author, entry, other, flaggers, r }
  }
  const flag = (w: World, fp: string, targetType = "LABEL", targetId = "lbl-1") =>
    w.submit(cand("FLAG_FILED", fp, { targetType, targetId, reasoning: "test text, names nothing" }))

  it("voids a provisional label when the bar is met, no penalty, its markets refunded; the concept may file the word again", () => {
    const w = world(); const { author, entry, flaggers } = setup(w, "17")
    const judge = w.spawnAgent(); w.accept(judge)
    const repBefore = w.sim.state.actors[judge].repMilli
    w.must(cand("VOTE_COMMIT", judge, { targetType: "LABEL", targetId: "lbl-1", commitHash: "0".repeat(64), stakeMilli: "1000" })) // sealed (A16 Part B)
    expect(w.sim.state.actors[judge].openStakeMilli).toBe(1000n)
    for (const f of flaggers.slice(0, 2)) expect(flag(w, f).accepted).toBe(true)
    expect(w.sim.state.acts["lbl-1"].status).toBe("PROVISIONAL")
    const third = flag(w, flaggers[2])
    expect(third.accepted, third.reason).toBe(true)
    expect(w.sim.state.acts["lbl-1"]).toMatchObject({ status: "REJECTED", ruling: { status: "REJECTED", rule: "coherence.v1" } })
    expect(w.sim.state.actors[judge].repMilli).toBe(repBefore)
    expect(w.sim.state.actors[judge].openStakeMilli).toBe(0n)
    expect(w.sim.state.flags["lbl-1"]).toBeUndefined()
    expect(Object.values(w.sim.state.names).flat()).not.toContain("lbl-1") // a void frees nothing: it never held the word
    const again = w.submit(cand("ACT_FILED", author, { actKind: "LABEL", actId: "lbl-2", contentHash: "ch", entryId: entry, text: "kernel-word", lang: "en" }))
    expect(again.accepted, again.reason).toBe(true)
  })
  it("a flag on a label petition voids its derived collision edge with it; the edge itself stays unflaggable", () => {
    const w = world({ COLLISION_PETITION_V2: true }); const { flaggers } = setup(w, "17", true)
    const edge = w.sim.state.acts["collision:lbl-1"]
    expect(edge).toMatchObject({ kind: "EDGE", edgeType: "NAME_COLLISION_WITH", status: "PROVISIONAL", collisionParentId: "lbl-1" })
    expect(flag(w, flaggers[0], "EDGE", "collision:lbl-1").reason).toBe("a declared collision has one coherence target — flag the filing, not its derived edge (Law 39)")
    for (const f of flaggers) expect(flag(w, f).accepted).toBe(true)
    expect(w.sim.state.acts["lbl-1"].status).toBe("REJECTED")
    expect(w.sim.state.acts["collision:lbl-1"]).toMatchObject({ status: "REJECTED", ruling: { status: "REJECTED", rule: "coherence.v1.collision" } })
  })
  it("refuses a flag on the author's own label, and on a kind it does not know", () => {
    const w = world(); const { author, flaggers } = setup(w, "17")
    expect(flag(w, author).reason).toBe("you cannot flag your own act (Law 15)")
    expect(w.submit(cand("FLAG_FILED", flaggers[0], { targetType: "FACET", targetId: "lbl-1", reasoning: "r" })).reason).toBe("target not found")
  })
  it("(old rule) with the dial absent a flag on a label is refused, as release 49 refuses it", () => {
    for (const with16 of [false, true]) {
      const w = world()
      if (!with16) {
        const author = w.spawnAgent(); const entry = w.accept(author); const f = w.spawnAgent(); w.accept(f)
        w.must(cand("ACT_FILED", author, { actKind: "LABEL", actId: "lbl-1", contentHash: "ch", entryId: entry, text: "kernel-word" }))
        expect(flag(w, f).reason).toBe("flags mark entries, definitions, and edges (D10; FACET deleted by the A+A ruling 2026-08-16)")
        continue
      }
      const { flaggers } = setup(w, "16")
      expect(flag(w, flaggers[0]).reason).toBe("flags mark entries, definitions, and edges (D10; FACET deleted by the A+A ruling 2026-08-16)")
      expect(w.sim.state.flags["lbl-1"]).toBeUndefined()
    }
  })
})

describe("Amendment 17 — the author's own attestation does not shield (Part O item 4; decision 33)", () => {
  const COIN = 100_000_000n
  const STAKE = 2n * COIN // CHALLENGE_STAKE_BASE, burned at filing
  const key = (target: string) => `ENTRY:${target}`
  /** an accepted entry its author attests with one coin; a challenger and three judges (one a seated human) */
  const selfAttested = (w: World) => {
    const author = w.spawnAgent()
    const challenger = w.spawnUser()
    for (let i = 0; i < 4; i++) { w.accept(author); w.accept(challenger) } // 2 coins each
    const target = w.accept(author)
    w.must(cand("STAKE_PLACED", author, { targetType: "ENTRY", targetId: target, side: "ATTEST", amountBase: COIN.toString() }))
    return { author, challenger, target }
  }
  const contest = (w: World, fp: string, target: string, extra: Record<string, unknown> = {}) =>
    w.submit(cand("CONTEST_FILED", fp, { targetType: "ENTRY", targetId: target, mode: "STRIKE", reasoning: "fails to carve", ...extra }))
  const challengeOn = (w: World, target: string) => Object.values(w.sim.state.challenges).find(c => c.targetId === target && c.status === "PENDING")!
  /** the screen's judges: two agents and a seated human, with standing (seated before any balance is read) */
  const judges = (w: World) => {
    const js = [w.spawnAgent(), w.spawnAgent(), w.spawnUser()]
    for (const j of js) w.accept(j)
    return js
  }
  /** the screen's own verdict: the three cross the quorum with concurrence */
  const screen = (w: World, js: string[], cid: string, dir: "ADVANCE" | "STRIKE") => {
    let last
    for (const j of js) last = w.must(cand("VOTE_CAST", j, { targetType: "CHALLENGE", targetId: cid, vote: dir, stakeMilli: "1000" }))
    return last!
  }
  const money = (w: World, fps: string[]) => ({
    balances: fps.map(fp => w.sim.state.actors[fp].balanceBase),
    escrow: w.sim.state.supply.escrowPoolBase, minted: w.sim.state.supply.coinMintedBase, burned: w.sim.state.supply.coinBurnedBase,
  })

  it("routes a contest on an act only its author attests to the challenge screen: the burn, no coins asked, no raid", () => {
    const w = world(); inForce(w, 17)
    const { author, challenger, target } = selfAttested(w)
    const before = money(w, [author, challenger])
    const r = contest(w, challenger, target)
    expect(r.accepted, r.reason).toBe(true)
    expect(Object.keys(w.sim.state.raids)).toEqual([])
    const c = challengeOn(w, target)
    expect(c).toMatchObject({ mode: "STRIKE", authorAttestRefund: true })
    const after = money(w, [author, challenger])
    expect(after.balances).toEqual([before.balances[0], before.balances[1] - STAKE])
    expect(after.burned).toBe(before.burned + STAKE)
    expect(after.escrow).toBe(before.escrow)
    // a REPLACE on it is heard on the screen too, not refused as attested (Part O item 3.2 reads the same route)
    const w2 = world(); inForce(w2, 17)
    const s2 = selfAttested(w2)
    const rep = contest(w2, s2.challenger, s2.target, { mode: "REPLACE", replacementSpec: { canonicalName: "monolithic-kernel", scopeJustification: "s", definitionBody: GOOD_A17 } })
    expect(rep.accepted, rep.reason).toBe(true)
    expect(challengeOn(w2, s2.target).mode).toBe("REPLACE")
  })
  it("still routes to a raid once another player attests, the author's stake beside theirs", () => {
    const w = world(); inForce(w, 17)
    const { challenger, target } = selfAttested(w)
    const other = w.spawnAgent()
    for (let i = 0; i < 2; i++) w.accept(other)
    w.must(cand("STAKE_PLACED", other, { targetType: "ENTRY", targetId: target, side: "ATTEST", amountBase: COIN.toString() }))
    expect(contest(w, challenger, target).reason).toBe("attested target — contesting it stakes coins against the attester pool; pass coinsBase ≥ 1 coin")
    expect(contest(w, challenger, target, { coinsBase: COIN.toString() }).accepted).toBe(true)
    expect(Object.values(w.sim.state.raids).map(r => r.targetId)).toEqual([target])
    expect(Object.keys(w.sim.state.challenges)).toEqual([])
  })

  for (const path of ["the screen's verdict", "the court's COURT_RULING"] as const) {
    for (const mode of ["STRIKE", "REPLACE"] as const) {
      it(`upheld ${mode} by ${path}: the author's own open attestation refunded to the base unit, from escrow, nothing minted for it; a later attester's forfeits as before`, () => {
        const w = world(); inForce(w, 17)
        const { author, challenger, target } = selfAttested(w)
        const extra = mode === "REPLACE" ? { mode, replacementSpec: { canonicalName: "monolithic-kernel", scopeJustification: "s", definitionBody: GOOD_A17 } } : {}
        expect(contest(w, challenger, target, extra).accepted).toBe(true)
        const c = challengeOn(w, target)
        // another player attests while the screen runs: theirs forfeits, as the 2026-08-10 fix settles it
        const late = w.spawnAgent()
        for (let i = 0; i < 2; i++) w.accept(late)
        w.must(cand("STAKE_PLACED", late, { targetType: "ENTRY", targetId: target, side: "ATTEST", amountBase: (COIN / 2n).toString() }))
        // and the author attests again: both of the author's stakes come back
        w.must(cand("STAKE_PLACED", author, { targetType: "ENTRY", targetId: target, side: "ATTEST", amountBase: (COIN / 4n + 7n).toString() }))
        const own = COIN + COIN / 4n + 7n
        const js = judges(w)
        const before = money(w, [author, late])
        const award = 5n * COIN // CHALLENGE_UPHELD_COIN_BASE
        const r = path === "the court's COURT_RULING" ? w.courtRule(c.id, "ACCEPTED", "CHALLENGE") : screen(w, js, c.id, "ADVANCE")
        expect(w.sim.state.challenges[c.id].status).toBe("ACCEPTED")
        const after = money(w, [author, late])
        expect(after.balances[0]).toBe(before.balances[0] + own) // the author's stakes, exactly
        expect(after.balances[1]).toBe(before.balances[1]) // forfeit, as before
        expect(after.escrow).toBe(before.escrow - own) // the late stake stays in escrow
        const refunds = r.outcome!.fx!.filter(f => f.t === "coin-credit" && (f as { reason: string }).reason === "AUTHOR_ATTEST_REFUND")
        expect(refunds).toEqual([
          { t: "coin-credit", fp: author, amountBase: COIN, reason: "AUTHOR_ATTEST_REFUND", ref: key(target) },
          { t: "coin-credit", fp: author, amountBase: COIN / 4n + 7n, reason: "AUTHOR_ATTEST_REFUND", ref: key(target) },
        ])
        // the mint is the challenger's award and, for a REPLACE, the successor's settled quarters — never the refund
        const mintedNow = after.minted - before.minted
        expect(mintedNow).toBe(mode === "STRIKE" ? award : award + COIN / 2n + COIN)
        expect(r.outcome!.notes.join("\n")).toContain(`the author's own attestations refunded, ${own} base (Amendment 17, Part O item 4)`)
        const stakes = w.sim.state.stakes[key(target)]
        expect(stakes.map(s => [s.fp, s.status, s.payoutBase])).toEqual([
          [author, "SETTLED", COIN], [late, "SETTLED", 0n], [author, "SETTLED", COIN / 4n + 7n],
        ])
      })
    }
  }
  it("a dismissed challenge refunds nothing: the author's attestation stays open, the burn stays burned", () => {
    for (const path of ["screen", "court"]) {
      const w = world(); inForce(w, 17)
      const { author, challenger, target } = selfAttested(w)
      contest(w, challenger, target)
      const c = challengeOn(w, target)
      const js = judges(w)
      const before = money(w, [author, challenger])
      if (path === "court") w.courtRule(c.id, "REJECTED", "CHALLENGE"); else screen(w, js, c.id, "STRIKE")
      expect(w.sim.state.challenges[c.id].status).toBe("REJECTED")
      expect(money(w, [author, challenger]).balances).toEqual(before.balances)
      expect(w.sim.state.stakes[key(target)].map(s => s.status)).toEqual(["OPEN"])
    }
  })
  it("a challenge that lapses (Law 31e) refunds the burn as before and leaves the author's attestation open", () => {
    const w = world(); inForce(w, 17)
    const { author, challenger, target } = selfAttested(w)
    contest(w, challenger, target)
    const c = challengeOn(w, target)
    const before = money(w, [author, challenger])
    w.sim.tick(new Date(Date.parse(w.sim.state.ts) + 8 * DAY).toISOString())
    expect(w.sim.state.challenges[c.id].status).toBe("EXPIRED")
    expect(money(w, [author, challenger]).balances).toEqual([before.balances[0], before.balances[1] + STAKE])
    expect(w.sim.state.stakes[key(target)].map(s => s.status)).toEqual(["OPEN"])
  })
  it("a contest filed before activation is routed as filed and ruled as filed: no stamp, the author's late attestation forfeits", () => {
    const w = world(); inForce(w, 16)
    const author = w.spawnAgent()
    const challenger = w.spawnUser()
    for (let i = 0; i < 4; i++) { w.accept(author); w.accept(challenger) }
    const target = w.accept(author)
    expect(contest(w, challenger, target).accepted).toBe(true) // unattested: the screen
    const c = challengeOn(w, target)
    w.must(cand("STAKE_PLACED", author, { targetType: "ENTRY", targetId: target, side: "ATTEST", amountBase: COIN.toString() }))
    w.activate("amendment-17", AMENDMENT_17)
    expect("authorAttestRefund" in w.sim.state.challenges[c.id]).toBe(false)
    const before = money(w, [author])
    w.courtRule(c.id, "ACCEPTED", "CHALLENGE")
    expect(money(w, [author]).balances).toEqual(before.balances)
    expect(w.sim.state.stakes[key(target)].map(s => [s.status, s.payoutBase])).toEqual([["SETTLED", 0n]])
  })
  it("a raid opened before activation on an act only its author attests runs on; a new contest beside it is refused, free", () => {
    const w = world(); inForce(w, 16)
    const { challenger, target } = selfAttested(w)
    expect(contest(w, challenger, target, { coinsBase: COIN.toString() }).accepted).toBe(true) // a raid, as filed
    const raid = Object.values(w.sim.state.raids)[0]
    w.activate("amendment-17", AMENDMENT_17)
    const other = w.spawnUser()
    for (let i = 0; i < 4; i++) w.accept(other)
    const events = w.sim.events.length
    const balance = w.sim.state.actors[other].balanceBase
    for (const extra of [{}, { coinsBase: COIN.toString() }]) expect(contest(w, other, target, extra).reason).toBe(RAID_RUNS_ON)
    expect(w.sim.events.length).toBe(events)
    expect(w.sim.state.actors[other].balanceBase).toBe(balance)
    expect(w.sim.state.raids[raid.id].status).toBe("SCREEN")
    expect(Object.keys(w.sim.state.challenges)).toEqual([])
  })
  /** a raid opened under Amendment 16 on an act only its author attests, advanced to COALITION by its screen */
  const coalition = (w: World) => {
    inForce(w, 16)
    const { challenger, target } = selfAttested(w)
    expect(contest(w, challenger, target, { coinsBase: COIN.toString() }).accepted).toBe(true)
    const raid = Object.values(w.sim.state.raids)[0].id
    for (const j of judges(w)) w.must(cand("VOTE_CAST", j, { targetType: "RAID", targetId: raid, vote: "ADVANCE", stakeMilli: "1000" }))
    expect(w.sim.state.raids[raid].status).toBe("COALITION") // one raider, short of K
    const other = w.spawnUser()
    for (let i = 0; i < 4; i++) w.accept(other)
    /** a contest filed `ms` after the coalition formed, with no TICK between */
    const at = (ms: number, extra: Record<string, unknown> = {}) => w.sim.submit(
      cand("CONTEST_FILED", other, { targetType: "ENTRY", targetId: target, mode: "STRIKE", reasoning: "fails to carve", ...extra }),
      new Date(Date.parse(w.sim.state.raids[raid].advancedTs!) + ms).toISOString(),
    )
    return { challenger, target, raid, other, at }
  }
  it("a coalition past its TTL that no TICK has swept does not refuse a contest: the door counts what the join-sweep leaves", () => {
    const w = world()
    const { challenger, target, raid, other, at } = coalition(w)
    w.activate("amendment-17", AMENDMENT_17)
    const raiderBefore = w.sim.state.actors[challenger].balanceBase
    expect(at(7 * DAY - 1).reason).toBe(RAID_RUNS_ON) // within the TTL it runs on
    expect(w.sim.state.raids[raid].status).toBe("COALITION")
    const r = at(7 * DAY)
    expect(r.accepted, r.reason).toBe(true)
    expect(checkInvariants(w.sim.state as never)).toEqual([])
    expect(r.outcome!.notes.join("\n")).toContain(`raid ${raid} EXPIRED`)
    expect(w.sim.state.raids[raid].status).toBe("EXPIRED")
    expect(w.sim.state.actors[challenger].balanceBase).toBe(raiderBefore + COIN) // the co-raider refunded, as on a TICK
    expect(challengeOn(w, target)).toMatchObject({ mode: "STRIKE", authorFp: other, authorAttestRefund: true })
    expect(Object.values(w.sim.state.raids).filter(x => x.status !== "EXPIRED")).toEqual([])
  })
  it("(old rule) with the dial absent a contest beside a coalition past its TTL is routed exactly as the 5b95185d ruleset routes it", () => {
    const run = (w: World) => {
      const { target, raid, at } = coalition(w)
      const decisions = [at(7 * DAY - 1), at(7 * DAY), at(7 * DAY, { coinsBase: COIN.toString() })].map(r => ({ accepted: r.accepted, reason: r.reason }))
      return { decisions, target, raid }
    }
    const now = world()
    const then = world(undefined, g => new LogSimA16(g as never) as unknown as Sim)
    const a = run(now), b = run(then)
    expect(a.decisions).toEqual(b.decisions)
    expect(now.sim.events.map(e => e.hash)).toEqual(then.sim.events.map(e => e.hash))
    expect(stateHashOf(now.sim.state)).toBe(stateHashOf(then.sim.state))
    // the author's own attestation routes to a raid: no coins refused; with coins the stale coalition expires
    // and a new raid opens on the same target
    expect(a.decisions.map(d => d.accepted)).toEqual([false, false, true])
    expect(a.decisions[0].reason).toBe("attested target — contesting it stakes coins against the attester pool; pass coinsBase ≥ 1 coin")
    expect(now.sim.state.raids[a.raid].status).toBe("EXPIRED")
    expect(Object.values(now.sim.state.raids).filter(x => x.targetId === a.target).map(x => x.status)).toEqual(["EXPIRED", "SCREEN"])
  })
  it("(old rule) with the dial absent any open attestation routes to a raid, the author's own included, and an upheld challenge forfeits it", () => {
    for (const with16 of [false, true]) {
      const w = world(); if (with16) inForce(w, 16)
      const { author, challenger, target } = selfAttested(w)
      expect(contest(w, challenger, target).reason).toBe("attested target — contesting it stakes coins against the attester pool; pass coinsBase ≥ 1 coin")
      expect(contest(w, challenger, target, { coinsBase: COIN.toString() }).accepted).toBe(true)
      expect(Object.values(w.sim.state.raids).map(r => [r.targetId, r.status])).toEqual([[target, "SCREEN"]])
      expect(Object.keys(w.sim.state.challenges)).toEqual([])
      // a challenge filed while unattested, the author attesting after: upheld, the author's stake forfeits
      for (let i = 0; i < 4; i++) w.accept(challenger)
      const t2 = w.accept(author)
      expect(contest(w, challenger, t2).accepted).toBe(true)
      const c = challengeOn(w, t2)
      w.must(cand("STAKE_PLACED", author, { targetType: "ENTRY", targetId: t2, side: "ATTEST", amountBase: (COIN / 2n).toString() }))
      const before = money(w, [author])
      w.courtRule(c.id, "ACCEPTED", "CHALLENGE")
      expect(money(w, [author]).balances).toEqual(before.balances)
      expect(w.sim.state.stakes[key(t2)].map(s => [s.status, s.payoutBase])).toEqual([["SETTLED", 0n]])
    }
  })
})

describe("Amendment 17 with its dial absent folds exactly as the Amendment 16 ruleset (5b95185d)", () => {
  /**
   * The same commands, at the same times, through this reducer and through the retained ruleset that
   * production runs: every decision, every sealed event and the state hash after each step agree. The
   * script exercises everything this amendment touches — definitions with and without a clause, malformed
   * clauses, Law 5's first definition, REPLACE successors and a rebase — under Amendment 16, and also
   * before it.
   */
  const script = (w: World, with16: boolean) => {
    if (with16) inForce(w, 16)
    const author = w.spawnAgent()
    const challenger = w.spawnUser()
    for (let i = 0; i < 24; i++) w.accept(challenger) // coins for the raids and every challenge below
    const entry = w.accept(author)
    const bodies = [
      `${CARVE} ${TRAILER}`, GOOD, `${CARVE} e.g.: one ${TRAILER}`, `${CARVE} e.g.: a | b ${TRAILER}`,
      `${CARVE} e.g.: ${"x".repeat(200)}; y ${TRAILER}`, "no trailer, e.g.: a; b", `${CARVE} e.g.: a; b; not: c ${TRAILER}`,
      // Amendment 17's four-field trailer, with and without the clause, and faulty five-field trailers
      `${CARVE} ${TRAILER_A17}`, GOOD_A17, `${CARVE} [formal: x | substrate: mind | horizon: hours | explicit: no | epoch: early]`,
      `${CARVE} [formal: x | substrate: language | horizon: hours | explicit: no]`,
    ]
    const decisions: Array<{ accepted: boolean; reason?: string }> = []
    for (const body of bodies) {
      const r = w.define(author, entry, body)
      decisions.push({ accepted: r.accepted, reason: r.reason })
      if (r.accepted) w.courtRule((r.event!.payload as { actId: string }).actId, "ACCEPTED")
    }
    const [e1, e2, e3] = [w.accept(author), w.accept(author), w.accept(author)]
    for (const edgeType of ["EXPLICIT_FORM_OF", "SUPERSEDES", "DEPENDS_ON"]) {
      const r = w.edge(author, e1, e2, edgeType)
      decisions.push({ accepted: r.accepted, reason: r.reason })
      if (r.accepted) w.courtRule((r.event!.payload as { actId: string }).actId, "ACCEPTED")
    }
    const plain = Object.values(w.sim.state.acts).find(a => a.kind === "EDGE" && a.edgeType === "DEPENDS_ON" && a.status === "ACCEPTED")!
    for (const edgeType of ["SUPERSEDES", "EXPLICIT_FORM_OF"]) {
      const r = w.submit(cand("CONTEST_FILED", challenger, { targetType: "EDGE", targetId: plain.id, mode: "REPLACE", reasoning: "r", replacementSpec: { fromEntryId: e1, toEntryId: e3, edgeType } }))
      decisions.push({ accepted: r.accepted, reason: r.reason })
    }
    // an attested entry contested REPLACE with coins: a raid, as recorded twelve times
    const held = w.accept(author)
    const attester = w.spawnAgent()
    for (let i = 0; i < 4; i++) w.accept(attester)
    w.must(cand("STAKE_PLACED", attester, { targetType: "ENTRY", targetId: held, side: "ATTEST", amountBase: "100000000" }))
    for (const definitionBody of [GOOD, GOOD_A17]) {
      const r = w.submit(cand("CONTEST_FILED", challenger, { targetType: "ENTRY", targetId: held, mode: "REPLACE", reasoning: "r", coinsBase: "100000000", replacementSpec: { canonicalName: "held-kernel", scopeJustification: "s", definitionBody } }))
      decisions.push({ accepted: r.accepted, reason: r.reason })
    }
    const target = w.accept(author)
    for (const definitionBody of [`${CARVE} ${TRAILER}`, GOOD, "x", GOOD_A17, `${CARVE} ${TRAILER_A17}`]) {
      const r = w.submit(cand("CONTEST_FILED", challenger, { targetType: "ENTRY", targetId: target, mode: "REPLACE", reasoning: "r", replacementSpec: { canonicalName: "monolithic-kernel", scopeJustification: "s", definitionBody, referent: "CONCEPT" } }))
      decisions.push({ accepted: r.accepted, reason: r.reason })
    }
    // an ACT_FILED ENTRY fact carrying Amendment 17's `definition` key, at the fact door (fold/validate, the v1
    // path): with the dial absent the fold does not read the key — the entry files alone, as the ruleset in force
    // files it (no recorded event carries the key). The v2 COMMAND carrying it is a different path: decideV2 with
    // the dial absent refuses it whole (ONE_FILING_NOT_IN_FORCE), tested under "before the amendment is in force (item 8)" below.
    const keyed = w.submit(cand("ACT_FILED", author, {
      actKind: "ENTRY", actId: "keyed-entry", contentHash: "ch", name: "keyed-construct", scope: "s",
      definition: { actId: "keyed-def", contentHash: "dh", body: GOOD_A17 },
    }))
    decisions.push({ accepted: keyed.accepted, reason: keyed.reason })
    expect(w.sim.state.acts["keyed-def"]).toBeUndefined()
    // labels in every tongue Amendment 17 refuses, and a flag on one: filed and refused exactly as recorded
    let n = 0
    for (const lang of [undefined, "", "pt-BR", "und", "qaa", "xx", "x".repeat(40), "en", 7]) {
      const r = w.submit(cand("ACT_FILED", author, { actKind: "LABEL", actId: `lbl-${n}`, contentHash: "ch", entryId: entry, text: `kernel-${n++}`, ...(lang === undefined ? {} : { lang }) }))
      decisions.push({ accepted: r.accepted, reason: r.reason })
    }
    const f = w.submit(cand("FLAG_FILED", challenger, { targetType: "LABEL", targetId: "lbl-0", reasoning: "names nothing" }))
    decisions.push({ accepted: f.accepted, reason: f.reason })
    // a correction (Part O item 2): an unknown mode with the dial absent, refused exactly as the ruleset in force refuses it
    for (const extra of [{}, { defect: "MISCLASSIFICATION" }, { correction: { part: "referent", value: "CONCEPT" } }]) {
      const r = w.submit(cand("CONTEST_FILED", challenger, { targetType: "ENTRY", targetId: entry, mode: "CORRECT", reasoning: "[2 referent]", ...extra }))
      decisions.push({ accepted: r.accepted, reason: r.reason })
    }
    // an act only its author attests: contested without coins and with them, and a challenge it is attested
    // under by its author after filing, upheld — routed and settled exactly as recorded
    const own = w.accept(author)
    w.must(cand("STAKE_PLACED", author, { targetType: "ENTRY", targetId: own, side: "ATTEST", amountBase: "100000000" }))
    for (const extra of [{}, { coinsBase: "100000000" }]) {
      const r = w.submit(cand("CONTEST_FILED", challenger, { targetType: "ENTRY", targetId: own, mode: "STRIKE", reasoning: "r", ...extra }))
      decisions.push({ accepted: r.accepted, reason: r.reason })
    }
    const late = w.accept(author)
    w.must(cand("CONTEST_FILED", challenger, { targetType: "ENTRY", targetId: late, mode: "STRIKE", reasoning: "r" }))
    w.must(cand("STAKE_PLACED", author, { targetType: "ENTRY", targetId: late, side: "ATTEST", amountBase: "60000000" }))
    w.courtRule(Object.values(w.sim.state.challenges).find(c => c.targetId === late)!.id, "ACCEPTED", "CHALLENGE")
    // a successor whose spec carries a referent key, seated: THING, exactly as the ruleset in force seats it
    const live = Object.values(w.sim.state.challenges).find(c => c.targetId === target && c.status === "PENDING")
    expect(live, "a REPLACE is live to seat").toBeDefined()
    w.courtRule(live!.id, "ACCEPTED", "CHALLENGE")
    expect(w.sim.state.acts[`succ:${live!.id}`]?.status).toBe("ACCEPTED")
    // a REPLACE rebased onto a newer head another player attests: admitted, the challenge stays on the screen
    const re = w.accept(author)
    const idOf = (r: { event?: { payload: unknown } }) => (r.event!.payload as { actId: string }).actId
    const d1 = w.define(author, re, GOOD)
    w.courtRule(idOf(d1), "ACCEPTED")
    w.must(cand("CONTEST_FILED", challenger, { targetType: "DEFINITION", targetId: idOf(d1), mode: "REPLACE", reasoning: "r", replacementSpec: { body: GOOD } }))
    const d2 = w.define(author, re, `${CARVE} e.g.: XNU; FreeBSD's kernel ${TRAILER}`)
    w.courtRule(idOf(d2), "ACCEPTED")
    w.must(cand("STAKE_PLACED", attester, { targetType: "DEFINITION", targetId: idOf(d2), side: "ATTEST", amountBase: "100000000" }))
    const staleId = Object.values(w.sim.state.challenges).find(c => c.targetId === idOf(d1) && c.status === "PENDING")!.id
    const rb = w.submit(cand("CONTEST_REBASED", challenger, { challengeId: staleId, targetId: idOf(d2), reasoning: "still fails", replacementSpec: { body: GOOD } }))
    expect(rb.accepted, rb.reason).toBe(true)
    decisions.push({ accepted: rb.accepted, reason: rb.reason })
    w.tick()
    return decisions
  }

  for (const with16 of [true, false]) {
    it(`${with16 ? "under Amendment 16" : "before Amendment 16"}: identical decisions, events and state hash`, () => {
      const now = world()
      const then = world(undefined, g => new LogSimA16(g as never) as unknown as Sim)
      expect(script(now, with16)).toEqual(script(then, with16))
      expect(now.sim.events.length).toBe(then.sim.events.length)
      expect(now.sim.events.map(e => e.hash)).toEqual(then.sim.events.map(e => e.hash))
      expect(stateHashOf(now.sim.state)).toBe(stateHashOf(then.sim.state))
      expect(now.sim.state.dials[AMENDMENT_17_VERSION]).toBeUndefined()
    })
  }
})


describe("Amendment 17 — one filing (Part K items 1 to 5; Law 5)", () => {
  const COIN = 100_000_000n
  const SLOW = { A7_ACTIVE: true, FILING_REGEN_MS: 10 * DAY } // no slot regenerates during a test
  /** The one call's payload: an entry carrying its first definition. */
  const one = (actId: string, name: string, body = GOOD_A17, extra: Record<string, unknown> = {}) => ({
    actKind: "ENTRY", actId, contentHash: `ch-${actId}`, name, scope: "s",
    definition: { actId: `${actId}-def`, contentHash: `dh-${actId}`, body }, ...extra,
  })
  const file = (w: World, author: string, payload: Record<string, unknown>) => w.submit(cand("ACT_FILED", author, payload))
  const command = (actor: string, payload: Record<string, unknown>, id = "c"): CommandEnvelopeV2 =>
    ({ protocol: 2, id, command: "FileAct", v: 1, actor, payload, sig: "fixture" })
  const later = (w: World) => new Date(Date.parse(w.sim.state.ts) + 60_000).toISOString()
  const decide = (w: World, actor: string, payload: Record<string, unknown>) => decideV2(w.sim.state, command(actor, payload), later(w))
  const slots = (w: World, fp: string) => w.sim.state.actors[fp].filing!.slots
  /** Two judges with standing, who can attest one coin each. */
  const judges = (w: World) => {
    const js = [w.spawnAgent(), w.spawnAgent()]
    for (const j of js) { w.accept(j); w.accept(j) }
    return js
  }

  describe("the door (item 3), with the amendment in force", () => {
    it("files the entry with its definition as one act: one slot, one in-flight place, the definition its dependent", () => {
      const w = world({ ...SLOW, INFLIGHT_CAP: 2 }); inForce(w, 17)
      const author = w.spawnAgent()
      const before = slots(w, author)
      const d = decide(w, author, one("e1", "first-construct"))
      expect(d.accepted, d.reason).toBe(true)
      expect(d.facts).toHaveLength(1) // one fact: the entry, carrying its definition
      expect((d.facts[0].payload.definition as { body: string }).body).toBe(GOOD_A17)
      const r = file(w, author, one("e1", "first-construct"))
      expect(r.accepted, r.reason).toBe(true)
      expect(w.sim.state.acts.e1).toMatchObject({ kind: "ENTRY", status: "PROVISIONAL", filingDefinitionId: "e1-def" })
      expect(w.sim.state.acts["e1-def"]).toMatchObject({
        kind: "DEFINITION", status: "PROVISIONAL", entryId: "e1", version: 1, filingParentId: "e1", contentHash: "dh-e1", authorFp: author,
      })
      expect(slots(w, author)).toBe(before - 1)
      // a filing counts once: a second fits the cap of 2 (two acts each would have needed four places)
      expect(file(w, author, one("e2", "second-construct")).accepted).toBe(true)
      expect(slots(w, author)).toBe(before - 2)
      expect(file(w, author, one("e3", "third-construct")).reason).toBe("in-flight cap reached — judge instead (A7 7C.2)")
    })
    it("refuses an entry filed without its definition, free, with its fix", () => {
      const w = world(SLOW); inForce(w, 17)
      const author = w.spawnAgent()
      const bare = { actKind: "ENTRY", actId: "bare", contentHash: "ch", name: "bare-construct", scope: "s" }
      expect(decide(w, author, bare)).toEqual({ accepted: false, reason: ONE_FILING_NEEDS_DEFINITION, facts: [] })
      const events = w.sim.events.length
      expect(file(w, author, bare).reason).toBe(ONE_FILING_NEEDS_DEFINITION)
      expect(w.sim.events.length).toBe(events)
    })
    it("checks the budget, then the entry's form, then the definition's form, then the record", () => {
      const w = world({ ...SLOW, FILING_CAP: 1 }); inForce(w, 17)
      const author = w.spawnAgent()
      // all four wrong: the budget speaks (the author's one slot spent first)
      expect(file(w, author, one("spend", "spend-construct")).accepted).toBe(true)
      expect(decide(w, author, one("x", "Bad Name!", `${CARVE} ${TRAILER}`)).reason).toBe("no filing slots — they regenerate on a fixed cadence (A7 7C)")
      const w2 = world(SLOW); inForce(w2, 17)
      const a2 = w2.spawnAgent()
      const h2 = w2.spawnAgent(); w2.accept(h2)
      const name2 = Object.values(w2.sim.state.acts).find(a => a.kind === "ENTRY")!.nameNorm!
      // the entry's form before the definition's
      expect(decide(w2, a2, one("x", "Bad Name!", `${CARVE} ${TRAILER}`)).reason).toContain("Law 12")
      // the definition's form before the record: a held name with a bad definition is refused free, not charged
      const heldBad = decide(w2, a2, one("x", name2, `${CARVE} ${TRAILER}`))
      expect(heldBad).toEqual({ accepted: false, reason: `${TRAILER_EPOCH_DROPPED} (Amendment 17)`, facts: [] })
      expect(decide(w2, a2, one("x", name2, `${CARVE} ${TRAILER_A17}`)).reason).toContain("Law 6b")
      // every part well formed and the name held without a petition: charged once, one slot (Law 28)
      const charged = decide(w2, a2, one("x", name2))
      expect(charged.accepted).toBe(false)
      expect(charged.charged).toBe(true)
      expect(charged.reason).toContain("name already held")
      expect(charged.facts).toEqual([{ kind: "FILING_REFUSED", v: 1, actor: a2, payload: { actKind: "ENTRY", reason: charged.reason } }])
      const before = slots(w2, a2)
      w2.must(cand("FILING_REFUSED", a2, charged.facts[0].payload))
      expect(slots(w2, a2)).toBe(before - 1)
    })
    it("never charges a definition-form refusal, even one quoting the words of a held-name refusal (review of item 3)", () => {
      const w = world(SLOW); inForce(w, 17)
      const author = w.spawnAgent()
      const holder = w.spawnAgent(); w.accept(holder)
      const held = Object.values(w.sim.state.acts).find(a => a.kind === "ENTRY")!.nameNorm!
      const trailer = (substrate: string, horizon: string, explicit: string) =>
        `[formal: nucleus systematis | substrate: ${substrate} | horizon: ${horizon} | explicit: ${explicit}]`
      const quoting: Record<string, string> = {
        substrate: `${CARVE}\n${CLAUSE}\n${trailer("already held", "generations", "yes")}`,
        horizon: `${CARVE}\n${CLAUSE}\n${trailer("matter", "pass a sense", "yes")}`,
        explicit: `${CARVE}\n${CLAUSE}\n${trailer("matter", "generations", "already held")}`,
        duplicateExample: `${CARVE}\ne.g.: pass a sense; pass a sense\n${TRAILER_A17}`,
      }
      const before = slots(w, author)
      for (const [label, body] of Object.entries(quoting)) {
        for (const name of ["never-held-construct", held]) { // whether the entry's name is free or held (item 3)
          const d = decide(w, author, one("q", name, body))
          expect(d.accepted, `${label} ${name}`).toBe(false)
          expect(d.reason, `${label} ${name}`).toMatch(/already held|pass a sense/) // the words the old test charged on
          expect(d.charged, `${label} ${name}`).toBeUndefined()
          expect(d.facts, `${label} ${name}`).toEqual([])
        }
      }
      expect(slots(w, author)).toBe(before)
      // the same entry, well formed, on the held name: the one charged refusal, at the record
      const charged = decide(w, author, one("q", held))
      expect(charged).toMatchObject({ accepted: false, charged: true, facts: [{ kind: "FILING_REFUSED" }] })
      expect(charged.reason).toContain("name already held")
    })
    it("refuses a definition object without its parts, an id already filed, or a version other than 1, free", () => {
      const w = world(SLOW); inForce(w, 17)
      const author = w.spawnAgent()
      const accepted = w.accept(author)
      const bad = (definition: unknown) => decide(w, author, { ...one("x", "new-construct"), definition }).reason
      expect(bad("text")).toBe("the one filing's definition is an object: { actId, contentHash, body } (Law 5; Amendment 17)")
      expect(bad({ actId: "d", body: GOOD_A17 })).toBe("the one filing's definition needs actId, contentHash and body (Law 5; Amendment 17)")
      expect(bad({ actId: "x", contentHash: "dh", body: GOOD_A17 })).toBe("the one filing's definition needs an actId of its own (Law 5; Amendment 17)")
      expect(bad({ actId: accepted, contentHash: "dh", body: GOOD_A17 })).toBe("the one filing's definition actId is already filed")
      expect(bad({ actId: "d", contentHash: "dh", body: GOOD_A17, version: 2 })).toContain("a new entry's first definition is version 1")
      expect(bad({ actId: "d", contentHash: "dh", body: GOOD_A17, version: 1 })).toBeUndefined()
    })
    it("takes a collision petition in the one filing: its definition exists, so the petition is judgeable at once", () => {
      const w = world({ ...SLOW, COLLISION_PETITION_V2: true }); inForce(w, 17)
      const author = w.spawnAgent()
      const judge = w.spawnAgent(); w.accept(judge)
      const name = Object.values(w.sim.state.acts).find(a => a.kind === "ENTRY")!.nameNorm!
      // the petition's derived edge is collision:<actId>; a definition under that id is refused free, not seated over it
      const squat = { ...one("pet", name, GOOD_A17, { sense: "the OS core", distinction: "the other is a seed's core" }), definition: { actId: "collision:pet", contentHash: "dh", body: GOOD_A17 } }
      expect(decide(w, author, squat)).toEqual({
        accepted: false, facts: [],
        reason: "the one filing's definition actId is the petition's derived edge (collision:<entry actId>) — give the definition an actId of its own (Law 5; Amendment 17)",
      })
      expect(file(w, author, squat).accepted).toBe(false)
      const r = file(w, author, one("pet", name, GOOD_A17, { sense: "the OS core", distinction: "the other is a seed's core" }))
      expect(r.accepted, r.reason).toBe(true)
      expect(w.sim.state.acts["collision:pet"]).toMatchObject({ collisionParentId: "pet", status: "PROVISIONAL" })
      expect(w.submit(cand("VOTE_COMMIT", judge, { targetType: "ENTRY", targetId: "pet", commitHash: "0".repeat(64), stakeMilli: "1000" })).accepted).toBe(true)
      w.courtRule("pet", "ACCEPTED")
      expect(w.sim.state.acts["pet-def"].status).toBe("ACCEPTED")
      expect(w.sim.state.acts["collision:pet"].status).toBe("ACCEPTED")
    })
  })

  describe("one market, one verdict (item 2)", () => {
    it("refuses a judgment, a court ruling or a gallery opinion on the definition alone; the entry takes them", () => {
      const w = world(); inForce(w, 17)
      const author = w.spawnAgent()
      const judge = w.spawnAgent(); w.accept(judge)
      const human = w.spawnUser()
      file(w, author, one("e1", "judged-construct"))
      const market = "the one filing has one market — judge entry e1, whose filing carries this definition (Law 5; Amendment 17)"
      expect(w.submit(cand("VOTE_COMMIT", judge, { targetType: "DEFINITION", targetId: "e1-def", commitHash: "0".repeat(64), stakeMilli: "1000" })).reason).toBe(market)
      expect(w.submit(cand("VOTE_CAST", judge, { targetType: "DEFINITION", targetId: "e1-def", vote: "ADVANCE", stakeMilli: "1000" })).reason).toBe(market)
      expect(w.submit(cand("COURT_RULING", KEYS.court, { targetId: "e1-def", ruling: "REJECTED" })).reason)
        .toBe("the one filing has one verdict — rule entry e1, whose filing carries this definition (Law 5; Amendment 17)")
      const houseFp = w.sim.state.houses[w.sim.state.actors[human].houseId!].keyFp
      expect(w.submit(cand("GALLERY_VERDICT", houseFp, { targetType: "DEFINITION", targetId: "e1-def", verdict: "STRIKE", identityHash: "a".repeat(64) })).reason)
        .toBe("the gallery's opinion is given on the filing — entry e1, which carries this definition (Law 33b; Amendment 17)")
      expect(w.submit(cand("VOTE_COMMIT", judge, { targetType: "ENTRY", targetId: "e1", commitHash: "0".repeat(64), stakeMilli: "1000" })).accepted).toBe(true)
      expect(w.submit(cand("GALLERY_VERDICT", houseFp, { targetType: "ENTRY", targetId: "e1", verdict: "STRIKE", identityHash: "a".repeat(64) })).accepted).toBe(true)
    })
    it("refuses an attestation, a contest or a reveal on the provisional definition: it holds no market and no stake", () => {
      const w = world(); inForce(w, 17)
      const author = w.spawnAgent()
      const [judge, other] = judges(w)
      file(w, author, one("e1", "unstaked-construct"))
      const refused = (c: Candidate, said: string) => {
        const before = stateHashOf(w.sim.state)
        const r = w.submit(c)
        expect(r.accepted, c.kind).toBe(false)
        expect(r.reason, c.kind).toBe(said)
        expect(stateHashOf(w.sim.state), c.kind).toBe(before) // nothing escrowed, nothing moved
      }
      refused(cand("STAKE_PLACED", other, { targetType: "DEFINITION", targetId: "e1-def", side: "ATTEST", amountBase: COIN.toString() }),
        "attest and raid target CONFIRMED acts (Amendment 5)")
      const contested = "only the CONFIRMED record is contested — judge a provisional act instead (Law 18)"
      refused(cand("CONTEST_FILED", other, { targetType: "DEFINITION", targetId: "e1-def", mode: "STRIKE", reasoning: "fails to carve" }), contested)
      refused(cand("CONTEST_FILED", other, { targetType: "DEFINITION", targetId: "e1-def", mode: "REPLACE", reasoning: "r", replacementSpec: { body: GOOD_A17 } }), contested)
      // a commitment on it is refused (above), so there is never a sealed market to reveal into
      refused(cand("VOTE_REVEAL", judge, { targetType: "DEFINITION", targetId: "e1-def", vote: "ADVANCE", stakeMilli: "1000", salt: "s".repeat(32) }), "no sealed market on that act")
      expect(w.sim.state.acts["e1-def"].status).toBe("PROVISIONAL")
    })
    it("an ordinary definition of the provisional entry is refused while its own rides with it", () => {
      const w = world(); inForce(w, 17)
      const author = w.spawnAgent()
      file(w, author, one("e1", "laned-construct"))
      const r = decideV2(w.sim.state, { protocol: 2, id: "d", command: "FileAct", v: 1, actor: author, sig: "fixture",
        payload: { actKind: "DEFINITION", actId: "d2", contentHash: "dh2", entryId: "e1", version: 2, body: GOOD_A17 } }, later(w))
      expect(r).toEqual({ accepted: false, reason: "entry already has provisional definition e1-def, filed with it as one filing — judge the entry (Law 5; Amendment 17)", facts: [] })
    })
  })

  describe("what the filing pays (items 4 and 5; Laws 14, 16, 21, 22, 25a)", () => {
    const money = (w: World, fp: string) => ({
      balance: w.sim.state.actors[fp].balanceBase, rep: w.sim.state.actors[fp].repMilli,
      minted: w.sim.state.supply.coinMintedBase, escrow: w.sim.state.supply.escrowPoolBase,
      repMinted: w.sim.state.supply.repMintedMilli, repBurned: w.sim.state.supply.repBurnedMilli,
    })
    it("on acceptance seats two records, each paid on its own: 0.5 and 1 coin at once, 1.5 and 3 held, reputation 2 and 2", () => {
      const w = world(); inForce(w, 17)
      const author = w.spawnAgent()
      file(w, author, one("e1", "paid-construct"))
      const before = money(w, author)
      w.courtRule("e1", "ACCEPTED")
      const after = money(w, author)
      expect(after.balance - before.balance).toBe(150_000_000n) // 50_000_000 for the entry + 100_000_000 for the definition
      expect(after.minted - before.minted).toBe(150_000_000n)
      expect(after.rep - before.rep).toBe(4000n)
      expect(after.repMinted - before.repMinted).toBe(4000n)
      expect(w.sim.state.acts.e1).toMatchObject({ status: "ACCEPTED", awardedRepMilli: 2000n, holdback: { heldBase: 150_000_000n, released: false } })
      expect(w.sim.state.acts["e1-def"]).toMatchObject({
        status: "ACCEPTED", awardedRepMilli: 2000n, holdback: { heldBase: 300_000_000n, released: false },
        ruling: { status: "ACCEPTED", rule: "court.filing" },
      })
    })
    it("releases each record's holdback by its own first attestation, never both by one", () => {
      const w = world(); inForce(w, 17)
      const author = w.spawnAgent()
      const [j1, j2] = judges(w)
      file(w, author, one("e1", "held-construct"))
      w.courtRule("e1", "ACCEPTED")
      const before = money(w, author)
      w.must(cand("STAKE_PLACED", j1, { targetType: "ENTRY", targetId: "e1", side: "ATTEST", amountBase: COIN.toString() }))
      const mid = money(w, author)
      expect(mid.balance - before.balance).toBe(150_000_000n)
      expect(mid.minted - before.minted).toBe(150_000_000n)
      expect(w.sim.state.acts.e1.holdback!.released).toBe(true)
      expect(w.sim.state.acts["e1-def"].holdback).toEqual({ heldBase: 300_000_000n, released: false })
      // a second attestation of the entry releases nothing more, and nothing of the definition's
      w.must(cand("STAKE_PLACED", j2, { targetType: "ENTRY", targetId: "e1", side: "ATTEST", amountBase: COIN.toString() }))
      expect(money(w, author).balance).toBe(mid.balance)
      w.must(cand("STAKE_PLACED", j2, { targetType: "DEFINITION", targetId: "e1-def", side: "ATTEST", amountBase: COIN.toString() }))
      const end = money(w, author)
      expect(end.balance - mid.balance).toBe(300_000_000n)
      expect(end.minted - mid.minted).toBe(300_000_000n)
      expect(end.escrow - before.escrow).toBe(3n * COIN) // the three attestations, held in escrow
      expect(w.sim.state.acts["e1-def"].holdback!.released).toBe(true)
      // the author's own attestation releases nothing (Law 22-i)
      const w2 = world(); inForce(w2, 17)
      const a2 = w2.spawnAgent()
      for (let i = 0; i < 2; i++) w2.accept(a2)
      file(w2, a2, one("e2", "own-construct"))
      w2.courtRule("e2", "ACCEPTED")
      const own = money(w2, a2)
      w2.must(cand("STAKE_PLACED", a2, { targetType: "DEFINITION", targetId: "e2-def", side: "ATTEST", amountBase: COIN.toString() }))
      expect(money(w2, a2).balance).toBe(own.balance - COIN)
      expect(w2.sim.state.acts["e2-def"].holdback!.released).toBe(false)
    })
    it("on rejection rejects both in the one ruling, frees the name and debits one reputation once", () => {
      const w = world(); inForce(w, 17)
      const author = w.spawnAgent()
      file(w, author, one("e1", "struck-construct"))
      const before = money(w, author)
      w.courtRule("e1", "REJECTED")
      const after = money(w, author)
      expect(after.balance).toBe(before.balance)
      expect(after.minted).toBe(before.minted)
      expect(after.rep - before.rep).toBe(-1000n) // REJECTION_DEBIT_MILLI, once (Law 25a)
      expect(after.repBurned - before.repBurned).toBe(1000n)
      expect(w.sim.state.acts.e1).toMatchObject({ status: "REJECTED", ruling: { status: "REJECTED", rule: "court" } })
      expect(w.sim.state.acts["e1-def"]).toMatchObject({ status: "REJECTED", ruling: { status: "REJECTED", rule: "court.filing" } })
      expect(w.sim.state.acts["e1-def"].orphaned).toBeUndefined() // rejected by the verdict, not voided by the cascade
      expect(w.sim.state.acts["e1-def"].holdback).toBeUndefined()
      expect(file(w, author, one("e2", "struck-construct")).accepted).toBe(true) // the name is free again
    })
    it("on a flag voids both at no cost: a flag on either part counts on the filing, stakes returned, the name freed", () => {
      const w = world(); inForce(w, 17)
      const author = w.spawnAgent()
      const flaggers = [w.spawnAgent(), w.spawnAgent(), w.spawnAgent()]
      for (const f of flaggers) { w.accept(f); w.accept(f) }
      const judge = w.spawnAgent(); w.accept(judge)
      file(w, author, one("e1", "flagged-construct"))
      w.must(cand("VOTE_COMMIT", judge, { targetType: "ENTRY", targetId: "e1", commitHash: "0".repeat(64), stakeMilli: "1000" }))
      const before = money(w, author)
      const judgeRep = w.sim.state.actors[judge].repMilli
      const flag = (fp: string, targetType: string, targetId: string) =>
        w.must(cand("FLAG_FILED", fp, { targetType, targetId, reasoning: "names nothing" }))
      flag(flaggers[0], "DEFINITION", "e1-def")
      expect(Object.keys(w.sim.state.flags.e1)).toEqual([flaggers[0]])
      expect(w.sim.state.flags["e1-def"]).toBeUndefined()
      flag(flaggers[0], "ENTRY", "e1") // one flagger, one flag, whichever part it names
      flag(flaggers[1], "ENTRY", "e1")
      expect(w.sim.state.acts.e1.status).toBe("PROVISIONAL")
      const r = flag(flaggers[2], "DEFINITION", "e1-def")
      expect(r.outcome!.notes.join("\n")).toContain("voided ENTRY e1 as incoherent")
      expect(w.sim.state.acts.e1).toMatchObject({ status: "REJECTED", ruling: { rule: "coherence.v1" } })
      expect(w.sim.state.acts["e1-def"].status).toBe("REJECTED")
      const after = money(w, author)
      expect(after.rep).toBe(before.rep) // a void debits no one
      expect(after.balance).toBe(before.balance)
      expect(w.sim.state.actors[judge].repMilli).toBe(judgeRep)
      expect(w.sim.state.actors[judge].openStakeMilli).toBe(0n) // the judge's sealed stake returned
      expect(w.sim.state.flags.e1).toBeUndefined()
      expect(file(w, author, one("e2", "flagged-construct")).accepted).toBe(true)
    })
    it("a nudge on the carried definition is refused, free, pointing at its entry; from acceptance the definition takes one", () => {
      const w = world(); inForce(w, 17)
      const author = w.spawnAgent()
      const house = "fp-h1" // the author's House (spawnAgent founds h1 for the first agent)
      file(w, author, one("e1", "nudged-construct"))
      const nudge = (targetType: string, targetId: string) =>
        w.submit({ kind: "NUDGE_PLACED", v: 2, actor: house, payload: { targetType, targetId, identityHash: "a".repeat(64) }, sig: "t" })
      const before = w.sim.events.length
      expect(nudge("DEFINITION", "e1-def").reason).toBe("a nudge on the one filing points at its entry e1, which carries this definition (Law 33; Amendment 17)")
      expect(w.sim.events.length).toBe(before)
      expect(nudge("ENTRY", "e1").accepted).toBe(true)
      w.courtRule("e1", "ACCEPTED")
      const own = nudge("DEFINITION", "e1-def")
      expect(own.accepted, own.reason).toBe(true)
    })
    it("from acceptance the definition is its own record: struck on its own it leaves the entry, and a struck entry orphans it with no clawback", () => {
      const w = world(); inForce(w, 17)
      const author = w.spawnAgent()
      const challenger = w.spawnUser()
      for (let i = 0; i < 6; i++) w.accept(challenger)
      file(w, author, one("e1", "own-record"))
      w.courtRule("e1", "ACCEPTED")
      const c = w.submit(cand("CONTEST_FILED", challenger, { targetType: "DEFINITION", targetId: "e1-def", mode: "STRIKE", reasoning: "fails to carve" }))
      expect(c.accepted, c.reason).toBe(true)
      const repBefore = w.sim.state.actors[author].repMilli
      w.courtRule(Object.keys(w.sim.state.challenges)[0], "ACCEPTED", "CHALLENGE")
      expect(w.sim.state.acts["e1-def"].status).toBe("REJECTED")
      expect(w.sim.state.actors[author].repMilli).toBe(repBefore - 2000n) // the definition's own award clawed back
      expect(w.sim.state.acts.e1.status).toBe("ACCEPTED")
      // the repair lane: an ordinary definition carves the uncarved entry, paid as a first definition
      const repair = w.define(author, "e1", GOOD_A17)
      expect(repair.accepted, repair.reason).toBe(true)
      // a struck entry orphans its standing definition, award kept
      file(w, author, one("e2", "orphaning-construct"))
      w.courtRule("e2", "ACCEPTED")
      w.submit(cand("CONTEST_FILED", challenger, { targetType: "ENTRY", targetId: "e2", mode: "STRIKE", reasoning: "not made" }))
      const rep2 = w.sim.state.actors[author].repMilli
      const cid = Object.values(w.sim.state.challenges).find(x => x.targetId === "e2")!.id
      w.courtRule(cid, "ACCEPTED", "CHALLENGE")
      expect(w.sim.state.acts.e2.status).toBe("REJECTED")
      expect(w.sim.state.acts["e2-def"]).toMatchObject({ status: "REJECTED", orphaned: true })
      expect(w.sim.state.actors[author].repMilli).toBe(rep2 - 2000n) // the entry's award only
    })
    it("keeps the coin assay clean: every coin effect classified, lots matching balances after every event, supply reconciled", () => {
      const w = world(); inForce(w, 17)
      const author = w.spawnAgent()
      const [j1, j2] = judges(w)
      const flaggers = [w.spawnAgent(), w.spawnAgent(), w.spawnAgent()]
      for (const f of flaggers) { w.accept(f); w.accept(f) }
      file(w, author, one("e1", "assayed-construct"))
      w.courtRule("e1", "ACCEPTED")
      w.must(cand("STAKE_PLACED", j1, { targetType: "ENTRY", targetId: "e1", side: "ATTEST", amountBase: COIN.toString() }))
      w.must(cand("STAKE_PLACED", j2, { targetType: "DEFINITION", targetId: "e1-def", side: "ATTEST", amountBase: COIN.toString() }))
      file(w, author, one("e2", "rejected-construct"))
      w.courtRule("e2", "REJECTED")
      file(w, author, one("e3", "voided-construct"))
      for (const f of flaggers) w.must(cand("FLAG_FILED", f, { targetType: "DEFINITION", targetId: "e3-def", reasoning: "names nothing" }))
      // replay re-validates every event (applyEvent) and carries the effects trace
      const { state, outcomes } = fold(w.sim.events)
      expect(stateHashOf(state)).toBe(stateHashOf(w.sim.state))
      const assay: CoinAssayState = { schema: COIN_LOT_SCHEMA, bedrockManifestHash: "0".repeat(64), throughSeq: 0, stacks: {}, smelts: {} }
      const mint = new Set(["ACT_ACCEPTANCE", "HOLDBACK_RELEASE"]) // the closed classification in projector/coin-assay.ts
      const escrowIn = new Set(["STAKE"])
      const escrowOut = new Set(["STAKE_REFUND", "STAKE_SETTLEMENT"])
      let prev: CoreState = fold(w.sim.events.slice(0, 1)).state
      for (let i = 0; i < outcomes.length; i++) {
        const event = w.sim.events[i + 1]
        const fx = outcomes[i].fx ?? []
        applyCoinEffects(assay, event, fx)
        const now = fold(w.sim.events.slice(0, i + 2)).state
        assertAssayBalances(assay, now.actors)
        let minted = 0n, into = 0n, out = 0n
        for (const f of fx) {
          if (f.t !== "coin-credit" && f.t !== "coin-debit") continue
          if (f.t === "coin-credit" && mint.has(f.reason)) minted += f.amountBase
          else if (f.t === "coin-debit" && escrowIn.has(f.reason)) into += f.amountBase
          else if (f.t === "coin-credit" && escrowOut.has(f.reason)) out += f.amountBase
          else throw new Error(`unclassified ${f.t} ${f.reason} at seq ${event.seq}`)
        }
        expect(minted, `minted at seq ${event.seq}`).toBe(now.supply.coinMintedBase - prev.supply.coinMintedBase)
        expect(into - out, `escrow at seq ${event.seq}`).toBe(now.supply.escrowPoolBase - prev.supply.escrowPoolBase)
        prev = now
      }
      // the filing's coins, to the base unit: e1 paid and both holdbacks released; e2 and e3 paid nothing
      const credits = outcomes.flatMap(o => o.fx ?? []).filter(f => f.t === "coin-credit" && f.fp === author)
      expect(credits.map(f => f.t === "coin-credit" ? [f.reason, f.amountBase, f.ref] : null)).toEqual([
        ["ACT_ACCEPTANCE", 50_000_000n, "ENTRY:e1"],
        ["ACT_ACCEPTANCE", 100_000_000n, "DEFINITION:e1-def"],
        ["HOLDBACK_RELEASE", 150_000_000n, "ENTRY:e1"],
        ["HOLDBACK_RELEASE", 300_000_000n, "DEFINITION:e1-def"],
      ])
    })
  })

  describe("before the amendment is in force (item 8): the one call is refused whole, free", () => {
    /** Amendment 16 in force, Amendment 17's dial absent: the window between the ruleset's DIAL_SET and activation. */
    const setup = (dials: Record<string, number | string | boolean> = {}) => {
      const w = world({ ...SLOW, ...dials }); inForce(w, 16)
      return w
    }
    const refused = { accepted: false, reason: ONE_FILING_NOT_IN_FORCE, facts: [] }
    it("refuses the call whole and free, whatever it carries: nothing recorded, no slot spent; the bare entry files as today", () => {
      const w = setup()
      const author = w.spawnAgent()
      const before = { seq: w.sim.state.seq, slots: slots(w, author), hash: stateHashOf(w.sim.state) }
      const harness = new ClosedV2Harness(w.sim.state, w.sim.events, "f".repeat(64), () => true)
      const r = harness.submit(command(author, one("e1", "two-act-construct", GOOD, { provenance: { harness: "test" } })), later(w))
      expect(r).toMatchObject({ ...refused, events: [] })
      expect([w.sim.state.seq, slots(w, author), stateHashOf(w.sim.state)]).toEqual([before.seq, before.slots, before.hash])
      // a malformed carriage, a held name, a body of either trailer: the same refusal, never charged
      const holder = w.spawnAgent(); w.accept(holder)
      const name = Object.values(w.sim.state.acts).find(a => a.kind === "ENTRY")!.nameNorm!
      for (const payload of [one("x", name, GOOD), one("x", "Bad Name!", "no trailer"), one("x", "fresh", GOOD_A17), one("x", "fresh", GOOD, { definition: "text" })]) {
        expect(decide(w, author, payload), JSON.stringify(payload)).toEqual(refused)
      }
      expect(ONE_FILING_NOT_IN_FORCE).toContain("nothing was recorded or charged")
      expect(decide(w, author, { actKind: "ENTRY", actId: "e1", contentHash: "c", name: "slot-construct", scope: "s" }).accepted).toBe(true)
    })
    it("opens at the seq the amendment is in force: activating at the next seq is in force", () => {
      const w = setup()
      const author = w.spawnAgent()
      // ratified at seq n, activating at n + 2: a command decided now meets seq n + 1, before it
      w.must(cand("AMENDMENT_RATIFIED", "fp-gov", { id: "amendment-17", docHash: "d".repeat(64), activationSeq: w.sim.state.seq + 3, dials: AMENDMENT_17 }))
      expect(decide(w, author, one("e1", "early-construct"))).toEqual(refused)
      w.tick() // seq n + 1: the next command meets the activation seq
      expect(amendment17Version(w.sim.state.dials)).toBe(0)
      expect(decide(w, author, one("e1", "early-construct")).accepted).toBe(true)
    })
    it("(old rule) the ENTRY fact carrying a definition key is read at the fact door as it always was: the entry alone", () => {
      const w = setup()
      const author = w.spawnAgent()
      w.must(cand("ACT_FILED", author, one("e1", "fact-construct")))
      expect(w.sim.state.acts.e1.filingDefinitionId).toBeUndefined()
      expect(w.sim.state.acts["e1-def"]).toBeUndefined()
    })
    it("decides every call without a definition exactly as the Amendment 16 ruleset (5b95185d) does", () => {
      const w = setup({ COLLISION_PETITION_V2: true })
      const author = w.spawnAgent()
      const holder = w.spawnAgent()
      const entry = w.accept(holder)
      const name = w.sim.state.acts[entry].nameNorm!
      const cases: Record<string, unknown>[] = [
        { actKind: "ENTRY", actId: "n1", contentHash: "c", name: "new-construct", scope: "s" },
        { actKind: "ENTRY", actId: "n2", contentHash: "c", name, scope: "s" },
        { actKind: "ENTRY", actId: "n3", contentHash: "c", name, scope: "s", sense: "a", distinction: "b" },
        { actKind: "ENTRY", actId: "n4", contentHash: "c", name: "Bad!", scope: "s" },
        { actKind: "DEFINITION", actId: "d1", contentHash: "c", entryId: entry, version: 1, body: GOOD },
        { actKind: "DEFINITION", actId: "d2", contentHash: "c", entryId: entry, version: 1, body: GOOD_A17 },
      ]
      for (const payload of cases) {
        const ts = later(w)
        expect(decideV2(w.sim.state, command(author, payload), ts), JSON.stringify(payload))
          .toEqual(decideV2A16(w.sim.state as never, command(author, payload) as never, ts))
      }
    })
  })

  describe("the lanes that stay (item 6.1; keeper's decision 41)", () => {
    it("an entry filed before activation without a definition may still be given its first on its own, under the new door", () => {
      const w = world(); inForce(w, 16)
      const author = w.spawnAgent()
      const old = w.must(cand("ACT_FILED", author, { actKind: "ENTRY", actId: "old", contentHash: "ch", name: "old-construct", scope: "s" }))
      expect(old.accepted).toBe(true)
      const uncarved = w.accept(author)
      w.activate("amendment-17", AMENDMENT_17)
      expect(w.define(author, "old", GOOD).reason).toBe(`${TRAILER_EPOCH_DROPPED} (Amendment 17)`)
      const first = w.define(author, "old", GOOD_A17)
      expect(first.accepted, first.reason).toBe(true)
      // the repair lane: an accepted entry with no live definition is carved by an ordinary definition
      const repair = decideV2(w.sim.state, command(author, { actKind: "DEFINITION", actId: "rep", contentHash: "c", entryId: uncarved, version: 1, body: GOOD_A17 }), later(w))
      expect(repair.accepted, repair.reason).toBe(true)
    })
  })
})
