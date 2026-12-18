import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, it } from "vitest"
import {
  canonicalPartValue, correctedDefinitionBody, correctionPartsFor, correctionValueError, definitionPartHashes, entryPartHashes,
  partHash, standingPartHash,
} from "../corrections"
import { EXAMPLES_CLAUSE, examplesError, trailerError } from "../definitions"
import {
  ATTESTED_REPLACE_REFUSED, CORRECT_NAMES_NO_DEFECT, CORRECT_NO_CHANGE, CORRECT_NO_REVERSION, CORRECT_OLD_DEFINITION, CORRECT_WAITS,
  REPLACE_ONLY_CORRECTS, replaceOnlyCorrects,
} from "../ladder"
import { LIMITS, firstTooLong } from "../limits"
import { initState, validate } from "../reducer"
import type { ActState, CoreState, CorrectionPart } from "../types"
import { AMENDMENT_16, AMENDMENT_17, CARVE, CLAUSE, COIN, KEYS, T0, TRAILER_A17 } from "./a17world"

/**
 * Amendment 17's correction vectors (testdata/correction-vectors.json, made by testdata/make_correction_vectors.mjs):
 * the answers a surface that checks a correction before it sends one is held to, the toolbox in Python and the MCP in
 * JavaScript, each from a byte-identical copy that pins the same sha256 (Part O item 7.3; Part P rider 2 item 6).
 *
 * Two guards. Row by row, every answer is the core's own, recomputed from the row's inputs on worlds built as the
 * generator builds them: the value door (correctionValueError, and validate on a target that holds the part), the
 * reading of the same value (canonicalPartValue, partHash; decisions 54 and 55), the no-change and reversion refusals and
 * the one place a surface may refuse what the door admits (decision 53), the door's other refusals, Part P rider 2
 * (replaceOnlyCorrects) and the shown text (correctedDefinitionBody). And the generator, run on this checkout, answers
 * every section but `app` and `runtime` as the committed file does, the contest route's own checks among them: a core
 * or route change that moves an answer fails here until the file is regenerated and every copy follows, while an edit
 * that moves none does not. The core's reading is the runtime's Unicode (\p{Default_Ignorable_Code_Point}, NFC,
 * toLowerCase), so a Node image with another Unicode moves an answer here before it moves a value hash in the fold.
 */

const ROOT = join(__dirname, "..", "..", "..")
const GENERATOR = join(ROOT, "testdata", "make_correction_vectors.mjs")
const RAW = readFileSync(join(ROOT, "testdata", "correction-vectors.json"))
/** The committed file's hash, which the toolbox's and the MCP's copies pin too: regenerate, then change all three. */
const VECTORS_SHA256 = "fcd1bf158fafeaf317db54cff61a425eb62543f8d032a1a573e4464ef35ed7ef"

type Part = CorrectionPart
type History = { filed: string | null; scopeAsFiled?: string; corrected: string[] }
interface Vectors {
  [section: string]: unknown
  messages: Record<string, string>
  limits: Record<string, number>
  parts: Record<string, string[]>
  jsSpaces: number[]
  defaultIgnorables: [number, number][]
  door: [unknown, unknown, string | null, string | null, unknown][]
  kinds: [string, Part, string, string | null][]
  same: [Part | "prose", string, string, string][]
  pairs: [Part | "prose", string, string, boolean][]
  refusals: [string, string, Part, History, string, string | null, string | null][]
  states: [string, string, string, Part, string, string | null][]
  rider2: [string, string, boolean, boolean][]
  shown: [string, [string, string][], string | null, boolean | null, string | null][]
}
const V = JSON.parse(RAW.toString("utf8")) as Vectors

// ── the generator's world: one GENESIS with Amendments 15, 16 and 17 in force, acts set beside it ──────────────────
const SCOPE = "People made the kernel to share one machine among many programs, and keep it so by maintaining its source."
const BODY = `${CARVE}\n${CLAUSE}\n${TRAILER_A17}`
const BODY_V1 = `${CARVE}\ne.g.: the Linux kernel; XNU\n${TRAILER_A17}`
const DIALS_A16 = { A7_ACTIVE: false, CONTEST_AGENTS_OPEN: true, HUMAN_RESET_LIMIT: 1, CONTEST_DEFECT_REQUIRED: true, ...AMENDMENT_16 }
const DIALS_A17 = { ...DIALS_A16, ...AMENDMENT_17 }

