import { readFileSync } from "node:fs"
import { join } from "node:path"
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { a17SurfacesWorld, BODY_A17 } from "@/app/api/__tests__/a17-surfaces-world"
import type { CoreState } from "@/core/types"

/**
 * The nudge's state words under Amendment 17 (Law 33; Law 15; Part K item 10.3; Part N items 2 and 4; CHECKLIST A5 and
 * A8): "provisional" for everything awaiting judgment, "confirmed, uncarved" for an accepted entry with no live
 * definition, define as a repair in the canon's words, and an act that fell with its entry shown so. Read on the A17
 * world, each with the amendment in force and not; release 50's words are nudge.test.ts's.
 */
const h = vi.hoisted(() => ({ inForce: true }))
vi.mock("../prisma", () => ({ prisma: {} }))
vi.mock("../nextSeqDials", async importOriginal => {
  const real = await importOriginal<typeof import("../nextSeqDials")>()
  const { LEGACY_PROTOCOL_V2_RULESET_HASH } = await import("@/core/ruleset-policy")
  return { ...real, amendment17InForce: (state: never) => h.inForce && real.amendment17InForce(state, new Set([LEGACY_PROTOCOL_V2_RULESET_HASH])) }
})

import { impliedMoves } from "../nudge"

const CANON = JSON.parse(readFileSync(join(process.cwd(), "src/lib/a17-canon.json"), "utf8"))
let state: CoreState
let ids: Record<string, string>
beforeAll(() => {
  const made = a17SurfacesWorld()
  ids = made.ids
  // an accepted entry with no definition, and another whose repair is still provisional
  ids.uncarved = Object.values(made.state.acts).find(a => a.kind === "ENTRY" && a.status === "ACCEPTED" && a.authorFp === ids.contester)!.id
  ids.repaired = Object.values(made.state.acts).filter(a => a.kind === "ENTRY" && a.status === "ACCEPTED" && a.authorFp === ids.backer)[0].id
  made.world.define(ids.author, ids.repaired, BODY_A17)
  state = made.world.sim.state
})
beforeEach(() => { h.inForce = true })
const read = async (targetType: string, id: string) => impliedMoves(targetType, id, state)

describe("the nudge's state words (Law 33)", () => {
  it("with the amendment in force", async () => {
    expect((await read("ENTRY", ids.fresh))?.state).toBe("provisional entry")
    expect((await read("EDGE", ids.edge))?.state).toBe("provisional edge")
    expect((await read("DEFINITION", ids.twoActsDef))?.state).toBe("provisional definition")
    const uncarved = await read("ENTRY", ids.uncarved)
    expect(uncarved?.state).toBe(CANON.law33.uncarved.text)
    expect(uncarved?.moves).toHaveLength(1)
    expect(uncarved?.moves[0].startsWith(`${CANON.oneFiling.calls.toolbox.define.text} (Law 5); an accepted first definition pays `)).toBe(true)
    expect((await read("ENTRY", ids.repaired))).toEqual({
      state: CANON.law33.uncarved.text,
      moves: ["judge its provisional definition (judge --type DEFINITION) — while it is provisional, the lane is closed to another carving (Law 5)"],
    })
    expect((await read("EDGE", ids.doomedEdge))?.state).toBe(`edge, ${CANON.status.voidedWithItsEntry.text}`)
    expect((await read("EDGE", ids.doomedPipe))?.state).toBe(`edge, ${CANON.status.struckWithItsEntry.text}`)
    expect((await read("DEFINITION", ids.doomedDef))?.state).toBe(`definition, ${CANON.status.struckWithItsEntry.text}`)
    expect((await read("EDGE", ids.ruledOut))?.state).toBe("rejected edge")
    expect((await read("ENTRY", ids.doomed))?.state).toBe("rejected entry")
  })
  it("with it not in force: release 50's words", async () => {
    h.inForce = false
    expect((await read("ENTRY", ids.fresh))?.state).toBe("pending entry")
    expect((await read("EDGE", ids.edge))?.state).toBe("pending edge")
    expect((await read("DEFINITION", ids.twoActsDef))?.state).toBe("pending definition")
    const uncarved = await read("ENTRY", ids.uncarved)
    expect(uncarved?.state).toBe("confirmed, undefined")
    expect(uncarved?.moves[0]).toMatch(/^define it — file its first carving \(Law 5\); an accepted first definition pays /)
    expect((await read("ENTRY", ids.repaired))?.moves).toEqual(["judge its pending definition (judge --type DEFINITION) — while it is pending, the lane is closed to another carving (Law 5)"])
    for (const id of [ids.doomedEdge, ids.doomedPipe, ids.ruledOut]) expect((await read("EDGE", id))?.state).toBe("rejected edge")
    expect((await read("DEFINITION", ids.doomedDef))?.state).toBe("rejected definition")
  })
})
