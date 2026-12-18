import { readFileSync } from "node:fs"
import { join } from "node:path"
import { beforeAll, describe, expect, it } from "vitest"
import { a17SurfacesWorld } from "@/app/api/__tests__/a17-surfaces-world"
import type { ActState, CoreState } from "@/core/types"
import { publicActStatus, shownAs, shownStatus, statusFilterMatches } from "./publicFold"

/**
 * PROVISIONAL as one status word and the cascade's two words (Amendment 17 Part N item 2; Law 15; CHECKLIST A7), read
 * from a fold built by the door (a17-surfaces-world.ts) and, for the genesis's acts the door cannot file, from acts
 * written as the genesis holds them. The words are the canon's (src/lib/a17-canon.json, read here from the file).
 */
const CANON = JSON.parse(readFileSync(join(process.cwd(), "src/lib/a17-canon.json"), "utf8"))
const VOIDED: string = CANON.status.voidedWithItsEntry.text
const STRUCK: string = CANON.status.struckWithItsEntry.text

let state: CoreState
let ids: Record<string, string>
beforeAll(() => { ({ state, ids } = a17SurfacesWorld()) })
const act = (id: string) => state.acts[id]

describe("shownStatus: PROVISIONAL for everything awaiting judgment, by the predicate", () => {
  it("reads a definition's and an edge's PENDING as PROVISIONAL, and nothing else differently", () => {
    expect([publicActStatus(act(ids.twoActsDef)), publicActStatus(act(ids.edge))]).toEqual(["PENDING", "PENDING"])
    expect([shownStatus(act(ids.twoActsDef), true), shownStatus(act(ids.edge), true)]).toEqual(["PROVISIONAL", "PROVISIONAL"])
    for (const a of Object.values(state.acts)) {
      expect(shownStatus(a, false)).toBe(publicActStatus(a))
      if (publicActStatus(a) !== "PENDING") expect(shownStatus(a, true)).toBe(publicActStatus(a))
    }
    expect(Object.values(state.acts).some(a => shownStatus(a, true) === "PENDING")).toBe(false)
  })
  it("keeps ?status=PENDING answering, as PROVISIONAL's alias", () => {
    const pendingOff = Object.values(state.acts).filter(a => statusFilterMatches(a, "PENDING", false)).map(a => a.id)
    const pendingOn = Object.values(state.acts).filter(a => statusFilterMatches(a, "PENDING", true)).map(a => a.id)
    const provisionalOn = Object.values(state.acts).filter(a => statusFilterMatches(a, "PROVISIONAL", true)).map(a => a.id)
    expect(pendingOff).toContain(ids.edge)
    expect(pendingOn).toEqual(provisionalOn)
    expect(pendingOn).toEqual(expect.arrayContaining([...pendingOff, ids.fresh, ids.twoActs]))
    for (const a of Object.values(state.acts)) expect(statusFilterMatches(a, "ACCEPTED", true)).toBe(a.status === "ACCEPTED")
  })
})

describe("shownAs: the cascade's words, as the canon reads the fold (status.served)", () => {
  it("folds what the reading is checked on", () => {
    expect(act(ids.doomed).status).toBe("REJECTED")
    expect([ids.doomedEdge, ids.doomedLabel, ids.doomedDef, ids.doomedPipe, ids.ruledOut, ids.struckFiling, ids.struckFilingDef].map(id => [
      act(id).status, !!act(id).orphaned, !!act(id).ruling,
    ])).toEqual([
      ["REJECTED", false, false], ["REJECTED", false, false], // provisional when the entry fell: voided
      ["REJECTED", true, true], ["REJECTED", true, true], // accepted when it fell (that ruling kept): struck as orphans
      ["REJECTED", false, true], ["REJECTED", false, true], ["REJECTED", false, true], // ruled
    ])
  })
  it("an act voided with its entry, an act struck with it, and every other rejection plain", () => {
    expect(shownAs(state, act(ids.doomedEdge))).toBe(VOIDED)
    expect(shownAs(state, act(ids.doomedLabel))).toBe(VOIDED)
    expect(shownAs(state, act(ids.doomedDef))).toBe(STRUCK)
    expect(shownAs(state, act(ids.doomedPipe))).toBe(STRUCK)
    // its own ruling; the one filing's definition, rejected by its filing's verdict (Part K item 5); the entry itself
    for (const id of [ids.ruledOut, ids.struckFilingDef, ids.struckFiling, ids.doomed]) expect(shownAs(state, act(id)), id).toBeNull()
    // nothing standing or awaiting judgment reads either word
    for (const a of Object.values(state.acts)) if (a.status !== "REJECTED") expect(shownAs(state, a)).toBeNull()
  })
  it("reads the genesis's acts by what the record holds of them", () => {
    const at = (a: Partial<ActState>): ActState => ({ id: "x", kind: "EDGE", authorFp: "fp", status: "REJECTED", filedSeq: 0, contentHash: "", fromEntryId: ids.doomed, toEntryId: ids.shell, ...a })
    // rejected before the genesis: no ruling, no cascade, not orphaned; it stays "rejected" though its entry fell
    expect(shownAs(state, at({}))).toBeNull()
    // filed before the genesis and struck as an orphan after it, when its entry fell
    expect(shownAs(state, at({ orphaned: true }))).toBe(STRUCK)
    // an orphan whose entries stand (a ladder's subsumption) is not struck with its entry
    expect(shownAs(state, at({ orphaned: true, fromEntryId: ids.shell, toEntryId: ids.old }))).toBeNull()
    // a definition or a label reads its entry; a superseded entry counts as fallen (a replaced entry's teardown)
    const superseded = { ...state, acts: { ...state.acts, gone: { ...act(ids.old), id: "gone", status: "SUPERSEDED" as const } } }
    expect(shownAs(superseded, at({ kind: "DEFINITION", entryId: "gone", filedSeq: 9 }))).toBe(VOIDED)
    expect(shownAs(superseded, at({ kind: "LABEL", entryId: "gone", filedSeq: 9, ruling: { status: "REJECTED", atSeq: 10, rule: "quorum.v1" } }))).toBeNull()
  })
})