function world(dials: Record<string, number | string | boolean> = DIALS_A17): CoreState {
  const state = initState({
    seq: 0, ts: T0, kind: "GENESIS", v: 1, actor: KEYS.governance, payload: { keys: { ...KEYS }, dials: { ...dials } },
    sig: "g", prev: "0".repeat(64), entityPrev: null, hash: "h",
  })
  state.seq = 100
  for (const [fp, coins] of [["fp-author", 10n], ["fp-corrector", 10n], ["fp-poor", 1n]] as const) {
    state.actors[fp] = { fp, entityType: "agent", entityId: fp.slice(3), label: fp, publicKey: "pk", repMilli: 10_000n,
      balanceBase: coins * COIN, openStakeMilli: 0n, lastVoteTs: null, filing: null }
  }
  return state
}
const entry = (state: CoreState, id: string, extra: Partial<ActState> = {}): ActState => (state.acts[id] = {
  id, kind: "ENTRY", authorFp: "fp-author", status: "ACCEPTED", filedSeq: 50, contentHash: "c".repeat(64), nameNorm: id, ...extra,
})
const definition = (state: CoreState, id: string, entryId: string, extra: Partial<ActState> = {}): ActState => (state.acts[id] = {
  id, kind: "DEFINITION", authorFp: "fp-author", status: "ACCEPTED", filedSeq: 51, contentHash: "d".repeat(64), entryId, version: 1, ...extra,
})
/** What an act filed after activation keeps: its parts' value hashes (and an entry's referent, absent = THING). */
const filedAfter = {
  entry: (scope: string, referent: string | null): Partial<ActState> => ({
    partHashes: entryPartHashes(scope, referent),
    ...(referent && referent !== "THING" ? { referent: referent as ActState["referent"] } : {}),
  }),
  definition: (body: string): Partial<ActState> => ({ partHashes: definitionPartHashes(body) ?? undefined }),
}
type Extra = { actor?: string; payload?: Record<string, unknown> }
const contest = (state: CoreState, targetType: string, targetId: string, part: unknown, value: unknown, extra: Extra = {}) =>
  validate(state, {
    kind: "CONTEST_FILED", v: 1, actor: extra.actor ?? "fp-corrector", ts: "2027-03-02T00:00:00.000Z",
    payload: { targetType, targetId, mode: "CORRECT", correction: { part, value }, reasoning: `[${part}] the value is wrong`, ...extra.payload },
  })

