import { readFileSync } from "node:fs"
import { join } from "node:path"
import { beforeAll, describe, expect, it } from "vitest"
import { a17SurfacesWorld } from "@/app/api/__tests__/a17-surfaces-world"
import type { ActState, CoreState } from "@/core/types"
import { noVerdict } from "./a17Canon"
import { shownAs, shownRowStatus } from "./publicFold"

/**
 * Amendment 18 decision 66 (Law 18a): an act whose sealed market reached the recorded MARKET_ROUND_CAP without ruling
 * is REJECTED and marked `noVerdict` by the fold (src/core/effects.ts concludeWithoutVerdict), and every reader shows
 * it "no verdict" through shownAs — before the cascade's reading, and whatever its entry did. The cascade's two words
 * (publicFold-a17.test.ts) are untouched: a REJECTED act without the mark reads as before. The world is the Amendment
 * 17 surfaces world; the fold's mark is set on its acts as the effect sets it, since the world's door rules by quorum.
 */
const CANON = JSON.parse(readFileSync(join(process.cwd(), "src/lib/a17-canon.json"), "utf8"))
const VOIDED: string = CANON.status.voidedWithItsEntry.text
const STRUCK: string = CANON.status.struckWithItsEntry.text
const RULE = "quorum.v1.sealed.no-verdict"

let state: CoreState
let ids: Record<string, string>
beforeAll(() => { ({ state, ids } = a17SurfacesWorld()) })
const act = (id: string) => state.acts[id]
const concluded = (a: ActState, rule = RULE): ActState =>
  ({ ...a, status: "REJECTED", ruling: { status: "REJECTED", atSeq: state.seq, rule }, noVerdict: true })

describe("shownAs: \"no verdict\" (Amendment 18 decision 66; Law 18a)", () => {
  it("is the one text Amendment 18 adds beside the canon's two", () => {
    expect(noVerdict()).toBe("no verdict")
    expect([VOIDED, STRUCK]).not.toContain(noVerdict())
  })
  it("an act REJECTED with the mark reads \"no verdict\", whatever its kind and whether its entry stands", () => {
    // an entry, an edge and a label whose own market ruled nothing
    expect(shownAs(state, concluded(act(ids.fresh)))).toBe(noVerdict())
    expect(shownAs(state, concluded(act(ids.edge)))).toBe(noVerdict())
    expect(shownAs(state, concluded(act(ids.alias)))).toBe(noVerdict())
    // the one filing's definition and a collision edge that followed the act carry the mark with their own rules
    expect(shownAs(state, concluded(act(ids.freshDef), `${RULE}.filing`))).toBe(noVerdict())
    expect(shownAs(state, concluded({ ...act(ids.edge), collisionParentId: ids.fresh }, `${RULE}.collision`))).toBe(noVerdict())
    // an edge on a fallen entry with the mark: no verdict, not voided with its entry (the mark is read before the cascade)
    expect(shownAs(state, concluded(act(ids.doomedEdge)))).toBe(noVerdict())
    expect(shownAs(state, { ...concluded(act(ids.doomedDef)), orphaned: true })).toBe(noVerdict())
  })
  it("a REJECTED act without the mark reads as before: voided or struck with its entry, or plain", () => {
    expect(shownAs(state, act(ids.doomedEdge))).toBe(VOIDED)
    expect(shownAs(state, act(ids.doomedLabel))).toBe(VOIDED)
    expect(shownAs(state, act(ids.doomedDef))).toBe(STRUCK)
    expect(shownAs(state, act(ids.doomedPipe))).toBe(STRUCK)
    for (const id of [ids.ruledOut, ids.struckFilingDef, ids.struckFiling, ids.doomed]) expect(shownAs(state, act(id)), id).toBeNull()
    // an orphan whose entries stand (a ladder's subsumption) is still plain
    expect(shownAs(state, { ...act(ids.ruledOut), orphaned: true })).toBeNull()
    for (const a of Object.values(state.acts)) expect(a.noVerdict, a.id).toBeUndefined()
  })
  it("reads the status first: the mark means nothing on an act not REJECTED", () => {
    expect(shownAs(state, { ...act(ids.shell), noVerdict: true })).toBeNull()
    expect(shownAs(state, { ...act(ids.edge), noVerdict: true })).toBeNull()
  })
  it("a projection row's status is served with it (shownRowStatus), under the amendment only", () => {
    const marked = { ...state, acts: { ...state.acts, [ids.ruledOut]: concluded(act(ids.ruledOut)) } }
    expect(shownRowStatus(marked, ids.ruledOut, "REJECTED", true)).toEqual({ status: "REJECTED", shownAs: noVerdict() })
    expect(shownRowStatus(marked, ids.ruledOut, "REJECTED", false)).toEqual({ status: "REJECTED" })
    expect(shownRowStatus(state, ids.ruledOut, "REJECTED", true)).toEqual({ status: "REJECTED" })
  })
})