describe("Amendment 17's correction vectors (testdata/correction-vectors.json)", () => {
  it("are the committed file, its sha256 pinned, every section the generator writes", () => {
    expect(createHash("sha256").update(RAW).digest("hex")).toBe(VECTORS_SHA256)
    expect(V.generator).toBe("make_correction_vectors.mjs")
    const counts = Object.fromEntries(["door", "kinds", "same", "pairs", "refusals", "states", "rider2", "shown"]
      .map(section => [section, (V[section] as unknown[]).length]))
    expect(counts).toEqual({ door: 161, kinds: 28, same: 95, pairs: 908, refusals: 33, states: 22, rider2: 17, shown: 14 })
  })

  it("name the door's refusals, its limits and the parts of each kind in the core's words", () => {
    expect(V.messages).toMatchObject({
      CORRECT_NAMES_NO_DEFECT, CORRECT_WAITS, CORRECT_NO_REVERSION, CORRECT_NO_CHANGE, CORRECT_OLD_DEFINITION,
      ATTESTED_REPLACE_REFUSED, REPLACE_ONLY_CORRECTS,
    })
    expect(V.limits).toMatchObject({
      SCOPE: LIMITS.SCOPE, DEFINITION_BODY: LIMITS.DEFINITION_BODY, REASONING: LIMITS.REASONING, ...EXAMPLES_CLAUSE,
    })
    for (const kind of ["ENTRY", "DEFINITION", "EDGE", "LABEL"]) expect(V.parts[kind], kind).toEqual(correctionPartsFor(kind))
  })

  it("fold each space a surface ports to one, and drop each character that shows nothing, as the core reads them", () => {
    const ignorable = (code: number) => V.defaultIgnorables.some(([first, last]) => code >= first && code <= last)
    expect(V.jsSpaces).toContain(0xfeff) // a byte-order mark: whitespace to JavaScript, and shows nothing, so dropped
    expect(V.jsSpaces).not.toContain(0x85) // NEXT LINE: whitespace to Python, not to JavaScript, so kept
    for (const code of V.jsSpaces) {
      const ch = String.fromCodePoint(code)
      expect(canonicalPartValue("scope", `a${ch}${ch}b`), code.toString(16)).toBe(ignorable(code) ? "ab" : "a b")
    }
    let dropped = 0
    for (const [first, last] of V.defaultIgnorables) {
      for (let code = first; code <= last; code++) {
        expect(canonicalPartValue("scope", `a${String.fromCodePoint(code)}b`), code.toString(16)).toBe("ab")
        dropped++
      }
    }
    expect(dropped).toBeGreaterThan(4000)
  })

  it("answer each value as the value door does, and the whole door on a target holding the part says the same", () => {
    const state = world()
    entry(state, "e1", filedAfter.entry(SCOPE, null))
    definition(state, "d1", "e1", filedAfter.definition(BODY))
    let admitted = 0, refused = 0, sent = 0
    for (const [part, value, door, route, sends] of V.door) {
      const row = `${String(part)} ${JSON.stringify(value)?.slice(0, 80)}`
      expect(correctionValueError(part, value), row).toBe(door)
      const onDefinition = correctionPartsFor("DEFINITION").includes(part as Part)
      const whole = onDefinition ? contest(state, "DEFINITION", "d1", part, value) : contest(state, "ENTRY", "e1", part, value)
      // admitted by the value door, the whole door admits it too, unless it is the value the part holds now
      if (door === null) expect([null, CORRECT_NO_CHANGE], row).toContain(whole)
      else expect(whole, row).toBe(door)
      // what the contest route sends, the value door admits
      expect(route === null, row).toBe(sends !== null)
      if (sends !== null) expect(correctionValueError(part, sends), row).toBeNull()
      admitted += door === null ? 1 : 0
      refused += door === null ? 0 : 1
      sent += sends === null ? 0 : 1
    }
    expect(admitted > 60 && refused > 80 && sent > 60, `${admitted} ${refused} ${sent}`).toBe(true)
  })

  it("answer every part on every kind of target as the door does", () => {
    const state = world()
    entry(state, "e1", filedAfter.entry(SCOPE, null))
    entry(state, "e2")
    definition(state, "d1", "e1", filedAfter.definition(BODY))
    state.acts.g1 = { id: "g1", kind: "EDGE", authorFp: "fp-author", status: "ACCEPTED", filedSeq: 52, contentHash: "e".repeat(64),
      fromEntryId: "e1", toEntryId: "e2", edgeType: "DEPENDS_ON" }
    state.acts.l1 = { id: "l1", kind: "LABEL", authorFp: "fp-author", status: "ACCEPTED", filedSeq: 53, contentHash: "f".repeat(64),
      entryId: "e1", nameNorm: "noyau" }
    const ids: Record<string, string> = { ENTRY: "e1", DEFINITION: "d1", EDGE: "g1", LABEL: "l1" }
    let admitted = 0
    for (const [targetType, part, value, answer] of V.kinds) {
      expect(contest(state, targetType, ids[targetType], part, value), `${targetType} ${part}`).toBe(answer)
      admitted += answer === null ? 1 : 0
    }
    expect(admitted).toBe(correctionPartsFor("ENTRY").length + correctionPartsFor("DEFINITION").length)
  })

  it("read the same value as the core reads it, and hash it as the core does (decisions 54 and 55)", () => {
    for (const [part, value, canonical, hash] of V.same) {
      expect(canonicalPartValue(part, value), `${part} ${JSON.stringify(value)}`).toBe(canonical)
      expect(partHash(part, value), `${part} ${JSON.stringify(value)}`).toBe(hash)
    }
    let alike = 0
    for (const [part, a, b, same] of V.pairs) {
      expect(canonicalPartValue(part, a) === canonicalPartValue(part, b), `${part} ${JSON.stringify(a)} ${JSON.stringify(b)}`).toBe(same)
      alike += same ? 1 : 0
    }
    expect(alike > 100 && alike < V.pairs.length - 100, String(alike)).toBe(true)
  })

  it("refuse no change and reversion as the door does, and differ from it only on an old entry's scope (decision 53)", () => {
    const blind: string[] = []
    for (const [name, targetType, part, history, value, door, client] of V.refusals) {
      const state = world()
      const scope = history.filed === null ? (history.scopeAsFiled ?? SCOPE) : (part === "scope" ? history.filed : SCOPE)
      const referent = part === "referent" && history.filed ? history.filed : null
      entry(state, "e1", history.filed === null ? {} : filedAfter.entry(scope, referent))
      let target = "e1"
      if (targetType === "DEFINITION") {
        const f = { formal: "nucleus systematis", substrate: "matter", horizon: "generations", explicit: "yes", [part]: history.filed }
        const clause = part === "examples" ? history.filed : CLAUSE
        const body = `${CARVE}\n${clause}\n[formal: ${f.formal} | substrate: ${f.substrate} | horizon: ${f.horizon} | explicit: ${f.explicit}]`
        definition(state, "d1", "e1", filedAfter.definition(body))
        target = "d1"
      }
      // each upheld correction as applyUpheldCorrection records it: the new value's hash and the hash it replaced
      const act = state.acts[target]
      history.corrected.forEach((v, i) => {
        const replacedHash = standingPartHash(act, part)
        act.corrections = [...(act.corrections ?? []),
          { challengeId: `c${i}`, part, valueHash: partHash(part, v), ...(replacedHash ? { replacedHash } : {}), atSeq: 60 + i }]
        if (part === "referent") {
          if (v === "THING") delete act.referent
          else act.referent = v as ActState["referent"]
        }
      })
      expect(contest(state, targetType, target, part, value), name).toBe(door)
      // a surface reads the act's text, as filed and as each correction left it: the value standing, then those replaced
      const asFiled = history.filed ?? (part === "scope" ? (history.scopeAsFiled ?? SCOPE) : "THING")
      const values = [asFiled, ...history.corrected].map(v => canonicalPartValue(part, v))
      const mine = canonicalPartValue(part, value)
      expect(mine === values[values.length - 1] ? CORRECT_NO_CHANGE : values.slice(0, -1).includes(mine) ? CORRECT_NO_REVERSION : null, name)
        .toBe(client)
      if (door !== client) {
        expect(history.filed === null && part === "scope" && door === null && client !== null, name).toBe(true)
        blind.push(name)
      }
    }
    expect(blind).toEqual([
      "old entry: its scope as filed (the door cannot see it)",
      "old entry: its scope as filed, once corrected (the door cannot see it)",
    ])
    const said = V.refusals.map(row => row[5])
    expect(said).toContain(CORRECT_NO_CHANGE)
    expect(said).toContain(CORRECT_NO_REVERSION)
    expect(said).toContain(null)
  })

  it("answer the door's other refusals and admissions as the door does", () => {
    // what each case files beside its target and value (the row's case names it)
    const EXTRA: Record<string, Extra> = {
      "a defect named": { payload: { defect: "OUT_OF_SCOPE" } },
      "a defect named, even blank": { payload: { defect: "" } },
      "under 2 coins": { actor: "fp-poor" },
      "its own act (admitted: refunded, no award)": { actor: "fp-author" },
      "no reasoning": { payload: { reasoning: "" } },
      "a contest id already used": { payload: { contestId: "challenge:ENTRY:e-live:70" } },
      "no correction object": { payload: { correction: undefined } },
      "the dial absent, a defect named": { payload: { defect: "MISCLASSIFICATION" } },
    }
    const state = world()
    entry(state, "e1", filedAfter.entry(SCOPE, null))
    entry(state, "e-old")
    entry(state, "e-prov", { status: "PROVISIONAL" })
    entry(state, "e-live", filedAfter.entry(SCOPE, null))
    entry(state, "e-raid", filedAfter.entry(SCOPE, null))
    entry(state, "e-stale", filedAfter.entry(SCOPE, null))
    definition(state, "d-prev", "e1", { ...filedAfter.definition(BODY_V1), version: 1, filedSeq: 51 })
    definition(state, "d1", "e1", { ...filedAfter.definition(BODY), version: 2, filedSeq: 54 })
    definition(state, "d-old", "e-old", { version: 1 })
    state.challenges["challenge:ENTRY:e-live:70"] = { id: "challenge:ENTRY:e-live:70", targetType: "ENTRY", targetId: "e-live", mode: "STRIKE",
      authorFp: "fp-author", status: "PENDING", filedSeq: 70 }
    state.raids["raid:ENTRY:e-raid:71"] = { id: "raid:ENTRY:e-raid:71", targetType: "ENTRY", targetId: "e-raid", status: "SCREEN",
      openedByFp: "fp-author", frozenAttestBase: null, advancedTs: null }
    state.raids["raid:ENTRY:e-stale:72"] = { id: "raid:ENTRY:e-stale:72", targetType: "ENTRY", targetId: "e-stale", status: "COALITION",
      openedByFp: "fp-author", frozenAttestBase: 1n, advancedTs: "2026-01-01T00:00:00.000Z" }
    // the attestations a correction ignores: an author's own and another's (Laws 22, 24, 31: never a raid)
    state.stakes["ENTRY:e1"] = [
      { fp: "fp-author", side: "ATTEST", amountBase: COIN, status: "OPEN", payoutBase: 0n, placedSeq: 55 },
      { fp: "fp-corrector", side: "ATTEST", amountBase: COIN, status: "OPEN", payoutBase: 0n, placedSeq: 56 },
    ]
    const dialAbsent = world(DIALS_A16) // Amendment 17 not in force: CORRECT is any unknown mode
    entry(dialAbsent, "e1")
    let admitted = 0
    for (const [name, targetType, targetId, part, value, answer] of V.states) {
      const on = name.startsWith("the dial absent") ? dialAbsent : state
      expect(contest(on, targetType, targetId, part, value, EXTRA[name]), name).toBe(answer)
      admitted += answer === null ? 1 : 0
    }
    expect(admitted).toBe(6)
    expect(V.states.map(row => row[5])).toEqual(expect.arrayContaining([CORRECT_NAMES_NO_DEFECT, CORRECT_WAITS, CORRECT_OLD_DEFINITION]))
  })

  it("answer Part P rider 2 as replaceOnlyCorrects does, on a definition filed after activation and on one filed before", () => {
    let refused = 0
    for (const [target, successor, targetFiledAfter, answer] of V.rider2) {
      const act = { id: "d1", kind: "DEFINITION", ...(targetFiledAfter ? filedAfter.definition(target) : {}) } as ActState
      expect(replaceOnlyCorrects(act, successor), JSON.stringify(successor.slice(-120))).toBe(answer)
      refused += answer ? 1 : 0
    }
    expect(refused > 5 && refused < V.rider2.length - 3, String(refused)).toBe(true)
  })

  it("show a corrected definition as correctedDefinitionBody does, and whether the amended door passes it", () => {
    let unshowable = 0
    for (const [body, applied, shown, doorOk, routeTooLong] of V.shown) {
      const row = JSON.stringify(applied)
      const out = correctedDefinitionBody(body, applied.map(([part, value]) => ({ part, value })))
      expect(out, row).toBe(shown)
      expect(out === null ? null : trailerError(out, 4) === null && examplesError(out, 4) === null, row).toBe(doorOk)
      const big = out === null ? null : firstTooLong([["definition body, as corrected", out, LIMITS.DEFINITION_BODY]])
      expect(routeTooLong, row).toBe(big === null ? null : V.messages.ROUTE_SHOWN_TOO_LONG.replace("<the length refusal>", big))
      unshowable += doorOk === false ? 1 : 0
    }
    expect(unshowable).toBeGreaterThan(0) // the known corner (97e5a09) among them
    expect(V.shown.some(row => row[4] !== null)).toBe(true)
  })

  it("are what the generator answers on this checkout, every section but app and runtime", () => {
    const run = spawnSync(join(ROOT, "node_modules", ".bin", "tsx"), [GENERATOR], {
      cwd: ROOT, encoding: "utf8", env: { PATH: process.env.PATH ?? "", NODE_ENV: "test", APP_ROOT: ROOT }, timeout: 60_000, maxBuffer: 16 << 20,
    })
    expect(run.error).toBeUndefined()
    expect(run.status, run.stderr).toBe(0)
    const fresh = JSON.parse(run.stdout) as Record<string, unknown>
    expect(Object.keys(fresh)).toEqual(Object.keys(V))
    for (const section of Object.keys(V)) {
      if (section !== "app" && section !== "runtime") expect(fresh[section], section).toEqual(V[section])
    }
  }, 60_000)
})
